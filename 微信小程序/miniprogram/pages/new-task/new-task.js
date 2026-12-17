const api = require('../../utils/api');
const { formatDate } = require('../../utils/tasks');
Page({
  data:{ kind:'',ready:false,busy:false,error:'',projects:[],project:0,people:[],receiver:-1,date:'',time:'18:00',
    form:{title:'',location:'',process:'',stage:'',handoff_scope:'',completed:'',punch_list:'',instruction:''} },
  async onLoad(options) {
    const kind=decodeURIComponent(options.kind || '');
    if (!['工序验收','工作面移交'].includes(kind)) {
      this.setData({error:'业务类型无效'});
      return;
    }
    try {
      const [session,work]=await Promise.all([api.request('session'),api.request('workspace')]);
      if (!work.kinds.includes(kind) || !work.settings.mobile_modules.includes(kind)) throw new Error('当前企业未开启此入口');
      if (!work.projects.length) throw new Error('当前企业暂无可用项目');
      const people=work.staff.filter(user=>user.role==='field' && user.id!==session.user.id && user.enabled!==0)
        .map(user=>({...user,label:user.name+' · #'+user.id}));
      if (kind==='工作面移交' && !people.length) throw new Error('请先联系管理员添加另一位现场人员作为接收人');
      this.setData({kind,projects:work.projects,people,
        project:Math.max(0,work.projects.findIndex(p=>String(p.id)===options.project)),
        date:formatDate(Date.now()+86400000).slice(0,10),ready:true});
    } catch (error) { this.setData({error:error.message}); }
  },
  edit(event) { this.setData({['form.'+event.currentTarget.dataset.key]:event.detail.value}); },
  pick(event) {
    const key=event.currentTarget.dataset.key;
    this.setData({[key]:['project','receiver'].includes(key)?Number(event.detail.value):event.detail.value});
  },
  async save() {
    const {ready,busy,kind,projects,project,people,receiver,date,time,form}=this.data;
    if (!ready || busy) return;
    this.setData({busy:true,error:''});
    try {
      const process=kind==='工序验收';
      const fields=process?['process','stage']:['handoff_scope','completed','punch_list'];
      if (['title','location',...fields].some(key=>!form[key].trim())) throw new Error('请填写必填的任务信息');
      const details={};
      fields.forEach(key=>{details[key]=form[key].trim();});
      if (!process) {
        if (!people[receiver]) throw new Error('请指定接收人');
        details.receiver=people[receiver].id;
      }
      const {id}=await api.request('tasks',{kind,project:projects[project].id,details,title:form.title,
        location:form.location,instruction:form.instruction,deadline:date+'T'+time+':00+08:00'});
      this.setData({ready:false});
      wx.redirectTo({url:'/pages/task/task?id='+id,fail:()=>wx.reLaunch({url:'/pages/home/home'})});
    } catch (error) { this.setData({error:error.message}); wx.pageScrollTo({scrollTop:0}); }
    finally { this.setData({busy:false}); }
  }
});
