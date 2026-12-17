"""Read the first worksheet or CSV and prepare a side-effect-free attendance roster."""
import base64
import binascii
import csv
import hashlib
import io
import json
import re
import zipfile
import zlib
from collections import Counter
from xml.etree import ElementTree as ET

from attendance import AttendanceError

MAX_FILE = 2 * 1024 * 1024
MAX_ROWS = 200
ACCOUNT = re.compile(r"[a-zA-Z0-9_.@-]{3,64}")
HEADERS = {"姓名": "name", "员工姓名": "name", "闸机员工编号": "employee_code",
           "员工编号": "employee_code", "工号": "employee_code", "登录账号（选填）": "account",
           "登录账号": "account", "系统账号": "account", "账号": "account"}


def xml_part(book, path):
    part = book.getinfo(path)
    if part.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) or part.file_size > MAX_FILE:
        raise AttendanceError(400, "工作簿过于复杂，请将员工数据复制到空白模板")
    with book.open(part) as stream:
        xml = stream.read(MAX_FILE + 1).decode("utf-8-sig")
    if "<!" in xml or "\x00" in xml:
        raise ValueError
    return ET.fromstring(xml)


def cell_text(node):
    if node is None:
        raise ValueError
    return "".join(t.text or "" for t in node.findall("{*}t") + node.findall("{*}r/{*}t"))


