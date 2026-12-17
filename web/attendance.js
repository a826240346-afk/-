'use strict';

let attendanceData;
let shownKey;
const directionNames = {in:'进场',out:'出场',both:'双向'};
const attendanceDates = value => new Date(value+8*3600000).toISOString().slice(0,10);
const gateTime = new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium',hourCycle:'h23'
});

function gateDuration(seconds) {
  return [Math.floor(seconds/3600),Math.floor(seconds%3600/60),seconds%60]
    .map(value=>String(value).padStart(2,'0')).join(':');
}

function attendanceProjects() {
  return attendanceData.config.projects.map(project=>[project.id,project.name]);
}

function attendancePageTable(main,id,headers,data,empty) {
  designTable(main.querySelector('#'+id+' table'),headers,data,empty);
}

function attendanceAction(label,action,id) {
  return `<button type="button" class="btn" data-id="${id}" data-action="attendance-${action}">${label}</button>`;
}

function showBindings(main,bindings) {
  const search = main.querySelector('#attendance-search');
  const update = () => {
    const term = search.value.trim().toLowerCase();
    const rows = bindings.filter(b=>[b.name,b.account,b.employee_code].some(value=>value.toLowerCase().includes(term)));
    attendancePageTable(main,'attendance-bindings',['闸机员工编号','员工','登录账号','操作'],rows.map(binding=>[
      escape(binding.employee_code),escape(binding.name),escape(binding.account)+(binding.enabled?'':' '+badge('停用')),
      `<div class="actions">${attendanceAction('更正关联','replace',binding.index)}${attendanceAction('解除关联','unlink',binding.index)}</div>`
    ]),term?'未找到匹配的员工':'尚未关联员工编号');
  };
  search.oninput = update;
  update();
}

