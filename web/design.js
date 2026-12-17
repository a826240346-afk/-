'use strict';

const layouts = new Map();
let platform = {};
let tenantSelection = 0;
let auditType = '操作';
let selectedQuality = '全部';
const moduleRoutes = {
  '质量检查':'quality','安全检查':'safety','工序验收':'process','材料验收':'material',
  '实测实量':'measure','分户查验':'house-acceptance','承接查验':'handover','工作面移交':'workface'
};
const kindsByRoute = Object.fromEntries(Object.entries(moduleRoutes).map(([kind,route]) => [route,kind]));
const platformRoutes = ['tenants','applications','subsystems','platform-users','logs','message-config','mobile-config','feedback','apps'];
const cardClass = 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md';
const insetClass = 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-gutter-xs';

async function loadDesign() {
  const response = await fetch('/layouts.html');
  if (!response.ok) throw new Error('无法读取页面布局');
  const templateDocument = new DOMParser().parseFromString(await response.text(),'text/html');
  for (const template of templateDocument.querySelectorAll('template')) layouts.set(template.id.slice(7),template);
}

function mount(layout, mobile = false) {
  app.replaceChildren(layouts.get(layout).content.cloneNode(true));
  const root = app.firstElementChild;
  root.classList.add('design');
  root.dataset.layout = layout;
  if (mobile) root.classList.add('design-mobile-shell');
  return root;
}

function pick(root, selector, label) {
  return [...root.querySelectorAll(selector)].find(node => node.textContent.trim() === label);
}

function markControl(node, action, label) {
  if (!node) return;
  node.dataset.action = action;
  node.classList.add('design-button');
  if (label) (node.querySelector('span:not([aria-hidden])') || node).textContent = label;
}

function sectionCard(title, html, classes = '') {
  return `<article class="${cardClass} ${classes}"><h2 class="font-headline text-title-lg">${escape(title)}</h2>${html}</article>`;
}

function designTable(table, headers, data, empty = '暂无记录') {
  if (!table) return;
  table.classList.add('design-table','w-full','text-left','border-collapse');
  table.innerHTML = `<thead><tr>${headers.map(heading => `<th scope="col">${escape(heading)}</th>`).join('')}</tr></thead>
    <tbody>${data.length ? data.map(columns => `<tr>${columns.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('') :
    `<tr><td data-empty colspan="${headers.length}">${escape(empty)}</td></tr>`}</tbody>`;
}

function designLedger(table, tasks, dense = false) {
  const headers = dense ? ['单号 / 区域','检查项与问题描述','执行人','状态'] :
    ['编号 / 楼栋','模块','检查项描述','执行人','截止时间','状态','操作'];
  designTable(table,headers,tasks.map(task => {
    const code = `<span class="font-mono">#${task.id} · ${escape(task.location)}</span>`;
    const status = `<span class="ledger-status">${badge(task.status)} ${overdue(task) ? badge('逾期') : ''}</span>`;
    const title = `<a href="#task/${task.id}">${escape(task.title)}</a>`;
    return dense ? [code,title,escape(task.assignee),status] :
      [code,escape(task.kind),title,escape(task.assignee),datetime(task.deadline),status,`<a href="#task/${task.id}">查看详情</a>`];
  }), '暂无任务');
}

function snapshotCards(main, cards) {
  const items = main.querySelectorAll('[data-component-id="card-elevated"]');
  cards.forEach(([value,note,title],index) => {
    const card = items[index];
    if (!card) return;
    const amount = card.querySelector('[data-design-text-token="display-lg"]');
    if (amount) {
      amount.textContent = value;
      const status = amount.nextElementSibling;
      if (status) {
        status.textContent = note;
        status.className = 'design-kpi-note';
      }
    }
    if (title && card.querySelector('h2')) card.querySelector('h2').textContent = title;
  });
}

function navIcon(path) {
  return `<span class="material-symbols-outlined text-title-lg" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg></span>`;
}

function quickMode(nav, url, label) {
  const icon = navIcon('M3 9V4h7v6H3zM14 4h7v6h-7zM3 14h7v6H3zM14 14h7v6h-7z');
  nav.insertAdjacentHTML('beforeend',`<a class="nav-link design-mode" href="#${url}">${icon}${label}</a>`);
}

function setupDesktop(root, page, saas = false, title) {
  root.classList.add('desktop-shell');
  const rail = root.querySelector('aside');
  const nav = rail.querySelector('nav');
  const header = root.querySelector('.sticky:has(h1)');
  const headTitle = header.querySelector('h1');
  if (title) headTitle.textContent = title;
  if (headTitle.nextElementSibling) headTitle.nextElementSibling.textContent = saas ? '平台运维' : session.user.tenant || '';
  const name = rail.lastElementChild.querySelector('p');
  if (name) {
    name.textContent = session.user.name;
    name.nextElementSibling.textContent = saas ? '平台管理员' : '项目管理员';
    rail.lastElementChild.firstElementChild.textContent = session.user.name[0];
  }
  const navAliases = {'bi-center':'bi','bim-linkage':'bim','org':'settings','handover':'house-acceptance'};
  for (const link of nav.querySelectorAll('a')) {
    let target = link.hash.slice(1);
    if (!saas) {
      if (target === 'settings') target = 'project-config';
      else target = navAliases[target] || target;
      const kind = kindsByRoute[target];
      if (kind && !workspace.kinds.includes(kind) && !(target === 'house-acceptance' && workspace.kinds.includes('承接查验'))) link.hidden = true;
      if (target === 'process' && workspace.kinds.includes('材料验收')) link.hidden = false;
      if (target === 'notifications') link.querySelector('[role="status"]')?.remove();
    }
    link.href = '#' + target;
    if (target==='settings' || target==='bim') {
      const label = link.querySelector('.text-body-md');
      if (label) label.textContent=target==='settings'?'项目与人员':'项目进度看板';
    }
    link.classList.remove('bg-light-secondary-container','text-light-on-secondary-container');
    if (target === page || (target === 'process' && page === 'material') || (target === 'house-acceptance' && page === 'handover')) link.setAttribute('aria-current','page');
  }
  if (!saas && workspace.kinds.includes('工作面移交')) {
    const handover = nav.querySelector('a[href="#house-acceptance"]');
    handover?.insertAdjacentHTML('afterend',navLinkForWorkface(page));
  }
  if (!saas && isManager()) {
    const link = document.createElement('a');
    link.className = 'nav-link';
    link.href = '#attendance';
    link.innerHTML = navIcon('M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2') + '工地打卡与考勤';
    if (page==='attendance') link.setAttribute('aria-current','page');
    nav.append(link);
  }
  if (saas) {
    nav.querySelector('a[href="#tenants"]')?.insertAdjacentHTML('afterend',
      `<a class="nav-link" href="#applications" ${page==='applications'?'aria-current="page"':''}>${navIcon('M9 5H5v16h14V5h-4M9 3h6v4H9zM8 13l3 3 5-5')}企业申请审核</a>`);
  } else if (!nav.querySelector('a[href="#ledger"]')) {
    nav.querySelector('a[href="#workbench"]')?.insertAdjacentHTML('afterend',
      `<a class="nav-link" href="#ledger" ${page==='ledger'?'aria-current="page"':''}>${navIcon('M5 4h14v16H5zM8 8h8M8 12h8M8 16h5')}业务台账</a>`);
  }
  if (saas && session.user.active) quickMode(nav,'workbench','返回项目工作台');
  if (!saas && session.user.platform) quickMode(nav,'tenants','SaaS 管控平台');
  if (!saas) {
    const projectSwitch = rail.querySelector('nav').parentElement.children[1];
    if (projectSwitch && projectSwitch !== nav) {
      const projectText = projectSwitch.querySelectorAll('p')[1];
      if (projectText) projectText.textContent = filters.project ?
        workspace.projects.find(project => String(project.id) === filters.project)?.name || '全部项目' :
        workspace.projects.length === 1 ? workspace.projects[0].name : '全部项目';
      markControl(projectSwitch,'choose-project');
      projectSwitch.tabIndex = 0;
      projectSwitch.setAttribute('role','button');
    }
  }
  const identity = document.createElement('span');
  identity.className = 'identity-bar';
  identity.innerHTML = button('修改密码','password') + button('退出','logout');
  header.lastElementChild.classList.add('page-actions');
  header.append(identity);
  const short = document.createElement('nav');
  short.className = 'design-quick-nav';
  short.setAttribute('aria-label','快捷导航');
  const shortcuts = saas ? ['tenants','applications','platform-users','mobile-config','logs','feedback','message-config','apps','workbench'] :
    ['workbench','ledger','bi','attendance','settings','tenants','bim','project-config','notifications','quality','safety','process','house-acceptance','measure','workface'];
  for (const target of shortcuts) {
    const source = nav.querySelector(`a[href="#${target}"]`);
    if (source && !source.hidden) short.append(source.cloneNode(true));
  }
  header.after(short);
  return {main:root.querySelector('main'),header};
}

