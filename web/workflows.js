'use strict';

const recordFields = {
  '工序验收': [['process','工序名称',100],['stage','施工段',100]],
  '材料验收': [['material','材料名称',100],['batch','进场批次',100],['specification','规格型号',100],
    ['supplier','供应商',100],['quantity','进场数量及单位',100]],
  '分户查验': [['building','楼栋',80],['unit','单元',80],['room','房号',80],['layout','户型',80,false]],
  '承接查验': [['acceptance_scope','查验范围',150],['acceptance_round','查验轮次'],['delivery_to','接收单位',100]],
  '工作面移交': [['handoff_scope','移交范围',150],['completed','完成情况',1000],['punch_list','遗留问题清单',1500]]
};
let selectedArchive = 0;
let reportIndex = 0;
let reportDates = {start:'',end:''};
let reportResult = [];

function recordRows(task) {
  const rows = (recordFields[task.kind] || [])
    .map(([key,label]) => [label,task.spec?.[key]])
    .filter(([,value]) => value);
  if (task.receiver) rows.push(['接收人',task.receiver]);
  if (task.template_name) rows.push(['检查模板',task.template_name]);
  if (task.checklist?.length) rows.push([task.kind==='实测实量'?'实测参考项':'检查项',task.checklist.join('、')]);
  return rows;
}

function recordMarkup(task) {
  const rows = recordRows(task);
  return rows.length ? `<dl class="detail-meta">${rows.map(([label,value]) =>
    `<dt>${label}</dt><dd>${escape(value)}</dd>`).join('')}</dl>` : '';
}

function eventDetails(event) {
  const spec = event.spec || {};
  const checklist = spec.checklist?.length ? `<ul class="checklist-results">${spec.checklist.map(row=>
    `<li><span>${escape(row.item)}</span>${badge(row.result)}</li>`
  ).join('')}</ul>` : '';
  if (spec.assigned) return `<p>${escape(spec.previous)}（#${spec.previous_id}）移交给 ${escape(spec.assigned)}（#${spec.assigned_id}）</p>`;
  if (spec.delivery_to) return `<p>接收单位 ${escape(spec.delivery_to)}</p>`;
  return checklist + (spec.quantity ? `<p>退场 ${escape(spec.quantity)} · ${escape(spec.date)}</p>` : '');
}

function workflowActions(task) {
  if (task.kind==='承接查验' && isManager()) {
    if (task.status==='待整改') return {transfer_issue:'移交遗留问题'};
    if (task.spec?.delivery_to && task.status==='待复验') return {return:'退回整改',close:'复验通过，进入待交付'};
    if (task.status==='待交付') return {delivery_return:'交付退回整改',deliver:'登记交付并销项'};
  }
  if (task.kind === '工作面移交') {
    if (task.assignee_id === session.user.id && ['待检查','待整改'].includes(task.status)) return {handover_submit:'提交移交申请'};
    if (task.receiver_id === session.user.id && task.status==='待接收') return {
      handover_return:'接收退回',handover_receive:'核验并确认接收'
    };
    return {};
  }
  if (task.kind==='工序验收' && task.spec?.process) {
    if (isManager() && task.status==='待验收') return {process_return:'退回工序报验',process_sign:'签署工序验收'};
    if (task.assignee_id===session.user.id && ['待检查','待整改'].includes(task.status)) return {process_submit:'提交工序报验'};
    return {};
  }
  if (task.kind==='材料验收' && isManager() && ['待整改','待复验'].includes(task.status)) {
    return task.status==='待复验' ? {return:'退回整改',close:'复验通过并销项',material_withdraw:'登记不合格材料退场'} :
      {material_withdraw:'登记不合格材料退场'};
  }
  if (task.kind==='实测实量' && !isManager() && task.status==='待整改') return {remeasure:'录入爆点复测'};
  return null;
}

