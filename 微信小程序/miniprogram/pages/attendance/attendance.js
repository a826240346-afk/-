const api = require('../../utils/api');
const sync = require('../../utils/sync');
const { formatDate } = require('../../utils/tasks');
const day = 86400000;
const date = offset => formatDate(Date.now()+offset*day).slice(0,10);
const duration = seconds => [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
  .map(part=>String(part).padStart(2,'0')).join(':');
const all = {id:0,name:'全部项目'};

Page({
  data:{busy:true,error:'',rangeError:'',start:'',end:'',project:0,projects:[all],loaded:false,
    summary:'',hours:'',days:0,count:0,daily:[],events:[],issues:[],tab:'按日汇总'},
  onLoad() {
    const start=date(-6),end=date(0);
    this.query={start,end,project:0};
    this.setData({start,end});
  },
  onShow() { sync.startSync(this); },
  onHide() { sync.stopSync(this); },
  onUnload() { sync.stopSync(this); },
  onPullDownRefresh() { this.load().finally(()=>wx.stopPullDownRefresh()); },
  load(quiet=false) {
    const {start,end,project}=this.query;
    const path='attendance/me?start='+start+'&end='+end+(project?'&project='+project:'');
    return sync.refresh(this,quiet===true,()=>api.request(path));
  },
  pick(event) {
    const key=event.currentTarget.dataset.key;
    const value=event.detail.value;
    this.setData({[key]:key==='project'?Number(value):value,rangeError:''});
  },
  search() {
    const {start,end,projects,project}=this.data;
    const span=Date.parse(end)-Date.parse(start);
    if (!Number.isFinite(span) || span<0 || span>=31*day) {
      this.setData({rangeError:'请按先后顺序选择日期，最多查询 31 天'});
      return;
    }
    this.query={start,end,project:projects[project].id};
    this.setData({loaded:false,rangeError:'',tab:'按日汇总'});
    this.syncSnapshot=null;
    sync.startSync(this);
  },
  changeTab(event) { this.setData({tab:event.currentTarget.dataset.tab}); },
  onSyncAccessLost() {
    this.syncSnapshot=null;
    this.setData({loaded:false,projects:[all],project:0,daily:[],issues:[],events:[]});
    this.query.project=0;
  },
  applySnapshot(report) {
    const {start,end,project}=this.query;
    const projects=[all,...report.projects];
    const names=new Map(projects.map(p=>[p.id,p.name]));
    const selected=this.data.projects[this.data.project].id;
    const passage=(row,index)=>({index,project:names.get(row.project_id),
      time:formatDate(row.happened*1000)+':'+String(row.happened%60).padStart(2,'0'),
      direction:row.direction==='in'?'进场':'出场',reason:row.reason||''});
    this.setData({loaded:true,summary:(names.get(project)||all.name)+' · '+start+' 至 '+end,projects,
      project:Math.max(0,projects.findIndex(p=>p.id===selected)),count:report.event_count,
      hours:duration(report.daily.reduce((total,row)=>total+row.seconds,0)),
      days:new Set(report.daily.map(row=>row.day)).size,
      daily:report.daily.map((row,index)=>({...row,index,project:names.get(row.project_id),time:duration(row.seconds)})),
      issues:report.exceptions.map(passage),events:report.events.map(passage)});
  }
});