function navLinkForWorkface(page) {
  return `<a class="nav-link" href="#workface" ${page==='workface' ? 'aria-current="page"' : ''}>${navIcon('M3 7h17m-4-4 4 4-4 4M21 17H4m4 4-4-4 4-4')}工作面移交</a>`;
}

function activeTasks() {
  return filters.project ? workspace.tasks.filter(task => String(task.project_id) === filters.project) : workspace.tasks;
}

function dispatchButtons(header) {
  for (const control of header.querySelectorAll('button:not([data-action])')) {
    if (control.textContent.includes('导出')) markControl(control,'export',control.textContent.includes('BI周报')?'导出台账 CSV':undefined);
    else if (control.textContent.includes('专项') || control.textContent.includes('巡检') ||
      /发起|登记材料|下发实测/.test(control.textContent)) {
      markControl(control,control.textContent.includes('登记材料') ? 'new-material' : 'new-task');
    }
  }
}

function ratio(items, test) {
  return items.length ? (100 * items.filter(test).length / items.length).toFixed(1) + '%' : '—';
}

function summaryKpis(tasks) {
  const quality = tasks.filter(task => task.kind === '质量检查' && task.first_check === '登记问题');
  const process = tasks.filter(task => task.kind === '工序验收' && task.first_check);
  const measured = tasks.filter(task => task.kind === '实测实量' && task.first_check);
  return [
    [ratio(quality, task => task.status === '已销项'), quality.length + ' 项问题','质量整改闭环率'],
    [tasks.filter(task => task.kind === '安全检查' && task.status === '待整改' && overdue(task)).length + ' 项','待处理','安全隐患逾期未改'],
    [ratio(process, task => ['检查通过','工序验收签署通过'].includes(task.first_check)), process.length + ' 项已检查','工序一次通过率'],
    [ratio(measured, task => task.measure_pass === 1), measured.length + ' 项已实测','实测实量合格率']
  ];
}

function drillChart(tasks, group, asRate = true) {
  const buckets = new Map();
  for (const task of tasks) {
    const name = group(task);
    const values = buckets.get(name) || [];
    values.push(task);
    buckets.set(name,values);
  }
  const groups = [...buckets].slice(0,6);
  const max = asRate ? 100 : Math.max(1,...groups.map(([,items]) => items.length));
  const steps = asRate ? 4 : Math.min(4,max);
  const grid = Array.from({length:steps+1}, (_,index) => {
    const y = 155 - index * 132 / steps;
    return `<line x1="50" y1="${y}" x2="620" y2="${y}" stroke="var(--edge)" stroke-dasharray="4 4"/><text x="44" y="${y+4}" text-anchor="end" fill="var(--muted)" font-size="12">${Math.round(max*index/steps)}${asRate ? '%' : ''}</text>`;
  }).join('');
  // Leave enough room between neighbouring labels on narrow displays.
  const labelLimit = Math.min(9, Math.floor(28 / groups.length));
  const bars = groups.map(([name,values],index) => {
    const value = asRate ? 100 * values.filter(task => task.status === '已销项').length/values.length : values.length;
    const height = 132*value/max;
    const x = 50 + (index + .5) * 570 / groups.length;
    const label = name.length > labelLimit ? name.slice(0,labelLimit-1) + '…' : name;
    return `<rect x="${x-21}" y="${155-height}" width="42" height="${height}" rx="7" fill="var(--blue)"><title>${escape(name)} · ${Math.round(value)}${asRate ? '%' : ''}</title></rect>
      <text x="${x}" y="${148-height}" text-anchor="middle" fill="var(--ink-blue)" font-size="12">${Math.round(value)}${asRate ? '%' : ''}</text>
      <text x="${x}" y="177" text-anchor="middle" fill="var(--muted)" font-size="12">${escape(label)}<title>${escape(name)}</title></text>`;
  }).join('');
  return `<svg class="design-chart" viewBox="0 0 640 190" role="img" aria-label="${asRate ? '任务销项率柱状图' : '任务量柱状图'}">${grid}${bars}${groups.length ? '' : '<text x="335" y="93" text-anchor="middle" fill="#50566c" font-size="15">暂无任务数据</text>'}</svg>`;
}

