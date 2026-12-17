"""Project gate event intake and attendance reporting."""
import hashlib
import re
import secrets
from bisect import bisect_left, bisect_right
from datetime import date, datetime, time, timedelta, timezone
from urllib.parse import parse_qs

LOCAL = timezone(timedelta(hours=8))
DAY = timedelta(days=1)
MAX_SHIFT = 24 * 3600
SCHEMA = """
CREATE TABLE IF NOT EXISTS attendance_devices (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('in','out','both')),
  token_hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(project_id,name)
);
CREATE TABLE IF NOT EXISTS attendance_bindings (
  project_id INTEGER NOT NULL REFERENCES projects(id), employee_code TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY(project_id,employee_code)
);
CREATE TABLE IF NOT EXISTS attendance_events (
  id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL REFERENCES attendance_devices(id),
  event_id TEXT NOT NULL, employee_code TEXT NOT NULL, happened INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('in','out')), UNIQUE(device_id,event_id)
);
CREATE INDEX IF NOT EXISTS attendance_event_time ON attendance_events(device_id,happened);
CREATE INDEX IF NOT EXISTS attendance_event_code ON attendance_events(device_id,employee_code,happened);
CREATE TABLE IF NOT EXISTS attendance_supplements (
  id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES attendance_events(id),
  user_id INTEGER NOT NULL REFERENCES users(id), happened INTEGER NOT NULL,
  reason TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL,
  revoked_by TEXT, revoked_at INTEGER, revoked_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_active_supplement
  ON attendance_supplements(event_id) WHERE revoked_at IS NULL;
"""


class AttendanceError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def text(data, key, max_size=100):
    value = data.get(key)
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= max_size:
        raise AttendanceError(400, f"{key} 缺失或格式错误")
    return value.strip()


def identifier(value):
    if type(value) is not int or not 0 < value < 2**53:
        raise AttendanceError(400, "编号无效")
    return value


def digest(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def timestamp(value):
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})", value):
            raise ValueError()
        instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
        seconds = int(instant.timestamp())
        if seconds < 946684800 or instant > datetime.now(timezone.utc) + timedelta(minutes=10):
            raise ValueError()
        return seconds
    except (ValueError, OverflowError, OSError):
        raise AttendanceError(400, "通行时间须包含时区，且不能比当前时间快 10 分钟以上")


def ingest(db, auth, data):
    if not re.fullmatch(r"Bearer [A-Za-z0-9_-]{43}", auth or ""):
        raise AttendanceError(401, "设备密钥无效")
    device = db.execute("""SELECT d.id,d.mode FROM attendance_devices d JOIN projects p ON p.id=d.project_id
                           JOIN tenants t ON t.id=p.tenant_id WHERE d.token_hash=? AND d.active=1 AND t.active=1""",
                        (digest(auth[7:]),)).fetchone()
    if not device:
        raise AttendanceError(401, "设备密钥无效或设备已停用")
    allowed_keys = {"event_id","employee_code","occurred_at","direction"}
    if set(data) - allowed_keys:
        raise AttendanceError(400, "请求只接受通行记录字段")
    event_id = text(data,"event_id",128)
    code = text(data,"employee_code",80)
    happened = timestamp(text(data,"occurred_at",40))
    direction = data.get("direction",device["mode"])
    if direction not in ("in","out") or device["mode"] not in (direction,"both"):
        raise AttendanceError(400, "通行方向无效或与设备配置不符")
    result = db.execute("""INSERT INTO attendance_events(device_id,event_id,employee_code,happened,direction)
                           VALUES (?,?,?,?,?) ON CONFLICT(device_id,event_id) DO NOTHING""",
                        (device["id"],event_id,code,happened,direction))
    if result.rowcount:
        return {"accepted":True,"duplicate":False}
    existing = db.execute("""SELECT employee_code,happened,direction FROM attendance_events
                             WHERE device_id=? AND event_id=?""",(device["id"],event_id)).fetchone()
    if tuple(existing) != (code,happened,direction):
        raise AttendanceError(409, "相同事件编号的内容不一致")
    return {"accepted":True,"duplicate":True}