function checklistFields(task,action) {
  const rejected = ['process_return','handover_return'].includes(action);
  if ((!rejected && !['pass','issue','process_sign','handover_receive'].includes(action)) || !task.checklist?.length) return '';
  const help = rejected ? '<p class="muted">退回时可仅填写处理说明。填写检查项时请逐项完成，至少一项不合格。</p>' : '';
  return `<fieldset class="checklist-fields"><legend>逐项检查结论</legend>${help}${task.checklist.map((item,index) => {
    const field = select(escape(item), 'check-'+index, [['','请选择'],['合格','合格'],['不合格','不合格']]);
    return rejected ? field.replace(' required>', '>') : field;
  }).join('')}</fieldset>`;
}

function eventExtraFields(task,action) {
  if (action==='transfer_issue') {
    const choices = workspace.staff.filter(person=>person.role==='field' && person.id!==task.assignee_id);
    return choices.length ? select('整改责任人','assignee',[['','选择责任人'],
      ...choices.map(person=>[person.id,person.name+' · '+person.account])]) :
      '<p class="layout-note">请先在<a href="#settings">项目与人员</a>添加另一位现场人员。</p>';
  }
  if (action==='deliver') return `<p>接收单位 ${escape(task.spec.delivery_to)}，请填写交付记录并按需附上签收凭证。</p>`;
  const withdrawn = action==='material_withdraw' ? `<div class="form-grid">
    ${input('退场数量及单位','withdraw_quantity','required maxlength="100"')}
    ${input('退场日期','withdraw_date','required type="date"')}</div>` : '';
  return checklistFields(task,action) + withdrawn;
}

function templateEditor(entry = null) {
  const kinds = workspace.kinds.map(kind=>[kind,kind]);
  const text = escape(entry?.items.join('\n') || '');
  const name = escape(entry?.name || '');
  modal(entry ? '编辑检查模板' : '新增检查模板',
    select('适用业务','kind',kinds,entry?.kind) + input('模板名称','name',`required maxlength="100" value="${name}"`) +
    `<label>检查项（每行一项）<textarea name="items" rows="6" required maxlength="5000">${text}</textarea></label>
    <label class="design-check">启用模板 <input name="active" type="checkbox" ${entry?.active===0 ? '' : 'checked'}></label>`,
    async data => {
      const items = data.items.split(/\r?\n/).map(item=>item.trim()).filter(Boolean);
      await api('templates' + (entry ? '/'+entry.id : ''),{...data,items,active:data.active==='on',version:entry?.version});
      await reloadWorkspace();
      await render();
      announce('检查模板已保存');
    });
}

function ruleEditor(rule) {
  const staff = workspace.staff.map(person=>`<label class="design-check">${escape(person.name)}<input name="recipient" type="checkbox"
    value="${person.id}" ${rule.recipients.includes(person.id)?'checked':''}></label>`).join('');
  modal(rule.kind+'预警规则',
    `<label class="design-check">启用预警 <input name="enabled" type="checkbox" ${rule.enabled ? 'checked' : ''}></label>
    <div class="form-grid">
      ${input('提前预警（小时）','lead_hours',`type="number" required min="0" max="720" step="1" value="${rule.lead_hours}"`)}
      ${input('超期后预警（小时）','late_hours',`type="number" required min="0" max="720" step="1" value="${rule.late_hours}"`)}
    </div><fieldset class="checklist-fields"><legend>预警接收人</legend><p class="muted">未选择时，在任务执行人、接收人和有权限的项目管理员工作台显示。</p>${staff}</fieldset>`,
    async data => {
      const recipients = [...editor.querySelectorAll('[name=recipient]:checked')].map(item=>Number(item.value));
      await api('alert-rules',{kind:rule.kind,enabled:data.enabled==='on',lead_hours:Number(data.lead_hours),
        late_hours:Number(data.late_hours),recipients});
      await reloadWorkspace();
      await render();
      announce('预警规则已保存');
    });
}