function tabControls(root, active, onSelect) {
  root.classList.add('design-tabs');
  for (const tab of root.querySelectorAll('button[role="tab"]')) {
    const key = tab.id || tab.textContent.trim();
    tab.setAttribute('aria-selected',key === active);
    tab.tabIndex = key === active ? 0 : -1;
    tab.addEventListener('click', () => {
      for (const other of root.querySelectorAll('button[role="tab"]')) {
        other.setAttribute('aria-selected', other === tab);
        other.tabIndex = other === tab ? 0 : -1;
      }
      onSelect(key,tab);
    });
    tab.addEventListener('keydown', event => {
      if (!['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) return;
      const tabs = [...root.querySelectorAll('button[role="tab"]:not([hidden])')];
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
        (tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : tabs.length-1)) % tabs.length;
      event.preventDefault();
      tabs[index].focus();
      tabs[index].click();
    });
  }
}

function statusFilter(renderTable, statuses) {
  const label = statuses.map(([name]) => name);
  const box = document.createElement('div');
  box.className = 'flex flex-wrap items-center gap-gutter-sm design-pills';
  for (const [name,key] of statuses) {
    box.insertAdjacentHTML('beforeend', `<button type="button" class="btn" aria-pressed="${(filters.status || '') === key}">${name}</button>`);
  }
  box.addEventListener('click', event => {
    const control = event.target.closest('button');
    if (!control) return;
    filters.status = statuses[label.indexOf(control.textContent)][1];
    for (const btn of box.querySelectorAll('button')) btn.setAttribute('aria-pressed',btn === control);
    renderTable();
  });
  return box;
}

function workbench() {
  const root = mount('workbench');
  const {main,header} = setupDesktop(root,'workbench');
  dispatchButtons(header);
  const tasks = activeTasks();
  const enabled = kind => workspace.kinds.includes(kind);
  if (!workspace.kinds.length) header.querySelector('[data-action="new-task"]').hidden = true;
  const standardMetrics = ['质量检查','安全检查','工序验收','实测实量'].every(enabled);
  snapshotCards(main,standardMetrics ? summaryKpis(tasks) : [
    [tasks.length+' 项','当前范围','任务总数'],
    [tasks.filter(t=>t.status!=='已销项').length+' 项','进行中','未销项任务'],
    [tasks.filter(overdue).length+' 项','已逾期','逾期任务'],
    [ratio(tasks,t=>t.status==='已销项'),'任务闭环','任务销项率']
  ]);
  const tabs = main.querySelector('[aria-label="BI数据模块"]');
  const tabTemplate = tabs.querySelector('button');
  tabs.replaceChildren(...workspace.kinds.map(kind=>{
    const tab = tabTemplate.cloneNode(true);
    tab.id = 'tab-'+moduleRoutes[kind];
    tab.dataset.kind = kind;
    tab.querySelector('span').textContent = kind;
    tab.setAttribute('aria-controls','panel-quality');
    return tab;
  }));
  const chartPanel = main.querySelector('#panel-quality');
  main.querySelectorAll('.bi-panel:not(#panel-quality)').forEach(panel => panel.remove());
  function showChart(key) {
    const topic = tabs.querySelector('#'+key).dataset.kind;
    const subset = tasks.filter(task => task.kind === topic);
    chartPanel.querySelector('.grid').innerHTML = [
      ['任务总数',subset.length], ['已销项',subset.filter(task => task.status === '已销项').length],
      ['进行中',subset.filter(task => task.status !== '已销项').length]
    ].map(([label,value]) => `<div><p class="font-label text-label-sm text-light-on-surface-variant">${label}</p><p class="font-headline text-headline-md">${value} 项</p></div>`).join('');
    chartPanel.lastElementChild.innerHTML = '<p class="font-label text-label-sm text-light-on-surface-variant">各楼栋任务销项率对比（%）</p>' +
      drillChart(subset,task => task.location.match(/^[^#]+#(?:楼)?/)?.[0] || task.project);
    const selected = tabs.querySelector(`#${key}`);
    chartPanel.setAttribute('aria-labelledby',selected.id);
  }
  const first = tabs.querySelector('button');
  if (first) {
    tabControls(tabs,first.id,showChart);
    showChart(first.id);
  } else {
    chartPanel.innerHTML = '<p class="empty">当前企业暂无授权业务模块</p>';
  }
  const chartHeader = tabs.parentElement.previousElementSibling;
  chartHeader.querySelector('p').textContent='按已开通的业务模块查看项目任务和销项进度。';
  chartHeader.lastElementChild.textContent = '实时任务';
  const feed = main.querySelector('a[href="#all-todos"]').closest('article');
  const openTasks = tasks.filter(task => task.status !== '已销项').sort((a,b) => Date.parse(a.deadline)-Date.parse(b.deadline));
  const alertTitle = feed.querySelector('h2');
  alertTitle.textContent = workspace.settings.inbox_title;
  alertTitle.nextElementSibling.textContent = '共 ' + openTasks.length + ' 项待办';
  feed.firstElementChild.lastElementChild.innerHTML = openTasks.slice(0,3).map(task => `<div class="${insetClass}">
    <div class="section-heading">${badge(overdue(task) ? '逾期' : task.status)}<small>${datetime(task.deadline)}</small></div>
    <a class="font-title text-title-md" href="#task/${task.id}">${escape(task.title)}</a><p class="muted">执行人：${escape(task.assignee)}</p></div>`
  ).join('') || '<p class="empty">暂无待处理任务</p>';
  const alerts = workspace.alerts.filter(alert=>!filters.project || tasks.some(task=>task.id===alert.task_id));
  if (alerts.length) {
    alertTitle.nextElementSibling.textContent = alerts.length + ' 条预警';
    feed.firstElementChild.lastElementChild.innerHTML = alertCards(alerts.slice(0,3));
  }
  feed.querySelector('footer span').textContent = '按任务截止时间排序';
  feed.querySelector('footer a').href = alerts.length ? '#notifications' : '#ledger';
  feed.querySelector('footer a').textContent = alerts.length ? '查看全部预警' : '查看全部待办';
  if (!workspace.settings.inbox_enabled) feed.firstElementChild.lastElementChild.innerHTML = '<p class="empty">站内提醒已暂停</p>';
  const table = main.querySelector('table');
  const ledgerSection = table.closest('section');
  const tools = ledgerSection.querySelector('h2').parentElement.nextElementSibling;
  const note = ledgerSection.querySelector('h2 + p');
  if (note) note.textContent='显示最近 10 项，导出包含当前筛选范围内的全部记录。';
  const update = () => designLedger(table,filteredTasks().slice(0,10));
  tools.replaceWith(statusFilter(update,[['全部',''],['待整改','待整改'],['待复验','待复验']]));
  update();
  const shortcuts = [
    ['bim-dashboard','bim','项目进度看板','跟踪楼栋任务和到期风险'],
    ['quality-safety',enabled('质量检查')?'quality':'safety',enabled('质量检查')?'质量检查':'安全检查','查看检查记录与整改进度'],
    ['handover-flow','workface','工作面移交与验收','查看移交申请和接收记录'],
    ['admin-framework','project-config','检查模板与预警','配置检查项与预警接收人']
  ];
  for (const [oldRoute,destination,title,description] of shortcuts) {
    const card = main.querySelector(`a[href="#${oldRoute}"]`);
    if (!card) continue;
    if (kindsByRoute[destination] && !enabled(kindsByRoute[destination])) {
      card.remove();
      continue;
    }
    card.href = '#' + destination;
    card.querySelector('h3').textContent=title;
    card.querySelector('p').textContent=description;
  }
}

function makeTable() {
  return '<div class="design-scroll-card"><table class="design-table"></table></div>';
}

function qualityLedger() {
  const root = mount('quality');
  const {main,header} = setupDesktop(root,'quality');
  dispatchButtons(header);
  const exportControl = header.querySelector('[data-action="export"]');
  exportControl.removeAttribute('data-action');
  const table = main.querySelector('table');
  const split = table.closest('section');
  const panel = split.querySelector('article');
  const selectors = main.querySelector('[role="tablist"]');
  const tasks = activeTasks().filter(task => ['质量检查','安全检查'].includes(task.kind));
  const filter = name => tasks.filter(task => name === '全部' || (name === '逾期未改' ? overdue(task) && task.status === '待整改' : task.kind === name));
  function show(name) {
    selectedQuality = name;
    const list = filter(name);
    exportControl.onclick = ()=>exportRows(list);
    designLedger(table,list,true);
    const latest = list[0];
    panel.innerHTML = `<header><h2 class="font-headline text-title-lg">问题与整改详情</h2></header>
      ${latest ? `<div class="design-task-summary">${badge(latest.status)}<a class="font-title text-title-md" href="#task/${latest.id}">${escape(latest.title)}</a><p>${escape(latest.project)} · ${escape(latest.location)}</p><p>责任人：${escape(latest.assignee)}</p><p class="muted">更新时间：${datetime(latest.changed_at)}</p></div>` :
      '<p class="empty">暂无检查记录</p>'}`;
  }
  const names = ['全部','质量检查','安全检查','逾期未改'];
  for (const [index,tab] of [...selectors.querySelectorAll('button')].entries()) {
    tab.id = 'q-' + index;
    tab.hidden = index===2 && !workspace.kinds.includes('安全检查');
    if (tab.hidden && selectedQuality===names[index]) selectedQuality='全部';
    tab.textContent = (['全部检查','质量检查','安全检查','逾期未改'][index]) + ' (' + filter(names[index]).length + ')';
    tab.className = 'btn';
  }
  selectors.classList.add('design-pills');
  const scope = selectors.nextElementSibling;
  if (scope) scope.textContent = '当前项目范围';
  tabControls(selectors,'q-' + Math.max(0,names.indexOf(selectedQuality)), key => show(names[Number(key.slice(2))]));
  show(selectedQuality);
}

function statistics() {
  const root = mount('bi-center');
  const {main,header} = setupDesktop(root,'bi');
  const tabs = main.querySelector('[role="tablist"]');
  const descriptions = ['质量检查','安全检查','工序与材料验收','实测实量','分户、承接与移交'];
  const tasks = scopeReport(activeTasks());
  snapshotCards(main,summaryKpis(tasks));
  const chart = main.querySelector('#panel-bi');
  const table = main.querySelector('table');
  function show(index) {
    reportIndex = index;
    const kinds = reportTopic(index);
    reportResult = tasks.filter(task=>kinds.includes(task.kind));
    chart.innerHTML = sectionCard('各楼栋任务分布',drillChart(reportResult,task=>task.location.match(/^[^#]+#(?:楼)?/)?.[0] || task.project,false),'lg:col-span-7') +
      sectionCard('任务状态分布',states.map(status => `<p class="section-heading">${badge(status)}<strong>${reportResult.filter(task=>task.status===status).length} 项</strong></p>`).join(''),'lg:col-span-5');
    designLedger(table,reportResult);
  }
  const items = [...tabs.querySelectorAll('button')];
  items.forEach((item,index)=>{item.textContent=descriptions[index];});
  tabControls(tabs,items[reportIndex].id,key=>show(items.findIndex(item=>item.id===key)));
  table.closest('section').querySelector('h2').textContent='业务任务明细';
  const cycle = pick(header,'button','切换统计周期');
  markControl(cycle,'report-period');
  markControl(pick(header,'button','导出BI周报'),'export-report');
  tabs.parentElement.insertAdjacentHTML('beforeend',`<p class="layout-note">统计周期：${escape(reportDates.start || '不限开始')} 至 ${escape(reportDates.end || '不限结束')} · 按任务创建日期</p>`);
  show(reportIndex);
}

function moduleLedger(page) {
  if (page==='house-acceptance' && !workspace.kinds.includes('分户查验')) return go('handover');
  if (page==='process' && !workspace.kinds.includes('工序验收')) return go('material');
  const kind = kindsByRoute[page];
  const layout = page==='material' ? 'process' : page==='workface' ? 'handover' : page;
  const root = mount(layout);
  const {main,header} = setupDesktop(root,page,false,page==='workface'?'工作面移交与接收确认':undefined);
  dispatchButtons(header);
  const tasks = activeTasks().filter(task => task.kind === kind);
  let exportControl = header.querySelector('[data-action="export"]');
  if (exportControl) {
    exportControl.removeAttribute('data-action');
  } else {
    exportControl = document.createElement('button');
    exportControl.type = 'button';
    exportControl.className = 'btn';
    const actions = header.querySelector('.page-actions');
    if (actions.matches('button')) {
      const group = document.createElement('div');
      group.className='actions page-actions';
      actions.before(group);
      actions.classList.remove('page-actions');
      group.append(exportControl,actions);
    } else actions.prepend(exportControl);
  }
  exportControl.textContent='导出台账 CSV';
  exportControl.onclick=()=>exportRows(tasks,kind);
  if (page==='workface') markControl(header.querySelector('[data-action="new-task"]'),'new-task','发起工作面移交');
  if (layout==='process') {
    const process = activeTasks().filter(t=>t.kind==='工序验收' && t.first_check);
    const material = activeTasks().filter(t=>t.kind==='材料验收' && t.first_check);
    header.querySelector('[data-action="new-task"]').hidden = !workspace.kinds.includes('工序验收');
    header.querySelector('[data-action="new-material"]').hidden = !workspace.kinds.includes('材料验收');
    markControl(header.querySelector('[data-action="new-task"]'),'new-process');
    snapshotCards(main,[
      [ratio(process,t=>['检查通过','工序验收签署通过'].includes(t.first_check)),process.length+' 项已检查','工序一次通过率'],
      [ratio(material,t=>t.first_check==='检查通过'),material.length+' 批已检查','材料进场合格率'],
      [activeTasks().filter(t=>t.kind==='工序验收' && t.status==='待验收').length+' 项','待签署','待验收工序'],
      [material.filter(t=>t.first_check==='登记问题' && t.status!=='已销项').length+' 批','待处理','未销项不合格材料']
    ]);
  }
  const kpiCards = Array.from(main.querySelectorAll('[data-component-id="card-elevated"]'));
  if (layout==='process') kpiCards.forEach((card,index)=>{
    card.hidden=!workspace.kinds.includes(index%2===0?'工序验收':'材料验收');
  });
  if (kpiCards.length && layout!=='process') snapshotCards(main,[
    [ratio(tasks,t=>t.status==='已销项'),'任务闭环','任务销项率'],
    [tasks.filter(t=>t.status==='待整改').length+' 项','待处理','待整改'],
    [tasks.filter(t=>t.status==='待复验').length+' 项','待处理','待复验'],
    [tasks.filter(overdue).length+' 项','已逾期','逾期任务']
  ]);
  const tabs = main.querySelector('[role="tablist"]');
  if (tabs) {
    const items = [...tabs.querySelectorAll('button')];
    const panels = [...main.querySelectorAll('[role="tabpanel"]')];
    if (layout==='process') {
      items[0].hidden = !workspace.kinds.includes('工序验收');
      items[1].hidden = items[2].hidden = !workspace.kinds.includes('材料验收');
      const count = activeTasks().filter(t=>t.kind==='材料验收' && t.first_check==='登记问题').length;
      items[2].textContent = '不合格材料处置（'+count+'）';
    }
    if (page==='safety') items[2].textContent='安全检查项库';
    const show = key => {
      const index = items.findIndex(item=>item.id===key);
      const panel = main.querySelector('#' + items[index].getAttribute('aria-controls'));
      if (!panel) return;
      panels.forEach(item => {item.hidden = item !== panel; item.classList.toggle('hidden',item !== panel);});
      let subset = tasks;
      exportControl.hidden = page==='safety' && index===2;
      if (page === 'safety' && index === 0) subset = tasks.filter(t=>t.first_check === '登记问题');
      if (page === 'safety' && index === 2) {
        const templates = workspace.templates.filter(t=>t.kind==='安全检查' && t.active);
        panel.innerHTML = '<a href="#project-config">管理安全检查模板</a>' + makeTable();
        designTable(panel.querySelector('table'),['模板','检查项'],templates.map(t=>[escape(t.name),
          t.items.map(escape).join('<br>')]),'尚未配置启用的安全检查模板');
        return;
      }
      if (page === 'measure' && index === 0) subset = tasks.filter(t=>t.measure_pass === 0);
      if (layout === 'process') {
        const category = index === 0 ? '工序验收' : '材料验收';
        subset = activeTasks().filter(t=>t.kind===category && (index<2 || t.first_check==='登记问题'));
        exportControl.onclick=()=>exportRows(subset,category);
      } else {
        exportControl.onclick=()=>exportRows(subset,kind);
      }
      panel.innerHTML = makeTable();
      if (layout==='process') acceptanceTable(panel.querySelector('table'),subset,index===0?'工序验收':'材料验收');
      else designLedger(panel.querySelector('table'),subset);
    };
    const tab = items[page === 'material' ? 1 : 0];
    tabControls(tabs,tab.id,show);
    show(tab.id);
    return;
  }
  if (page==='house-acceptance') {
    houseArchive(main.lastElementChild,tasks);
    if (workspace.kinds.includes('承接查验')) {
      main.insertAdjacentHTML('beforeend',sectionCard('承接查验与遗留移交','<a href="#handover">打开承接查验台账</a>'));
    }
  } else {
    if (page==='handover') {
      const allRounds = [...new Set(tasks.map(task=>task.spec.acceptance_round).filter(Boolean))].sort((a,b)=>b-a);
      main.insertAdjacentHTML('afterbegin',`<div class="filters">${select('查验轮次','round',
        [['','全部轮次'],...allRounds.map(round=>[round,'第 '+round+' 轮'])])}
        <p class="layout-note" aria-live="polite"></p></div>`);
      const round = main.querySelector('[name=round]');
      round.required = false;
      const showRound = () => {
        const subset = tasks.filter(t=>!round.value || t.spec.acceptance_round===Number(round.value));
        exportControl.onclick=()=>exportRows(subset,kind);
        const count = status => subset.filter(t=>t.status===status).length;
        main.querySelector('.filters p').textContent = `共 ${subset.length} 项 · 待整改 ${count('待整改')} · 待复验 ${count('待复验')} · 待交付 ${count('待交付')} · 已销项 ${count('已销项')}`;
        acceptanceTable(main.querySelector('table'),subset,kind);
      };
      round.onchange = showRound;
      showRound();
    } else acceptanceTable(main.querySelector('table'),tasks,kind);
    main.querySelectorAll('main section:not(:has(table))').forEach(section=>section.remove());
  }
}

function adminFields() {
  return input('管理员姓名','name','required maxlength="50"') +
    input('管理员账号','account','required minlength="3" maxlength="64" autocomplete="off"') +
    input('初始密码','password','type="password" required minlength="10" maxlength="128" autocomplete="new-password"');
}

function checkedModules(form) {
  return [...form.querySelectorAll('[name="module"]:checked')].map(node => node.value);
}

function moduleChecks(all, selected) {
  return all.map(kind => `<label class="design-check">${escape(kind)}<input type="checkbox" name="module" value="${escape(kind)}" ${selected.includes(kind) ? 'checked' : ''}></label>`).join('');
}

function tenantPage(main,header) {
  const tenants = platform.tenants;
  const activeCount = tenants.filter(tenant => tenant.active).length;
  snapshotCards(main,[
    [tenants.length + ' 家',activeCount + ' 家启用'],
    [tenants.reduce((sum,tenant)=>sum+tenant.projects,0) + ' 个','已接入'],
    [platform.settings.inbox_enabled ? '1 个' : '0 个',platform.settings.inbox_enabled ? '站内提醒' : '已暂停'],
    [platform.feedback.filter(item=>!item.reply).length + ' 条','待回复']
  ]);
  markControl(pick(header,'button','审计日志'),'audit-page');
  markControl(pick(header,'button','创建企业租户'),'new-tenant');
  const pending = platform.applications.filter(item=>item.status==='待审核').length;
  header.querySelector('.page-actions').insertAdjacentHTML('afterbegin',
    `<a href="#applications" class="btn">企业申请审核 · ${pending}</a>`);
  main.insertAdjacentHTML('beforeend','<section id="tenant-managers"></section>');
  const table = main.querySelector('table');
  const panel = main.querySelector('article[data-component-id="card-action"]');
  if (!tenants.some(tenant=>tenant.id === tenantSelection)) tenantSelection = tenants[0]?.id;
  function fill() {
    designTable(table,['企业租户','接入项目','账号数','状态'],tenants.map(tenant=>[
      `<button type="button" class="font-title text-title-md text-light-primary" data-tenant-id="${tenant.id}" aria-pressed="${tenant.id===tenantSelection}">${escape(tenant.name)}</button>`,
      tenant.projects,tenant.users,badge(tenant.active ? '启用' : '暂停')
    ]),'暂无企业租户');
    table.querySelector('button[aria-pressed="true"]')?.closest('tr').classList.add('selected');
    const chosen = tenants.find(tenant=>tenant.id === tenantSelection);
    if (!chosen) {
      panel.innerHTML = '<p class="empty">先创建企业租户，再配置子系统权限。</p>';
      return;
    }
    const title = panel.querySelector('h2');
    const managers = main.querySelector('#tenant-managers');
    managers.innerHTML = sectionCard(chosen.name+' · 企业管理员',
      `<div class="section-heading"><a href="#workbench" class="text-light-primary">企业登录地址　${escape(location.origin)}/#workbench</a>
      ${chosen.active?button('新增企业管理员','new-manager'):badge('企业暂停')}</div>`+makeTable());
    managerTable(managers.querySelector('table'),chosen.managers);
    if (title) title.textContent = chosen.name + ' · 子系统配置';
    panel.querySelector('header p').textContent = '配置当前租户可访问的业务模块。暂停租户会使其账号退出。';
    panel.querySelector('header h2 + span').textContent = '企业租户';
    const body = panel.children[1];
    body.innerHTML = `<form class="design-tenant-form"><label class="design-check">启用企业租户
      <input type="checkbox" name="active" ${chosen.active ? 'checked' : ''} ${chosen.protected ? 'disabled' : ''}></label>
      ${moduleChecks(platform.kinds,chosen.modules)}${errorBox()}
      <div class="form-actions"><button type="submit" class="btn primary">保存租户权限配置</button></div></form>`;
    const form = body.querySelector('form');
    const footer = panel.querySelector('footer');
    if (footer) footer.hidden = true;
    formSubmit(form,async () => {
      await api('platform/tenants/' + chosen.id,{
        active:form.elements.active.checked,modules:checkedModules(form),version:chosen.version
      });
      await reloadWorkspace();
      await render();
      announce('租户配置已保存');
    });
  }
  table.addEventListener('click',event=>{
    const control = event.target.closest('[data-tenant-id]');
    if (!control) return;
    tenantSelection = Number(control.dataset.tenantId);
    fill();
    table.querySelector('[aria-pressed="true"]')?.focus();
  });
  fill();
}

function feedbackCards(items, forPlatform) {
  return `<div class="design-feedback">${items.map(item=>`<div class="${insetClass}"><div class="section-heading">
      <strong>${forPlatform ? escape(item.name) + ' · ' + escape(item.tenant) : datetime(item.created_at)}</strong>
      ${badge(item.reply ? '已回复' : '待回复')}</div><p>${escape(item.message)}</p>
      ${item.reply ? `<p class="muted">平台回复：${escape(item.reply)}</p>` :
        forPlatform ? `<button class="btn" type="button" data-action="reply-feedback" data-id="${item.id}">回复并标记处理</button>` : ''}
      </div>`).join('') || '<p class="empty">暂无意见反馈</p>'}</div>`;
}

function logsPage(main,header) {
  const logTabs = main.querySelector('[role="tablist"]');
  const table = main.querySelector('table');
  const right = main.firstElementChild.lastElementChild;
  right.innerHTML = sectionCard('消息推送通道状态',`<p class="design-check">站内提醒 ${badge(platform.settings.inbox_enabled ? '已开启' : '已暂停')}</p>
    ${button('配置站内提醒','configure-channel')}<p class="layout-note">短信和原生 App 推送待接入。</p>`) +
    sectionCard('最新用户意见反馈',feedbackCards(platform.feedback.slice(0,4),true));
  logTabs.parentElement.insertAdjacentHTML('afterend',`<form class="panel audit-filter">
    ${input('日志搜索','term','type="search" maxlength="100" placeholder="账号、企业、事件或来源地址"')}
    <div class="form-grid">${input('开始日期','start','type="date"')}${input('结束日期','end','type="date"')}</div>
    <div class="section-heading"><span class="muted">北京时间 · 最多显示并导出 500 条</span>
    <button class="btn primary" type="submit">查询日志</button></div>${errorBox()}</form>`);
  const form=main.querySelector('.audit-filter');
  const download=pick(header,'button','导出审计日志');
  let request=0;
  async function search(values) {
    const current=++request;
    download.disabled=true;
    platform.logs=[];
    designTable(table,['操作时间','操作者','企业租户','事件','说明'],[],'正在读取日志…');
    logTabs.nextElementSibling.textContent='';
    try {
      if (values.start && values.end && values.start>values.end) throw new Error('开始日期不能晚于结束日期');
      const {items,more}=await api('platform/audit?'+new URLSearchParams({...values,category:auditType}));
      if (request!==current || !main.isConnected) return;
      platform.logs=items;
      designTable(table,['操作时间','操作者','企业租户','事件','说明'],items.map(log=>[
        datetime(log.occurred_at),escape(log.actor),escape(log.tenant),escape(log.action),escape(log.detail)
      ]),'暂无匹配的审计记录');
      logTabs.nextElementSibling.textContent=more?'已显示最近 500 条':items.length+' 条记录';
      download.disabled=!items.length;
    } catch(error) {
      if (request===current) designTable(table,['日志'],[],error.message);
    }
  }
  formSubmit(form,search);
  function show(type) {
    auditType=type==='登录审计'?'登录':'操作';
    search(Object.fromEntries(new FormData(form)));
  }
  tabControls(logTabs,auditType === '登录' ? '登录审计' : '操作日志',show);
  show(auditType === '登录' ? '登录审计' : '操作日志');
  markControl(download,'export-audit');
}

function mobileConfigPage(main,header) {
  const settings = platform.settings;
  snapshotCards(main,[
    [settings.mobile_modules.length + ' 项','业务入口'],
    ['V' + settings.mobile_version,'当前版本','现场端版本'],
    [platform.feedback.filter(item=>!item.reply).length+' 条','待回复']
  ]);
  const table = main.querySelector('table');
  const right = main.lastElementChild.lastElementChild;
  const left = main.lastElementChild.firstElementChild;
  left.querySelector('h2').textContent = '现场端作业入口';
  if (left.querySelector('h2').nextElementSibling) left.querySelector('h2').nextElementSibling.textContent = '企业授权范围内显示';
  designTable(table,['业务入口','显示状态'],platform.kinds.map(kind=>[
    escape(kind),badge(settings.mobile_modules.includes(kind) ? '已开启' : '已关闭')
  ]));
  right.innerHTML = sectionCard('移动端版本发布策略',`<p class="font-headline text-headline-md">V${escape(settings.mobile_version)}</p>
    <p class="layout-note">${escape(settings.mobile_notes || '暂无版本说明')}</p>`) +
    sectionCard('最新用户意见反馈',feedbackCards(platform.feedback.slice(0,4),true));
  markControl(pick(header,'button','发布新版本'),'publish-mobile');
  const originalSave = pick(main,'button','保存配置');
  if (originalSave) markControl(originalSave,'configure-mobile');
  else left.insertAdjacentHTML('beforeend',button('保存配置','configure-mobile'));
}

async function saasPage(page, request) {
  const layout = page === 'mobile-config' ? 'mobile-config' : ['logs','message-config','feedback'].includes(page) ? 'logs' : 'tenants';
  const root = mount(layout);
  const titles = {'platform-users':'平台管理员','subsystems':'租户管理与子系统权限配置',
    'apps':'应用接入管理','feedback':'系统意见反馈','message-config':'消息模板与通道','applications':'企业申请审核'};
  const {main,header} = setupDesktop(root,page,true,titles[page]);
  const original = [...main.children];
  original.forEach(element => {element.hidden=true;});
  const loading = document.createElement('p');
  loading.className = 'empty';
  loading.textContent = '正在加载平台数据…';
  main.prepend(loading);
  try {
    const data = await api('platform/overview');
    if (request !== renderId) return;
    platform = data;
    loading.remove();
    original.forEach(element => {element.hidden=false;});
    if (page === 'tenants' || page === 'subsystems') return tenantPage(main,header);
    if (page === 'logs') return logsPage(main,header);
    if (page === 'mobile-config') return mobileConfigPage(main,header);
    for (const control of header.querySelectorAll('button:not([data-action])')) control.hidden = true;
    if (page === 'applications') return applicationsPage(main);
    if (page === 'platform-users') {
      main.innerHTML = sectionCard('平台管理员',makeTable() + '<div class="form-actions">' + button('新增平台管理员','new-platform-admin','primary') + '</div>');
      managerTable(main.querySelector('table'),platform.admins);
    } else if (page === 'feedback') {
      main.innerHTML = sectionCard('用户意见反馈',feedbackCards(platform.feedback,true));
    } else if (page === 'message-config') {
      main.innerHTML = sectionCard('站内提醒',`<p class="design-check">${escape(platform.settings.inbox_title)} ${badge(platform.settings.inbox_enabled ? '已开启' : '已暂停')}</p>
        ${button('配置站内提醒','configure-channel','primary')}<p class="layout-note">短信和原生 App 推送待接入。</p>`);
    } else {
      main.innerHTML = sectionCard('当前接入应用',makeTable());
      designTable(main.querySelector('table'),['应用','接入方式','状态'],[
        ['项目管理后台','浏览器','已接入'],['现场端','移动浏览器','已接入'],['微信小程序','现场人员账号','可联调'],
        ['工地闸机','标准通行事件接口','按项目配置'],['BIM 联动','模型引擎','待接入']
      ]);
    }
  } catch (error) {
    if (request === renderId) {
      loading.textContent = error.message;
      if (!loading.isConnected) main.append(loading);
    }
  }
}

async function updatePlatform(path,data,message) {
  await api('platform/' + path,data);
  if (!platformRoutes.includes(route())) await reloadWorkspace();
  await render();
  announce(message);
}

const platformCommands = {
  'audit-page': () => go('logs'),
  'new-tenant': () => modal('创建企业租户',input('企业名称','tenant','required maxlength="100"') +
    input('首个项目名称','project','required maxlength="100"') + adminFields(), async data => {
    const result = await api('platform/tenants',data);
    tenantSelection = result.id;
    await render();
    announce('企业租户及管理员已创建');
  },'创建租户'),
  'new-platform-admin': () => modal('新增平台管理员',adminFields(),
    data => updatePlatform('admins',data,'平台管理员已创建')),
  'new-manager': () => {
    const tenant = platform.tenants.find(t=>t.id===tenantSelection);
    modal('新增企业管理员','<p>'+escape(tenant.name)+'</p>'+adminFields(),
      data=>updatePlatform('managers/'+tenant.id,data,'企业管理员已创建'));
  },
  'configure-channel': () => modal('配置站内提醒',input('提醒标题','title','required maxlength="60"') +
    select('消息通道','enabled',[[1,'启用'],[0,'暂停']],Number(platform.settings.inbox_enabled)), data =>
    updatePlatform('channels',{title:data.title,enabled:data.enabled==='1'},'站内提醒配置已保存')),
  'configure-mobile': () => modal('配置移动端作业入口',moduleChecks(platform.kinds,platform.settings.mobile_modules),
    () => updatePlatform('mobile',{modules:checkedModules(editor.querySelector('form'))},'作业入口配置已保存')),
  'publish-mobile': () => modal('发布现场端版本说明',input('版本号','version','required maxlength="25" placeholder="例如 1.2.0"') +
    area('版本说明','notes'), data => updatePlatform('mobile',{...data,modules:platform.settings.mobile_modules},'现场端版本说明已更新'),'发布'),
  'reply-feedback': control => modal('回复用户反馈',area('回复内容','reply',true),
    data => updatePlatform('feedback/' + control.dataset.id,data,'已回复用户反馈'),'提交回复'),
  'export-audit': () => downloadCsv('智慧营建-审计日志.csv',['时间','类型','账号','企业租户','事件','说明'],
    platform.logs.filter(log=>log.category===auditType).map(log=>[
      datetime(log.occurred_at),log.category,log.actor,log.tenant,log.action,log.detail
    ]))
};


function notificationPage() {
  const root = mount('notifications');
  const {main,header} = setupDesktop(root,'notifications');
  dispatchButtons(header);
  const layout = main.querySelector('table').closest('section');
  const taskIds = new Set(activeTasks().map(task=>task.id));
  const notices = workspace.alerts.filter(item=>taskIds.has(item.task_id));
  const parts = [...layout.children];
  if (parts[0]) parts[0].innerHTML = `<div class="section-heading"><h2 class="font-headline text-title-lg">项目档案</h2></div>${makeTable()}`;
  if (parts[1]) parts[1].innerHTML = `<h2 class="font-headline text-title-lg">${escape(workspace.settings.inbox_title)}</h2>${alertCards(notices)}`;
  designTable(layout.querySelector('table'),['当前企业','项目名称'],workspace.projects.map(project=>[
    escape(session.user.tenant),escape(project.name)
  ]));
}

function taskCards(tasks) {
  return tasks.map(task=>`<article class="${cardClass}">
    <header class="section-heading"><span class="font-mono text-mono-md">#${task.id} · ${escape(task.location)}</span>
    ${badge(overdue(task) ? '逾期' : task.status)}</header>
    <div><h3 class="font-title text-title-md">${escape(task.title)}</h3><p class="muted">${escape(task.kind)} · 截止 ${datetime(task.deadline)}</p></div>
    <footer class="form-actions"><a class="btn primary" href="#task/${task.id}">查看任务</a></footer></article>`
  ).join('') || '<p class="empty">暂无任务</p>';
}

function mobileTodo(page) {
  const root = mount('app-todo',true);
  const bar = root.querySelector('header');
  const profile = bar.querySelectorAll('p');
  profile[0].textContent = session.user.tenant;
  profile[1].textContent = session.user.name + ' · 现场巡检员';
  profile[0].parentElement.previousElementSibling.textContent = session.user.name[0];
  const bell = bar.querySelector('button');
  bell.querySelector('[role="status"]')?.remove();
  markControl(bell,'mobile-alerts');
  bell.hidden = !workspace.settings.inbox_enabled;
  const all = workspace.tasks;
  const open = all.filter(task=>task.status!=='已销项').sort((a,b)=>Date.parse(a.deadline)-Date.parse(b.deadline));
  const values = [open.length,workspace.alerts.filter(item=>item.level==='逾期预警').length,
    open.filter(task=>['待复验','待接收','待验收','待交付'].includes(task.status)).length];
  bar.querySelectorAll('[data-design-text-token="display-lg-mobile"]').forEach((node,index)=>{node.textContent=values[index];});
  bar.lastElementChild.lastElementChild.firstElementChild.textContent = '待确认';
  const main = root.querySelector('main');
  const tiles = main.querySelector('[aria-label="现场作业模块"]');
  const allowed = workspace.kinds.filter(kind=>workspace.settings.mobile_modules.includes(kind));
  const baseTile = tiles.querySelector('a[href="#m-handover"]');
  for (const [target,title,icon] of [
    ['#m-property','移动承接查验','M4 21V4h16v17H4m4-12h8m-8 4h8m-8 4h4'],
    ['#m-workface','工作面移交','M3 7h17m-4-4 4 4-4 4M21 17H4m4 4-4-4 4-4']
  ]) {
    const tile = baseTile.cloneNode(true);
    tile.href=target;
    tile.firstElementChild.innerHTML=navIcon(icon);
    tile.lastElementChild.textContent=title;
    baseTile.parentElement.append(tile);
  }
  for (const link of tiles.querySelectorAll('a')) {
    const mapping = {'#m-quality':'质量检查','#m-safety':'安全检查','#m-process':'工序验收',
      '#m-material':'材料验收','#m-measure':'实测实量','#m-handover':'分户查验',
      '#m-property':'承接查验','#m-workface':'工作面移交'};
    const kind = mapping[link.getAttribute('href')];
    const module = moduleRoutes[kind];
    link.href = '#m/' + module;
    link.hidden = !allowed.includes(kind);
  }
  const actions = [
    allowed.includes('工序验收') ? button('发起工序报验','field-process','primary') : '',
    allowed.includes('工作面移交') ? button('发起工作面移交','field-handoff','primary') : ''
  ].join('');
  if (actions) tiles.insertAdjacentHTML('beforeend','<div class="actions">'+actions+'</div>');
  const section = main.querySelector('[aria-label="今日待办清单"]');
  const kind = page.startsWith('m/') ? kindsByRoute[page.slice(2)] : undefined;
  section.querySelector('h2').textContent = kind || (page === 'app-inspect' ? '我的业务台账' : '今日待办与复验');
  section.querySelector('h2').nextElementSibling.textContent = kind ? '全部状态' : '按截止时间排序';
  section.querySelectorAll('article').forEach(article=>article.remove());
  section.insertAdjacentHTML('beforeend',taskCards(kind ? all.filter(task=>task.kind===kind) : page==='app-inspect' ? all : open));
  if (page === 'app-bi') {
    tiles.hidden = true;
    section.innerHTML = sectionCard('现场任务状态',states.map(status=>`<p class="section-heading">${badge(status)}<strong>${all.filter(task=>task.status===status).length} 项</strong></p>`).join(''));
  }
  mobileNav(root,page);
}

function mobileNav(root,page) {
  const nav = root.querySelector('nav[aria-label="底部导航"]');
  if (!nav) return;
  for (const link of nav.querySelectorAll('a')) {
    const current = link.hash === '#app-todo' ? page === 'workbench' || page === 'app-todo' || page.startsWith('m/') : link.hash.slice(1) === page;
    link.classList.toggle('text-light-primary',current);
    if (current) link.setAttribute('aria-current','page');
    if (link.hash === '#app-todo') link.href = '#workbench';
  }
}

function mobileProfile() {
  const root = mount('app-me',true);
  root.querySelector('h1').textContent = session.user.name + ' · 现场巡检员';
  const header = root.querySelector('header');
  const profile = header.querySelector('p');
  if (profile) profile.textContent = session.user.tenant;
  const version = header.querySelector('span.rounded-full');
  if (version) version.textContent = 'V' + workspace.settings.mobile_version;
  header.firstElementChild.firstElementChild.textContent = session.user.name[0];
  const main = root.querySelector('main');
  main.firstElementChild.innerHTML = `<h2 class="font-headline text-title-lg">个人与项目概览</h2><p>${escape(session.user.tenant)}</p>
    <p class="muted">现场端 V${escape(workspace.settings.mobile_version)}</p>
    <p class="layout-note">${escape(workspace.settings.mobile_notes)}</p>`;
  for (const link of main.querySelectorAll('a')) {
    const actions = {'#pwd':'password','#feedback':'my-feedback','#delete-account':'logout'};
    const action = actions[link.hash];
    if (!action) continue;
    if (action === 'logout') {
      link.querySelector('span:not([aria-hidden])').textContent = '退出登录';
      link.querySelector('[data-design-text-token="label-sm"]')?.remove();
    }
    markControl(link,action);
  }
  mobileNav(root,'app-me');
  main.firstElementChild.insertAdjacentHTML('beforeend','<a href="#my-attendance" class="btn primary">我的考勤</a>');
}

function designAuth() {
  const root = mount('app-login',true);
  const setup = session.setup;
  const form = root.querySelector('form');
  const tabs = root.querySelector('[role="tablist"]');
  tabs.querySelector('button').textContent = setup ? '初始化平台' : '账号登录';
  tabs.querySelector('button').disabled = true;
  const signup = tabs.lastElementChild;
  signup.textContent = '申请企业租户';
  signup.hidden=setup;
  markControl(signup,'registration-info');
  const [account,password] = form.querySelectorAll('input');
  Object.assign(account,{name:'account',required:true,minLength:3,maxLength:64,autocomplete:'username'});
  Object.assign(password,{name:'password',required:true,minLength:setup ? 10 : 1,maxLength:128,autocomplete:setup ? 'new-password' : 'current-password'});
  form.querySelector('input[type="checkbox"]').closest('.justify-between').remove();
  if (setup) {
    form.insertAdjacentHTML('afterbegin',input('企业名称','tenant','required maxlength="100"') +
      input('姓名','name','required maxlength="50"') + input('项目名称','project','required maxlength="100"'));
  }
  const submit = form.querySelector('button');
  submit.type = 'submit';
  submit.classList.add('design-button');
  if (setup) submit.textContent = '创建并进入工作台';
  submit.insertAdjacentHTML('beforebegin',errorBox());
  root.querySelector('footer p').textContent = setup ? '首次使用请创建平台管理员' : '企业管理员和员工使用分配的账号登录';
  if (!setup) {
    form.insertAdjacentHTML('afterend','<div class="form-actions">'+button('忘记密码','forgot-password')+'</div>');
  }
  formSubmit(form,async data => {
    await api(setup ? 'setup' : 'login',data);
    session = await api('session');
    filters = {};
    await reloadWorkspace();
    const target = route();
    go(!session.user.active ? 'tenants' : platformRoutes.includes(target) && !session.user.platform ? 'workbench' : target);
  });
}

function evidence(card, event) {
  const frame = card.lastElementChild;
  frame.innerHTML = event ? `<a href="/api/photos/${event.id}" target="_blank" rel="noopener"><img class="history-photo" src="/api/photos/${event.id}" alt="现场照片"></a>` :
    '<p class="muted">暂无现场照片</p>';
  card.firstElementChild.lastElementChild.textContent = event ? datetime(event.occurred_at) : '—';
}

async function desktopDetail(id,request) {
  const root = mount('issue-detail');
  const {main,header} = setupDesktop(root,'ledger',false,'问题详情 · #' + id);
  for (const control of header.querySelectorAll('button:not([data-action])')) control.hidden = true;
  const blocks = [...main.children];
  blocks.forEach(block=>{block.hidden=true;});
  main.insertAdjacentHTML('afterbegin','<p data-loading class="empty">正在读取任务详情…</p>');
  try {
    const {task,history} = await api('tasks/' + id);
    if (request !== renderId) return;
    main.querySelector('[data-loading]').remove();
    blocks.forEach(block=>{block.hidden=false;});
    main.id = 'content';
    main.detailTask = task;
    const metadata = [
      [task.location,'检查部位'],[task.title,'关联检查项'],
      [task.assignee,'责任人'],[task.project,'所属项目']
    ];
    [...main.firstElementChild.children].forEach((cell,index)=>{
      cell.firstElementChild.textContent = metadata[index][1];
      cell.lastElementChild.textContent = metadata[index][0];
    });
    const cards = main.querySelectorAll('article');
    evidence(cards[0],history.find(event=>event.action==='登记问题' && event.has_photo));
    evidence(cards[1],history.filter(event=>event.has_photo && event.action==='提交整改').at(-1));
    const review = cards[2];
    const actions = allowedActions(task);
    review.innerHTML = `<h2 class="font-headline text-title-lg">任务处理</h2>
      <div class="ledger-status">${badge(task.status)} ${overdue(task) ? badge('逾期') : ''}</div>
      <p class="layout-note">检查要求：${escape(task.instruction || '—')}</p>
      <p class="layout-note">截止：${datetime(task.deadline)}</p>
      <div class="form-actions">${task.status==='已销项'?'':button('调整任务','adjust-task')}${Object.entries(actions).map(([key,title])=>button(title,'event-'+key,key==='return'?'danger':'primary')).join('')}</div>`;
    const current = main.querySelector('.grid').nextElementSibling;
    const record = recordMarkup(task);
    current.insertAdjacentHTML('afterend',(record ? sectionCard('业务档案',record) : '') +
      sectionCard('闭环流转留痕',historyMarkup(history)));
    const back = header.querySelector('a');
    if (back) back.href = '#ledger';
  } catch (error) {
    if (request === renderId) {
      const loading = main.querySelector('[data-loading]');
      if (loading) loading.textContent = error.message;
      else announce(error.message);
    }
  }
}

function historyMarkup(history) {
  return `<ol class="history">${history.map(event=>{
    const measured = event.measurements ? JSON.parse(event.measurements) : null;
    return `<li><strong>${escape(event.action)}</strong> · ${escape(event.name)}<br>
      <time datetime="${escape(event.occurred_at)}">${datetime(event.occurred_at)}</time>
      ${event.note ? `<p>${escape(event.note)}</p>` : ''}
      ${eventDetails(event)}
      ${measured ? `<p>允许偏差 ±${measured.tolerance} mm · ${measured.points.map((value,index)=>'A'+(index+1)+' '+value+' mm').join(' / ')} · ${measured.hotspots} 个超差点</p>` : ''}
      ${event.has_photo ? `<a href="/api/photos/${event.id}" target="_blank" rel="noopener"><img class="history-photo" src="/api/photos/${event.id}" alt="现场照片" loading="lazy"></a>` : ''}</li>`;
  }).join('')}</ol>`;
}

async function mobileDetail(id,request) {
  const {task,history} = await api('tasks/' + id);
  if (request !== renderId) return;
  const measured = task.kind==='实测实量' && ['待检查','待整改'].includes(task.status);
  const root = mount(measured ? 'app-measure' : 'app-review',true);
  const header = root.querySelector('header');
  header.querySelector('a').href = '#workbench';
  header.querySelector('h1').textContent = measured ? '现场实测录入' : '隐患整改与复验';
  header.lastElementChild.textContent = task.status;
  const desc = header.querySelector('p');
  if (desc) desc.textContent = task.location;
  const main = root.querySelector('main');
  main.id = 'content';
  main.detailTask = task;
  main.innerHTML = sectionCard(task.title,`<p>${escape(task.project)} · ${escape(task.location)}</p><p class="muted">${escape(task.instruction || task.kind)}</p>
    <p class="muted">截止 ${datetime(task.deadline)}</p>${recordMarkup(task)}`) + sectionCard('流转记录',historyMarkup(history));
  const actions = allowedActions(task);
  root.querySelector('footer').innerHTML = `<div class="form-actions">${Object.entries(actions).map(([key,title])=>button(title,'event-'+key,'primary')).join('')}
    ${button('刷新','refresh')}</div>`;
}

function createTaskPage() {
  const root = mount('new-task');
  const header = root.querySelector('header');
  header.querySelector('a').href = '#workbench';
  header.querySelector('h1').textContent = '新建检查与验收任务';
  header.lastElementChild.textContent = session.user.tenant;
  if (!isManager()) {
    header.querySelector('h1').textContent = preferredKind==='工作面移交'?'发起工作面移交':'现场工序报验';
  }
  taskForm(root.querySelector('form'));
}

let preferredKind = '';
function startTask(kind) {
  preferredKind = kind || kindsByRoute[route()] || '';
  go('new-task');
}

function progressBoard() {
  const root=mount('workbench');
  const {main,header}=setupDesktop(root,'bim',false,'项目进度看板');
  header.querySelector('.page-actions').innerHTML = button('刷新','refresh')+button('派发任务','new-task','primary');
  const tasks=activeTasks().slice().sort((a,b)=>Date.parse(a.deadline)-Date.parse(b.deadline));
  const risk=t=>t.status==='已销项'?'已销项':overdue(t)?'逾期':
    Date.parse(t.deadline)-Date.now()<=3*86400000?'三天内到期':'进行中';
  const areaName=t=>t.spec?.building || t.location.match(/^.*?(?:#楼?|号楼|栋|座)/)?.[0] || t.location.split(/[\s，,·/]/)[0] || t.location;
  const groupName=t=>t.project+' · '+areaName(t);
  const groups=new Map();
  for(const task of tasks) {
    const name=groupName(task);
    if (!groups.has(name)) groups.set(name,[]);
    groups.get(name).push(task);
  }
  let selected=groups.has(filters.building)?filters.building:'';
  const buckets=['全部任务','逾期','三天内到期','进行中','已销项'];
  const summary=[...groups].map(([name,items])=>{
    const done=items.filter(t=>risk(t)==='已销项').length;
    const urgent=items.filter(overdue).length;
    return `<button class="building-line" data-building="${escape(name)}" type="button">
      <span>${escape(name)}</span><progress value="${done}" max="${items.length}"></progress>
      <span>${done} / ${items.length} 已销项</span><span class="${urgent?'risk-text':'muted'}">${urgent} 项逾期</span></button>`;
  }).join('');
  main.innerHTML=`<div class="cards">${buckets.filter(k=>k!=='进行中').map(k=>
    `<article class="metric"><span>${k}</span><strong>${k==='全部任务'?tasks.length:tasks.filter(t=>risk(t)===k).length} 项</strong></article>`).join('')}</div>`+
    sectionCard('楼栋与施工部位',`<div class="section-heading"><p class="layout-note">按项目、楼栋或检查部位统计任务销项进度，选择一行查看明细。</p>
      <button class="btn" data-building="">全部部位</button></div><div class="building-list">${summary||'<p class="empty">当前范围暂无任务</p>'}</div>`)+
    sectionCard('任务进度与风险',`<div class="filters">${select('进度范围','risk',buckets.map(k=>[k,k]),filters.risk)}
      ${input('搜索','search',`type="search" placeholder="名称、部位、责任人" value="${escape(filters.query)}"`)}
      <button class="btn" id="schedule-export">导出明细</button></div>
      <p class="layout-note" id="schedule-count"></p>${makeTable()}`);
  let visible;
  function draw() {
    const query=main.querySelector('[name=search]').value;
    const category=main.querySelector('[name=risk]').value;
    Object.assign(filters,{query,risk:category,building:selected});
    main.querySelectorAll('[data-building]').forEach(control=>control.setAttribute('aria-pressed',control.dataset.building===selected));
    visible=tasks.filter(t=>(!selected || groupName(t)===selected) &&
      (category==='全部任务'||risk(t)===category) && [t.title,t.location,t.assignee].join(' ').toLowerCase().includes(query.toLowerCase()));
    main.querySelector('#schedule-count').textContent=(selected||'全部部位')+' · '+visible.length+' 项，按截止时间排序';
    designTable(main.querySelector('table'),['项目与部位','任务','责任人','截止时间','状态','进度'],visible.map(t=>[
      escape(t.project)+'<br>'+escape(t.location),`<a href="#task/${t.id}">${escape(t.title)}</a>`,
      escape(t.assignee),datetime(t.deadline),badge(t.status),badge(risk(t))
    ]));
  }
  main.querySelector('.filters').oninput=draw;
  main.querySelectorAll('[data-building]').forEach(control=>control.onclick=()=>{selected=control.dataset.building; draw();});
  main.querySelector('#schedule-export').onclick=()=>downloadCsv('项目进度.csv',['单号','项目','检查部位','任务','责任人','截止时间','状态','进度'],
    visible.map(t=>[t.id,t.project,t.location,t.title,t.assignee,datetime(t.deadline),t.status,risk(t)]));
  draw();
}

async function personalAttendance(request) {
  const root=mount('app-me',true);
  mobileNav(root,'app-me');
  root.querySelector('header').innerHTML='<a href="#app-me">返回我的</a><h1>我的考勤</h1>';
  const main=root.querySelector('main');
  main.innerHTML=`<form class="${cardClass}">
    ${select('考勤项目','project',[['','全部已关联项目']],'',false)}
    <div class="form-grid">${input('开始日期','start',`type="date" required value="${attendanceDates(Date.now()-6*86400000)}"`)}
    ${input('结束日期','end',`type="date" required value="${attendanceDates(Date.now())}"`)}</div>
    <p class="layout-note">按北京时间统计，每次最多查询 31 天。</p>${errorBox()}
    <button class="btn primary" type="submit">查询考勤</button></form><div class="personal-records" aria-live="polite"></div>`;
  const form=main.querySelector('form');
  const records=main.querySelector('.personal-records');
  formSubmit(form,async fields=>{
    records.replaceChildren();
    const query=new URLSearchParams(fields);
    if(!fields.project) query.delete('project');
    const result=await api('attendance/me?'+query);
    if(request!==renderId) return;
    if(!result.projects.length){
      records.innerHTML='<p class="empty">还没有关联闸机员工编号，请联系项目管理员。</p>';
      return;
    }
    const projects=new Map(result.projects.map(p=>[p.id,p.name]));
    form.elements.project.replaceChildren(new Option('全部已关联项目',''),...result.projects.map(p=>new Option(p.name,p.id)));
    form.elements.project.value=fields.project;
    const line=(entry,title,value,detail)=>`<div class="personal-line"><div class="section-heading"><strong>${title}</strong>${badge(value)}</div>
      <p class="muted">${escape(projects.get(entry.project_id))} · ${escape(detail)}</p></div>`;
    const total=gateDuration(result.daily.reduce((sum,d)=>sum+d.seconds,0));
    records.innerHTML=sectionCard('累计在场 '+total,result.daily.map(d=>line(d,d.day,gateDuration(d.seconds),
      d.visits+' 段'+(d.manual?'，含补录 '+d.manual+' 段':''))).join('')||'<p class="muted">暂无完整进出记录</p>')+
      sectionCard('待核对 · '+result.exceptions.length+' 条',result.exceptions.map(e=>line(e,gateTime.format(e.happened*1000),
        directionNames[e.direction],e.reason)).join('')||'<p class="muted">暂无异常</p>')+
      sectionCard('通行明细 · 最近 200 条',result.events.map(e=>line(e,gateTime.format(e.happened*1000),directionNames[e.direction],'闸机记录')).join('')||'<p class="muted">暂无打卡记录</p>');
  });
  form.requestSubmit();
}

async function renderDesign(page,request) {
  if (!session.user) return designAuth();
  if (platformRoutes.includes(page)) {
    if (session.user.platform) return saasPage(page,request);
    announce('仅平台管理员可访问 SaaS 管控端');
    go('workbench');
    return;
  }
  if (!session.user.active) return saasPage('tenants',request);
  const detail = page.match(/^task\/([1-9][0-9]{0,14})$/);
  if (!isManager()) {
    if (page==='new-task') return createTaskPage();
    if (detail) {
      try { return await mobileDetail(detail[1],request); }
      catch (error) {
        if (request === renderId) {
          mobileTodo('workbench');
          announce(error.message);
        }
        return;
      }
    }
    if (page === 'app-me') return mobileProfile();
    if (page === 'my-attendance') return personalAttendance(request);
    return mobileTodo(page);
  }
  if (detail) return desktopDetail(detail[1],request);
  if (page === 'workbench') return workbench();
  if (page === 'bi') return statistics();
  if (page === 'bim') return progressBoard();
  if (page === 'quality') return workspace.kinds.includes('质量检查') ? qualityLedger() : go('workbench');
  if (page==='settings') return businessDirectory(page,request);
  if (page==='attendance') return attendancePage(request);
  if (page==='project-config') return rulesPage(request);
  if (page === 'notifications') return notificationPage();
  if (page === 'new-task') return createTaskPage();
  if (kindsByRoute[page] && (workspace.kinds.includes(kindsByRoute[page]) ||
    page === 'process' && workspace.kinds.includes('材料验收') ||
    page === 'house-acceptance' && workspace.kinds.includes('承接查验'))) return moduleLedger(page);
  const root = mount('workbench');
  const {main,header} = setupDesktop(root,'ledger',false,'业务台账');
  dispatchButtons(header);
  ledger(main,currentKind());
}

const designCommands = {
  ...platformCommands,
  'forgot-password': () => {
    editor.innerHTML=`<div class="panel-head"><h2 id="dialog-title">重置密码</h2>${button('关闭','cancel')}</div>
      <div class="member-list"><p>现场员工请联系企业管理员，在「项目与人员」中重置密码。</p>
      <p>企业管理员请联系平台管理员，在「租户管理」中选择企业并重置密码。</p>
      <p>重置后需在所有设备重新登录。请及时在个人设置里修改密码。</p></div>`;
    editor.showModal();
  },
  'adjust-task': () => {
    const task=document.querySelector('#content').detailTask;
    const people=workspace.staff.filter(p=>p.role==='field').map(p=>[p.id,p.name+' · '+p.account]);
    const deadline=new Date(task.deadline);
    const local=new Date(deadline.getTime()-deadline.getTimezoneOffset()*60000).toISOString().slice(0,19);
    modal('调整任务',select('执行人','assignee',people,task.assignee_id)+
      (task.receiver_id?select('接收人','receiver',people,task.receiver_id):'')+
      input('截止时间','deadline',`type="datetime-local" required step="1" value="${local}"`)+
      area('调整原因','note',true)+'<p class="muted">调整人员后，接手人可以查看这项任务的全部记录和照片。</p>',
      async data=>{
        await api('tasks/'+task.id,{action:'adjust',version:task.version,assignee:Number(data.assignee),
          receiver:task.receiver_id?Number(data.receiver):undefined,deadline:new Date(data.deadline).toISOString(),note:data.note});
        await reloadWorkspace();
        await render();
        announce('任务已调整，变更已写入流转记录');
      });
  },
  'registration-info': () => openTenantRequest(),
  'new-material': () => startTask('材料验收'),
  'choose-project': () => modal('切换项目',select('当前项目','id', [['','全部项目'],...workspace.projects.map(project=>[project.id,project.name])],filters.project,false),
    async data=>{
      filters.project=data.id;
      filters.building='';
      if (attendanceData && data.id) attendanceData.query.project=data.id;
      shownKey=null;
      await render();
    },'切换'),
  'mobile-alerts': () => modal(workspace.settings.inbox_title,
    alertCards(workspace.alerts),async()=>{},'关闭'),
  'my-feedback': async () => {
    const {items} = await api('feedback');
    modal('意见反馈',area('反馈内容','message',true)+feedbackCards(items.slice(0,5),false),async data=>{
      await api('feedback',data);
      announce('反馈已提交');
    },'提交反馈');
  }
};
