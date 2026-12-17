const { navigationInset } = require('../../utils/layout');
const api = require('../../utils/api');
const { available } = require('../../utils/tasks');
const maxPhoto = 4 * 1024 * 1024;
const outcomes = ['合格','不合格'];
const displayOutcomes = ['合格','记录问题'];

function readPhoto(path) {
  if (!path) return Promise.resolve(null);
  return new Promise((resolve,reject) => {
    wx.getFileSystemManager().readFile({ filePath:path,encoding:'base64', success:result=>resolve(result.data),
      fail:()=>reject(new Error('照片读取失败，请重新选择')) });
  });
}
Page({
  data:{ headerInset:64, id:'', action:'',label:'',version:0,ready:false,busy:false,error:'',measurement:false,
    showTolerance:false,points:[{index:0,value:''},{index:1,value:''},{index:2,value:''}],tolerance:'',
    note:'',photoPath:'',checks:[],displayOutcomes,title:'',location:'',screenTitle:'现场处理',submitText:'提交',
    household:false,hasIssue:false,hasHotspot:false,selectedCount:0,showNote:false,stale:false },
  async onLoad(options) {
    this.setData({headerInset:navigationInset()});
    const {id,action} = options;
    if (!/^[1-9]\d{0,14}$/.test(id || '')) {
      this.setData({error:'任务编号无效'});
      return;
    }
    try {
      const [session,result]=await Promise.all([api.request('session'),api.request('tasks/'+id)]);
      const task=result.task;
      const actions=available(task,session.user);
      const household=action==='house_check' && task.kind==='分户查验' && (task.checklist || []).length &&
        actions.some(item=>item[0]==='pass');
      const permission=household ? ['house_check','提交本户查验档案'] : actions.find(item=>item[0]===action);
      if (!permission) throw new Error('任务状态已更新，请返回详情');
      const checks=(household || ['pass','issue','handover_receive'].includes(action)) ?
        task.checklist.map((label,index)=>({label,index,value:''})) : [];
      const original=result.history.find(event=>event.action==='实测登记' && event.measurements);
      const measurement=['measure','remeasure'].includes(action);
      this.setData({id,action,label:permission[1],version:task.version,
        measurement,showTolerance:action==='measure',checks,ready:true,household:Boolean(household),title:task.title,
        location:task.location,tolerance:action==='remeasure' && original?String(JSON.parse(original.measurements).tolerance):'',
        screenTitle:measurement?'现场实测录入':household?'移动分户查验':checks.length?'逐项核验':permission[1],
        hasIssue:action==='issue' && !checks.length,showNote:action==='remeasure',
        submitText:checks.length?'请完成逐项核验':measurement?'保存实测':permission[1]});
    } catch (error) { this.setData({error:error.message}); }
  },
  back() {
    wx.navigateBack({fail:()=>wx.reLaunch({url:'/pages/home/home'})});
  },
  edit(event) {
    const key=event.currentTarget.dataset.key;
    this.setData({[key]:event.detail.value});
    if (key==='tolerance') this.updatePoints();
  },
  point(event) {
    this.setData({['points['+event.currentTarget.dataset.index+'].value']:event.detail.value});
    this.updatePoints();
  },
  updatePoints() {
    const tolerance=Number(this.data.tolerance);
    const points=this.data.points.map(point=>({...point,hot:tolerance>0 && point.value!=='' && Math.abs(Number(point.value))>tolerance}));
    const hasHotspot=points.some(point=>point.hot);
    this.setData({points,hasHotspot,submitText:this.data.showTolerance ?
      hasHotspot?'保存实测并下发爆点整改':'保存实测':'提交复测结果'});
  },
  check(event) {
    this.setData({['checks['+event.currentTarget.dataset.index+'].value']:outcomes[Number(event.detail.value)]});
    const checks=this.data.checks;
    const selectedCount=checks.filter(item=>item.value).length;
    const hasIssue=checks.some(item=>item.value==='不合格');
    const submitText=this.data.action==='handover_receive' ?
      (hasIssue?'退回移交':'确认接收') : (hasIssue?'提交不合格结论':'提交合格结论');
    this.setData({selectedCount,hasIssue,submitText:selectedCount===checks.length?submitText:'请完成逐项核验'});
  },
  toggleNote() { this.setData({showNote:!this.data.showNote}); },
  choosePhoto() {
    if (this.data.busy) return;
    wx.chooseMedia({ count:1,mediaType:['image'],sourceType:['album','camera'],sizeType:['compressed'],
      success:result=>{
        const file=result.tempFiles[0];
        if (!file) return;
        if (file.size>maxPhoto) {
          if (!wx.compressImage) return this.showProblem('照片最多 4 MB，请选择较小的照片');
          this.setData({busy:true,error:''});
          wx.compressImage({src:file.tempFilePath,quality:55,
            success:({tempFilePath})=>wx.getFileSystemManager().getFileInfo({
              filePath:tempFilePath,
              success:info=>{
                if (info.size>maxPhoto) this.showProblem('压缩后仍超过 4 MB，请选择较小的照片');
                else this.setData({photoPath:tempFilePath});
              },
              fail:()=>this.showProblem('照片读取失败，请重新选择'),
              complete:()=>this.setData({busy:false})
            }),
            fail:()=>{ this.setData({busy:false}); this.showProblem('照片压缩失败，请选择较小的照片'); }
          });
          return;
        }
        this.setData({photoPath:file.tempFilePath,error:''});
      },
      fail:error=>{
        if (!String(error.errMsg).includes('cancel')) this.showProblem('无法打开相机或相册，请检查微信权限');
      }
    });
  },
  removePhoto() { if (!this.data.busy) this.setData({photoPath:''}); },
  showProblem(error) {
    this.setData({error});
    wx.pageScrollTo({scrollTop:0});
  },
  async save() {
    const {ready,busy,action,id,version,note,measurement,points,tolerance,photoPath,checks}=this.data;
    if (!ready || busy || this.data.stale) return;
    this.setData({busy:true,error:''});
    try {
      if (checks.some(entry=>!entry.value)) throw new Error('请逐项选择检查结论');
      let actualAction=action;
      if (checks.length) {
        const failed=checks.some(entry=>entry.value==='不合格');
        actualAction=action==='handover_receive' ? (failed?'handover_return':'handover_receive') : (failed?'issue':'pass');
      }
      if (!['pass','measure','handover_receive'].includes(actualAction) && !note.trim()) throw new Error('请填写处理说明');
      const data={action:actualAction,version,note};
      if (checks.length) data.checks=checks.map(entry=>entry.value);
      if (measurement) {
        const raw=points.map(point=>point.value.trim());
        if (raw.some(value=>!value || !Number.isFinite(Number(value)) || Math.abs(Number(value))>10000)) throw new Error('请填写三个有效测点，偏差绝对值不超过 10000 mm');
        data.points=raw.map(Number);
        if (action==='measure') {
          data.tolerance=Number(tolerance);
          if (!data.tolerance || data.tolerance<0 || data.tolerance>1000) throw new Error('允许偏差应大于 0 且不超过 1000 mm');
        }
      }
      data.photo=await readPhoto(photoPath);
      await api.request('tasks/'+id,data);
      this.setData({ready:false});
      wx.showToast({title:'记录已保存'});
      this.back();
    } catch (error) {
      if ([403,404,409].includes(error.status)) this.setData({stale:true});
      this.showProblem(error.message);
    }
    finally { this.setData({busy:false}); }
  }
});