def report_window(query, optional_project=False):
    params = parse_qs(query)
    try:
        raw = params.get("project",["0"])[0]
        if not re.fullmatch(r"[1-9]\d{0,14}",raw) and not (optional_project and "project" not in params):
            raise ValueError()
        project_id = int(raw)
        today = datetime.now(LOCAL).date()
        first = date.fromisoformat(params.get("start",[(today-6*DAY).isoformat()])[0])
        last = date.fromisoformat(params.get("end",[today.isoformat()])[0])
        if not date(2000,1,1)<=first<=last<=today or (last-first).days>30:
            raise ValueError()
    except ValueError:
        raise AttendanceError(400, "请选择项目和有效的日期范围，最多 31 天")
    since = datetime.combine(first,time.min,LOCAL)
    end = datetime.combine(last+DAY,time.min,LOCAL)
    return project_id,int(since.timestamp()),int(end.timestamp())


def build_report(events,since,end,supplements=()):
    totals = {}
    open_entries = {}
    exceptions = []
    punches = []
    adjustments = {item["event_id"]:item for item in supplements if item["revoked_at"] is None}
    times = {}
    for row in events:
        if adjustments:
            times.setdefault(row["user_id"], []).append(row["happened"])
        if since <= row["happened"] < end:
            punches.append(dict(row))

    def count_interval(row, first, last, manual=False):
        start = max(first,since)
        finish = min(last,end)
        while start < finish:
            day = datetime.fromtimestamp(start,LOCAL).date()
            boundary = int(datetime.combine(day+DAY,time.min,LOCAL).timestamp())
            stop = min(boundary,finish)
            key = (row["user_id"],day.isoformat())
            item = totals.setdefault(key,{"user_id":key[0],"name":row["name"],"day":key[1],
                                          "seconds":0,"visits":0,"manual":0})
            item["seconds"] += stop-start
            item["visits"] += 1
            item["manual"] += int(manual)
            start = stop

    def report_exception(row, label, missing=False):
        # Only supplement an unmatched punch. Real pairs always take precedence
        # when delayed device events arrive, and manual intervals cannot span another punch.
        supplement = adjustments.get(row["id"]) if adjustments else None
        if missing and supplement and supplement["user_id"] == row["user_id"]:
            first, last = sorted((row["happened"],supplement["happened"]))
            recorded = times[row["user_id"]]
            if bisect_right(recorded,last) - bisect_left(recorded,first) == 1:
                count_interval(row,first,last,manual=True)
                supplement["applied"] = True
                return
        if since <= row["happened"] < end:
            exceptions.append({**dict(row),"reason":label,"can_supplement":missing and not supplement})

    for row in events:
        employee = row["user_id"]
        if employee is None:
            report_exception(row,"编号未关联员工")
            continue
        entry = open_entries.get(employee)
        if row["direction"] == "in":
            if entry:
                report_exception(entry,"缺少出场，已有下一次进场",True)
            open_entries[employee] = row
            continue
        if not entry:
            report_exception(row,"缺少对应进场",True)
            continue
        del open_entries[employee]
        duration = row["happened"] - entry["happened"]
        if not 0 < duration <= MAX_SHIFT:
            report_exception(entry,"进出间隔无效或超过 24 小时")
            report_exception(row,"进出间隔无效或超过 24 小时")
            continue
        count_interval(row,entry["happened"],row["happened"])
    for entry in open_entries.values():
        report_exception(entry,"尚无对应出场",True)
    daily = sorted(totals.values(),key=lambda item:(item["day"],item["name"],item["user_id"]),reverse=True)
    exceptions.sort(key=lambda item:item["happened"],reverse=True)
    return {"daily":daily,"exceptions":exceptions,"event_count":len(punches),
            "events":list(reversed(punches[-200:])),"supplements":supplements}