function drawAttendance(main,config,report,query) {
  const projectId = Number(query.project);
  const projectName = config.projects.find(p=>p.id===projectId).name;
  const devices = config.devices.filter(device=>device.project_id===projectId);
  const bindings = config.bindings.map((row,index)=>({...row,index})).filter(binding=>binding.project_id===projectId);
  const account = new Map(bindings.map(b=>[b.user_id,b.account]));
  const summaries = new Map();
  for (const row of report.daily) {
    const entry = summaries.get(row.user_id) || {name:row.name,seconds:0,days:0};
    entry.days += 1;
    entry.seconds += row.seconds;
    summaries.set(row.user_id,entry);
  }
  const counters = [
    ['有完整通行记录的员工',summaries.size+' 人'],
    ['累计在场时长',gateDuration(report.daily.reduce((seconds,row)=>seconds+row.seconds,0))],
    ['原始通行记录',report.event_count+' 条'],
    ['待核对',report.exceptions.length+' 条']
  ];
  const cards = counters.map(([label,value])=>`<article class="metric"><span>${label}</span><strong>${value}</strong></article>`).join('');
  const wrapped = id => `<div class="attendance-table" id="${id}">${makeTable()}</div>`;
  const actions = `${button('新增闸机','attendance-device')}${button('关联员工编号','attendance-bind')}${button('批量导入员工','attendance-import','primary')}`;
  const secret = shownKey?.project===projectId ? `<section class="panel">
    <div class="panel-head"><h2>闸机接入密钥</h2>${button('收起密钥','attendance-forget')}</div>
    <label>仅在创建或更换时显示<input readonly value="${escape(shownKey.token)}"></label>
    <p class="layout-note">接收地址 ${escape(location.origin)}/api/attendance/events</p>
  </section>` : '';
  main.innerHTML = `<section class="panel">
    <div class="panel-head"><h2>工地通行与在场时长</h2><div class="actions">${button('导出员工时长 CSV','attendance-export')}${actions}</div></div>
    <form class="form-grid attendance-filters">
      ${select('考勤项目','project',config.projects.map(project=>[project.id,project.name]),query.project)}
      ${input('开始日期','start',`type="date" required max="${attendanceDates(Date.now())}" value="${escape(query.start)}"`)}
      ${input('结束日期','end',`type="date" required max="${attendanceDates(Date.now())}" value="${escape(query.end)}"`)}
      <div class="form-actions"><button class="btn primary" type="submit">查询考勤</button></div>${errorBox()}
    </form><p class="layout-note">北京时间，每次最多查询 31 天。跨日时长按天拆分。</p>
    ${report.error ? `<p class="form-error" role="alert">${escape(report.error)}</p>` :
      `<p class="layout-note">当前结果 · ${escape(projectName)} · ${escape(query.start)} 至 ${escape(query.end)}</p>`}
  </section>${secret}${report.error?'':`<div class="cards">${cards}</div>
  ${sectionCard('员工在场时长',wrapped('attendance-totals'))}
  ${sectionCard('员工每日记录',wrapped('attendance-daily'))}
  ${sectionCard('待核对记录',wrapped('attendance-exceptions'))}
  ${report.supplements.length ? sectionCard('人工补录', '<p class="layout-note">原始进出记录优先。闸机补传后，已配对或存在冲突的补录自动停止计时。</p>'+wrapped('attendance-supplements')):''}
  ${sectionCard('通行明细（最近 200 条）',wrapped('attendance-raw'))}`}
  ${sectionCard('闸机管理',wrapped('attendance-devices'))}
  ${sectionCard('已关联员工编号',input('查找员工','employee_search','id="attendance-search" type="search" placeholder="姓名、账号或闸机员工编号"')+wrapped('attendance-bindings'))}`;

  main.querySelector('[data-action="attendance-export"]').disabled = !report.daily.length;
  attendancePageTable(main,'attendance-totals',['员工','登录账号','有记录天数','在场时长'],[...summaries.entries()].map(([id,item])=>[
    escape(item.name),escape(account.get(id)),item.days,gateDuration(item.seconds)
  ]),'暂无完整的进出记录');
  attendancePageTable(main,'attendance-daily',['日期','员工','登录账号','有效通行段','其中补录','在场时长'],report.daily.map(item=>[
    item.day,escape(item.name),escape(account.get(item.user_id)),item.visits,item.manual,gateDuration(item.seconds)
  ]),'暂无员工每日记录');
  const punchColumns = row => [
    gateTime.format(row.happened*1000),escape(row.name || '—'),escape(row.employee_code),
    directionNames[row.direction],escape(row.device)
  ];
  const punchHeadings = ['通行时间','员工','闸机员工编号','方向','设备'];
  attendancePageTable(main,'attendance-exceptions',[...punchHeadings,'原因','操作'],report.exceptions.map(row=>[
    ...punchColumns(row),escape(row.reason),!row.user_id ? attendanceAction('关联员工','link-event',row.id) :
      row.can_supplement ? attendanceAction(row.direction==='in'?'补录出场':'补录进场','supplement',row.id) : '—'
  ]),'暂无待核对记录');
  attendancePageTable(main,'attendance-supplements',['员工','原始打卡','补录时间','操作人及原因','状态','操作'],report.supplements.map(row=>[
    escape(row.name)+' · '+escape(row.account),directionNames[row.direction]+' '+gateTime.format(row.original_time*1000),
    (row.direction==='in'?'出场 ':'进场 ')+gateTime.format(row.happened*1000),
    escape(row.actor)+' · '+escape(row.reason)+(row.revoked_at?`<br>撤销人 ${escape(row.revoked_by)} · ${escape(row.revoked_reason)}`:''),
    badge(row.revoked_at?'已撤销':row.applied?'已计入':'未计入'),row.revoked_at?'—':attendanceAction('撤销补录','revoke',row.id)
  ]),'暂无补录');
  attendancePageTable(main,'attendance-raw',punchHeadings,report.events.map(punchColumns),'尚未收到通行记录');
  attendancePageTable(main,'attendance-devices',['设备名称','通行方向','最近通行','状态','操作'],devices.map(device=>[
    escape(device.name),directionNames[device.mode],device.last_punch?gateTime.format(device.last_punch*1000):'暂无打卡',badge(device.active?'启用':'停用'),
    `<div class="actions"><button type="button" class="btn" data-device="${device.id}" data-operation="${device.active?'pause':'resume'}" data-action="attendance-manage">${device.active?'停用':'启用'}</button>
    <button type="button" class="btn" data-device="${device.id}" data-operation="rotate" data-action="attendance-manage">更换密钥</button></div>`
  ]),'尚未登记闸机');
  showBindings(main,bindings);

  formSubmit(main.querySelector('form'),async fields=>{
    const [next,fresh] = await Promise.all([api('attendance/report?'+new URLSearchParams(fields)),api('attendance/config')]);
    if (attendanceData?.main!==main || !main.isConnected) return;
    if (Number(fields.project)!==projectId) shownKey=null;
    attendanceData = {main,config:fresh,report:next,query:fields,workspaceProject:filters.project};
    drawAttendance(main,fresh,next,fields);
  });
}

