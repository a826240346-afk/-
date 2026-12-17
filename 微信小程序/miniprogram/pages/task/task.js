const { navigationInset } = require('../../utils/layout');
const api = require('../../utils/api');
const sync = require('../../utils/sync');
const tasks = require('../../utils/tasks');
Page({
  data:{ headerInset:64, id:'',busy:true,error:'',task:null,actions:[],recordFields:[],events:[],screenTitle:'任务详情',
    showEvidence:false,photoCount:0,beforePhoto:{},afterPhoto:{},rectification:'' },
  onLoad(options) { this.setData({id:options.id || '',headerInset:navigationInset()}); },
  onShow() { sync.startSync(this); },
  onHide() { sync.stopSync(this); },
  onUnload() { sync.stopSync(this); },
  load(quiet = false) {
    const id=this.data.id;
    if (!/^[1-9]\d{0,14}$/.test(id)) {
      this.setData({busy:false,error:'任务编号无效'});
      return;
    }
    return sync.refresh(this,quiet===true,()=>Promise.all([api.request('session'),api.request('tasks/'+id)]));
  },
  onSyncAccessLost() {
    this.syncSnapshot=null;
    this.setData({task:null,actions:[],recordFields:[],events:[],beforePhoto:{},afterPhoto:{},rectification:''});
  },
  applySnapshot([session,result]) {
    const task=tasks.decorate(result.task);
    const events=result.history.map(event=>{
      const measurement=event.measurements ? JSON.parse(event.measurements) : null;
      return { ...event,time:tasks.formatDate(event.occurred_at),measurement,
        measuredText:measurement ? measurement.points.map((point,index)=>'A'+(index+1)+' '+point+' mm').join(' / ') : '' };
    });
    const allowed=tasks.available(task,session.user);
    const house=task.kind==='分户查验';
    const measure=task.kind==='实测实量';
    const photos=events.filter(event=>event.has_photo);
    const before=photos.find(event=>event.action==='登记问题' || event.action==='实测登记');
    const after=photos.slice().reverse().find(event=>event.action==='提交整改' || event.action==='实测复测');
    const response=events.slice().reverse().find(event=>event.action==='提交整改' || event.action==='实测复测');
    let actions=allowed.map(([name,label])=>({name,label}));
    if (task.checklist.length && allowed.some(([name])=>name==='pass')) {
      actions=[house ? {name:'house_check',label:'开始分户查验'} : {name:'pass',label:'开始逐项检查'}];
    } else if (task.checklist.length && allowed.some(([name])=>name==='handover_receive')) {
      actions=[{name:'handover_receive',label:'逐项核验移交'}];
    }
    this.setData({task,actions,recordFields:tasks.fields(task),events,
      screenTitle:measure?'现场实测录入':house?'移动分户查验':task.kind==='工序验收'?'移动工序报验':task.kind,
      showEvidence:Boolean(before || after || response),
      photoCount:photos.length,beforePhoto:before?{id:before.id,clock:before.time.slice(-5)}:{},
      afterPhoto:after?{id:after.id,clock:after.time.slice(-5)}:{},rectification:response?response.note:''});
  },
  back() {
    wx.navigateBack({fail:()=>wx.reLaunch({url:'/pages/home/home'})});
  },
  useAction(event) {
    wx.navigateTo({url:'/pages/submit/submit?id='+this.data.id+'&action='+event.currentTarget.dataset.action});
  },
  async preview(event) {
    const id=event.currentTarget.dataset.id;
    if (!id) return;
    try {
      const file=await api.getPhoto(id);
      wx.previewImage({urls:[file]});
    } catch (error) { api.showError(error); }
  }
});
