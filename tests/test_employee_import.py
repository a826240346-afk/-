"""Run from 智慧营建 with python3 -B -m unittest discover -s tests."""
import base64
import io
import sqlite3
import unittest
import zipfile
from xml.etree import ElementTree as ET

import attendance
import employee_import
import server


def filled_template(formula=False):
    output = io.BytesIO()
    with zipfile.ZipFile(server.ROOT / "web/employees.xlsx") as source, zipfile.ZipFile(output, "w") as book:
        for path in source.namelist():
            data = source.read(path)
            if path == "xl/worksheets/sheet1.xml":
                sheet = ET.fromstring(data)
                for coord, text in {"B8": "李四", "C8": "L4", "D8": "test-field",
                                    "B10": "王五", "C10": "0012"}.items():
                    cell = sheet.find(f".//{{*}}c[@r='{coord}']")
                    cell.set("t", "inlineStr")
                    ET.SubElement(ET.SubElement(cell, "is"), "t").text = text
                    if formula and coord == "B10":
                        ET.SubElement(cell, "f").text = "1+2"
                data = ET.tostring(sheet)
            book.writestr(path, data)
    return output.getvalue()


def payload(raw, fmt="csv"):
    return {"project": 1, "format": fmt, "file": base64.b64encode(raw).decode()}


class ImportTest(unittest.TestCase):
    def setUp(self):
        self.db = server.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript(server.SCHEMA + attendance.SCHEMA + """
            INSERT INTO tenants(name,created_at) VALUES ('甲',''),('乙','');
            INSERT INTO projects(name,tenant_id) VALUES ('东区',1),('西区',2);
            INSERT INTO users(account,name,role,password,tenant_id) VALUES
                ('test-field','李四','field','original',1), ('elsewhere','张三','field','other',2);
        """)
        self.admin = dict(account="manager", tenant="甲", tenant_id=1, role="manager", active=1)

    def run_import(self, data):
        return server.import_employees(self.db, self.admin, data)

    def test_template_bind_create_and_replay(self):
        data = payload(filled_template(), "xlsx")
        result = self.run_import(data)
        self.assertEqual([(r["row"], r["status"]) for r in result["rows"]], [(8, "bind"), (10, "create")])
        self.assertNotIn("password", str(result))
        self.assertEqual(self.db.execute("SELECT count(*) FROM attendance_bindings").fetchone()[0], 0)
        confirmed = dict(data, revision=result["revision"])
        created, = self.run_import(confirmed)["credentials"]
        self.assertEqual(created["employee_code"], "0012")
        row = self.db.execute("SELECT * FROM users WHERE account=?", (created["account"],)).fetchone()
        self.assertEqual((row["role"], row["platform"], row["tenant_id"]), ("field", 0, 1))
        self.assertTrue(server.verify(created["password"], row["password"]))
        self.assertEqual(self.db.execute("SELECT password FROM users WHERE id=1").fetchone()[0], "original")
        self.assertNotIn(created["password"], self.db.execute("SELECT detail FROM audit").fetchone()[0])
        with self.assertRaises(server.Problem):
            self.run_import(confirmed)
        self.assertEqual([r["status"] for r in self.run_import(data)["rows"]], ["skip", "skip"])

    def test_mixed_batch_rejected(self):
        data = payload("姓名,工号,账号\n甲,11,\n乙,12,\n丙,12,\n李四,13,\n张三,14,elsewhere\n刘,15,test-field".encode("gb18030"))
        result = self.run_import(data)
        self.assertEqual([r["status"] for r in result["rows"]], ["create"] + ["error"] * 5)
        with self.assertRaises(server.Problem):
            self.run_import(dict(data, revision=result["revision"]))
        self.assertEqual(self.db.execute("SELECT count(*) FROM users").fetchone()[0], 2)

    def test_scope_and_conflict(self):
        data = payload("姓名,工号,账号\n张三,12,zhang".encode("utf-8-sig"))
        with self.assertRaises(attendance.AttendanceError):
            self.run_import(dict(data, project=2))
        with self.assertRaises(server.Problem):
            server.import_employees(self.db, dict(self.admin, role="field"), data)
        preview = self.run_import(data)
        self.db.execute("INSERT INTO attendance_bindings VALUES(1,'12',1)")
        with self.assertRaises(server.Problem) as exc:
            self.run_import(dict(data, revision=preview["revision"]))
        self.assertEqual(exc.exception.status, 409)
        self.assertEqual(self.run_import(data)["rows"][0]["status"], "error")

    def test_invalid_files(self):
        for data in (payload(b"broken", "xlsx"), payload(filled_template(True), "xlsx"),
                     payload((server.ROOT / "web/employees.xlsx").read_bytes(), "xlsx"),
                     payload("姓名,姓名,工号\n甲,乙,1".encode()),
                     payload(("姓名,工号\n" + "甲,11\n" * 201).encode())):
            with self.assertRaises(attendance.AttendanceError):
                self.run_import(data)

    def test_rollback_on_binding_failure(self):
        data = payload(filled_template(), "xlsx")
        preview = self.run_import(data)
        self.db.executescript("""
            CREATE TRIGGER reject_last BEFORE INSERT ON attendance_bindings
            WHEN NEW.employee_code='0012' BEGIN SELECT RAISE(ABORT, 'test'); END;
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.run_import(dict(data, revision=preview["revision"]))
        self.assertEqual(self.db.execute("SELECT count(*) FROM users").fetchone()[0], 2)
        self.assertEqual(self.db.execute("SELECT count(*) FROM attendance_bindings").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT count(*) FROM audit").fetchone()[0], 0)
