"""Attendance invariants on an isolated SQLite database. Run from 智慧营建."""
import unittest

import attendance
import employee_import
import server


class AttendanceTest(unittest.TestCase):
    def setUp(self):
        self.db = server.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript(server.SCHEMA + attendance.SCHEMA + """
            INSERT INTO tenants(name,created_at) VALUES ('甲',''),('乙','');
            INSERT INTO projects(name,tenant_id) VALUES ('甲1',1),('甲2',1),('乙1',2);
            INSERT INTO users(account,name,role,password,tenant_id,enabled) VALUES
               ('admin','经理','manager','',1,1),('alice','同名','field','',1,1),
               ('bob','同名','field','',1,1),('other','丁','field','',2,1),('off','已停','field','',1,0);
            INSERT INTO attendance_bindings VALUES (1,'001',2),(1,'002',3),(2,'001',2),(3,'001',4);
        """)
        self.admin = dict(id=1,account="admin",tenant="甲",tenant_id=1,role="manager",active=1)
        self.field = dict(self.admin,id=2,account="alice",role="field")
        self.auth = "Bearer " + self.post("devices",dict(project=1,name="双向",mode="both"))["token"]
        self.days = "start=2023-05-01&end=2023-05-02"

    def post(self, path, data, user=None):
        with server.transaction(self.db):
            return attendance.admin(self.db,user or self.admin,"POST",path,"",data,server.audit_user)

    def get(self, path="report", user=None, query=None):
        if query is None:
            query = self.days + ("&project=1" if path=="report" else "")
        return attendance.admin(self.db,user or self.admin,"GET",path,query,{},server.audit_user)

    def punch(self, eid, instant, direction, code="001", auth=None):
        data = dict(event_id=eid,employee_code=code,occurred_at="2023-05-"+instant+"+08:00",direction=direction)
        with server.transaction(self.db):
            return attendance.ingest(self.db,auth or self.auth,data)

    def add_missing(self, instant):
        row, = self.get()["exceptions"]
        return dict(project=1,event_id=row["id"],user_id=row["user_id"],reason="工地核对",
                    action="add",happened=attendance.timestamp("2023-05-"+instant+"+08:00"))

    def test_overnight_supplement_then_late_device_event(self):
        self.punch("A","01T22:00:00","in")
        data = self.add_missing("02T04:00:00")
        saved = self.post("supplements",data)
        with self.assertRaises(attendance.AttendanceError):
            self.post("supplements",data)
        self.assertEqual([d["seconds"] for d in self.get()["daily"]],[14400,7200])
        single = self.get(query="project=1&start=2023-05-02&end=2023-05-02")
        self.assertEqual(single["event_count"],0)
        self.assertEqual(single["daily"][0]["manual"],1)
        self.assertEqual(self.get("me",self.field)["event_count"],1)
        self.punch("B","02T01:00:00","out")
        report = self.get()
        self.assertFalse(report["supplements"][0]["applied"])
        self.assertEqual([d["seconds"] for d in report["daily"]],[3600,7200])
        revoke = dict(action="revoke",project=1,id=saved["id"],reason="已补传")
        with self.assertRaises(attendance.AttendanceError):
            self.post("supplements",dict(revoke,project=2))
        self.post("supplements",revoke)
        self.assertEqual(self.get()["supplements"][0]["revoked_reason"],"已补传")

    def test_missing_entry_revoke_and_ownership_correction(self):
        self.punch("A","01T12:00:00","out")
        data = self.add_missing("01T08:00:00")
        for values in [dict(reason=" "),dict(user_id=3),dict(project=2),dict(happened=data["happened"]+18000)]:
            with self.assertRaises(attendance.AttendanceError):
                self.post("supplements",{**data,**values})
        saved = self.post("supplements",data)
        self.assertEqual(self.get()["daily"][0]["seconds"],14400)
        self.post("supplements",dict(action="revoke",project=1,id=saved["id"],reason="核对时间"))
        self.assertTrue(self.get()["exceptions"][0]["can_supplement"])
        self.post("supplements",data)
        change = dict(action="replace",project=1,old_user_id=2,user_id=3,employee_code="001",reason="核对人员")
        for uid in [2,4,5]:
            with self.assertRaises(attendance.AttendanceError):
                self.post("bindings/correct",dict(change,user_id=uid))
        self.assertEqual(self.post("bindings/correct",change)["revoked"],1)
        with self.assertRaises(attendance.AttendanceError):
            self.post("bindings/correct",change)
        self.assertEqual(self.get()["daily"],[])
        self.assertEqual(self.get("me",self.field)["event_count"],0)
        self.assertEqual(self.get("me",dict(self.field,id=3))["event_count"],1)
        self.post("bindings/correct",dict(change,old_user_id=3,action="unlink"))
        self.assertEqual(self.get()["exceptions"][0]["reason"],"编号未关联员工")
        self.assertEqual(self.get()["event_count"],1)
        latest = self.db.execute("SELECT detail FROM audit WHERE action='更正考勤关联'").fetchone()[0]
        for word in ("alice","bob","核对人员"):
            self.assertIn(word,latest)

    def test_raw_intersection_and_roles(self):
        self.punch("A","01T08:00:00","in")
        data = self.add_missing("01T14:00:00")
        self.punch("B","01T12:00:00","in")
        with self.assertRaises(attendance.AttendanceError):
            self.post("supplements",data)
        with self.assertRaises(attendance.AttendanceError):
            self.post("supplements",data,self.field)
        with self.assertRaises(attendance.AttendanceError):
            self.get(user=self.field)
        with self.assertRaises(attendance.AttendanceError):
            self.get(query=self.days+"&project=3")

    def test_personal_report_per_project_and_no_leaks(self):
        key = self.post("devices",dict(project=2,name="乙门",mode="both"))["token"]
        self.punch("entry","01T08:00:00","in")
        self.punch("exit","01T13:00:00","out",auth="Bearer "+key)
        self.punch("other","01T09:00:00","out",code="002")
        self.punch("unknown","01T09:00:00","out",code="099")
        report = self.get("me",self.field)
        self.assertEqual(report["event_count"],2)
        self.assertEqual(len(report["exceptions"]),2)
        self.assertEqual(report["daily"],[])
        self.assertEqual(set(report["events"][0]),{"project_id","happened","direction"})
        self.assertEqual(self.get("me",self.field,self.days+"&project=1")["event_count"],1)
        with self.assertRaises(attendance.AttendanceError):
            self.get("me",self.field,self.days+"&project=3")
        with self.assertRaises(attendance.AttendanceError):
            self.get("me",self.field,"start=2023-05-01&end=2023-06-01")

    def test_disabled_employee(self):
        self.db.execute("UPDATE users SET enabled=0 WHERE id=2")
        self.punch("entry","01T08:00:00","in")
        self.punch("exit","01T12:00:00","out")
        self.assertEqual(self.get()["daily"][0]["seconds"],14400)
        self.assertNotIn(2,[s["id"] for s in self.get("config")["staff"]])
        with self.assertRaises(attendance.AttendanceError):
            self.post("bindings",dict(project=1,employee_code="004",user_id=2))
        for code in ("001","004"):
            preview = employee_import.plan(self.db,1,1,[dict(name="同名",employee_code=code,account="alice",row=2)])
            self.assertIn("停用",preview["rows"][0]["message"])