def xlsx_rows(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as book:
        if len(book.infolist()) > 256:
            raise ValueError
        sheet = xml_part(book, "xl/workbook.xml").find("{*}sheets/{*}sheet")
        if sheet is None:
            raise ValueError
        ref = next(key for key in sheet.attrib if key.endswith("}id"))
        links = xml_part(book, "xl/_rels/workbook.xml.rels")
        target = next(link.attrib["Target"] for link in links if link.get("Id") == sheet.get(ref))
        path = target.lstrip("/") if target.startswith("/") else "xl/" + target
        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            shared = [cell_text(item) for item in xml_part(book, "xl/sharedStrings.xml").findall("{*}si")]
        sheet = xml_part(book, path)
        for index, row in enumerate(sheet.findall("{*}sheetData/{*}row"), 1):
            number = int(row.get("r", index))
            fields = {}
            for cell in row.findall("{*}c"):
                kind = cell.get("t", "n")
                value = cell.findtext("{*}v", "")
                if cell.find("{*}f") is not None:
                    raise AttendanceError(400, f"第 {number} 行含公式，请粘贴为纯文本后上传")
                if kind == "inlineStr":
                    value = cell_text(cell.find("{*}is"))
                elif kind == "s" and value:
                    if not value.isdigit():
                        raise ValueError
                    value = shared[int(value)]
                elif value and kind != "str":
                    if kind != "n" or not re.fullmatch(r"\d{1,15}(?:\.0+)?", value):
                        raise AttendanceError(400, f"第 {number} 行包含无效值或长数字，请改用文本格式")
                    value = value.split(".")[0]
                if len(value) > 512:
                    raise AttendanceError(400, f"第 {number} 行内容过长，请检查姓名、编号和账号")
                if value.strip():
                    column = re.fullmatch(r"([A-Z]{1,3})\d+", cell.attrib["r"])
                    if not column or column[1] in fields or len(fields) >= 32:
                        raise ValueError
                    fields[column[1]] = value.strip()
            yield number, fields


def csv_rows(raw):
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("gb18030")
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    for row in reader:
        yield reader.line_num, {i: value.strip() for i, value in enumerate(row) if value.strip()}


def parse(data):
    if data.get("format") not in ("csv", "xlsx") or not isinstance(data.get("file"), str):
        raise AttendanceError(400, "请上传 .xlsx 或 .csv 文件")
    try:
        raw = base64.b64decode(data["file"], validate=True)
        if not 0 < len(raw) <= MAX_FILE:
            raise AttendanceError(400, "请上传非空且不超过 2 MB 的文件")
        entries = xlsx_rows(raw) if data["format"] == "xlsx" else csv_rows(raw)
        columns = None
        template = False
        rows = []
        for number, fields in entries:
            if not fields:
                continue
            if not columns:
                if number <= 2 and list(fields.values()) == ["工地考勤员工导入"]:
                    template = True
                if template and number < 7 and not set(fields.values()).intersection(HEADERS):
                    continue
                columns = {key: HEADERS.get(label) for key, label in fields.items()}
                labels = set(columns.values())
                if not {"name", "employee_code"} <= labels or None in labels or len(labels) != len(columns):
                    raise AttendanceError(400, "请按模板填写表头，仅支持姓名、闸机员工编号和登录账号，列名不能重复")
                continue
            if fields.keys() - columns.keys():
                raise AttendanceError(400, f"第 {number} 行有多余列，请对照表头检查")
            if len(rows) >= MAX_ROWS:
                raise AttendanceError(400, f"每次最多导入 {MAX_ROWS} 人，请分批上传")
            rows.append({"row": number, "account": "",
                         **{label: fields.get(key, "") for key, label in columns.items()}})
        if not rows:
            raise AttendanceError(400, "没有员工数据，请填写模板后再上传")
        return rows
    except (ValueError, IndexError, KeyError, StopIteration, RuntimeError, OSError, EOFError,
            binascii.Error, csv.Error, ET.ParseError, zipfile.BadZipFile, zlib.error):
        raise AttendanceError(400, "表格读取失败，请使用未加密的 Excel 模板或 CSV 文件") from None


def suggested_account(project, code):
    account = f"yg-{project}-{code}"
    if not ACCOUNT.fullmatch(account):
        account = f"yg-{project}-" + hashlib.sha256(code.encode()).hexdigest()[:16]
    return account


def plan(db, tenant, project, rows):
    if not db.execute("SELECT 1 FROM projects WHERE id=? AND tenant_id=?", (project, tenant)).fetchone():
        raise AttendanceError(404, "找不到当前企业的该项目")
    names = Counter(row["name"] for row in rows)
    codes = Counter(row["employee_code"] for row in rows)
    staff_names = {r[0] for r in db.execute("SELECT name FROM users WHERE tenant_id=?", (tenant,))}
    results = []
    for source in rows:
        item = source.copy()
        name, code, account = item["name"], item["employee_code"], item["account"]
        item.update(status="error", message="")
        results.append(item)
        if not 1 <= len(name) <= 50 or not 1 <= len(code) <= 80:
            item["message"] = "姓名需 1–50 字，编号需 1–80 字"
        elif any(re.search(r"[\x00-\x1f]", v) for v in (name, code, account)):
            item["message"] = "请去掉换行符或控制字符"
        elif account and not ACCOUNT.fullmatch(account):
            item["message"] = "账号须为 3–64 位字母、数字或 . _ @ -"
        elif codes[code] > 1:
            item["message"] = "表内闸机员工编号重复"
        else:
            bound = db.execute("""SELECT u.name,u.account,u.enabled FROM attendance_bindings b
                               JOIN users u ON u.id=b.user_id WHERE b.project_id=? AND b.employee_code=?""",
                               (project, code)).fetchone()
            if bound:
                if not bound["enabled"]:
                    item["message"] = "编号已关联停用账号，请先核对原员工"
                elif bound["name"] == name and (not account or account.lower() == bound["account"].lower()):
                    item.update(status="skip", account=bound["account"])
                else:
                    item["message"] = "编号已关联其他员工"
            elif not account and (name in staff_names or names[name] > 1):
                item["message"] = "存在同名员工，请填写登录账号区分"
            else:
                item["account"] = account or suggested_account(project, code)
                user = db.execute("SELECT name,tenant_id,account,enabled FROM users WHERE account=?",
                                  (item["account"],)).fetchone()
                if not user:
                    item["status"] = "create"
                elif not account or user["tenant_id"] != tenant:
                    item["message"] = "账号不可用，请另填登录账号"
                elif not user["enabled"]:
                    item["message"] = "该员工账号已停用，请先核对人员状态"
                elif user["name"] != name:
                    item["message"] = "姓名与登录账号不匹配"
                else:
                    item.update(status="bind", account=user["account"])
    accounts = Counter(item["account"].lower() for item in results if item["account"])
    for item in results:
        if accounts[item["account"].lower()] > 1 and not item["message"]:
            item.update(status="error", message="表内登录账号重复")
    revision = hashlib.sha256(json.dumps([tenant, project, results], sort_keys=True).encode()).hexdigest()
    return {"rows": results, "revision": revision}