def project_report(db, project_id, since, end, user_id=None):
    # An overnight interval can start outside the selected days. Include the
    # full neighbouring shift of each affected punch when checking late events.
    supplements = [dict(row, applied=False) for row in db.execute("""
        SELECT s.*,e.employee_code,e.direction,e.happened AS original_time,u.name,u.account
        FROM attendance_supplements s
        JOIN attendance_events e ON e.id=s.event_id
        JOIN attendance_devices d ON d.id=e.device_id
        JOIN users u ON u.id=s.user_id
        WHERE d.project_id=? AND (? IS NULL OR s.user_id=?)
          AND min(e.happened,s.happened)<? AND max(e.happened,s.happened)>=?
        ORDER BY s.id DESC""",(project_id,user_id,user_id,end,since))]
    margin = 2*MAX_SHIFT if supplements else MAX_SHIFT
    events = db.execute("""SELECT e.id,e.employee_code,e.happened,e.direction,d.name AS device,b.user_id,u.name,u.account
                        FROM attendance_devices d JOIN attendance_events e ON e.device_id=d.id
                        LEFT JOIN attendance_bindings b ON b.project_id=d.project_id AND b.employee_code=e.employee_code
                        LEFT JOIN users u ON u.id=b.user_id
                        WHERE d.project_id=? AND e.happened>=? AND e.happened<? AND (? IS NULL OR b.user_id=?)
                        ORDER BY e.happened, e.direction='out', e.id LIMIT 30001""",
                        (project_id,since-margin,end+margin,user_id,user_id)).fetchall()
    if len(events)>30000:
        raise AttendanceError(422,"记录较多，请缩短查询日期范围")
    return build_report(events,since,end,supplements)


def personal_report(db, user, query):
    selected, since, end = report_window(query,optional_project=True)
    projects = [dict(row) for row in db.execute("""
        SELECT DISTINCT p.id,p.name FROM projects p JOIN attendance_bindings b ON b.project_id=p.id
        WHERE p.tenant_id=? AND b.user_id=? ORDER BY p.name""",(user["tenant_id"],user["id"]))]
    if selected and not any(p["id"] == selected for p in projects):
        raise AttendanceError(404,"找不到已关联的考勤项目")
    # Return only personal figures. Device identifiers and administrator notes
    # are deliberately excluded from both mobile clients.
    fields = {"daily":("day","seconds","visits","manual"),
              "exceptions":("happened","direction","reason"),"events":("happened","direction")}
    result = {"projects":projects, "event_count":0, "daily":[], "events":[], "exceptions":[]}
    for project in projects:
        if selected and project["id"] != selected:
            continue
        report = project_report(db,project["id"],since,end,user["id"])
        result["event_count"] += report["event_count"]
        for group, keys in fields.items():
            result[group].extend({"project_id":project["id"], **{key:row[key] for key in keys}}
                                 for row in report[group])
    for group in fields:
        result[group].sort(key=lambda item:item["day" if group == "daily" else "happened"],reverse=True)
    result["events"] = result["events"][:200]
    return result


def correction_reason(data):
    reason = data.get("reason")
    if not isinstance(reason,str) or not 1 <= len(reason.strip()) <= 300:
        raise AttendanceError(400,"请填写操作原因，最多 300 字")
    return reason.strip()


def correct_binding(db, user, project, data, audit):
    code = text(data,"employee_code",80)
    old = identifier(data.get("old_user_id"))
    reason = correction_reason(data)
    previous = db.execute("""SELECT u.account FROM attendance_bindings b JOIN users u ON u.id=b.user_id
                          WHERE b.project_id=? AND b.employee_code=? AND b.user_id=?""",
                          (project,code,old)).fetchone()
    if not previous:
        raise AttendanceError(409,"关联已变更，请刷新后再核对")
    if data.get("action") == "unlink":
        db.execute("DELETE FROM attendance_bindings WHERE project_id=? AND employee_code=?",(project,code))
        account = "未关联"
        label = "解除考勤关联"
    elif data.get("action") == "replace":
        target = identifier(data.get("user_id"))
        if target == old:
            raise AttendanceError(400,"请改选其他员工")
        member = db.execute("SELECT account FROM users WHERE id=? AND tenant_id=? AND enabled=1",
                            (target,user["tenant_id"])).fetchone()
        if not member:
            raise AttendanceError(404,"找不到当前企业的在用员工")
        db.execute("UPDATE attendance_bindings SET user_id=? WHERE project_id=? AND employee_code=?",
                   (target,project,code))
        account = member["account"]
        label = "更正考勤关联"
    else:
        raise AttendanceError(400,"请选择更正或解除关联")
    # Supplemental entries are personnel-specific. Do not transfer them along
    # with a corrected device identifier, even if that identifier is later reused.
    revoked = db.execute("""UPDATE attendance_supplements SET revoked_by=?,revoked_at=?,revoked_reason=?
                         WHERE revoked_at IS NULL AND event_id IN (
                            SELECT e.id FROM attendance_events e JOIN attendance_devices d ON d.id=e.device_id
                            WHERE d.project_id=? AND e.employee_code=?)""",
                         (user["account"],int(datetime.now(LOCAL).timestamp()),label+" · "+reason,project,code)).rowcount
    audit(db,user,label,f"项目 #{project} · {code} · {previous['account']} → {account} · 撤销补录 {revoked} 条 · {reason}")
    return {"ok":True, "revoked":revoked}


