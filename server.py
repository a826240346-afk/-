#!/usr/bin/env python3
"""Smart construction project and SaaS service. Requires Python 3.9+."""
import argparse
import base64
import binascii
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import sqlite3
import sys
import time
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import attendance
from backup import backup
import employee_import

ROOT = Path(__file__).resolve().parent
FILES = {"/": ("index.html", "text/html; charset=utf-8"),
         "/app.js": ("app.js", "text/javascript; charset=utf-8"),
         "/app.css": ("app.css", "text/css; charset=utf-8"),
         "/attendance.js": ("attendance.js", "text/javascript; charset=utf-8"),
         "/management.js": ("management.js", "text/javascript; charset=utf-8"),
         "/employees.xlsx": ("employees.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
         "/workflows.js": ("workflows.js", "text/javascript; charset=utf-8"),
         "/design.js": ("design.js", "text/javascript; charset=utf-8"),
         "/design.css": ("design.css", "text/css; charset=utf-8"),
         "/layouts.html": ("layouts.html", "text/html; charset=utf-8"),
         "/ui.css": ("ui.css", "text/css; charset=utf-8")}
KINDS = ("质量检查", "安全检查", "工序验收", "材料验收", "分户查验", "承接查验", "实测实量", "工作面移交")
STATES = {
    "pass": ("待检查", "已销项", "检查通过"),
    "issue": ("待检查", "待整改", "登记问题"),
    "rectify": ("待整改", "待复验", "提交整改"),
    "return": ("待复验", "待整改", "退回复验"),
    "close": ("待复验", "已销项", "复验销项"),
}
SCHEMA = """
CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tenant_modules (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id), kind TEXT NOT NULL,
  PRIMARY KEY (tenant_id, kind)
);
CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tenant_requests (
  id INTEGER PRIMARY KEY, ticket_hash TEXT NOT NULL UNIQUE, tenant TEXT NOT NULL,
  project TEXT NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL, created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '待审核', reply TEXT NOT NULL DEFAULT '', reviewed_at TEXT,
  tenant_id INTEGER REFERENCES tenants(id), reviewed_by INTEGER REFERENCES users(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS pending_tenant ON tenant_requests(tenant) WHERE status='待审核';
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, actor TEXT NOT NULL, tenant TEXT NOT NULL, category TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL, occurred_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, account TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('manager', 'field')), password TEXT NOT NULL,
  tenant_id INTEGER REFERENCES tenants(id), platform INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1, department TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  address TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, name)
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), message TEXT NOT NULL,
  reply TEXT, created_at TEXT NOT NULL, replied_at TEXT
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL, title TEXT NOT NULL, location TEXT NOT NULL, deadline TEXT NOT NULL,
  assignee_id INTEGER NOT NULL REFERENCES users(id), creator_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL, instruction TEXT NOT NULL, created_at TEXT NOT NULL, changed_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id), user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL, note TEXT NOT NULL, occurred_at TEXT NOT NULL,
  photo BLOB, mime TEXT, measurements TEXT
);
CREATE TABLE IF NOT EXISTS check_templates (
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id), kind TEXT NOT NULL,
  name TEXT NOT NULL, items TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, kind, name)
);
CREATE TABLE IF NOT EXISTS alert_rules (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id), kind TEXT NOT NULL, enabled INTEGER NOT NULL,
  lead_hours INTEGER NOT NULL, late_hours INTEGER NOT NULL, recipients TEXT NOT NULL,
  PRIMARY KEY(tenant_id,kind)
);
CREATE TABLE IF NOT EXISTS households (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
  building TEXT NOT NULL, unit TEXT NOT NULL, room TEXT NOT NULL, layout TEXT NOT NULL,
  UNIQUE(project_id,building,unit,room)
);
CREATE TABLE IF NOT EXISTS task_specs (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id), payload TEXT NOT NULL, template_name TEXT NOT NULL,
  checklist TEXT NOT NULL, household_id INTEGER REFERENCES households(id), receiver_id INTEGER REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS event_specs (
  event_id INTEGER PRIMARY KEY REFERENCES events(id), payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks(assignee_id, id);
CREATE INDEX IF NOT EXISTS events_task ON events(task_id, id);
"""
LEDGER = """
SELECT t.*, p.name AS project, p.tenant_id, u.name AS assignee,
  x.payload AS spec_json, x.template_name, x.checklist AS checklist_json, x.household_id, x.receiver_id, r.name AS receiver,
  (SELECT e.action FROM events e WHERE e.task_id=t.id AND e.action IN ('检查通过','登记问题','实测登记','工序验收签署通过','工序验收退回')
     ORDER BY e.id LIMIT 1) AS first_check,
  (SELECT json_extract(e.measurements,'$.hotspots')=0 FROM events e WHERE e.task_id=t.id AND e.measurements IS NOT NULL
     ORDER BY e.id LIMIT 1) AS measure_pass
FROM tasks t JOIN projects p ON p.id=t.project_id JOIN users u ON u.id=t.assignee_id
LEFT JOIN task_specs x ON x.task_id=t.id LEFT JOIN users r ON r.id=x.receiver_id
"""
MAX_PHOTO = 4 * 1024 * 1024
MAX_BODY = (MAX_PHOTO * 4 // 3) + 16384


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def fail(status, message):
    raise Problem(status, message)


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def rows(cursor):
    return [dict(row) for row in cursor]


def field(data, key, label, limit, required=True):
    value = data.get(key, "")
    if not isinstance(value, str) or len(value.strip()) > limit or (required and not value.strip()):
        fail(400, f"{label}格式不正确（最多 {limit} 字符）")
    return value.strip()


def integer(data, key, label, minimum=1):
    value = data.get(key)
    if type(value) is not int or value < minimum or value > 2**53 - 1:
        fail(400, f"{label}无效")
    return value


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 600_000)
    return f"{salt}:{digest.hex()}"


def new_password(data):
    password = field(data, "password", "密码", 128)
    if len(password) < 10:
        fail(400, "密码至少 10 个字符")
    return password_hash(password)


def verify(password, stored):
    return hmac.compare_digest(password_hash(password, stored.split(":")[0]), stored)


def connect(path):
    db = sqlite3.connect(path, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


@contextmanager
def transaction(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def add_user(db, data, role, tenant_id, platform=False):
    account = field(data, "account", "账号", 64)
    if not employee_import.ACCOUNT.fullmatch(account):
        fail(400, "账号须为 3–64 位字母、数字或 . _ @ -")
    name = field(data, "name", "姓名", 50)
    password = new_password(data)
    return insert_user(db, account, name, role, password, tenant_id, platform)


def insert_user(db, account, name, role, password, tenant_id, platform=False):
    try:
        return db.execute("INSERT INTO users(account,name,role,password,tenant_id,platform) VALUES (?,?,?,?,?,?)",
                          (account, name, role, password, tenant_id, int(platform))).lastrowid
    except sqlite3.IntegrityError:
        fail(409, "该账号已存在")


def task_for(db, user, task_id):
    task = db.execute(LEDGER + " WHERE t.id=?", (task_id,)).fetchone()
    if (not task or task["tenant_id"] != user["tenant_id"]
        or (user["role"] == "field" and user["id"] not in (task["assignee_id"], task["receiver_id"]))
        or task["kind"] not in modules_for(db, user["tenant_id"])):
        fail(404, "任务不存在或不可访问")
    return task


def append_event(db, task_id, user_id, action, note, timestamp, photo=None, mime=None, values=None):
    return db.execute("""INSERT INTO events(task_id,user_id,action,note,occurred_at,photo,mime,measurements)
                         VALUES (?,?,?,?,?,?,?,?)""",
                      (task_id, user_id, action, note, timestamp, photo, mime, values)).lastrowid


def picture(data):
    encoded = data.get("photo")
    if not encoded:
        return None, None
    if not isinstance(encoded, str):
        fail(400, "照片格式无效")
    try:
        image = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        fail(400, "照片格式无效")
    if len(image) > MAX_PHOTO:
        fail(413, "照片大小上限为 4 MB")
    if image.startswith(b"\xff\xd8\xff"):
        return image, "image/jpeg"
    if image.startswith(b"\x89PNG\r\n\x1a\n"):
        return image, "image/png"
    if image.startswith(b"RIFF") and image[8:12] == b"WEBP":
        return image, "image/webp"
    fail(400, "请上传 JPEG、PNG 或 WebP 照片")


def deadline_for(data):
    raw = field(data, "deadline", "截止时间", 35)
    try:
        deadline = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if deadline.tzinfo is None or deadline.year in (1,9999):
            raise ValueError()
        return deadline.astimezone(timezone.utc).isoformat(timespec="seconds")
    except (ValueError, OverflowError):
        fail(400, "截止时间无效")


def adjust_task(db, task, user, data, note):
    if user["role"] != "manager":
        fail(403, "仅项目管理员可调整任务")
    if task["status"]=="已销项":
        fail(409, "已销项的任务不能调整")
    assignee = integer(data,"assignee","执行人")
    receiver = integer(data,"receiver","接收人") if task["receiver_id"] else None
    if assignee==receiver:
        fail(400,"移交人与接收人不能相同")
    changes = []
    for label,key,target in (("执行人","assignee",assignee),("接收人","receiver",receiver)):
        if target==task[key+"_id"]:
            continue
        person = db.execute("SELECT name,account FROM users WHERE id=? AND tenant_id=? AND role='field' AND enabled=1",
                            (target,user["tenant_id"])).fetchone()
        if not person:
            fail(400,"请选择本企业启用的现场人员")
        changes.append(f"{label}从 {task[key]} 变更为 {person['name']}（{person['account']}）")
    deadline = deadline_for(data)
    if deadline!=task["deadline"]:
        def local(value):
            return datetime.fromisoformat(value).astimezone(attendance.LOCAL).strftime("%Y-%m-%d %H:%M")
        changes.append(f"截止时间从 {local(task['deadline'])} 调整至 {local(deadline)}（北京时间）")
    if not changes:
        fail(400,"请先修改人员或截止时间")
    if receiver:
        db.execute("UPDATE task_specs SET receiver_id=? WHERE task_id=?",(receiver,task["id"]))
    db.execute("UPDATE tasks SET assignee_id=?,deadline=? WHERE id=?",(assignee,deadline,task["id"]))
    return "。".join(changes) + "。原因 " + note


class Request(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def send_bytes(self, content, mime, status=200, cookie=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(content)

    def send_json(self, data, status=200, cookie=None):
        self.send_bytes(json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8", status, cookie)

    def cookie_token(self):
        jar = SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
            raw = jar["construction"].value
        except (CookieError, KeyError):
            return ""
        return hashlib.sha256(raw.encode()).hexdigest() if re.fullmatch(r"[A-Za-z0-9_-]{43}",raw) else ""

    def mobile_token(self):
        authorization = self.headers.get("Authorization", "")
        match = re.fullmatch(r"Bearer (wx_[A-Za-z0-9_-]{43})", authorization)
        return match[1] if match else None

    def credential_token(self):
        mobile = self.mobile_token()
        if mobile:
            return hashlib.sha256(mobile.encode()).hexdigest()
        if self.headers.get("Authorization"):
            return ""
        return self.cookie_token()

    def session_user(self, db):
        return db.execute("""SELECT u.id,u.account,u.name,u.role,u.tenant_id,u.platform,t.name AS tenant,t.active
                       FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN tenants t ON t.id=u.tenant_id
                       WHERE s.token=? AND s.expires>? AND u.enabled=1 AND (t.active=1 OR u.platform=1)""",
                          (self.credential_token(), int(time.time()))).fetchone()

    def issue_session(self, db, user_id, mobile=False, verified_hash=None):
        raw = ("wx_" if mobile else "") + secrets.token_urlsafe(32)
        with transaction(db):
            if verified_hash:
                current = db.execute("""SELECT 1 FROM users u LEFT JOIN tenants t ON t.id=u.tenant_id
                    WHERE u.id=? AND u.enabled=1 AND u.password=? AND (t.active=1 OR u.platform=1)""",
                    (user_id,verified_hash)).fetchone()
                if not current:
                    fail(401,"账号信息已变化，请重新登录")
            db.execute("DELETE FROM sessions WHERE expires<=? OR token=?", (int(time.time()), self.credential_token()))
            db.execute("INSERT INTO sessions(token,user_id,expires) VALUES (?,?,?)",
                       (hashlib.sha256(raw.encode()).hexdigest(), user_id, int(time.time()) + 28800))
        return raw

    def session_cookie(self, db, user_id, verified_hash=None):
        raw = self.issue_session(db,user_id,verified_hash=verified_hash)
        secure = "; Secure" if getattr(self.server,"public_origin",None) else ""
        return f"construction={raw}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800{secure}"

    def read_json(self, sessionless=False):
        if self.headers.get_content_type() != "application/json":
            fail(415, "请求格式须为 JSON")
        origin = self.headers.get("Origin")
        expected = getattr(self.server,"public_origin",None) or ("http://" + self.headers.get("Host", ""))
        if not sessionless and origin is not None and origin != expected:
            fail(403, "请求来源不匹配")
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            fail(400, "请求大小无效")
        if not 0 < length <= MAX_BODY:
            fail(413, "请求内容太大或为空")
        try:
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError):
            fail(400, "JSON 格式无效")
        if not isinstance(data, dict):
            fail(400, "请求格式无效")
        return data

    def do_GET(self):
        self.handle_route("GET")

    def do_POST(self):
        self.handle_route("POST")

    def handle_route(self, method):
        path = urlsplit(self.path).path
        try:
            if method == "GET" and path in FILES:
                name, mime = FILES[path]
                self.send_bytes((ROOT / "web" / name).read_bytes(), mime)
                return
            if not path.startswith("/api/"):
                fail(404, "页面不存在")
            with closing(connect(self.server.database)) as db:
                result, status, cookie = self.api(db, method, path)
                if isinstance(result, bytes):
                    self.send_bytes(result, cookie)
                else:
                    self.send_json(result, status, cookie)
        except (Problem, attendance.AttendanceError) as error:
            self.send_json({"error": str(error)}, error.status)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except (OSError, sqlite3.Error) as error:
            self.log_error("%s", error)
            self.send_json({"error": "服务暂不可用，请重试"}, 503)

    def api(self, db, method, path):
        if method == "POST" and path == "/api/attendance/events":
            data = self.read_json()
            with transaction(db):
                result = attendance.ingest(db,self.headers.get("Authorization"),data)
            return result, 200, None
        user = self.session_user(db)
        if method == "GET" and path == "/api/session":
            exists = db.execute("SELECT 1 FROM users LIMIT 1").fetchone()
            return {"user": dict(user) if user else None, "setup": not exists}, 200, None

        mobile_login = method == "POST" and path == "/api/mobile/login"
        if self.mobile_token() and not user and not mobile_login:
            fail(401, "登录已过期，请重新登录")
        public_request = path in {"/api/tenant-requests","/api/tenant-requests/status"}
        data = self.read_json(sessionless=public_request or mobile_login or bool(user and self.mobile_token())) if method == "POST" else {}
        if method == "POST" and path == "/api/setup":
            if self.client_address[0] != "127.0.0.1":
                fail(403, "请在运行服务的电脑上初始化")
            project = field(data, "project", "项目名称", 100)
            with transaction(db):
                if db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
                    fail(409, "系统已初始化，请登录")
                tenant_id = create_tenant(db, field(data, "tenant", "企业名称", 100, False) or "默认企业")
                user_id = add_user(db, data, "manager", tenant_id, platform=True)
                db.execute("INSERT INTO projects(name,tenant_id) VALUES (?,?)", (project,tenant_id))
                audit(db, "系统", "平台", "操作", "初始化平台", project)
            return {"ok": True}, 201, self.session_cookie(db, user_id)

        if method == "POST" and public_request:
            return tenant_request(db, data, path.endswith("/status")), 200, None
        if method == "POST" and path in {"/api/login","/api/mobile/login"}:
            account = field(data, "account", "账号", 64)
            password = field(data, "password", "密码", 128)
            client = "微信小程序" if mobile_login else "网页"
            source = f"{client} · {self.client_address[0]} · " + self.headers.get("User-Agent","")[:120]
            row = db.execute("""SELECT u.id,u.password,u.platform,u.role,u.enabled,t.name AS tenant,t.active
                             FROM users u LEFT JOIN tenants t ON t.id=u.tenant_id WHERE u.account=?""",
                             (account,)).fetchone()
            if not row or not verify(password, row["password"]):
                audit(db, account, row["tenant"] if row else None, "登录", "登录失败", source)
                fail(401, "账号或密码错误")
            if not row["enabled"]:
                audit(db, account, row["tenant"], "登录", "账号停用，已拒绝", "")
                fail(403, "账号已停用，请联系管理员")
            if not row["active"] and not row["platform"]:
                audit(db, account, row["tenant"], "登录", "租户暂停，已拒绝", "")
                fail(403, "该企业租户已暂停")
            if mobile_login and row["role"] != "field":
                audit(db, account, row["tenant"], "登录", "小程序角色不符", "")
                fail(403,"请使用现场员工账号登录小程序")
            if mobile_login:
                token = self.issue_session(db,row["id"],mobile=True,verified_hash=row["password"])
                result = {"token": token, "expires_in":28800}, 200, None
            else:
                result = {"ok": True}, 200, self.session_cookie(db, row["id"],row["password"])
            audit(db, account, row["tenant"], "登录", "登录成功", source)
            return result

        if not user:
            fail(401, "请先登录")
        if self.headers.get("X-Workspace-User",str(user["id"])) != str(user["id"]):
            fail(401,"浏览器已切换账号，请刷新页面")
        if method == "POST" and path == "/api/logout":
            db.execute("DELETE FROM sessions WHERE token=?", (self.credential_token(),))
            return {"ok": True}, 200, "construction=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"

        if method == "POST" and path == "/api/password":
            old = field(data, "current", "当前密码", 128)
            replacement = new_password(data)
            with transaction(db):
                stored = db.execute("SELECT password FROM users WHERE id=?", (user["id"],)).fetchone()["password"]
                if not verify(old, stored):
                    fail(400, "当前密码错误")
                db.execute("UPDATE users SET password=? WHERE id=?", (replacement, user["id"]))
                db.execute("DELETE FROM sessions WHERE user_id=? AND token<>?", (user["id"], self.credential_token()))
                db.execute("UPDATE users SET version=version+1 WHERE id=?", (user["id"],))
                audit_user(db, user, "修改个人密码", "")
            return {"ok": True}, 200, None

        if path.startswith("/api/platform/"):
            if not user["platform"]:
                fail(403, "仅平台管理员可访问 SaaS 管控端")
            if method=="GET" and path=="/api/platform/audit":
                return audit_search(db,urlsplit(self.path).query), 200, None
            return platform_api(db, user, method, path[len("/api/platform/"):], data), 200, None

        if not user["active"]:
            fail(403, "该账号没有可用的企业工作区")
        tenant_id = user["tenant_id"]
        if path.startswith("/api/attendance/"):
            action = path[len("/api/attendance/"):]
            query = urlsplit(self.path).query
            if method == "POST" and action == "employees/import":
                return import_employees(db, user, data), 200, None
            if method == "POST":
                with transaction(db):
                    check_tenant(db,tenant_id)
                    result = attendance.admin(db,user,method,action,query,data,audit_user)
            else:
                result = attendance.admin(db,user,method,action,query,data,audit_user)
            return result, 200, None
        if method == "GET" and path == "/api/workspace":
            scope = " WHERE p.tenant_id=? AND t.kind IN (SELECT kind FROM tenant_modules WHERE tenant_id=?)"
            values = (tenant_id, tenant_id)
            manager = user["role"] == "manager"
            if not manager:
                scope += " AND (t.assignee_id=? OR x.receiver_id=?)"
                values += (user["id"],user["id"])
            db.execute("BEGIN")
            with db:
                tasks = [task_output(row) for row in db.execute(LEDGER + scope + " ORDER BY t.id DESC",values)]
                projects = rows(db.execute("SELECT id,name,owner,address,version FROM projects WHERE tenant_id=? ORDER BY id",(tenant_id,)))
                fields = "id,account,name,role" if manager else "id,name,role"
                staff = rows(db.execute("SELECT " + fields + " FROM users WHERE tenant_id=? AND enabled=1 ORDER BY id",(tenant_id,)))
                settings = platform_settings(db)
                kinds = modules_for(db,tenant_id)
                templates = templates_for(db,tenant_id) if manager else []
                alerts = alerts_for(db,user,tasks,settings)
                archives = household_archives(db,tenant_id,tasks) if "分户查验" in kinds else []
            return {"tasks":tasks,"projects":projects,"staff":staff,"kinds":kinds,"settings":settings,
                    "templates":templates,"alerts":alerts,"households":archives}, 200, None

        if path in {"/api/templates", "/api/alert-rules"} and method == "GET":
            if user["role"] != "manager":
                fail(403,"仅项目管理人员可访问检查与预警配置")
            value = templates_for(db,tenant_id) if path.endswith("templates") else alert_rules_for(db,tenant_id)
            return {"items":value}, 200, None

        if method == "POST" and (path == "/api/templates" or path.startswith("/api/templates/") or path == "/api/alert-rules"):
            if user["role"] != "manager":
                fail(403,"仅项目管理人员可保存检查与预警配置")
            return configure_workflow(db,user,path,data), 200, None

        if path == "/api/feedback":
            if method == "POST":
                message = field(data, "message", "意见反馈", 2000)
                db.execute("INSERT INTO feedback(user_id,message,created_at) VALUES (?,?,?)", (user["id"],message,now()))
                return {"ok": True}, 201, None
            items = rows(db.execute("""SELECT id,message,reply,created_at,replied_at FROM feedback
                                       WHERE user_id=? ORDER BY id DESC""", (user["id"],)))
            return {"items": items}, 200, None

        if method == "POST" and path == "/api/tasks":
            return {"id":self.create_task(db,user,data)}, 201, None

        if method == "GET" and path == "/api/users":
            if user["role"] != "manager":
                fail(403, "仅项目管理人员可查看人员档案")
            return {"members": members(db,tenant_id)}, 200, None
        resource = re.fullmatch(r"/api/(users|projects)/([1-9][0-9]{0,14})",path)
        if method == "POST" and resource:
            if user["role"] != "manager":
                fail(403, "此操作仅限项目管理人员")
            with transaction(db):
                check_tenant(db, tenant_id)
                if resource[1]=="users":
                    manage_account(db,user,int(resource[2]),data,False)
                else:
                    save_project(db,user,data,int(resource[2]))
            return {"ok":True}, 200, None
        if method == "POST" and path in {"/api/users", "/api/projects"}:
            if user["role"] != "manager":
                fail(403, "此操作仅限项目管理人员")
            with transaction(db):
                check_tenant(db, tenant_id)
                if path == "/api/users":
                    new_id = add_user(db, data, "field", tenant_id)
                    db.execute("UPDATE users SET department=? WHERE id=?",
                               (field(data,"department","部门或班组",80,False),new_id))
                    audit_user(db, user, "新增现场人员", field(data,"name","姓名",50))
                else:
                    new_id = save_project(db,user,data)
            return {"id": new_id}, 201, None

        photo_match = re.fullmatch(r"/api/photos/([1-9][0-9]{0,14})", path)
        if method == "GET" and photo_match:
            event = db.execute("SELECT task_id,photo,mime FROM events WHERE id=?", (int(photo_match[1]),)).fetchone()
            if not event or event["photo"] is None:
                fail(404, "找不到照片")
            task_for(db, user, event["task_id"])
            return event["photo"], 200, event["mime"]

        task_match = re.fullmatch(r"/api/tasks/([1-9][0-9]{0,14})", path)
        if task_match:
            task_id = int(task_match[1])
            if method == "POST":
                self.change_task(db, user, task_id, data)
                return {"ok": True}, 200, None
            db.execute("BEGIN")
            with db:
                task = task_for(db, user, task_id)
                history = rows(db.execute("""SELECT e.id,e.action,e.note,e.occurred_at,e.photo IS NOT NULL AS has_photo,
                           e.measurements,u.name,x.payload AS spec_json FROM events e JOIN users u ON u.id=e.user_id
                           LEFT JOIN event_specs x ON x.event_id=e.id WHERE e.task_id=? ORDER BY e.id""",(task_id,)))
                for event in history:
                    event["spec"] = json.loads(event.pop("spec_json") or "{}")
            return {"task":task_output(task),"history":history}, 200, None

        fail(404, "接口不存在")

    def create_task(self, db, user, data):
        project_id = integer(data, "project", "项目")
        kind = field(data,"kind","业务类型",20)
        if user["role"] == "field" and kind not in {"工序验收","工作面移交"}:
            fail(403,"现场账号仅可发起工序报验或工作面移交")
        assignee = user["id"] if user["role"] == "field" else integer(data,"assignee","执行人员")
        if kind not in KINDS:
            fail(400, "业务类型无效")
        title = field(data, "title", "任务名称", 150)
        location = field(data, "location", "检查部位", 150)
        deadline = deadline_for(data)
        note = field(data, "instruction", "检查要求", 2000, False)
        timestamp = now()
        with transaction(db):
            tenant_id = user["tenant_id"]
            check_tenant(db, tenant_id)
            if kind not in modules_for(db, tenant_id):
                fail(403, "该业务模块未获授权")
            project = db.execute("SELECT 1 FROM projects WHERE id=? AND tenant_id=?", (project_id,tenant_id)).fetchone()
            assigned = db.execute("SELECT 1 FROM users WHERE id=? AND tenant_id=? AND role='field' AND enabled=1",
                                  (assignee, tenant_id)).fetchone()
            if not project or not assigned:
                fail(400, "请选择有效的项目和现场人员")
            spec,template_name,checklist,household,receiver = task_spec(db,data,kind,tenant_id,project_id,assignee)
            submitted = user["role"] == "field"
            status = "待验收" if submitted and kind == "工序验收" else "待接收" if submitted else "待检查"
            label = {"工序验收":"提交工序报验","工作面移交":"移交方申请"}[kind] if submitted else "任务派发"
            cursor = db.execute("""INSERT INTO tasks(project_id,kind,title,location,deadline,assignee_id,creator_id,
                                 status,instruction,created_at,changed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                                (project_id,kind,title,location,deadline,assignee,user["id"],status,note,timestamp,timestamp))
            task_id = cursor.lastrowid
            if spec or checklist:
                db.execute("""INSERT INTO task_specs(task_id,payload,template_name,checklist,household_id,receiver_id)
                              VALUES (?,?,?,?,?,?)""",(task_id,as_json(spec),template_name,as_json(checklist),household,receiver))
            append_event(db,task_id,user["id"],label,note,timestamp)
            audit_user(db,user,label,f"#{task_id} {title}")
            return task_id

    def change_task(self, db, user, task_id, data):
        action = field(data, "action", "操作", 20)
        version = integer(data, "version", "任务版本", 0)
        note = field(data, "note", "处理说明", 2000, action not in {"pass","close","measure","handover_receive"})
        photo, mime = picture(data)
        values = None
        evidence = {}
        timestamp = now()
        with transaction(db):
            check_tenant(db, user["tenant_id"])
            task = task_for(db, user, task_id)
            if task["version"] != version:
                fail(409, "任务状态已更新，请重新打开详情")
            if action=="adjust":
                note = adjust_task(db,task,user,data,note)
                special = (task["status"],"调整任务",{})
            else:
                special = workflow_transition(db,task,user,action,data)
            if special:
                status,action_label,evidence = special
            elif action in {"measure","remeasure"}:
                expected = "待检查" if action == "measure" else "待整改"
                if task["kind"] != "实测实量" or task["status"] != expected or user["role"] != "field":
                    fail(403, "当前任务无法提交实测")
                points = data.get("points")
                if not isinstance(points, list) or len(points) != 3 or any(
                    type(value) not in (int, float) or not -10000 <= value <= 10000 or not math.isfinite(value) for value in points
                ):
                    fail(400, "请输入三个有效的毫米偏差值")
                tolerance = data.get("tolerance")
                if action == "remeasure":
                    original = db.execute("""SELECT measurements FROM events WHERE task_id=? AND action='实测登记'
                                           ORDER BY id LIMIT 1""",(task_id,)).fetchone()
                    if not original:
                        fail(409,"缺少原始实测记录")
                    tolerance = json.loads(original["measurements"])["tolerance"]
                if type(tolerance) not in (int, float) or not 0 < tolerance <= 1000:
                    fail(400, "请输入有效的允许偏差")
                hotspots = sum(abs(value) > tolerance for value in points)
                status = "待整改" if hotspots else "待复验" if action == "remeasure" else "已销项"
                values = as_json({"points":points,"hotspots":hotspots,"tolerance":tolerance})
                action_label = "实测复测" if action == "remeasure" else "实测登记"
            else:
                transition = STATES.get(action)
                if not transition:
                    fail(400, "操作无效")
                expected, status, action_label = transition
                role = "manager" if action in {"return", "close"} else "field"
                if user["role"] != role:
                    fail(403, "当前账号无权执行此操作")
                if task["status"] != expected:
                    fail(409, "当前状态无法执行此操作")
                if task["kind"] == "实测实量" and action in {"pass","issue","rectify"}:
                    fail(400,"请通过实测录入提交测点结果")
                if action in {"pass","issue"} and task["checklist_json"]:
                    checks = checklist_results(task,data)
                    if checks and (any(item["result"]=="不合格" for item in checks) != (action=="issue")):
                        fail(400,"逐项检查结果与提交结论不一致")
                    evidence = {"checklist":checks} if checks else {}
                if kind_uses_delivery(task) and action in {"pass","close"}:
                    status = "待交付"
                    if action == "close":
                        action_label = "承接查验复验通过"
            db.execute("UPDATE tasks SET status=?,changed_at=?,version=version+1 WHERE id=?",(status,timestamp,task_id))
            event_id = append_event(db,task_id,user["id"],action_label,note,timestamp,photo,mime,values)
            if evidence:
                db.execute("INSERT INTO event_specs(event_id,payload) VALUES (?,?)",(event_id,as_json(evidence)))
            audit_user(db, user, action_label, f"#{task_id} {task['title']}")


def create_tenant(db, name):
    try:
        tenant_id = db.execute("INSERT INTO tenants(name,created_at) VALUES (?,?)", (name,now())).lastrowid
    except sqlite3.IntegrityError:
        fail(409, "该企业租户已存在")
    db.executemany("INSERT INTO tenant_modules(tenant_id,kind) VALUES (?,?)", ((tenant_id,kind) for kind in KINDS))
    return tenant_id


def migrate(db):
    upgrades = {"users":{"enabled":"INTEGER NOT NULL DEFAULT 1","department":"TEXT NOT NULL DEFAULT ''",
                        "version":"INTEGER NOT NULL DEFAULT 0"},
                "projects":{"owner":"TEXT NOT NULL DEFAULT ''","address":"TEXT NOT NULL DEFAULT ''",
                            "version":"INTEGER NOT NULL DEFAULT 0"}}
    with transaction(db):
        for table, additions in upgrades.items():
            columns = {row["name"] for row in db.execute(f"PRAGMA table_info({table})")}
            for column, definition in additions.items():
                if column not in columns:
                    db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    has_tenants = "tenant_id" in {column["name"] for column in db.execute("PRAGMA table_info(users)")}
    if has_tenants:
        return
    db.execute("PRAGMA foreign_keys=OFF")
    try:
        with transaction(db):
            tenant_id = create_tenant(db, "默认企业")
            db.execute("ALTER TABLE users ADD COLUMN tenant_id INTEGER REFERENCES tenants(id)")
            db.execute("ALTER TABLE users ADD COLUMN platform INTEGER NOT NULL DEFAULT 0")
            db.execute("UPDATE users SET tenant_id=?", (tenant_id,))
            db.execute("UPDATE users SET platform=1 WHERE id=(SELECT MIN(id) FROM users WHERE role='manager')")
            db.execute("""CREATE TABLE projects_new (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
                       tenant_id INTEGER NOT NULL REFERENCES tenants(id), address TEXT NOT NULL DEFAULT '',
                       owner TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 0, UNIQUE(tenant_id,name))""")
            db.execute("INSERT INTO projects_new(id,name,tenant_id) SELECT id,name,? FROM projects", (tenant_id,))
            db.execute("DROP TABLE projects")
            db.execute("ALTER TABLE projects_new RENAME TO projects")
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise sqlite3.IntegrityError("Existing records failed the tenant migration")
            if not db.execute("SELECT 1 FROM users").fetchone():
                db.execute("DELETE FROM tenant_modules WHERE tenant_id=?", (tenant_id,))
                db.execute("DELETE FROM tenants WHERE id=?", (tenant_id,))
    finally:
        db.execute("PRAGMA foreign_keys=ON")


def modules_for(db, tenant_id):
    enabled = {row["kind"] for row in db.execute("SELECT kind FROM tenant_modules WHERE tenant_id=?", (tenant_id,))}
    return [kind for kind in KINDS if kind in enabled]


def check_tenant(db, tenant_id):
    row = db.execute("SELECT active FROM tenants WHERE id=?", (tenant_id,)).fetchone()
    if not row or not row["active"]:
        fail(403, "该企业租户已暂停")


def audit(db, actor, tenant, category, action, detail):
    db.execute("""INSERT INTO audit(actor,tenant,category,action,detail,occurred_at)
                  VALUES (?,?,?,?,?,?)""", (actor,tenant or "平台",category,action,detail,now()))


def audit_user(db, user, action, detail):
    audit(db, user["account"], user["tenant"], "操作", action, detail)


def import_employees(db, user, data):
    if user["role"] != "manager" or not user["active"]:
        fail(403, "仅企业项目管理员可导入员工")
    tenant = user["tenant_id"]
    project = attendance.identifier(data.get("project"))
    rows = employee_import.parse(data)
    preview = employee_import.plan(db, tenant, project, rows)
    if "revision" not in data:
        return preview
    if data["revision"] != preview["revision"]:
        fail(409, "员工信息已变化，请重新预览")
    if any(item["status"] == "error" for item in preview["rows"]):
        fail(400, "表格中有错误，请修正后重新上传")

    # Hash before taking the SQLite write lock so gate events can still arrive.
    credentials = []
    hashes = {}
    for item in preview["rows"]:
        if item["status"] == "create":
            password = "Yg" + secrets.token_urlsafe(14)
            credentials.append({**item, "password": password})
            hashes[item["account"]] = password_hash(password)
    with transaction(db):
        check_tenant(db, tenant)
        if employee_import.plan(db, tenant, project, rows) != preview:
            fail(409, "员工信息已变化，请重新预览")
        linked = 0
        for item in preview["rows"]:
            if item["status"] == "skip":
                continue
            account = item["account"]
            if item["status"] == "create":
                uid = insert_user(db, account, item["name"], "field", hashes[account], tenant)
            else:
                uid = db.execute("SELECT id FROM users WHERE account=? AND tenant_id=?",
                                 (account, tenant)).fetchone()["id"]
                linked += 1
            db.execute("INSERT INTO attendance_bindings(project_id,employee_code,user_id) VALUES (?,?,?)",
                       (project, item["employee_code"], uid))
        audit_user(db, user, "批量导入考勤员工", f"项目 #{project} · 新增 {len(credentials)} 人 · 关联已有员工 {linked} 人")
    return {"credentials": credentials, "linked": linked, "skipped": len(rows) - linked - len(credentials)}


def platform_settings(db):
    settings = {"mobile_version":"1.0.0", "mobile_notes":"", "mobile_modules":list(KINDS),
                "inbox_enabled":True, "inbox_title":"待办与预警提醒"}
    for row in db.execute("SELECT key,value FROM platform_settings"):
        settings[row["key"]] = json.loads(row["value"])
    return settings


def save_settings(db, changes):
    db.executemany("""INSERT INTO platform_settings(key,value) VALUES (?,?)
                      ON CONFLICT(key) DO UPDATE SET value=excluded.value""",
                   ((key,json.dumps(value,ensure_ascii=False)) for key,value in changes.items()))


def validate_kinds(value):
    if not isinstance(value,list) or len(value)>len(KINDS) or any(kind not in KINDS for kind in value):
        fail(400, "业务模块列表无效")
    if len(set(value)) != len(value):
        fail(400, "业务模块不能重复")
    return value


def tenant_request(db, data, status_only):
    if status_only:
        ticket = field(data,"ticket","申请查询码",64)
        row = db.execute("SELECT status,reply,reviewed_at FROM tenant_requests WHERE ticket_hash=?",
                         (hashlib.sha256(ticket.encode()).hexdigest(),)).fetchone()
        if not row:
            fail(404,"查询码无效，请核对申请回执")
        return dict(row)
    tenant = field(data,"tenant","企业名称",100)
    project = field(data,"project","首个项目名称",100)
    name = field(data,"name","联系人",50)
    contact = field(data,"contact","联系方式",100)
    if not re.fullmatch(r"[+0-9 ()-]{7,30}|[^\s@]+@[^\s@]+\.[^\s@]+", contact):
        fail(400, "请填写有效的电话或电子邮箱")
    ticket = secrets.token_urlsafe(18)
    with transaction(db):
        if not db.execute("SELECT 1 FROM users WHERE platform=1").fetchone():
            fail(409,"请先在服务电脑初始化平台")
        if db.execute("SELECT 1 FROM tenants WHERE name=?", (tenant,)).fetchone():
            fail(409,"企业已开通，请联系企业管理员分配账号")
        if db.execute("SELECT 1 FROM tenant_requests WHERE tenant=? AND status='待审核'",(tenant,)).fetchone():
            fail(409,"已有申请待审核，请使用申请查询码查看进度")
        db.execute("""INSERT INTO tenant_requests(ticket_hash,tenant,project,name,contact,created_at)
                   VALUES(?,?,?,?,?,?)""",(hashlib.sha256(ticket.encode()).hexdigest(),tenant,project,name,contact,now()))
    return {"ticket":ticket}


def review_request(db, user, request_id, data):
    request = db.execute("SELECT * FROM tenant_requests WHERE id=?",(request_id,)).fetchone()
    if not request or request["status"] != "待审核":
        fail(409,"申请已处理或不存在，请刷新")
    decision = data.get("decision")
    tenant_id = None
    if decision == "approve":
        tenant_id = create_tenant(db,request["tenant"])
        add_user(db, data, "manager", tenant_id)
        db.execute("INSERT INTO projects(name,tenant_id) VALUES (?,?)",(request["project"],tenant_id))
        status, reply = "已开通", "请联系平台管理员领取账号和初始密码"
    elif decision == "reject":
        status, reply = "已退回", field(data,"reply","退回原因",500)
    else:
        fail(400,"请选择开通或退回")
    db.execute("""UPDATE tenant_requests SET status=?,reply=?,reviewed_at=?,reviewed_by=?,tenant_id=? WHERE id=?""",
               (status,reply,now(),user["id"],tenant_id,request_id))
    audit_user(db,user,"企业申请" + status,request["tenant"])
    return {"id":tenant_id}


def save_project(db,user,data,project_id=None):
    name = field(data,"name","项目名称",100)
    values = (name,field(data,"owner","负责人",50,False),field(data,"address","项目地址",200,False),user["tenant_id"])
    try:
        if project_id:
            updated = db.execute("""UPDATE projects SET name=?,owner=?,address=?,version=version+1
                                 WHERE tenant_id=? AND id=? AND version=?""",
                                 values+(project_id,integer(data,"version","版本",0)))
            if not updated.rowcount:
                fail(409,"项目已变更或不可用，请刷新")
            audit_user(db,user,"更新项目档案",f"#{project_id} {name}")
        else:
            project_id = db.execute("INSERT INTO projects(name,owner,address,tenant_id) VALUES (?,?,?,?)",values).lastrowid
            audit_user(db,user,"新增项目",name)
    except sqlite3.IntegrityError:
        fail(409,"项目名称已存在")
    return project_id


def members(db,tenant_id):
    return rows(db.execute("""WITH pending AS (
                 SELECT t.assignee_id AS id FROM tasks t WHERE t.status<>'已销项'
                 UNION ALL SELECT s.receiver_id FROM tasks t JOIN task_specs s ON s.task_id=t.id
                 WHERE s.receiver_id IS NOT NULL AND t.status<>'已销项')
               SELECT u.id,u.name,u.account,u.enabled,u.role,u.department,u.version,COUNT(p.id) AS pending
               FROM users u LEFT JOIN pending p ON p.id=u.id WHERE u.tenant_id=?
               GROUP BY u.id ORDER BY u.enabled DESC,u.role DESC,u.id DESC""",(tenant_id,)))


def transfer_pending(db, actor, person, data):
    uid, tenant = person["id"], person["tenant_id"]
    pending = db.execute("""SELECT t.id,t.assignee_id,s.receiver_id FROM tasks t
                          JOIN projects p ON t.project_id=p.id LEFT JOIN task_specs s ON s.task_id=t.id
                          WHERE p.tenant_id=? AND t.status<>'已销项' AND (t.assignee_id=? OR s.receiver_id=?)""",
                         (tenant,uid,uid)).fetchall()
    if not pending:
        return
    replacement = integer(data,"replacement","接手人")
    target = db.execute("""SELECT name,account FROM users WHERE id=? AND tenant_id=?
                        AND enabled=1 AND role='field'""",(replacement,tenant)).fetchone()
    if not target or replacement == uid:
        fail(400,"请选择本企业另一位在用的现场人员")
    for task in pending:
        if replacement in (task["assignee_id"],task["receiver_id"]):
            fail(409,f"接手人已参与移交任务 #{task['id']}，请改选其他人员")
    timestamp = now()
    note = f"{person['name']}（{person['account']}）交接给 {target['name']}（{target['account']}）"
    for task in pending:
        if task["receiver_id"] == uid:
            db.execute("UPDATE task_specs SET receiver_id=? WHERE task_id=?", (replacement,task["id"]))
        assignee = replacement if task["assignee_id"] == uid else task["assignee_id"]
        db.execute("UPDATE tasks SET assignee_id=?,changed_at=?,version=version+1 WHERE id=?",
                   (assignee,timestamp,task["id"]))
        append_event(db,task["id"],actor["id"],"人员交接",note,timestamp)
    audit_user(db,actor,"交接未完成任务",note + f" · {len(pending)} 项")


def manage_account(db, actor, uid, data, platform):
    person = db.execute("SELECT * FROM users WHERE id=?",(uid,)).fetchone()
    if not person or (platform and person["role"]!="manager") or (not platform and
            (person["tenant_id"]!=actor["tenant_id"] or person["role"]!="field")):
        fail(404,"找不到可管理的账号")
    if person["version"]!=integer(data,"version","账号版本",0):
        fail(409,"账号已变更，请刷新后再操作")
    action = data.get("action")
    if action=="edit":
        label = "更新人员档案"
        db.execute("UPDATE users SET name=?,department=? WHERE id=?",
                   (field(data,"name","姓名",50), field(data,"department","部门或班组",80,False), uid))
    elif action in ("disable","enable","reset"):
        if uid==actor["id"] or (person["platform"] and person["tenant_id"] is not None):
            fail(403,"不能停用或代改本人及初始化平台账号，请使用个人修改密码")
        if action=="reset":
            label = "重置密码"
            db.execute("UPDATE users SET password=? WHERE id=?",(new_password(data),uid))
        else:
            enabled = action=="enable"
            label = "启用账号" if enabled else "停用账号"
            if not enabled:
                if person["role"]=="field":
                    transfer_pending(db,actor,person,data)
                elif person["tenant_id"] and not db.execute("""SELECT 1 FROM users WHERE tenant_id=?
                        AND role='manager' AND enabled=1 AND id<>?""",(person["tenant_id"],uid)).fetchone():
                    fail(409,"请先为该企业新增或启用另一位管理员")
                for rule in db.execute("SELECT kind,recipients FROM alert_rules WHERE tenant_id=?",
                                       (person["tenant_id"],)).fetchall():
                    recipients = json.loads(rule["recipients"])
                    if uid in recipients:
                        recipients.remove(uid)
                        db.execute("UPDATE alert_rules SET recipients=? WHERE tenant_id=? AND kind=?",
                                   (as_json(recipients),person["tenant_id"],rule["kind"]))
            db.execute("UPDATE users SET enabled=? WHERE id=?",(int(enabled),uid))
        db.execute("DELETE FROM sessions WHERE user_id=?",(uid,))
    else:
        fail(400,"账号操作无效")
    db.execute("UPDATE users SET version=version+1 WHERE id=?",(uid,))
    audit_user(db,actor,label,person["account"])


def audit_search(db,query):
    params = parse_qs(query)
    category = params.get("category",["操作"])[0]
    term = params.get("term",[""])[0].strip()
    if category not in ("操作","登录") or len(term)>100:
        fail(400,"请选择日志类型并输入不超过 100 字的关键词")
    sql = """SELECT * FROM audit WHERE category=?
             AND instr(lower(actor||' '||tenant||' '||action||' '||detail), lower(?))>0"""
    values = [category,term]
    for key,op in (("start",">="),("end","<=")):
        if key in params:
            value = params[key][0]
            try:
                datetime.strptime(value,"%Y-%m-%d")
            except ValueError:
                fail(400,"日期格式无效")
            sql += f" AND date(occurred_at,'+8 hours'){op}?"
            values.append(value)
    items = rows(db.execute(sql+" ORDER BY id DESC LIMIT 501",values))
    return {"items":items[:500],"more":len(items)>500}


def platform_api(db, user, method, path, data):
    if method == "GET" and path == "overview":
        db.execute("BEGIN")
        with db:
            tenants = rows(db.execute("""SELECT t.*,
                       (SELECT COUNT(*) FROM projects p WHERE p.tenant_id=t.id) AS projects,
                       (SELECT COUNT(*) FROM users u WHERE u.tenant_id=t.id) AS users
                       FROM tenants t ORDER BY t.id"""))
            for tenant in tenants:
                tenant["modules"] = modules_for(db, tenant["id"])
                tenant["protected"] = bool(db.execute(
                    "SELECT 1 FROM users WHERE tenant_id=? AND platform=1", (tenant["id"],)).fetchone())
            managers = rows(db.execute("""SELECT id,account,name,department,version,tenant_id,enabled,platform
                                        FROM users WHERE role='manager' ORDER BY id"""))
            admins = [admin for admin in managers if admin["platform"]]
            for tenant in tenants:
                tenant["managers"] = [admin for admin in managers if admin["tenant_id"]==tenant["id"]]
            applications = rows(db.execute("""SELECT id,tenant,project,name,contact,created_at,status,reply,reviewed_at
                                            FROM tenant_requests ORDER BY status='待审核' DESC,id DESC"""))
            logs = rows(db.execute("SELECT * FROM audit ORDER BY id DESC LIMIT 500"))
            feedback = rows(db.execute("""SELECT f.id,f.message,f.reply,f.created_at,f.replied_at,u.name,t.name AS tenant
                           FROM feedback f JOIN users u ON u.id=f.user_id
                           JOIN tenants t ON t.id=u.tenant_id ORDER BY f.id DESC"""))
            settings = platform_settings(db)
        return {"tenants":tenants,"admins":admins,"feedback":feedback,"settings":settings,"logs":logs,
                "applications":applications,"kinds":KINDS}

    if method != "POST":
        fail(404, "平台页面不存在")
    with transaction(db):
        operation = re.fullmatch(r"(applications|accounts|managers)/([1-9][0-9]{0,14})",path)
        if operation:
            target = int(operation[2])
            if operation[1]=="applications":
                return review_request(db,user,target,data)
            if operation[1]=="accounts":
                manage_account(db,user,target,data,True)
                return {"ok":True}
            check_tenant(db,target)
            manager = add_user(db,data,"manager",target)
            audit_user(db,user,"新增企业管理员",f"企业 #{target} · "+data["account"])
            return {"id":manager}
        if path == "tenants":
            name = field(data, "tenant", "企业名称", 100)
            if db.execute("SELECT 1 FROM tenant_requests WHERE tenant=? AND status='待审核'",(name,)).fetchone():
                fail(409,"该企业已有申请，请前往企业申请审核")
            project = field(data, "project", "项目名称", 100)
            tenant_id = create_tenant(db, name)
            add_user(db, data, "manager", tenant_id)
            db.execute("INSERT INTO projects(name,tenant_id) VALUES (?,?)", (project,tenant_id))
            audit_user(db, user, "创建企业租户", name)
            return {"id":tenant_id}

        match = re.fullmatch(r"tenants/([1-9][0-9]{0,14})", path)
        if match:
            tenant_id = int(match[1])
            tenant = db.execute("SELECT * FROM tenants WHERE id=?", (tenant_id,)).fetchone()
            if not tenant:
                fail(404, "找不到企业租户")
            if tenant["version"] != integer(data,"version","租户配置版本",0):
                fail(409, "租户已被更新，请刷新")
            active = data.get("active")
            if type(active) is not bool:
                fail(400, "租户状态无效")
            if not active and db.execute("SELECT 1 FROM users WHERE tenant_id=? AND platform=1",(tenant_id,)).fetchone():
                fail(409, "平台初始化租户不能暂停")
            enabled = validate_kinds(data.get("modules"))
            db.execute("UPDATE tenants SET active=?,version=version+1 WHERE id=?", (int(active),tenant_id))
            if not active:
                db.execute("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE tenant_id=?)",(tenant_id,))
            db.execute("DELETE FROM tenant_modules WHERE tenant_id=?", (tenant_id,))
            db.executemany("INSERT INTO tenant_modules(tenant_id,kind) VALUES (?,?)", ((tenant_id,kind) for kind in enabled))
            audit_user(db,user,"更新租户配置",tenant["name"]+" · "+("启用" if active else "暂停"))
            return {"ok":True}

        if path == "admins":
            admin_id = add_user(db,data,"manager",None,platform=True)
            audit_user(db,user,"创建平台管理员",field(data,"name","姓名",50))
            return {"id":admin_id}

        if path == "mobile":
            changes = {"mobile_modules":validate_kinds(data.get("modules"))}
            if "version" in data:
                version = field(data,"version","版本号",25)
                if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?",version):
                    fail(400,"请输入有效的版本号，例如 1.2.0")
                changes.update(mobile_version=version,mobile_notes=field(data,"notes","版本说明",2000,False))
            save_settings(db,changes)
            audit_user(db,user,"更新现场端配置",changes.get("mobile_version","菜单"))
            return {"ok":True}

        if path == "channels":
            enabled = data.get("enabled")
            if type(enabled) is not bool:
                fail(400,"消息通道状态无效")
            save_settings(db,{"inbox_enabled":enabled,"inbox_title":field(data,"title","提醒标题",60)})
            audit_user(db,user,"更新站内消息通道","启用" if enabled else "暂停")
            return {"ok":True}

        match = re.fullmatch(r"feedback/([1-9][0-9]{0,14})",path)
        if match:
            reply = field(data,"reply","回复内容",2000)
            cursor = db.execute("UPDATE feedback SET reply=?,replied_at=? WHERE id=? AND reply IS NULL",(reply,now(),int(match[1])))
            if cursor.rowcount != 1:
                fail(409,"该反馈不存在或已回复")
            audit_user(db,user,"回复用户反馈",f"#{match[1]}")
            return {"ok":True}

    fail(404,"平台操作不存在")


def as_json(value):
    return json.dumps(value, ensure_ascii=False)


def enable_workface_upgrade(db):
    key = "workface_schema"
    with transaction(db):
        if db.execute("SELECT 1 FROM platform_settings WHERE key=?", (key,)).fetchone():
            return
        seeds = db.execute("""SELECT tenant_id FROM tenant_modules WHERE kind<>?
                             GROUP BY tenant_id HAVING COUNT(*)=?""", ("工作面移交",len(KINDS)-1))
        db.executemany("INSERT OR IGNORE INTO tenant_modules(tenant_id,kind) VALUES (?,?)",
                       ((row["tenant_id"],"工作面移交") for row in seeds.fetchall()))
        settings = platform_settings(db)
        if settings["mobile_modules"] == [kind for kind in KINDS if kind != "工作面移交"]:
            save_settings(db,{"mobile_modules":list(KINDS)})
        save_settings(db,{key:True})


def task_output(row):
    result = dict(row)
    result["spec"] = json.loads(result.pop("spec_json") or "{}")
    result["checklist"] = json.loads(result.pop("checklist_json") or "[]")
    return result


def templates_for(db, tenant_id):
    items = rows(db.execute("""SELECT id,kind,name,items,active,version FROM check_templates
                              WHERE tenant_id=? ORDER BY kind,id DESC""",(tenant_id,)))
    for template in items:
        template["items"] = json.loads(template["items"])
    return items


def alert_rules_for(db, tenant_id):
    existing = {}
    for row in db.execute("SELECT kind,enabled,lead_hours,late_hours,recipients FROM alert_rules WHERE tenant_id=?",(tenant_id,)):
        rule = dict(row)
        rule["recipients"] = json.loads(rule["recipients"])
        existing[rule["kind"]] = rule
    return [existing.get(kind,{"kind":kind,"enabled":1,"lead_hours":24,"late_hours":0,"recipients":[]})
            for kind in modules_for(db,tenant_id)]


def alerts_for(db, user, tasks, settings):
    if not settings["inbox_enabled"]:
        return []
    rules = {rule["kind"]:rule for rule in alert_rules_for(db,user["tenant_id"])}
    alerts = []
    current = datetime.now(timezone.utc)
    for task in tasks:
        rule = rules.get(task["kind"])
        if task["status"] == "已销项" or not rule or not rule["enabled"]:
            continue
        if rule["recipients"] and user["id"] not in rule["recipients"]:
            continue
        deadline = datetime.fromisoformat(task["deadline"])
        if current >= deadline + timedelta(hours=rule["late_hours"]):
            level = "逾期预警"
        elif deadline >= current >= deadline - timedelta(hours=rule["lead_hours"]):
            level = "即将到期"
        else:
            continue
        alerts.append({"task_id":task["id"],"kind":task["kind"],"title":task["title"],
                       "deadline":task["deadline"],"location":task["location"],"level":level})
    return sorted(alerts,key=lambda row:row["deadline"])


def configure_workflow(db,user,path,data):
    tenant_id = user["tenant_id"]
    with transaction(db):
        check_tenant(db,tenant_id)
        kind = field(data,"kind","业务类型",20)
        if kind not in modules_for(db,tenant_id):
            fail(403,"该业务模块未获授权")
        if path == "/api/alert-rules":
            enabled = data.get("enabled")
            if type(enabled) is not bool:
                fail(400,"启用状态无效")
            lead = integer(data,"lead_hours","提前预警小时数",0)
            late = integer(data,"late_hours","逾期预警小时数",0)
            if lead > 720 or late > 720:
                fail(400,"预警时间范围为 0–720 小时")
            recipients = data.get("recipients")
            if not isinstance(recipients,list) or len(recipients)>500 or any(type(id_) is not int or not 0<id_<2**53 for id_ in recipients):
                fail(400,"预警接收人无效")
            valid = {row["id"] for row in db.execute("SELECT id FROM users WHERE tenant_id=? AND enabled=1",(tenant_id,))}
            if not set(recipients).issubset(valid):
                fail(400,"预警接收人须为当前企业的启用账号")
            db.execute("""INSERT INTO alert_rules(tenant_id,kind,enabled,lead_hours,late_hours,recipients)
                          VALUES (?,?,?,?,?,?) ON CONFLICT(tenant_id,kind) DO UPDATE SET
                          enabled=excluded.enabled,lead_hours=excluded.lead_hours,late_hours=excluded.late_hours,recipients=excluded.recipients""",
                       (tenant_id,kind,int(enabled),lead,late,as_json(sorted(set(recipients)))))
            audit_user(db,user,"保存预警规则",kind)
            return {"ok":True}

        name = field(data,"name","模板名称",100)
        items = data.get("items")
        if not isinstance(items,list) or not 1<=len(items)<=30 or any(
            not isinstance(item,str) or not item.strip() or len(item.strip())>150 for item in items
        ):
            fail(400,"模板须包含 1–30 条检查项，每条最多 150 字")
        items = [item.strip() for item in items]
        if len(set(items)) != len(items):
            fail(400,"检查项不可重复")
        active = data.get("active",True)
        if type(active) is not bool:
            fail(400,"模板状态无效")
        try:
            if path == "/api/templates":
                row_id = db.execute("""INSERT INTO check_templates(tenant_id,kind,name,items,active)
                                       VALUES (?,?,?,?,?)""",(tenant_id,kind,name,as_json(items),int(active))).lastrowid
            else:
                match = re.fullmatch(r"/api/templates/([1-9][0-9]{0,14})",path)
                if not match:
                    fail(404,"模板不存在")
                row_id = int(match[1])
                version = integer(data,"version","模板版本",0)
                changed = db.execute("""UPDATE check_templates SET kind=?,name=?,items=?,active=?,version=version+1
                                        WHERE id=? AND tenant_id=? AND version=?""",
                                     (kind,name,as_json(items),int(active),row_id,tenant_id,version)).rowcount
                if not changed:
                    fail(409,"模板已更新或不属于当前企业，请刷新")
        except sqlite3.IntegrityError:
            fail(409,"此模块中已有同名模板")
        audit_user(db,user,"保存检查模板",name)
        return {"id":row_id}


def task_spec(db,data,kind,tenant_id,project_id,assignee):
    values = data.get("details",{})
    if not isinstance(values,dict):
        fail(400,"任务档案格式无效")
    spec = {}
    household = receiver = None
    if kind == "工序验收":
        spec = {"process":field(values,"process","工序名称",100),"stage":field(values,"stage","施工段",100)}
    elif kind == "材料验收":
        spec = {key:field(values,key,label,100) for key,label in (
            ("material","材料名称"),("batch","进场批次"),("specification","规格型号"),
            ("supplier","供应商"),("quantity","进场数量及单位")
        )}
    elif kind == "分户查验":
        spec = {key:field(values,key,label,80,key!="layout") for key,label in (
            ("building","楼栋"),("unit","单元"),("room","房号"),("layout","户型")
        )}
        db.execute("""INSERT INTO households(project_id,building,unit,room,layout) VALUES (?,?,?,?,?)
                      ON CONFLICT(project_id,building,unit,room) DO NOTHING""",
                   (project_id,spec["building"],spec["unit"],spec["room"],spec["layout"]))
        archive = db.execute("""SELECT id,layout FROM households WHERE project_id=? AND building=? AND unit=? AND room=?""",
                             (project_id,spec["building"],spec["unit"],spec["room"])).fetchone()
        household = archive["id"]
        if spec["layout"] and not archive["layout"]:
            db.execute("UPDATE households SET layout=? WHERE id=?",(spec["layout"],household))
        elif archive["layout"]:
            spec["layout"] = archive["layout"]
    elif kind == "承接查验":
        round_number = integer(values, "acceptance_round", "查验轮次")
        spec = {"acceptance_scope": field(values, "acceptance_scope", "查验范围", 150),
                "acceptance_round": round_number, "delivery_to": field(values, "delivery_to", "接收单位", 100)}
    elif kind == "工作面移交":
        receiver = integer(values,"receiver","接收人")
        if receiver == assignee or not db.execute("""SELECT 1 FROM users WHERE id=? AND tenant_id=?
                                                  AND role='field' AND enabled=1""",(receiver,tenant_id)).fetchone():
            fail(400,"请选择当前企业另一位现场人员作为接收人")
        spec = {"completed":field(values,"completed","完成情况",1000),
                "punch_list":field(values,"punch_list","遗留问题清单",1500),
                "handoff_scope":field(values,"handoff_scope","移交范围",150)}

    template_name = ""
    checks = []
    if data.get("template"):
        template_id = integer(data,"template","检查模板")
        template = db.execute("""SELECT name,items FROM check_templates WHERE id=? AND tenant_id=? AND kind=? AND active=1""",
                              (template_id,tenant_id,kind)).fetchone()
        if not template:
            fail(400,"请选择当前业务的有效模板")
        template_name,checks = template["name"],json.loads(template["items"])
        if data.get("template_version") is not None:
            current = db.execute("SELECT version FROM check_templates WHERE id=?",(template_id,)).fetchone()["version"]
            if current != integer(data,"template_version","模板版本",0):
                fail(409,"检查模板已调整，请重新选择")
    elif kind == "分户查验":
        template_name = "分户基础查验"
        checks = ["墙地顶面外观","门窗与开启","给排水与防渗漏","电气点位与使用"]
    elif kind == "承接查验":
        template_name = "承接基础查验"
        checks = ["现场完工情况","设施设备运行情况","资料与物品清单"]
    return spec,template_name,checks,household,receiver


def checklist_results(task,data):
    items = json.loads(task["checklist_json"] or "[]")
    if not items:
        return []
    results = data.get("checks")
    if not isinstance(results,list) or len(results)!=len(items) or any(result not in ("合格","不合格") for result in results):
        fail(400,"请逐项填写检查结论")
    return [{"item":item,"result":result} for item,result in zip(items,results)]


def kind_uses_delivery(task):
    # Earlier tasks have no receiving organization. Keep their original closure workflow.
    return task["kind"] == "承接查验" and bool(json.loads(task["spec_json"] or "{}").get("delivery_to"))


def acceptance_evidence(task, data, rejected):
    if rejected and not data.get("checks"):
        return {}
    checks = checklist_results(task, data)
    if checks and any(item["result"] == "不合格" for item in checks) != rejected:
        fail(400, "检查结论与验收操作不一致，请核对逐项结论")
    return {"checklist": checks} if checks else {}


def workflow_transition(db,task,user,action,data):
    kind,status = task["kind"],task["status"]
    if kind == "承接查验" and action in {"transfer_issue", "deliver", "delivery_return"}:
        if user["role"] != "manager":
            fail(403, "仅项目管理人员可移交问题或登记交付")
        if action == "transfer_issue" and status == "待整改":
            assignee = integer(data, "assignee", "整改责任人")
            target = db.execute("""SELECT id,name FROM users WHERE id=? AND tenant_id=?
                                 AND enabled=1 AND role='field'""", (assignee, user["tenant_id"])).fetchone()
            if not target or assignee == task["assignee_id"]:
                fail(400, "请选择当前企业另一位启用的现场人员")
            db.execute("UPDATE tasks SET assignee_id=? WHERE id=?", (assignee,task["id"]))
            return "待整改", "遗留问题移交", {"previous": task["assignee"], "assigned": target["name"],
                                            "previous_id": task["assignee_id"], "assigned_id": assignee}
        if status == "待交付" and kind_uses_delivery(task):
            if action == "delivery_return":
                return "待整改", "交付退回", {}
            if action == "deliver":
                return "已销项", "交付确认", {"delivery_to": json.loads(task["spec_json"])["delivery_to"]}
        fail(409, "当前状态无法移交问题或登记交付")
    if kind == "工作面移交":
        if action == "handover_submit" and user["id"] == task["assignee_id"] and status in {"待检查","待整改"}:
            return "待接收","移交方申请" if status == "待检查" else "整改后重新提交移交",{}
        if action in {"handover_receive","handover_return"} and user["id"] == task["receiver_id"] and status=="待接收":
            rejected = action == "handover_return"
            evidence = acceptance_evidence(task, data, rejected)
            return ("待整改","接收方退回",evidence) if rejected else ("已销项","接收方确认",evidence)
        fail(403,"该状态仅允许对应的移交方或接收方操作")

    if kind == "工序验收" and task["spec_json"]:
        if action == "process_submit" and user["id"] == task["assignee_id"] and status in {"待检查","待整改"}:
            return "待验收","提交工序报验",{}
        if action in {"process_sign","process_return"} and user["role"] == "manager" and status=="待验收":
            rejected = action == "process_return"
            evidence = acceptance_evidence(task, data, rejected)
            return ("待整改","工序验收退回",evidence) if rejected else ("已销项","工序验收签署通过",evidence)
        fail(403,"该状态仅允许报验人或验收管理人员操作")

    if action == "material_withdraw":
        if kind!="材料验收" or user["role"]!="manager" or status not in {"待整改","待复验"}:
            fail(403,"仅管理人员可登记待整改或待复验材料退场")
        quantity=field(data,"withdraw_quantity","退场数量及单位",100)
        withdrawn_at=field(data,"withdraw_date","退场日期",10)
        try:
            day = datetime.strptime(withdrawn_at,"%Y-%m-%d").date()
            if day.isoformat()!=withdrawn_at:
                raise ValueError()
        except ValueError:
            fail(400,"退场日期无效")
        return "已销项","不合格材料退场",{"quantity":quantity,"date":withdrawn_at}
    return None


def household_archives(db,tenant_id,tasks):
    by_household = {}
    for task in tasks:
        if task["household_id"]:
            by_household.setdefault(task["household_id"],[]).append(task)
    archives = []
    for house in db.execute("""SELECT h.*,p.name AS project FROM households h JOIN projects p ON p.id=h.project_id
                               WHERE p.tenant_id=? ORDER BY h.building,h.unit,h.room""",(tenant_id,)):
        records = by_household.get(house["id"])
        if not records:
            continue
        archives.append({**dict(house),"task_ids":[task["id"] for task in records],
                         "open":sum(task["status"]!="已销项" for task in records)})
    return archives


def main():
    parser = argparse.ArgumentParser(description="智慧营建本地工作站")
    parser.add_argument("--host", default="127.0.0.1", choices=["127.0.0.1", "0.0.0.0"])
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--open", action="store_true", help="启动后打开工作台")
    parser.add_argument("--public-origin", help="HTTPS 反向代理对外的完整来源，例如 https://site.example.com")
    parser.add_argument("--database", type=Path, default=ROOT / "data" / "construction.sqlite3")
    args = parser.parse_args()
    if args.public_origin and not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?",args.public_origin):
        parser.error("--public-origin 请使用 HTTPS 域名和可选端口，不含路径")
    os.umask(0o077)
    args.database = args.database.resolve()
    args.database.parent.mkdir(parents=True, exist_ok=True)
    if args.database.exists() and args.database.stat().st_size:
        with closing(connect(args.database)) as current:
            columns = {c["name"] for c in current.execute("PRAGMA table_info(users)")}
            if columns and "enabled" not in columns:
                print("升级前备份已校验", backup(args.database,"升级前"), file=sys.stderr)
    with closing(connect(args.database)) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)
        migrate(db)
        enable_workface_upgrade(db)
        db.executescript(attendance.SCHEMA)
    with ThreadingHTTPServer((args.host, args.port), Request) as server:
        server.database = args.database
        server.public_origin = args.public_origin
        address = args.public_origin or f"http://127.0.0.1:{server.server_port}"
        print(f"智慧营建已启动 {address}", flush=True)
        if args.open:
            import webbrowser
            from threading import Thread
            Thread(target=webbrowser.open,args=(address+"/",),daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