async function attendancePage(request) {
  const root = mount('workbench');
  const {main,header} = setupDesktop(root,'attendance',false,'工地打卡与考勤');
  header.querySelectorAll('button:not([data-action])').forEach(control=>{control.hidden=true;});
  main.innerHTML = '<p class="empty">正在读取通行记录…</p>';
  try {
    const config = await api('attendance/config');
    if (request!==renderId) return;
    if (!config.projects.length) {
      main.innerHTML = '<p class="empty">请先在项目档案创建项目。</p>';
      return;
    }
    const previous = attendanceData?.query;
    const defaultId = config.projects.find(entry=>String(entry.id)===filters.project)?.id || config.projects[0].id;
    const savedId = attendanceData?.workspaceProject===filters.project ? previous?.project : filters.project;
    const choice = config.projects.find(entry=>String(entry.id)===String(savedId))?.id || defaultId;
    const query = {project:String(choice),start:previous?.start || attendanceDates(Date.now()-6*86400000),
      end:previous?.end || attendanceDates(Date.now())};
    const report = await api('attendance/report?'+new URLSearchParams(query)).catch(error=>{
      if (error.status!==422) throw error;
      return {error:error.message,daily:[],events:[],exceptions:[],supplements:[]};
    });
    if (request!==renderId) return;
    if (shownKey && shownKey.project!==choice) shownKey=null;
    attendanceData = {config,main,report,query,workspaceProject:filters.project};
    drawAttendance(main,config,report,query);
  } catch (error) {
    if (request===renderId) main.innerHTML = '<p class="form-error">'+escape(error.message)+'</p>';
  }
}

function openEmployeeImport() {
  const selected = attendanceData.main.querySelector('.attendance-filters [name=project]').value;
  editor.innerHTML = `<div class="panel-head"><h2 id="dialog-title">批量导入员工</h2>
    <button type="button" class="btn import-close">关闭</button></div>
    <form class="employee-import">
      <div class="import-guide">
        <div><strong>姓名和闸机员工编号必填</strong>
          <p>已有员工请填写原登录账号。新员工可留空，系统会生成账号和初始密码。</p></div>
        <a class="btn" href="/employees.xlsx" download="考勤员工导入模板.xlsx">下载 Excel 模板</a>
      </div>
      <div class="form-grid">
        ${select('考勤项目','project',attendanceProjects(),selected)}
        ${input('员工表格','roster','type="file" accept=".xlsx,.csv" required')}
      </div>
      <p class="muted">支持 Excel（.xlsx）首张工作表和 CSV，每次最多 200 人，文件不超过 2 MB。</p>
      <div class="import-info" role="status"></div>
      <div class="import-rows" hidden><table></table></div>
      ${errorBox()}
      <div class="form-actions">
        <button type="button" class="btn import-errors" hidden>下载错误清单</button>
        <button type="submit" class="btn primary">预览名单</button>
      </div>
    </form>`;
  const form = editor.querySelector('form');
  const close = editor.querySelector('.import-close');
  const project = form.elements.project;
  const roster = form.elements.roster;
  const info = form.querySelector('.import-info');
  const error = form.querySelector('.form-error');
  const list = form.querySelector('.import-rows');
  const submit = form.querySelector('[type=submit]');
  const errors = form.querySelector('.import-errors');
  let request, saving = false, needsDownload = false;
  const allowClose = () => !saving && (!needsDownload ||
    window.confirm('尚未下载初始密码，关闭后无法再次查看。确定关闭吗？'));
  close.onclick = () => { if (allowClose()) editor.close(); };
  editor.oncancel = event => { if (!allowClose()) event.preventDefault(); };
  editor.onclose = () => {
    editor.oncancel = editor.onclose = null;
    if (editor.contains(form)) editor.replaceChildren();
  };

  function resetPreview() {
    request = null;
    error.hidden = list.hidden = errors.hidden = true;
    errors.onclick = null;
    info.textContent = '';
    submit.hidden = false;
    submit.textContent = '预览名单';
  }
  form.onchange = resetPreview;

  function preview(body, {rows, revision}) {
    const labels = {create:'新增',bind:'关联',skip:'跳过',error:'错误'};
    const issues = rows.filter(r=>r.status==='error');
    info.textContent = Object.entries(labels).map(([key,label])=>
      label+' '+rows.filter(r=>r.status===key).length+' 人').join('　');
    const headings = ['行号','姓名','闸机员工编号','登录账号','处理结果'];
    designTable(list.querySelector('table'),headings,
      rows.map(r=>[r.row,escape(r.name),escape(r.employee_code),escape(r.account),
        r.message ? '<span class="import-issue">'+escape(r.message)+'</span>' : badge(labels[r.status])]));
    list.querySelectorAll('td').forEach(cell=>{ cell.dataset.label = headings[cell.cellIndex]; });
    list.hidden = false;
    list.scrollTop = 0;
    if (issues.length) {
      error.textContent = '尚未写入任何数据。请按行号修改原表，再重新选择文件。';
      error.hidden = errors.hidden = false;
      errors.onclick = () => downloadCsv('考勤员工导入错误.csv',['行号','姓名','闸机员工编号','登录账号','错误原因'],
        issues.map(r=>[r.row,r.name,r.employee_code,r.account,r.message]));
      submit.hidden = true;
    } else if (rows.every(r=>r.status==='skip')) {
      info.textContent = '所有员工均已关联，无需重复导入。';
      submit.hidden = true;
    } else {
      request = {...body,revision};
      submit.textContent = '确认导入';
    }
  }

  function complete({credentials,linked,skipped}) {
    needsDownload = credentials.length>0;
    const projectName = project.selectedOptions[0].textContent;
    form.innerHTML = `<div class="import-guide"><div><strong>${escape(projectName)} · 导入完成</strong>
      <p>新增 ${credentials.length} 人，关联已有员工 ${linked} 人，跳过 ${skipped} 人。</p></div></div>
      ${needsDownload ? '<p>请下载并妥善保管新员工初始密码，关闭后无法再次查看。请提醒员工登录后修改密码。</p><div class="form-actions"><button type="button" class="btn primary">下载新员工账号和初始密码</button></div>' : ''}`;
    if (needsDownload) form.querySelector('button').onclick = () => {
      downloadCsv('新员工初始账号.csv',['姓名','闸机员工编号','登录账号','初始密码'],
        credentials.map(r=>[r.name,r.employee_code,r.account,r.password]));
      needsDownload = false;
    };
    editor.scrollTop = 0;
    close.focus();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || submit.hidden || !form.contains(submit)) return;
    saving = Boolean(request);
    close.disabled = saving;
    roster.disabled = project.disabled = submit.disabled = true;
    submit.textContent = saving ? '正在导入，请稍候…' : '正在核对…';
    error.hidden = true;
    try {
      const file = roster.files[0];
      const format = file.name.split('.').pop().toLowerCase();
      if (!['csv','xlsx'].includes(format)) throw new Error('请上传 .xlsx 或 .csv 文件');
      if (!file.size || file.size>2*1024*1024) throw new Error('请选择非空且不超过 2 MB 的文件');
      const body = request || {project:Number(project.value),format,file:await fileBase64(file)};
      const result = await api('attendance/employees/import',body);
      if (!editor.open || !editor.contains(form)) return;
      if (!saving) return preview(body,result);
      complete(result);
      attendanceData.query.project = String(body.project);
      reloadWorkspace().then(render).catch(()=>announce('员工已导入，请刷新页面查看'));
    } catch (problem) {
      resetPreview();
      error.textContent = problem.message || '请重新预览名单';
      error.hidden = false;
    } finally {
      saving = false;
      close.disabled = roster.disabled = project.disabled = submit.disabled = false;
    }
  };
  editor.showModal();
}