def supplement_punch(db, user, project, data, audit):
    reason = correction_reason(data)
    now = int(datetime.now(LOCAL).timestamp())
    if data.get("action") == "revoke":
        sid = identifier(data.get("id"))
        changed = db.execute("""UPDATE attendance_supplements SET revoked_by=?,revoked_at=?,revoked_reason=?
                             WHERE id=? AND revoked_at IS NULL AND event_id IN (
                                SELECT e.id FROM attendance_events e JOIN attendance_devices d ON d.id=e.device_id
                                WHERE d.project_id=?)""",(user["account"],now,reason,sid,project))
        if not changed.rowcount:
            raise AttendanceError(409,"补录不存在或已经撤销，请刷新后核对")
        audit(db,user,"撤销考勤补录",f"项目 #{project} · 补录 #{sid} · {reason}")
        return {"ok":True}
    if data.get("action") != "add":
        raise AttendanceError(400,"请选择补录或撤销")
    event_id = identifier(data.get("event_id"))
    employee = identifier(data.get("user_id"))
    source = db.execute("""SELECT e.happened,e.direction,e.employee_code FROM attendance_events e
                         JOIN attendance_devices d ON d.id=e.device_id
                         JOIN attendance_bindings b ON b.project_id=d.project_id AND b.employee_code=e.employee_code
                         WHERE d.project_id=? AND e.id=? AND b.user_id=?""",
                        (project,event_id,employee)).fetchone()
    if not source:
        raise AttendanceError(409,"原打卡或员工关联已变化，请刷新后核对")
    happened = data.get("happened")
    if type(happened) is not int or not 946684800 <= happened <= now:
        raise AttendanceError(400,"补录时间无效或晚于当前时间")
    shift = (happened-source["happened"]) * (1 if source["direction"] == "in" else -1)
    if not 0 < shift <= MAX_SHIFT:
        raise AttendanceError(400,"出场须晚于进场，两次打卡间隔不能超过 24 小时")
    first,last = sorted((happened,source["happened"]))
    report = project_report(db,project,first,last+1,employee)
    if not any(row["id"]==event_id and row["can_supplement"] for row in report["exceptions"]):
        raise AttendanceError(409,"该记录已配对、已补录或不可补录，请刷新后核对")
    if report["event_count"] != 1:
        raise AttendanceError(409,"补录区间内还有其他打卡，请核对时间")
    sid = db.execute("""INSERT INTO attendance_supplements(event_id,user_id,happened,reason,actor,created_at)
                      VALUES (?,?,?,?,?,?)""",(event_id,employee,happened,reason,user["account"],now)).lastrowid
    when = datetime.fromtimestamp(happened,LOCAL).strftime("%Y-%m-%d %H:%M:%S")
    audit(db,user,"考勤补录",f"项目 #{project} · 补录 #{sid} · {source['employee_code']} · 员工 #{employee} · {when} · {reason}")
    return {"id":sid}


