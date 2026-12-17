import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import backup
import server


class ManagementTests(unittest.TestCase):
    def setUp(self):
        self.db = server.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript(server.SCHEMA + """
            INSERT INTO tenants(name, created_at) VALUES ('甲公司',''),('乙公司','');
            INSERT INTO users(name,account,password,role,tenant_id,platform) VALUES
              ('初始化账号','root','init','manager',1,1),
              ('项目管理','lead','init','manager',2,0),
              ('员工甲','alice','init','field',2,0),
              ('员工乙','bob','init','field',2,0),
              ('跨企业员工','other','init','field',1,0);
            INSERT INTO projects(name,tenant_id) VALUES ('项目乙',2);
            INSERT INTO sessions VALUES('sample',3,9999999999);
            INSERT INTO alert_rules VALUES(2,'工作面移交',1,10,0,'[3]');
            INSERT INTO tasks(project_id,kind,title,location,deadline,assignee_id,creator_id,status,
                              instruction,created_at,changed_at) VALUES
                (1,'工作面移交','移交','楼层','2026-12-31',4,2,'待接收','','',''),
                (1,'质量检查','巡检','楼层','2026-12-31',3,2,'待检查','','',''),
                (1,'质量检查','巡检','楼层','2026-12-31',3,2,'已销项','','','');
            INSERT INTO task_specs(task_id,payload,template_name,checklist,receiver_id)
                VALUES (1,'{}','','[]',3);
        """)
        self.root = dict(id=1,account='root',tenant='甲公司',tenant_id=1,platform=1,role='manager')
        self.lead = dict(id=2,account='lead',tenant='乙公司',tenant_id=2,platform=0,role='manager')

    def change(self, uid, action='disable', version=0, **options):
        with server.transaction(self.db):
            server.manage_account(self.db,self.lead,uid,dict(action=action,version=version,**options),False)

    def test_member_transfer_and_login_revocation(self):
        for replacement in (3,4,5,None):
            with self.assertRaises(server.Problem):
                self.change(3,replacement=replacement)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM events').fetchone()[0],0)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM sessions').fetchone()[0],1)
        self.db.execute("INSERT INTO users(name,account,password,role,tenant_id) VALUES('员工丙','third','x','field',2)")
        self.change(3,replacement=6)
        self.assertEqual(self.db.execute('SELECT receiver_id FROM task_specs').fetchone()[0],6)
        self.assertEqual([tuple(row) for row in self.db.execute(
            'SELECT assignee_id,version FROM tasks ORDER BY id')],[(4,1),(6,1),(3,0)])
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM events').fetchone()[0],2)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM sessions').fetchone()[0],0)
        self.assertEqual(self.db.execute('SELECT recipients FROM alert_rules').fetchone()[0],'[]')
        with self.assertRaises(server.Problem):
            self.change(3,action='enable')
        self.change(3,action='enable',version=1)
        self.assertEqual(self.db.execute('SELECT enabled FROM users WHERE id=3').fetchone()[0],1)

    def test_tenant_and_manager_protection(self):
        for uid in (1,2,5):
            with self.assertRaises(server.Problem):
                self.change(uid,'reset',password='sample-secret')
        for uid in (1,2,3):
            with self.assertRaises(server.Problem):
                server.platform_api(self.db,self.root,'POST',f'accounts/{uid}',dict(action='disable',version=0))
        self.assertEqual(self.db.execute('SELECT SUM(enabled) FROM users').fetchone()[0],5)

    def test_approval_rollback_and_repeat(self):
        request = dict(tenant='丙公司',project='首个项目',name='联系人',contact='12345678901')
        ticket = server.tenant_request(self.db,request,False)
        with self.assertRaises(server.Problem):
            server.tenant_request(self.db,request,False)
        data = dict(decision="approve",name="管理员",account="alice",password="sample-1234")
        def approve():
            return server.platform_api(self.db,self.root,'POST','applications/1',data)
        with self.assertRaises(server.Problem):
            approve()
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM tenants').fetchone()[0],2)
        self.assertEqual(server.tenant_request(self.db,ticket,True)['status'],'待审核')
        data['account']='new-manager'
        tenant_id = approve()['id']
        self.assertEqual(server.tenant_request(self.db,ticket,True)['status'],'已开通')
        self.assertEqual(len(server.modules_for(self.db,tenant_id)),len(server.KINDS))
        with self.assertRaises(server.Problem):
            approve()
        logs = server.audit_search(self.db,'category=操作&term=丙公司')['items']
        self.assertEqual(len(logs),1)
        self.assertNotIn("sample-1234",str(logs))

    def test_online_backup_and_migration(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/'original.sqlite3'
            with closing(server.connect(source)) as db:
                db.execute("PRAGMA journal_mode=WAL")
                db.executescript("""
                    CREATE TABLE users(id INTEGER PRIMARY KEY,account TEXT,role TEXT,platform INTEGER,tenant_id INTEGER);
                    INSERT INTO users VALUES(1,'admin','manager',1,1);
                    CREATE TABLE projects(id INTEGER PRIMARY KEY,name TEXT,tenant_id INTEGER);
                    INSERT INTO projects VALUES(1,'原项目',1);
                """)
                result=backup.backup(source)
                with self.assertRaises(FileExistsError):
                    backup.snapshot(source,result)
                server.migrate(db)
                server.migrate(db)
                self.assertEqual(tuple(db.execute("SELECT account,enabled,version FROM users").fetchone()),('admin',1,0))
                self.assertEqual(tuple(db.execute("SELECT name,address FROM projects").fetchone()),('原项目',''))
            with closing(server.connect(result)) as restored:
                self.assertEqual(restored.execute("SELECT name FROM projects").fetchone()[0],'原项目')
                self.assertNotIn('enabled',[r[1] for r in restored.execute("PRAGMA table_info(users)")])
