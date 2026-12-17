"""Workflow integration cases against an in-memory SQLite database."""
import json
import unittest

import server


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.db = server.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.executescript(server.SCHEMA)
        server.create_tenant(self.db, '本企业')
        server.create_tenant(self.db, '外企业')
        self.db.executescript("""
            INSERT INTO projects(tenant_id,name) VALUES (1,'园区'),(2,'其他');
            INSERT INTO users(tenant_id,account,name,role,password,enabled) VALUES
                (1,'manager','管理','manager','',1), (1,'sender','申请','field','',1),
                (1,'receiver','接收','field','',1), (1,'paused','停用','field','',0),
                (2,'external','外部','field','',1);
        """)
        self.manager, self.sender, self.receiver, _, self.external = [
            dict(row, tenant='测试') for row in self.db.execute('SELECT * FROM users ORDER BY id')]
        self.request = server.Request.__new__(server.Request)
        self.details = dict(acceptance_round=2, acceptance_scope='公区', delivery_to='物业服务处')

    def dispatch(self, kind, details=None, creator=None, **extra):
        data = dict(project=1, kind=kind, location='北区', title='测试任务', assignee=2,
                    deadline='2030-01-01T12:00:00+08:00', details=details or {})
        data.update(extra)
        return self.request.create_task(self.db, creator or self.manager, data)

    def task(self, task_id):
        return server.task_output(server.task_for(self.db, self.manager, task_id))

    def submit(self, task_id, actor, action, **extra):
        data = dict(action=action, version=self.task(task_id)['version'], note='测试说明')
        data.update(extra)
        self.request.change_task(self.db, actor, task_id, data)
        return self.task(task_id)['status']

    def reject(self, status, callback, *args, **kwargs):
        with self.assertRaises(server.Problem) as caught:
            callback(*args, **kwargs)
        self.assertEqual(caught.exception.status, status)

    def template(self, kind):
        return server.configure_workflow(self.db, self.manager, '/api/templates',
            dict(kind=kind, name='两个检查项', items=['墙体','门窗']))['id']

    def test_adjustment_roles_versions_and_history(self):
        task_id = self.dispatch("安全检查")
        changes = dict(assignee=3,deadline="2030-01-02T12:00:00+08:00")
        self.reject(403,self.submit,task_id,self.sender,"adjust",**changes)
        for target in [1,4,5]:
            self.reject(400,self.submit,task_id,self.manager,"adjust",**dict(changes,assignee=target))
        self.assertEqual(self.submit(task_id,self.manager,"adjust",**changes),"待检查")
        self.assertEqual(self.task(task_id)["assignee_id"],3)
        self.assertEqual(self.task(task_id)["deadline"],"2030-01-02T04:00:00+00:00")
        self.reject(404,server.task_for,self.db,self.sender,task_id)
        self.reject(409,self.submit,task_id,self.manager,"adjust",version=0,**changes)
        self.assertIn("测试说明",self.db.execute("SELECT note FROM events WHERE action='调整任务'").fetchone()[0])
        self.submit(task_id,self.receiver,"pass")
        self.reject(409,self.submit,task_id,self.manager,"adjust",**changes)

    def test_quality_and_safety(self):
        for kind in ['质量检查','安全检查']:
            task = self.dispatch(kind)
            self.reject(403, self.submit, task, self.manager, 'pass')
            self.reject(404, self.submit, task, self.receiver, 'pass')
            self.reject(404, self.submit, task, self.external, 'issue')
            self.assertEqual(self.submit(task, self.sender, 'issue'), '待整改')
            self.reject(409, self.submit, task, self.sender, 'issue', version=0)
            self.assertEqual(self.submit(task, self.sender, 'rectify'), '待复验')
            self.assertEqual(self.submit(task, self.manager, 'return'), '待整改')
            self.assertEqual(self.submit(task, self.sender, 'rectify'), '待复验')
            self.assertEqual(self.submit(task, self.manager, 'close'), '已销项')
            self.reject(409, self.submit, task, self.manager, 'close')

    def test_selection_and_scope(self):
        info = dict(handoff_scope='门厅', completed='完工', punch_list='无')
        for uid in [1,4,5]:
            self.reject(400, self.dispatch, '质量检查', assignee=uid)
            self.reject(400, self.dispatch, '工作面移交', dict(info, receiver=uid))
        self.reject(400, self.dispatch, '工作面移交', dict(info, receiver=2))
        for uid in [4,5]:
            self.reject(400, server.configure_workflow, self.db, self.manager, '/api/alert-rules',
                        dict(kind='分户查验', enabled=True, lead_hours=1, late_hours=2, recipients=[uid]))
        self.reject(400, self.dispatch, '质量检查', project=2)
        self.reject(403, self.dispatch, '质量检查', creator=self.sender)
        self.assertEqual(self.db.execute('SELECT count(*) FROM tasks').fetchone()[0], 0)

    def test_workface_receipt_and_process_signing(self):
        for kind, details, approver, send, receive, reject, pending in [
            ('工序验收', dict(process='砌筑', stage='二段'), self.manager,
             'process_submit','process_sign','process_return','待验收'),
            ('工作面移交', dict(receiver=3, handoff_scope='门厅', completed='完工', punch_list='无'), self.receiver,
             'handover_submit','handover_receive','handover_return','待接收')]:
            template = self.template(kind)
            task = self.dispatch(kind, details, template=template, template_version=0)
            self.assertEqual(self.submit(task, self.sender, send), pending)
            self.reject(403, self.submit, task, self.sender, receive)
            self.reject(400, self.submit, task, approver, receive, checks=['合格','不合格'])
            self.reject(400, self.submit, task, approver, receive)
            self.assertEqual(self.submit(task, approver, reject, checks=['合格','不合格']), '待整改')
            self.assertEqual(self.submit(task, self.sender, send), pending)
            self.assertEqual(self.submit(task, approver, receive, checks=['合格','合格']), '已销项')
            evidence = [json.loads(r[0]) for r in self.db.execute("""
                SELECT payload FROM event_specs s JOIN events e ON s.event_id=e.id
                WHERE e.task_id=? ORDER BY e.id""", (task,))]
            self.assertEqual([v['checklist'][1]['result'] for v in evidence], ['不合格','合格'])
            direct = self.dispatch(kind, details, creator=self.sender)
            self.assertEqual(self.task(direct)['status'], pending)
            self.assertEqual(self.submit(direct, approver, reject), '待整改')

    def test_household_and_snapshot(self):
        details = dict(building='1栋', unit='1单元', room='203')
        template = self.template('分户查验')
        task = self.dispatch('分户查验', details, template=template, template_version=0)
        server.configure_workflow(self.db, self.manager, f'/api/templates/{template}',
            dict(kind='分户查验', name='新模板', items=['门窗'], version=0))
        self.reject(409, self.dispatch, '分户查验', dict(details, room='303'), template=template, template_version=0)
        self.reject(400, self.submit, task, self.sender, 'pass', checks=['合格'])
        self.assertEqual(self.submit(task, self.sender, 'pass', checks=['合格','合格']), '已销项')
        another = self.dispatch('分户查验', dict(details, layout='两房'))
        self.assertEqual(len(self.task(another)['checklist']), 4)
        house, = server.household_archives(self.db, 1, [self.task(task),self.task(another)])
        self.assertEqual((house['open'], house['layout']), (1, '两房'))
        self.assertEqual(self.db.execute('SELECT count(*) FROM households').fetchone()[0], 1)

    def test_property_handover(self):
        self.reject(400, self.dispatch, '承接查验', dict(self.details, acceptance_round=0))
        task = self.dispatch('承接查验', self.details)
        self.reject(400, self.submit, task, self.sender, 'pass', checks=['不合格','合格','合格'])
        self.assertEqual(self.submit(task, self.sender, 'issue', checks=['不合格','合格','合格']), '待整改')
        self.reject(403, self.submit, task, self.sender, 'transfer_issue', assignee=3)
        for uid in [1,2,4,5]:
            self.reject(400, self.submit, task, self.manager, 'transfer_issue', assignee=uid)
        self.assertEqual(self.submit(task, self.manager, 'transfer_issue', assignee=3), '待整改')
        self.reject(404, self.submit, task, self.sender, 'rectify')
        self.reject(409, self.submit, task, self.manager, 'deliver')
        self.assertEqual(self.submit(task, self.receiver, 'rectify'), '待复验')
        self.assertEqual(self.submit(task, self.manager, 'close'), '待交付')
        self.reject(403, self.submit, task, self.receiver, 'deliver')
        self.assertEqual(self.submit(task, self.manager, 'delivery_return'), '待整改')
        self.submit(task, self.receiver, 'rectify')
        self.submit(task, self.manager, 'close')
        self.assertEqual(self.submit(task, self.manager, 'deliver'), '已销项')
        clean = self.dispatch('承接查验', self.details)
        self.assertEqual(self.submit(clean, self.sender, 'pass', checks=['合格']*3), '待交付')
        old = self.dispatch('承接查验', self.details)
        self.db.execute('DELETE FROM task_specs WHERE task_id=?', (old,))
        self.assertEqual(self.submit(old, self.sender, 'pass'), '已销项')

    def test_material_and_measurement(self):
        task = self.dispatch('材料验收', dict(material='电缆', supplier='甲厂', batch='A', specification='6mm',quantity='3盘'))
        self.submit(task, self.sender, 'issue')
        self.reject(400, self.submit, task, self.manager, 'material_withdraw',
                    withdraw_date='2026-02-30', withdraw_quantity='2盘')
        self.assertEqual(self.submit(task, self.manager, 'material_withdraw',
                                    withdraw_date='2026-12-15', withdraw_quantity='3盘'), '已销项')
        task = self.dispatch('实测实量')
        self.reject(400, self.submit, task, self.sender, 'pass')
        self.assertEqual(self.submit(task, self.sender, 'measure', points=[1,2,-3], tolerance=2),'待整改')
        self.assertEqual(self.submit(task, self.sender, 'remeasure', points=[3,1,1], tolerance=5),'待整改')
        self.assertEqual(self.submit(task, self.sender, 'remeasure', points=[2,1,1]), '待复验')
        self.assertEqual(self.submit(task, self.manager, 'close'), '已销项')
        self.assertEqual(self.task(task)['measure_pass'], 0)