def admin(db,user,method,path,query,data,audit):
    tenant = user["tenant_id"]
    if method=="GET" and path=="me" and user["active"]:
        return personal_report(db,user,query)
    if user["role"]!="manager" or not user["active"]:
        raise AttendanceError(403,"仅企业项目管理员可查看和管理考勤")

    def check_project(project_id):
        if not db.execute("SELECT 1 FROM projects WHERE id=? AND tenant_id=?",(project_id,tenant)).fetchone():
            raise AttendanceError(404,"找不到当前企业的该项目")

    if method=="GET" and path=="config":
        projects = [dict(row) for row in db.execute("SELECT id,name FROM projects WHERE tenant_id=? ORDER BY name",(tenant,))]
        staff = [dict(row) for row in db.execute("SELECT id,name,account FROM users WHERE tenant_id=? AND enabled=1 ORDER BY name",(tenant,))]
        devices = [dict(row) for row in db.execute("""SELECT d.id,d.project_id,d.name,d.mode,d.active,
                         (SELECT max(e.happened) FROM attendance_events e WHERE e.device_id=d.id) AS last_punch
                         FROM attendance_devices d
                         JOIN projects p ON p.id=d.project_id WHERE p.tenant_id=? ORDER BY d.id DESC""",(tenant,))]
        bindings = [dict(row) for row in db.execute("""SELECT b.project_id,b.employee_code,b.user_id,u.name,u.account,u.enabled
                          FROM attendance_bindings b JOIN projects p ON p.id=b.project_id
                          JOIN users u ON u.id=b.user_id WHERE p.tenant_id=? ORDER BY b.employee_code""",(tenant,))]
        return {"projects":projects,"staff":staff,"devices":devices,"bindings":bindings}

    if method=="GET" and path=="report":
        project_id,since,end=report_window(query)
        check_project(project_id)
        return project_report(db,project_id,since,end)

    if method=="POST" and path in ("bindings/correct","supplements"):
        project_id=identifier(data.get("project"))
        check_project(project_id)
        if path=="bindings/correct":
            return correct_binding(db,user,project_id,data,audit)
        return supplement_punch(db,user,project_id,data,audit)

    if method=="POST" and path=="devices":
        project_id=identifier(data.get("project"))
        check_project(project_id)
        name=text(data,"name")
        mode=data.get("mode")
        if mode not in ("in","out","both"):
            raise AttendanceError(400,"请选择闸机方向")
        if db.execute("SELECT 1 FROM attendance_devices WHERE project_id=? AND name=?",(project_id,name)).fetchone():
            raise AttendanceError(409,"项目下已有同名设备")
        token=secrets.token_urlsafe(32)
        device_id=db.execute("INSERT INTO attendance_devices(project_id,name,mode,token_hash) VALUES (?,?,?,?)",
                             (project_id,name,mode,digest(token))).lastrowid
        audit(db,user,"登记考勤设备",name)
        return {"id":device_id,"token":token}

    device_path = re.fullmatch(r"devices/([1-9]\d{0,14})",path)
    if method=="POST" and device_path:
        device_id=int(device_path[1])
        device=db.execute("""SELECT d.* FROM attendance_devices d JOIN projects p ON p.id=d.project_id
                             WHERE d.id=? AND p.tenant_id=?""",(device_id,tenant)).fetchone()
        if not device:
            raise AttendanceError(404,"找不到设备")
        action=data.get("action")
        if action=="rotate":
            token=secrets.token_urlsafe(32)
            db.execute("UPDATE attendance_devices SET token_hash=? WHERE id=?",(digest(token),device_id))
            audit(db,user,"更新设备密钥",device["name"])
            return {"token":token}
        if action not in ("pause","resume"):
            raise AttendanceError(400,"设备操作无效")
        db.execute("UPDATE attendance_devices SET active=? WHERE id=?",(int(action=="resume"),device_id))
        audit(db,user,"启用考勤设备" if action=="resume" else "停用考勤设备",device["name"])
        return {"ok":True}

    if method=="POST" and path=="bindings":
        project_id=identifier(data.get("project"))
        check_project(project_id)
        user_id=identifier(data.get("user_id"))
        code=text(data,"employee_code",80)
        if not db.execute("SELECT 1 FROM users WHERE id=? AND tenant_id=? AND enabled=1",(user_id,tenant)).fetchone():
            raise AttendanceError(404,"找不到当前企业的在用员工")
        saved=db.execute("""INSERT INTO attendance_bindings(project_id,employee_code,user_id) VALUES (?,?,?)
                           ON CONFLICT(project_id,employee_code) DO NOTHING""",(project_id,code,user_id))
        if not saved.rowcount:
            previous=db.execute("SELECT user_id FROM attendance_bindings WHERE project_id=? AND employee_code=?",
                                (project_id,code)).fetchone()
            if previous["user_id"]!=user_id:
                raise AttendanceError(409,"编号已关联其他员工，请使用该员工的独立闸机编号")
        else:
            audit(db,user,"关联考勤员工",f"项目 #{project_id} · {code} → 员工 #{user_id}")
        return {"ok":True}

    raise AttendanceError(404,"考勤接口不存在")
