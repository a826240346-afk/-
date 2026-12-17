// Run with Node 18+ from any directory. All writes use a temporary SQLite database.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const dir=fs.mkdtempSync('/tmp/smart-mini-test-');
const mini=path.resolve(__dirname,'../微信小程序/miniprogram');
let child,responseOrigin,registered,screen;
const storage=new Map();
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WZcoAAAAASUVORK5CYII=';
global.Page=config=>{registered=config;};
global.wx={
 getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),pageScrollTo(){},
 getStorageSync:key=>storage.get(key),
 setStorageSync:(key,value)=>storage.set(key,value),
 removeStorageSync:key=>storage.delete(key),
 reLaunch:({url})=>{screen=url;},
 redirectTo:({url})=>{screen=url;},
 navigateBack:()=>{screen='back';},
 showToast(){},
 previewImage(){},
 request(options) {
   fetch(options.url,{method:options.method,headers:{...options.header,Origin:'https://servicewechat.com'},
     ...(options.method==='POST'?{body:JSON.stringify(options.data)}:{})}).then(async response=>{
       options.success({statusCode:response.status,data:await response.json()});
     }).catch(options.fail);
 },
 chooseMedia:opts=>opts.success({tempFiles:[{tempFilePath:'fixture.png',size:5*1024*1024}]}),
 compressImage:opts=>opts.success({tempFilePath:'/compressed.png'}),
 getFileSystemManager:()=>({
   readFile:options=>options.success({data:png}),
   getFileInfo:opts=>{opts.success({size:64});opts.complete();}
 }),
 downloadFile:opts=>fetch(opts.url,{headers:opts.header}).then(async response=>{
   const bytes=Buffer.from(await response.arrayBuffer());
   const tempFilePath=path.join(dir,'photo.png');
   fs.writeFileSync(tempFilePath,bytes);
   opts.success({statusCode:response.status,tempFilePath});
 }).catch(opts.fail)
};

function loadPage(name) {
 const file=path.join(mini,'pages',name,name+'.js');
 delete require.cache[require.resolve(file)];
 require(file);
 return {...registered,data:structuredClone(registered.data),setData(patch){
   for(const [key,value] of Object.entries(patch)) {
     const parts=key.replaceAll('[','.').replaceAll(']','').split('.');
     let item=this.data;
     for (const part of parts.slice(0,-1)) item=item[part];
     item[parts.at(-1)]=value;
   }
 }};
}

