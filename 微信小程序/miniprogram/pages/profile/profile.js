const { navigationInset,navItems } = require('../../utils/layout');
const api = require('../../utils/api');
const { formatDate } = require('../../utils/tasks');
Page({
  data:{ headerInset:64,navItems, name:'',tenant:'',avatar:'工',project:'',monthly:0,closureRate:'—',version:'',notes:'',items:[],mode:'',message:'',current:'',password:'',busy:false,error:'' },
  onLoad() { this.setData({headerInset:navigationInset()}); },
  async onShow() {
    try {
      const [session,work,feedback]=await Promise.all([api.request('session'),api.request('workspace'),api.request('feedback')]);
      const month = formatDate(Date.now()).slice(0,7);
      const closed = work.tasks.filter(task=>task.status==='已销项');
      this.setData({name:session.user.name,tenant:session.user.tenant,avatar:session.user.name.slice(0,1),
        project:work.projects.length===1?work.projects[0].name:'',
        monthly:closed.filter(task=>['质量检查','安全检查'].includes(task.kind) && formatDate(task.changed_at).slice(0,7)===month).length,
        closureRate:work.tasks.length?(100*closed.length/work.tasks.length).toFixed(1)+'%':'—',version:work.settings.mobile_version,
        notes:work.settings.mobile_notes,items:feedback.items.map(item=>({...item,date:formatDate(item.created_at)}))});
    } catch (error) { this.setData({error:error.message}); }
  },
  switchMode(event) {
    const mode=event.currentTarget.dataset.mode;
    this.setData({mode:mode===this.data.mode?'':mode,error:'',current:'',password:''});
  },
  chooseTab(event) {
    const tab=event.currentTarget.dataset.tab;
    if (tab!=='我的') wx.reLaunch({url:'/pages/home/home?scope='+encodeURIComponent(tab)});
  },
  attendance() { wx.navigateTo({url:'/pages/attendance/attendance'}); },
  edit(event) { this.setData({[event.currentTarget.dataset.key]:event.detail.value}); },
  async save() {
    if (this.data.busy) return;
    const {mode,message,current,password}=this.data;
    this.setData({busy:true,error:''});
    try {
      if (mode==='feedback') {
        if (!message.trim()) throw new Error('请填写反馈内容');
        await api.request('feedback',{message});
        this.setData({message:''});
        await this.onShow();
      } else {
        if (!current.trim() || password.trim().length<10) throw new Error('请填写当前密码，新密码至少 10 个字符');
        await api.request('password',{current,password});
        this.setData({mode:'',current:'',password:''});
      }
      wx.showToast({title:'已保存'});
    } catch (error) { this.setData({error:error.message}); }
    finally { this.setData({busy:false}); }
  },
  async logout() {
    if (this.data.busy) return;
    this.setData({error:'',busy:true});
    try {
      await api.request('logout',{});
    } catch (error) {
      if (error.status!==401) wx.showToast({title:'网络异常，已退出本机登录',icon:'none'});
    } finally {
      const active=api.hasSession();
      api.clearSession();
      if (active) wx.reLaunch({url:'/pages/login/login'});
      this.setData({busy:false});
    }
  }
});