async function rulesPage(request) {
  const root = mount('settings');
  const {main,header} = setupDesktop(root,'project-config');
  main.innerHTML = '<p class="empty" aria-busy="true">正在读取检查配置…</p>';
  dispatchButtons(header);
  markControl(header.querySelector('button[data-action="new-task"]'),'new-template','新增检查模板');
  const {items} = await api('alert-rules');
  if (request !== renderId) return;
  const templates = workspace.templates.filter(item=>workspace.kinds.includes(item.kind));
  main.innerHTML = `<section class="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
    ${sectionCard('检查项库与模板',`<p class="layout-note">派发时保存模板快照，已派发任务继续使用当时的检查项。</p>${makeTable()}
      <div class="form-actions">${button('新建模板','new-template','primary')}</div>`,'lg:col-span-7')}
    ${sectionCard('模块预警规则',`<p class="layout-note">按任务截止时间生成站内预警。</p><div class="design-feedback">${items.map(rule=>
      `<article class="${insetClass}"><div class="section-heading"><strong>${escape(rule.kind)}</strong>${badge(rule.enabled?'已启用':'已关闭')}</div>
        <p>到期前 ${rule.lead_hours} 小时 · 超期后 ${rule.late_hours} 小时</p>
        <p class="muted">${rule.recipients.length ? '指定 '+rule.recipients.length+' 人' : '任务相关账号'}</p>
        <div class="form-actions">${button('配置规则','edit-alert-rule')}</div></article>`
    ).join('') || '<p class="empty">暂无已授权模块</p>'}</div>`,'lg:col-span-5')}
    </section>`;
  designTable(main.querySelector('table'),['模板名称','业务模块','检查项','状态','操作'],templates.map(entry=>[
    escape(entry.name),escape(entry.kind),entry.items.length+' 项',badge(entry.active?'启用':'停用'),
    `<button type="button" class="btn" data-action="edit-template" data-id="${entry.id}">编辑模板</button>`
  ]),'暂无模板');
  main.querySelectorAll('[data-action="edit-alert-rule"]').forEach((control,index)=>{control.alertRule=items[index];});
}

function alertCards(alerts) {
  return alerts.map(item=>`<div class="${insetClass}">
    <div class="section-heading">${badge(item.level)}<small>${datetime(item.deadline)}</small></div>
    <a class="font-title text-title-md" href="#task/${item.task_id}">${escape(item.title)}</a>
    <p class="muted">${escape(item.kind)} · ${escape(item.location)}</p></div>`
  ).join('') || '<p class="empty">当前没有触发的预警</p>';
}

function reportTopic(index) {
  return [['质量检查'],['安全检查'],['工序验收','材料验收'],['实测实量'],['分户查验','承接查验','工作面移交']][index];
}

function localDate(value) {
  const date=new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,10);
}

function scopeReport(tasks) {
  return tasks.filter(task=>{
    const date=localDate(task.created_at);
    return (!reportDates.start || date>=reportDates.start) && (!reportDates.end || date<=reportDates.end);
  });
}

function exportReport() {
  downloadCsv('智慧营建-BI周报.csv',['单号','任务','项目','部位','业务','执行人','派发或发起时间','截止时间','状态'],
    reportResult.map(task=>[task.id,task.title,task.project,task.location,task.kind,task.assignee,
      datetime(task.created_at),datetime(task.deadline),task.status]));
}

function reportPeriod() {
  const end = localDate(Date.now());
  const start = localDate(Date.now()-6*86400000);
  modal('切换统计周期',
    input('开始日期','start',`type="date" value="${escape(reportDates.start || start)}"`)+
    input('结束日期','end',`type="date" value="${escape(reportDates.end || end)}"`)+
    '<p class="layout-note">按任务创建日期统计。清空两个日期可查看全部。</p>',
    async data=>{
      if (data.start && data.end && data.start>data.end) throw new Error('开始日期须早于或等于结束日期');
      reportDates=data;
      await render();
    },'应用周期');
}