(async()=>{
 child=spawn('python3',[path.resolve(__dirname,'../server.py'),'--port','0','--database',path.join(dir,'sandbox.sqlite3')],{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 responseOrigin=await new Promise((resolve,reject)=>{
   child.stdout.once('data',chunk=>resolve(chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]));
   child.once('exit',code=>reject(Error('server exit '+code)));
 });
 require(path.join(mini,'config')).apiOrigin=responseOrigin;
 async function post(route,body,expected=200,headers={}) {
   const response=await fetch(responseOrigin+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
   const result=await response.json();
   assert.equal(response.status,expected,JSON.stringify(result));
   return {body:result,cookie:response.headers.get('set-cookie')};
 }
 const {cookie}=await post('setup',{account:'test-admin',password:'admin-123456789',name:'主管',tenant:'试用企业',project:'测试工地'},201);
 const manager={Cookie:cookie.split(';')[0]};
 const {body:staff}=await post('users',{account:'field-one',password:'emp-123456789',name:'巡检员'},201,manager);
 const {body:template}=await post('templates',{kind:'质量检查',name:'基础检查',items:['表面检查']},200,manager);
 await post('mobile/login',{account:'test-admin',password:'admin-123456789'},403);
 await post('users',{account:'forbidden',password:'invalid-user-123',name:'越权失败'},403,{...manager,Origin:'https://servicewechat.com'});
 const {body:{id}}=await post('tasks',{project:1,assignee:staff.id,title:'现场巡检测试',kind:'质量检查',location:'二层',
   deadline:new Date(Date.now()+3600000).toISOString(),template:template.id,template_version:0},201,manager);

 const api=require(path.join(mini,'utils/api'));
 await assert.rejects(api.changeServer('http://public.example.com'),/HTTPS/);
 await assert.rejects(api.changeServer('http://192.168.1.1:8766/demo'),/路径/);
 assert.equal(await api.changeServer(responseOrigin+'/'),responseOrigin);
 const application=loadPage('registration');
 application.setData({name:'项目主管',tenant:'测试企业',project:'南区',contact:'13600001234'});
 await application.submit();
 assert.equal(application.data.status,'待审核',application.data.error);
 await post('platform/applications/1',{decision:'reject',reply:'请补材料'},200,manager);
 await application.submit();
 assert.equal(application.data.status,'已退回');
 assert.equal(application.data.reply,'请补材料');
 const login=loadPage('login');
 login.onLoad({});
 login.setData({account:'field-one',password:'emp-123456789'});
 await login.signIn();
 assert.equal(screen,'/pages/home/home',login.data.error);
 const home=loadPage('home');
 await home.load();
 assert.equal(home.data.visibleTasks.length,1,home.data.error);
 const detail=loadPage('task');
 detail.onLoad({id:String(id)});
 await detail.load();
 assert.equal(detail.data.actions[0].name,'pass',detail.data.error);
 const submit=loadPage('submit');
 await submit.onLoad({id:String(id),action:'pass'});
 assert.equal(submit.data.checks[0].label,'表面检查');
 submit.check({currentTarget:{dataset:{index:0}},detail:{value:'1'}});
 submit.setData({note:'现场缺陷记录'});
 submit.choosePhoto();
 assert.equal(submit.data.photoPath,'/compressed.png');
 await submit.save();
 assert.equal(screen,'back',submit.data.error);
 await detail.load();
 assert.equal(detail.data.task.status,'待整改');
 const event=detail.data.events.at(-1);
 assert(event.has_photo);
 const token=storage.get('constructionSession');
 const headers={Authorization:'Bearer '+token};
 const image=await fetch(responseOrigin+'/api/photos/'+event.id,{headers});
 assert.equal(image.status,200);
 assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),png);
 assert.equal(fs.readFileSync(await api.getPhoto(event.id)).toString('base64'),png);
 assert.equal((await fetch(responseOrigin+'/api/attendance/config',{headers})).status,403);

 const baseTask={project:1,assignee:staff.id,location:'3#楼 1202',
   deadline:new Date(Date.now()+3600000).toISOString()};
 const {body:homeCheck}=await post('tasks',{...baseTask,title:'1202 查验',
   kind:'分户查验',details:{building:'3#楼',unit:'一单元',room:'1202',layout:'B2'}},201,manager);
 const house=loadPage('task');
 house.onLoad({id:String(homeCheck.id)});
 await house.load();
 assert.equal(house.data.actions[0].name,'house_check',house.data.error);
 const household=loadPage('submit');
 await household.onLoad({id:String(homeCheck.id),action:'house_check'});
 assert.equal(household.data.checks.length,4,household.data.error);
 for(const index of [0,1,2,3]) household.check({currentTarget:{dataset:{index}},detail:{value:index===1?'1':'0'}});
 assert.equal(household.data.selectedCount,4);
 assert.equal(household.data.hasIssue,true);
 household.setData({note:'门窗闭合待处理'});
 await household.save();
 await house.load();
 assert.equal(house.data.task.status,'待整改');
 assert.equal(house.data.events.at(-1).spec.checklist[1].result,'不合格');
 const {body:sizing}=await post('tasks',{...baseTask,title:'墙面垂直度',kind:'实测实量'},201,manager);
 const measure=loadPage('submit');
 await measure.onLoad({id:String(sizing.id),action:'measure'});
 measure.edit({currentTarget:{dataset:{key:'tolerance'}},detail:{value:'4'}});
 for(const [index,value] of ['1','-1','6'].entries()) measure.point({currentTarget:{dataset:{index}},detail:{value}});
 assert.equal(measure.data.hasHotspot,true);
 assert.equal(measure.data.points[2].hot,true);
 await measure.save();
 const measuredDetail=loadPage('task');
 measuredDetail.onLoad({id:String(sizing.id)});
 await measuredDetail.load();
 assert.equal(measuredDetail.data.task.status,'待整改');
 assert.equal(measuredDetail.data.events.at(-1).measurement.hotspots,1);
 const report=loadPage('new-task');
 await report.onLoad({kind:'工序验收'});
 report.setData({'form.title':'报验接口验证','form.location':'一层','form.process':'钢筋绑扎','form.stage':'北区'});
 await report.save();
 assert.match(screen,/\/pages\/task\/task\?id=/,report.data.error);

 const stale=loadPage('submit');
 await stale.onLoad({id:String(id),action:'rectify'});
 stale.setData({note:'旧窗口提交'});
 await post('tasks/'+id,{action:'rectify',version:1,note:'已在网页整改'},200,headers);
 await stale.save();
 assert.equal(stale.data.stale,true,stale.data.error);
 await post('tasks/'+id,{action:'close',version:2,note:'已销项'},200,manager);
 await home.load();
 assert.equal(home.data.visibleTasks.some(t=>t.id===id),false);
 const {body:second}=await post('projects',{name:'西区'},201,manager);
 await home.load();
 home.pickProject({detail:{value:'2'}});
 assert.equal(home.data.pending,0);
 assert.equal(home.data.project,'西区');
 const {body:receiver}=await post('users',{account:'receiver',password:'receive-123456',name:'接收人员'},201,manager);
 const request=loadPage('new-task');
 await request.onLoad({kind:encodeURIComponent('工作面移交'),project:String(second.id)});
 assert.equal(request.data.projects[request.data.project].id,second.id,request.data.error);
 const {body:check}=await post('templates',{kind:'工作面移交',name:'接收核验',items:['设施完整']},200,manager);
 const {body:handover}=await post('tasks',{...baseTask,title:'楼栋移交',kind:'工作面移交',template:check.id,
  details:{completed:'已完成',punch_list:'无',handoff_scope:'北栋',receiver:receiver.id}},201,manager);
 await post('tasks/'+handover.id,{action:'handover_submit',version:0,note:'申请接收'},200,headers);
 const {body:acceptance}=await post('tasks',{...baseTask,title:'交付查验',kind:'承接查验',
  details:{acceptance_round:2,acceptance_scope:'商业区域',delivery_to:'物业公司'}},201,manager);
 const approved=loadPage('submit');
 await approved.onLoad({id:String(acceptance.id),action:'pass'});
 for(const {index} of approved.data.checks) approved.check({currentTarget:{dataset:{index}},detail:{value:'0'}});
 await approved.save();
 const accept=loadPage('task');
 accept.onLoad({id:String(acceptance.id)});
 await accept.load();
 assert.equal(accept.data.task.status,'待交付',approved.data.error);
 assert.equal(accept.data.recordFields.find(f=>f.label==='接收单位').value,'物业公司');
 const {body:device}=await post('attendance/devices',{project:1,name:'正门',mode:'both'},200,manager);
 for(const [employee_code,user_id] of [['001',staff.id],['002',receiver.id]]) {
   await post('attendance/bindings',{project:1,employee_code,user_id},200,manager);
 }
 const day=new Date(Date.now()+8*3600000-86400000).toISOString().slice(0,10);
 for(const [event_id,employee_code,direction,hour] of [['1','001','in','08'],['2','001','out','11'],['3','002','in','13']]) {
   await post('attendance/events',{event_id,employee_code,direction,occurred_at:day+'T'+hour+':00:00+08:00'},200,{Authorization:'Bearer '+device.token});
 }
 const hours=loadPage('attendance');
 hours.onLoad();
 await hours.load();
 assert.equal(hours.data.count,2,hours.data.error);
 assert.equal(hours.data.hours,'03:00:00');
 assert.equal(hours.data.days,1);
 assert.equal(hours.data.issues.length,0);
 hours.setData({start:'2020-01-01'});
 hours.search();
 assert.match(hours.data.rangeError,/31/);
 const profile=loadPage('profile');
 await profile.onShow();
 profile.setData({mode:'feedback',message:'显示建议'});
 await profile.save();
 assert.equal(profile.data.items[0].message,'显示建议',profile.data.error);
 profile.setData({mode:'password',current:'emp-123456789',password:'changed-pass-123'});
 await profile.save();
 assert.equal(profile.data.error,'');
 await profile.logout();
 assert.equal(screen,'/pages/login/login');
 assert.equal((await fetch(responseOrigin+'/api/workspace',{headers})).status,401);
 await api.login('field-one','changed-pass-123');
 await profile.logout();
 await api.login('receiver','receive-123456');
 const attendance=loadPage('attendance');
 attendance.onLoad();
 await attendance.load();
 assert.equal(attendance.data.count,1);
 assert.equal(attendance.data.issues.length,1);
 assert.equal(attendance.data.hours,'00:00:00');
 const hand=loadPage('submit');
 await hand.onLoad({id:String(handover.id),action:'handover_receive'});
 assert.equal(hand.data.checks.length,1,hand.data.error);
 hand.check({currentTarget:{dataset:{index:0}},detail:{value:'1'}});
 hand.setData({note:'设备不齐全'});
 await hand.save();
 const handResult=await api.request('tasks/'+handover.id);
 assert.equal(handResult.task.status,'待整改',hand.data.error);
 assert.equal(handResult.history.at(-1).spec.checklist[0].result,'不合格');
 const previous=wx.request;
 wx.request=opts=>opts.fail();
 await profile.logout();
 assert.equal(api.hasSession(),false);
 wx.request=previous;
 await api.login('receiver','receive-123456');
 const other=responseOrigin.replace('127.0.0.1','127.0.0.2');
 wx.request=opts=>{
   assert.equal(opts.header,undefined);
   opts.success({statusCode:200,data:{user:null,setup:false}});
 };
 await api.changeServer(other);
 assert.equal(api.hasSession(),false);
 wx.request=previous;
 await api.changeServer(responseOrigin);
 await api.login('receiver','receive-123456');
 await post('logout',{},200,{Authorization:'Bearer '+storage.get('constructionSession')});
 await assert.rejects(api.request('workspace'),e=>e.status===401);
 assert.equal(api.hasSession(),false);
 const sync=require(path.join(mini,'utils/sync'));
 let finish;
 const page={data:{busy:false},applySnapshot:value=>{page.value=value;}};
 const outdated=sync.refresh(page,true,()=>new Promise(resolve=>{finish=resolve;}));
 sync.stopSync(page);
 page.syncVisible=true;
 await sync.refresh(page,true,async()=>'新数据');
 finish('过期数据');
 await outdated;
 assert.equal(page.value,'新数据');
 console.log('通过企业申请、登录、项目筛选、核验与整改、照片、实测、工作面移交、承接待交付、个人考勤隔离、退出与过期重登。');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
 if(child?.exitCode===null) await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
 fs.rmSync(dir,{recursive:true,force:true});
});