function gateStaff(exclude) {
  const staff = attendanceData.config.staff.filter(row=>row.id!==exclude);
  return [['','请选择员工'],...staff.map(user=>[user.id,user.name+' · '+user.account])];
}

function linkEmployee(event) {
  const project = event ? attendanceData.query.project :
    attendanceData.main.querySelector('.attendance-filters [name=project]').value;
  const projects = attendanceProjects().filter(([id])=>!event || id===Number(project));
  modal('关联员工编号',
    select('项目','project',projects,project)+
    input('闸机员工编号','employee_code','required maxlength="80"'+(event?` readonly value="${escape(event.employee_code)}"`:''))+
    select('系统员工','user_id',gateStaff())+
    '<p class="muted">该项目相同编号的历史打卡将一并关联到所选员工。请核对编号与账号。</p>',
    async data=>{
      await api('attendance/bindings',{...data,project:Number(data.project),user_id:Number(data.user_id)});
      attendanceData.query.project = data.project;
      await render();
      announce('员工编号已关联');
    });
}

function gateReason() {
  return '<label>操作原因<textarea name="reason" required maxlength="300" rows="3" placeholder="填写核对依据，操作将留痕"></textarea></label>';
}

function correctEmployee(control,action) {
  const row = attendanceData.config.bindings[Number(control.dataset.id)];
  const change = action==='replace';
  const project = attendanceData.config.projects.find(p=>p.id===row.project_id);
  const title = change?'更正关联':'解除关联';
  modal(title,
    `<p>${escape(project.name)} · 闸机编号 ${escape(row.employee_code)} · 当前员工 ${escape(row.name)}（${escape(row.account)}）</p>`+
    (change?select('改为关联','user_id',gateStaff(row.user_id)):'')+
    `<p class="muted">此编号的全部历史打卡将${change?'改计至新员工':'恢复为未关联'}，该编号的人工补录将同时撤销。原始打卡保留。请勿将离职员工的编号分配给其他人。</p>`+
    gateReason(),async data=>{
      const {revoked} = await api('attendance/bindings/correct',{
        action,project:row.project_id,employee_code:row.employee_code,old_user_id:row.user_id,
        user_id:change?Number(data.user_id):null,reason:data.reason
      });
      await render();
      announce(title+'已完成'+(revoked?'，已撤销 '+revoked+' 条补录':''));
    },'确认'+title);
}