function taskForm(form) {
  const site = !isManager();
  const kinds = site ? workspace.kinds.filter(kind=>['工序验收','工作面移交'].includes(kind)
    && workspace.settings.mobile_modules.includes(kind)) : workspace.kinds;
  const staff = workspace.staff.filter(person=>person.role==='field');
  if (!kinds.length || (!site && !staff.length) || !workspace.projects.length) {
    form.innerHTML = !site && !staff.length ? '<p class="layout-note">请先<a href="#settings">新增现场人员</a>。</p>' :
      '<p class="layout-note">当前没有可使用的项目或业务模块。</p>';
    return;
  }
  const date = new Date(Date.now()+86400000);
  const localDeadline = new Date(date-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
  form.innerHTML = `<div class="form-grid">
    ${select('任务类型','kind',kinds.map(kind=>[kind,kind]),preferredKind)}
    ${select('项目','project',workspace.projects.map(p=>[p.id,p.name]),filters.project)}
    </div>${input('任务名称','title','required maxlength="150"')}
    <div class="form-grid">
      ${input('检查区域 / 楼栋','location','required maxlength="150"')}
      ${input('任务截止时间','deadline',`type="datetime-local" required value="${localDeadline}"`)}
      ${site ? '' : select('执行人员','assignee',staff.map(person=>[person.id,person.name+' · '+person.account]))}
    </div><div id="task-special" class="form-grid"></div>${area('检查要求','instruction')}${errorBox()}
    <div class="form-actions"><button type="submit" class="btn primary">${site ? '提交申请' : '派发检查任务'}</button></div>`;
  const special = form.querySelector('#task-special');
  const currentKind = () => form.elements.kind.value;
  function refreshFields() {
    const kind = currentKind();
    let fields = (recordFields[kind] || []).map(([key,label,limit,required=true])=>{
      if (key==='acceptance_round') return input(label,'detail-'+key,'type="number" required min="1" step="1" value="1"');
      if (limit>150) return `<label>${label}<textarea name="detail-${key}" rows="3" maxlength="${limit}" required></textarea></label>`;
      return input(label,'detail-'+key,`${required?'required':''} maxlength="${limit}"`);
    }).join('');
    if (kind==='工作面移交') {
      fields += select('接收人','detail-receiver',[['','选择不同的现场人员'],
        ...staff.map(person=>[person.id,person.name+' · '+(person.account || '#'+person.id)])]);
      if (staff.length<2) fields += site ? '<p class="layout-note">请联系管理员添加另一位现场人员。</p>' :
        '<p class="layout-note">请先<a href="#settings">添加另一位现场人员</a>。</p>';
    }
    const templates = workspace.templates.filter(item=>item.kind===kind && item.active);
    const defaultLabel = ['分户查验','承接查验'].includes(kind) ? '使用基础查验项' : '不使用模板';
    if (templates.length) fields += select(kind==='实测实量'?'参考模板':'检查模板','template',[['',defaultLabel],...templates.map(item=>[item.id,item.name])])
      .replace('name="template" required','name="template"');
    special.innerHTML = fields;
    updateReceiver();
    form.querySelector('[type="submit"]').disabled = kind==='工作面移交' && staff.length<2;
    form.querySelector('[type="submit"]').textContent = site ? (kind==='工序验收'?'提交工序报验':'提交移交申请') : '派发检查任务';
  }
  function updateReceiver() {
    const receiver = form.elements['detail-receiver'];
    if (!receiver) return;
    const sender=site?session.user.id:Number(form.elements.assignee.value);
    for (const option of receiver.options) {
      option.disabled=Number(option.value)===sender;
      if (option.selected && option.disabled) receiver.value='';
    }
  }
  refreshFields();
  form.elements.kind.addEventListener('change',refreshFields);
  if (!site) form.elements.assignee.addEventListener('change',updateReceiver);
  formSubmit(form,async data=>{
    const details=Object.fromEntries((recordFields[data.kind] || []).map(([key])=>[key,data['detail-'+key]]));
    if (data.kind==='工作面移交') details.receiver=Number(data['detail-receiver']);
    if (data.kind==='承接查验') details.acceptance_round=Number(details.acceptance_round);
    const template = workspace.templates.find(item=>String(item.id)===data.template);
    const result=await api('tasks',{
      kind:data.kind, project:Number(data.project), title:data.title, location:data.location,
      deadline:new Date(data.deadline).toISOString(), assignee:site?session.user.id:Number(data.assignee),
      instruction:data.instruction, details, template:template?.id, template_version:template?.version
    });
    await reloadWorkspace();
    go('task/'+result.id);
    announce(site?'申请已提交':'已派发任务');
  });
}

function acceptanceTable(table,tasks,kind) {
  const extra = kind==='材料验收' ? [['材料名称','material'],['进场批次','batch'],['规格型号','specification'],['供应商','supplier'],['数量','quantity']] :
    kind==='工序验收' ? [['工序名称','process'],['施工段','stage']] :
    kind==='承接查验' ? [['轮次','acceptance_round'],['查验范围','acceptance_scope'],['接收单位','delivery_to']] :
    kind==='工作面移交' ? [['移交范围','handoff_scope']] : [];
  const receiver = kind==='工作面移交';
  designTable(table,['任务 / 单号','项目 / 部位',...extra.map(([heading])=>heading),'执行人',...(receiver?['接收人']:[]),'状态'],
    tasks.map(task=>[
      `<a href="#task/${task.id}">${escape(task.title)}</a> <small>#${task.id}</small>`,
      escape(task.project) + '<br>' + escape(task.location),
      ...extra.map(([,key])=>escape(task.spec?.[key] || '—')),
      escape(task.assignee),...(receiver?[escape(task.receiver || '—')]:[]),badge(task.status)
    ]),'暂无相关记录');
}

function houseArchive(group,tasks) {
  const houses=workspace.households.filter(h=>!filters.project || String(h.project_id)===filters.project);
  group.innerHTML=sectionCard('一户一验档案',makeTable(),'lg:col-span-7') +
    sectionCard('分户查验详情','<div id="household-record"></div>','lg:col-span-5');
  const table=group.querySelector('table');
  if (!houses.some(h=>h.id===selectedArchive)) selectedArchive=houses[0]?.id;
  function show() {
    designTable(table,['项目','楼栋 / 单元','房号','户型','查验进度'],houses.map(h=>[
      escape(h.project),escape(h.building)+' / '+escape(h.unit),
      `<button class="btn" type="button" data-house="${h.id}" aria-pressed="${h.id===selectedArchive}">${escape(h.room)}</button>`,
      escape(h.layout || '—'),(h.task_ids.length-h.open)+' / '+h.task_ids.length+' 已销项'
    ]),'暂无分户档案');
    table.querySelector('[aria-pressed="true"]')?.closest('tr').classList.add('selected');
    const house=houses.find(h=>h.id===selectedArchive);
    const detail=group.querySelector('#household-record');
    detail.innerHTML=house ? `<strong>${escape(house.building)} · ${escape(house.unit)} · ${escape(house.room)}</strong>
      ${taskCards(tasks.filter(task=>task.household_id===house.id))}` : '<p class="empty">派发首个分户查验任务后生成档案。</p>';
    const legacy=tasks.filter(task=>!task.household_id);
    let section=group.querySelector('.legacy-houses');
    if (legacy.length) {
      if (!section) {
        group.insertAdjacentHTML('beforeend',sectionCard('历史分户任务',makeTable(),'lg:col-span-12 legacy-houses'));
        section=group.querySelector('.legacy-houses');
      }
      designLedger(section.querySelector('table'),legacy);
    }
  }
  table.addEventListener('click',event=>{
    const control=event.target.closest('[data-house]');
    if (!control) return;
    selectedArchive=Number(control.dataset.house);
    show();
    table.querySelector('[aria-pressed="true"]')?.focus();
  });
  show();
}

const workflowCommands = {
  'new-process':()=>startTask('工序验收'),
  'new-template':()=>templateEditor(),
  'edit-template':control=>{
    const entry=workspace.templates.find(item=>item.id===Number(control.dataset.id));
    if (entry) templateEditor(entry);
  },
  'edit-alert-rule':control=>ruleEditor(control.alertRule),
  'report-period':reportPeriod,
  'export-report':exportReport,
  'field-process':()=>startTask('工序验收'),
  'field-handoff':()=>startTask('工作面移交')
};
