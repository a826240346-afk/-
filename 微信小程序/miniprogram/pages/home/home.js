const { navigationInset,navItems } = require('../../utils/layout');
const api = require('../../utils/api');
const sync = require('../../utils/sync');
const { decorate,formatDate,available } = require('../../utils/tasks');
const modules = [
  ['质量检查','移动质量巡检','quality'], ['安全检查','隐患随手拍','safety'],
  ['工序验收','移动工序报验','process'], ['实测实量','现场实测录入','measure'],
  ['材料验收','现场材料核验','material'], ['分户查验','移动分户查验','house'],
  ['工作面移交','工作面移交','verified'], ['承接查验','承接查验','patrol']
];
const all = {id:0,name:'全部项目'};
const batchSize = 30;
Page({
  data: { headerInset:64,navItems, busy:true,error:'',name:'现场员工',tenant:'',avatar:'工',project:'',tasks:[],visibleTasks:[],alerts:[],
    tiles:[],pending:0,late:0,review:0,closed:0,closureRate:'—',scope:'待办',category:'',
    projects:[all],projectIndex:0,query:'',limit:batchSize,total:0 },
  onLoad(options) {
    this.setData({headerInset:navigationInset()});
    const allowed = ['待办','台账','看板'];
    const scope = options && options.scope && decodeURIComponent(options.scope);
    if (allowed.includes(scope)) this.setData({scope});
  },
  onShow() { sync.startSync(this); },
  onHide() { sync.stopSync(this); },
  onUnload() { sync.stopSync(this); },
  load(quiet = false) {
    return sync.refresh(this,quiet===true,()=>Promise.all([api.request('session'),api.request('workspace')]));
  },
  applySnapshot([session,work]) {
    const user = session.user;
    this.records = work.tasks.map(record=>{
      const task = decorate(record);
      const actions = available(task,user);
      const {id,project_id,project,kind,status,title,location,deadline,past}=task;
      return {id,project_id,project,kind,status,title,location,deadline,past,
        deadlineShort:task.deadlineText.slice(5),taskAction:actions.length===1 ? actions[0][1] : '查看任务'};
    });
    this.notices=work.alerts.map(item=>({...item,deadlineText:formatDate(item.deadline)}));
    const configured = work.settings.mobile_modules || [];
    const kinds = work.kinds.filter(kind=>configured.includes(kind));
    const projects=work.projects.length===1 ? work.projects : [all,...work.projects];
    const selected=this.data.projects[this.data.projectIndex].id;
    const index=Math.max(0,projects.findIndex(p=>p.id===selected));
    this.setData({
      projects,projectIndex:index,name:user.name,tenant:user.tenant,avatar:user.name.slice(0,1),
      category:kinds.includes(this.data.category)?this.data.category:'',
      tiles:modules.filter(([kind])=>kinds.includes(kind)).map(([kind,label,icon])=>({kind,label,icon})),
    });
    this.applyProject();
  },
  onSyncAccessLost() {
    this.syncSnapshot=null;
    this.records=this.notices=[];
    this.setData({projects:[all],projectIndex:0,tiles:[],category:''});
    this.applyProject();
  },
  pickProject(event) {
    this.setData({projectIndex:Number(event.detail.value),limit:batchSize,query:''});
    this.applyProject();
  },
  applyProject() {
    const selected=this.data.projects[this.data.projectIndex];
    const tasks=(this.records||[]).filter(task=>!selected.id||task.project_id===selected.id);
    const pending=tasks.filter(task=>task.status!=='已销项');
    const closed=tasks.length-pending.length;
    const ids=new Set(tasks.map(task=>task.id));
    const alerts=(this.notices||[]).filter(item=>ids.has(item.task_id));
    // Only send the visible cards to the rendering layer, even for large ledgers.
    this.data.tasks=tasks;
    this.setData({project:selected.name,alerts,
      pending:pending.length,closed,closureRate:tasks.length ? (100*closed/tasks.length).toFixed(1)+'%' : '—',
      late:alerts.filter(item=>item.level==='逾期预警').length,
      review:pending.filter(task=>['待复验','待验收','待接收','待交付'].includes(task.status)).length
    });
    this.applyList();
  },
  applyList() {
    const { tasks,scope,category,limit } = this.data;
    const query=this.data.query.trim().toLowerCase();
    const filtered=tasks.filter(task=>(!category || task.kind===category) &&
      (scope!=='待办' || task.status!=='已销项') &&
      (!query || [task.id,task.kind,task.title,task.location,task.status].join(' ').toLowerCase().includes(query)))
      .sort((a,b)=>Number(b.past)-Number(a.past) || Date.parse(a.deadline)-Date.parse(b.deadline));
    this.setData({ visibleTasks:filtered.slice(0,limit),total:filtered.length });
  },
  search(event) {
    this.setData({query:event.detail.value,limit:batchSize});
    this.applyList();
  },
  more() {
    this.setData({limit:this.data.limit+batchSize});
    this.applyList();
  },
  switchScope(event) {
    this.setData({ scope:event.currentTarget.dataset.scope,category:'',query:'',limit:batchSize });
    this.applyList();
  },
  filter(event) {
    const value = event.currentTarget.dataset.kind;
    this.setData({ category:value===this.data.category?'':value,scope:'台账',query:'',limit:batchSize });
    this.applyList();
  },
  openTask(event) {
    wx.navigateTo({url:'/pages/task/task?id='+event.currentTarget.dataset.id});
  },
  newTask(event) {
    const kind = event.currentTarget.dataset.kind;
    const project=this.data.projects[this.data.projectIndex].id;
    wx.navigateTo({url:'/pages/new-task/new-task?kind='+encodeURIComponent(kind)+'&project='+project});
  },
  attendance() { wx.navigateTo({url:'/pages/attendance/attendance'}); },
  chooseTab(event) {
    const tab=event.currentTarget.dataset.tab;
    if (tab==='我的') {
      wx.navigateTo({url:'/pages/profile/profile'});
      return;
    }
    this.setData({scope:tab,category:'',query:'',limit:batchSize});
    this.applyList();
  },
  onPullDownRefresh() { this.load().finally(()=>wx.stopPullDownRefresh()); }
});