function changeSupplement(control,adding) {
  const {report,query} = attendanceData;
  const row = (adding?report.exceptions:report.supplements).find(item=>item.id===Number(control.dataset.id));
  const direction = row.direction==='in'?'出场':'进场';
  const title = adding?'补录'+direction:'撤销补录';
  const context = adding ? '原始'+directionNames[row.direction] : '已补录'+direction;
  modal(title,
    `<p>${escape(row.name)}（${escape(row.account)}） · 编号 ${escape(row.employee_code)}</p>
     <p>${context} · ${gateTime.format(row.happened*1000)}</p>`+
    (adding ? input('补录'+direction+'时间（北京时间）','time','required type="datetime-local" step="1"')+
      '<p class="muted">进出间隔应在 24 小时内，且不能跨过其他打卡。闸机补传后以原始进出记录为准。</p>':
      '<p class="muted">撤销后将按原始打卡重新计算时长。</p>')+gateReason(),async data=>{
        const changes = adding ? {action:'add',event_id:row.id,user_id:row.user_id,
          happened:Date.parse(data.time+'+08:00')/1000} : {action:'revoke',id:row.id};
        await api('attendance/supplements',{project:Number(query.project),reason:data.reason,...changes});
        await render();
        announce(title+'已完成，时长已重新计算');
      },'确认'+title);
}

const attendanceCommands = {
  'attendance-import': openEmployeeImport,
  'attendance-device': () => modal('新增闸机',
    select('项目','project',attendanceProjects(),attendanceData.main.querySelector('.attendance-filters [name=project]').value)+
    input('设备名称','name','required maxlength="100"')+
    select('通行方向','mode',[['in','进场'],['out','出场'],['both','双向']]),
    async data=>{
      const project = Number(data.project);
      const {token} = await api('attendance/devices',{...data,project});
      shownKey = {project,token};
      attendanceData.query.project=String(project);
      await render();
      announce('设备已登记，请保存接入密钥');
    }),
  'attendance-bind': () => linkEmployee(),
  'attendance-link-event': control => linkEmployee(attendanceData.report.exceptions.find(r=>r.id===Number(control.dataset.id))),
  'attendance-replace': control => correctEmployee(control,'replace'),
  'attendance-unlink': control => correctEmployee(control,'unlink'),
  'attendance-supplement': control => changeSupplement(control,true),
  'attendance-revoke': control => changeSupplement(control,false),
  'attendance-manage': control => {
    const action = control.dataset.operation;
    const device = attendanceData.config.devices.find(item=>item.id===Number(control.dataset.device));
    if (!device) return;
    const title = control.textContent.trim();
    const hint = action==='rotate'?'旧密钥会立即失效。':action==='resume'?'恢复接收设备打卡。':'停用只影响后续设备上报，已收记录仍可查询。';
    modal(title,`<p>${escape(device.name)} · ${hint}</p>`,
      async()=>{
        const response = await api('attendance/devices/'+device.id,{action});
        if (response.token) shownKey={project:device.project_id,token:response.token};
        await render();
        announce(action==='rotate'?'新密钥已生成':'设备状态已更新');
      },title);
  },
  'attendance-forget': () => {
    shownKey=null;
    const {main,config,report,query}=attendanceData;
    drawAttendance(main,config,report,query);
  },
  'attendance-export': () => {
    const {query,config,report} = attendanceData;
    const project = config.projects.find(row=>row.id===Number(query.project));
    const accounts = new Map(config.bindings.map(row=>[row.user_id,row.account]));
    downloadCsv('智慧营建-员工每日在场时长.csv',['项目','日期','员工','登录账号','有效通行段','其中补录','在场时长','时长（秒）'],
      report.daily.map(row=>[project.name,row.day,row.name,accounts.get(row.user_id),row.visits,row.manual,gateDuration(row.seconds),row.seconds]));
  }
};
