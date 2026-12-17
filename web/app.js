'use strict';

const app = document.querySelector('#app');
const editor = document.querySelector('#editor');
const notice = document.querySelector('#announcement');
const states = ['待检查', '待验收', '待接收', '待整改', '待复验', '待交付', '已销项'];
const formatter = new Intl.DateTimeFormat('zh-CN', {dateStyle:'medium',timeStyle:'short'});
let session = {};
let workspace = { tasks:[], projects:[], staff:[], kinds:[] };
let filters = {};
let renderId = 0;
let workspaceRequest = 0;
let syncRunning = false;
let timer;

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const datetime = value => formatter.format(new Date(value));
const button = (label, action, style = '') => `<button type="button" class="btn ${style}" data-action="${action}">${label}</button>`;
const badge = label => `<span class="badge" data-status="${escape(label)}">${escape(label)}</span>`;
const overdue = task => task.status !== '已销项' && Date.parse(task.deadline) < Date.now();
const route = () => location.hash.slice(1) || 'workbench';
const isManager = () => session.user?.role === 'manager';

const sessions = 'BroadcastChannel' in window ? new BroadcastChannel('construction-session') : null;
if (sessions) sessions.onmessage = () => location.reload();

function clearSession() {
  session = {setup:false};
  workspace = { tasks:[], projects:[], staff:[], kinds:[] };
  attendanceData = shownKey = null;
  filters = {};
  platform = {};
  tenantSelection = selectedArchive = 0;
  reportResult = [];
  auditType = '操作';
  reportIndex = 0;
  reportDates = {start:'',end:''};
  preferredKind = '';
  selectedQuality = '全部';
  workspaceRequest++;
  editor.close();
  editor.replaceChildren();
}

async function api(path, data) {
  const options = data === undefined ? {cache:'no-store'} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
  };
  const current = session.user;
  if (current) options.headers = {...options.headers,'X-Workspace-User':String(current.id)};
  let response,body;
  try {
    response = await fetch('/api/' + path, options);
    body = await response.json();
  } catch {
    throw new Error('无法连接智慧营建服务，请检查网络和服务状态后刷新');
  }
  if (current?.id!==session.user?.id) throw new Error('登录账号已变化，请刷新');
  if (!response.ok) {
    if (response.status === 401 && session.user && path !== 'login') {
      clearSession();
      render();
      announce(body.error || '请重新登录');
    }
    const error = new Error(body.error || '操作未完成');
    error.status = response.status;
    throw error;
  }
  if (['login','logout','setup'].includes(path)) sessions?.postMessage('changed');
  return body;
}

function announce(message) {
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { notice.hidden = true; }, 3500);
}

async function reloadWorkspace() {
  const user = session.user;
  if (!user?.active) return;
  const request = ++workspaceRequest;
  const next = await api('workspace');
  if (request===workspaceRequest && user===session.user) workspace=next;
}

const livePages = new Set(['workbench','ledger','bi','bim','notifications','app-inspect','app-bi','app-todo']);
function canSync(page) {
  if (!session.user?.active || document.hidden || editor.open) return false;
  if (document.activeElement?.matches('input, textarea, select, [contenteditable=true]')) return false;
  return livePages.has(page) || Object.hasOwn(kindsByRoute,page) || /^task\/[1-9]\d{0,14}$/.test(page) ||
    (!isManager() && page.startsWith('m/'));
}

async function syncWorkspace() {
  const page=route();
  if (syncRunning || !canSync(page)) return;
  syncRunning=true;
  const user=session.user;
  const generation=workspaceRequest;
  const view=renderId;
  try {
    const incoming=await api('workspace');
    if (generation!==workspaceRequest || view!==renderId || user!==session.user || page!==route() || !canSync(page)) return;
    const detail=document.querySelector('#content')?.detailTask;
    const nextDetail=detail && incoming.tasks.find(task=>task.id===detail.id);
    if (JSON.stringify(incoming)===JSON.stringify(workspace) && (!detail || detail.version===nextDetail?.version)) return;
    const previous=workspace;
    workspace=incoming;
    if (detail && (nextDetail?.version===detail.version || (!nextDetail && !previous.tasks.some(task=>task.id===detail.id)))) return;
    const tab=document.querySelector('main [role=tab][aria-selected=true]')?.id;
    await render();
    if (tab && page===route()) {
      const selected=document.getElementById(tab);
      if (selected?.getAttribute('aria-selected')==='false') selected.click();
    }
  } catch {
    // A transient network failure is retried on the next tick.
  } finally { syncRunning=false; }
}

function go(target) {
  if (route() === target) render();
  else location.hash = target;
}

function errorBox() {
  return '<p class="form-error" role="alert" hidden></p>';
}

function formSubmit(form, submit) {
  form.onsubmit = async event => {
    event.preventDefault();
    const controls = [...form.querySelectorAll('button')];
    const error = form.querySelector('.form-error');
    error.hidden = true;
    controls.forEach(control => { control.disabled = true; });
    try {
      const data = new FormData(form);
      await submit(Object.fromEntries(data));
    } catch (problem) {
      error.textContent = problem.message || '操作未完成，请重试';
      error.hidden = false;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
}

function input(label, name, options = '') {
  return `<label>${label}<input name="${name}" ${options}></label>`;
}

function area(label, name, required = false) {
  return `<label>${label}<textarea name="${name}" rows="3" maxlength="2000" ${required ? 'required' : ''}></textarea></label>`;
}

function select(label, name, choices, current = '', required = true) {
  return `<label>${label}<select aria-label="${label}" name="${name}" ${required?'required':''}>${choices.map(([value,text]) =>
    `<option value="${escape(value)}" ${String(value) === String(current) ? 'selected' : ''}>${escape(text)}</option>`
  ).join('')}</select></label>`;
}

function modal(title, body, submit, actionLabel = '保存') {
  editor.innerHTML = `<div class="panel-head"><h2 id="dialog-title">${escape(title)}</h2>${button('关闭','cancel')}</div>
    <form>${body}${errorBox()}<div class="form-actions"><button type="submit" class="btn primary">${actionLabel}</button></div></form>`;
  formSubmit(editor.querySelector('form'), async data => {
    await submit(data);
    editor.close();
  });
  editor.showModal();
}

function table(tasks) {
  if (!tasks.length) return '<p class="empty">暂无任务</p>';
  return `<div class="table-wrap"><table>
    <thead><tr><th>单号 / 任务</th><th>项目 / 部位</th><th>类型</th><th>执行人</th><th>截止时间</th><th>状态</th></tr></thead>
    <tbody>${tasks.map(task => `<tr>
      <td><a href="#task/${task.id}">${escape(task.title)}</a><br><span class="muted">#${task.id}</span></td>
      <td>${escape(task.project)}<br><span class="muted">${escape(task.location)}</span></td>
      <td>${escape(task.kind)}</td><td>${escape(task.assignee)}</td>
      <td>${datetime(task.deadline)}</td><td><div class="ledger-status">${badge(task.status)}${overdue(task) ? badge('逾期') : ''}</div></td>
    </tr>`).join('')}</tbody></table></div>`;
}

function filteredTasks(kind) {
  const query = (filters.query || '').toLocaleLowerCase();
  return workspace.tasks.filter(task =>
    (!kind || task.kind === kind) &&
    (!filters.status || (filters.status === '逾期' ? overdue(task) : task.status === filters.status)) &&
    (!filters.project || String(task.project_id) === filters.project) &&
    (!query || [task.id,task.title,task.location,task.project,task.assignee].join(' ').toLocaleLowerCase().includes(query))
  );
}

function ledger(content, kind) {
  const projectChoices = isManager() ? workspace.projects.map(({id,name}) => [id,name]) :
    [...new Map(workspace.tasks.map(task => [task.project_id,task.project]))];
  content.innerHTML = `<section class="panel"><div class="panel-head"><h2>${kind || '全部任务'}</h2>
    <div class="actions">${button('刷新','refresh')}${button('导出 CSV','export')}${isManager() ? button('派发任务','new-task','primary') : ''}</div></div>
    <div class="filters">
      ${input('搜索','query',`type="search" value="${escape(filters.query || '')}" placeholder="任务、单号、部位或执行人"`)}
      ${select('状态','status',[['','全部状态'], ...states.map(status => [status,status]), ['逾期','逾期']],filters.status)}
      ${select('项目','project',[['','全部项目'], ...projectChoices],filters.project)}
    </div><div id="ledger-rows">${table(filteredTasks(kind))}</div></section>`;
  content.querySelector('.filters').addEventListener('input', event => {
    filters[event.target.name] = event.target.value;
    content.querySelector('#ledger-rows').innerHTML = table(filteredTasks(kind));
  });
}

function allowedActions(task) {
  const special = workflowActions(task);
  if (special) return special;
  if (isManager() && task.status === '待复验') return {return:'退回整改',close:'复验通过并销项'};
  if (!isManager() && task.status === '待整改') return {rectify:'提交整改'};
  if (!isManager() && task.status === '待检查') {
    return task.kind === '实测实量' ? {measure:'录入实测'} : {pass:'检查合格',issue:'登记问题'};
  }
  return {};
}

function currentKind() {
  return kindsByRoute[route()];
}

async function render() {
  return renderDesign(route(),++renderId);
}

function photoData(file) {
  if (!file?.size) return Promise.resolve(null);
  if (file.size > 4 * 1024 * 1024) return Promise.reject(new Error('照片大小上限为 4 MB'));
  return fileBase64(file);
}

function fileBase64(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

function taskEvent(action) {
  const detail = document.querySelector('#content').detailTask;
  const title = detail && allowedActions(detail)[action];
  if (!title) return;
  const measurement = ['measure','remeasure'].includes(action);
  const pointFields = measurement ? `<div class="form-grid">${[1,2,3].map(index =>
    input('A' + index + ' 偏差（mm）','point'+index,'type="number" required min="-10000" max="10000" step="0.01"')
  ).join('')}${action==='measure' ? input('允许偏差（mm）','tolerance','type="number" required min="0.01" max="1000" step="0.01"') :
    '<p class="layout-note">沿用首次实测的允许偏差。</p>'}</div>` : '';
  modal(title, `${pointFields}${eventExtraFields(detail,action)}${area('处理说明','note',
    !['pass','close','measure','handover_receive'].includes(action))}
    ${input('现场照片（选填，最大 4 MB）','photo','type="file" accept="image/jpeg,image/png,image/webp"')}`, async data => {
    const body = {action,version:detail.version,note:data.note,photo:await photoData(data.photo)};
    if (measurement) {
      body.points = [data.point1,data.point2,data.point3].map(Number);
      if (action==='measure') body.tolerance = Number(data.tolerance);
    }
    if (data['check-0']!==undefined) {
      const checks = detail.checklist.map((_,index)=>data['check-'+index]);
      if (checks.some(Boolean)) body.checks = checks;
    }
    if (action==='transfer_issue') body.assignee = Number(data.assignee);
    if (action==='material_withdraw') {
      body.withdraw_quantity=data.withdraw_quantity;
      body.withdraw_date=data.withdraw_date;
    }
    await api('tasks/' + detail.id,body);
    await reloadWorkspace();
    await render();
    announce('处理结果已保存');
  }, title);
}

function exportRows(tasks = filteredTasks(currentKind()), kind = currentKind()) {
  const fields = ['单号','任务','项目','部位','类型','执行人','截止时间','状态'];
  const extras = recordFields[kind] || [];
  fields.push(...extras.map(([,label])=>label));
  if (kind==='工作面移交') fields.push('接收人');
  const records = tasks.map(task => [
    task.id,task.title,task.project,task.location,task.kind,task.assignee,datetime(task.deadline),task.status,
    ...extras.map(([key])=>task.spec?.[key] ?? ''),...(kind==='工作面移交'?[task.receiver || '']:[])
  ]);
  downloadCsv('智慧营建-业务台账.csv',fields,records);
}

function downloadCsv(filename,fields,records) {
  const encode = value => {
    const text = String(value);
    return '"' + (/^[\s]*[=+\-@]/.test(text) ? "'" : '') + text.replaceAll('"','""') + '"';
  };
  const csv = [fields,...records].map(row => row.map(encode).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),5000);
}

const commands = {
  cancel: () => editor.close(),
  refresh: async () => { await reloadWorkspace(); await render(); announce('已刷新'); },
  export: exportRows,
  'new-task': () => startTask(),
  'new-project': () => projectDialog(),
  'new-user': () => modal('新增现场人员', input('姓名','name','required maxlength="50"') +
    input('部门或班组','department','maxlength="80"') +
    input('账号','account','required minlength="3" maxlength="64" autocomplete="off"') +
    input('初始密码','password','required minlength="10" maxlength="128" type="password" autocomplete="new-password"'), async data => {
    await api('users',data);
    await reloadWorkspace();
    await render();
    announce('现场账号已创建');
  }),
  password: () => modal('修改密码', input('当前密码','current','required type="password" maxlength="128" autocomplete="current-password"') +
    input('新密码','password','required type="password" minlength="10" maxlength="128" autocomplete="new-password"'), async data => {
    await api('password',data);
    announce('密码已修改');
  }),
  logout: async () => {
    await api('logout',{});
    clearSession();
    go('workbench');
  }
};

document.addEventListener('click', async event => {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  event.preventDefault();
  try {
    const action = control.dataset.action;
    if (action.startsWith('event-')) taskEvent(action.slice(6));
    else if (Object.hasOwn(commands,action)) await commands[action]();
    else if (Object.hasOwn(designCommands,action)) await designCommands[action](control);
    else if (Object.hasOwn(workflowCommands,action)) await workflowCommands[action](control);
    else if (Object.hasOwn(attendanceCommands,action)) await attendanceCommands[action](control);
  } catch (error) { announce(error.message); }
});
document.addEventListener('keydown',event => {
  const control=event.target.closest('[role="button"][data-action]');
  if (control && ['Enter',' '].includes(event.key)) {
    event.preventDefault();
    control.click();
  }
});
window.addEventListener('focus',syncWorkspace);
document.addEventListener('visibilitychange',syncWorkspace);
setInterval(syncWorkspace,8000);

window.addEventListener('hashchange', async () => {
  if (editor.open) editor.close();
  if (route()!=='attendance') shownKey=null;
  selectedQuality = '全部';
  filters.status = '';
  filters.query = '';
  window.scrollTo(0,0);
  try {
    if (!platformRoutes.includes(route())) await reloadWorkspace();
    await render();
  } catch (error) {
    announce(error.message);
  }
});
(async () => {
  try {
    await loadDesign();
    session = await api('session');
    await reloadWorkspace();
    await render();
  } catch (error) {
    app.innerHTML = `<main class="loading"><h1>连接失败</h1><p>${escape(error.message)}</p><a href="/">重试</a></main>`;
  }
})();
