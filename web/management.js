'use strict';

function openTenantRequest(query = false) {
  editor.innerHTML = `<div class="panel-head"><h2 id="dialog-title">${query ? '查询申请进度' : '申请企业租户'}</h2>${button('关闭','cancel')}</div>
    <form>${query ? input('申请查询码','ticket','required maxlength="64" autocomplete="off"') :
      input('企业名称','tenant','required maxlength="100"') +
      input('首个项目名称','project','required maxlength="100"') +
      input('联系人','name','required maxlength="50"') +
      input('联系电话或电子邮箱','contact','required maxlength="100"') +
      '<p class="muted">平台管理员核实信息并开通后，将通过你提供的联系方式交付账号。已有企业的员工请联系本企业管理员。</p>'}
      ${errorBox()}<div class="form-actions"><button class="btn" type="button">${query?'提交新申请':'查询申请进度'}</button>
      <button type="submit" class="btn primary">${query?'查询':'提交申请'}</button></div></form>`;
  editor.querySelector('form button[type=button]').onclick = () => openTenantRequest(!query);
  const form = editor.querySelector('form');
  formSubmit(form,async data=>{
    const result = await api('tenant-requests'+(query?'/status':''),data);
    if (!editor.contains(form)) return;
    form.innerHTML = query ?
      `<p>${badge(result.status)}</p><p>${escape(result.reply || '平台管理员尚未审核，请稍后再查询。')}</p>` :
      `<p>申请已提交。请保存下方查询码，下次从「申请企业租户」查看进度。</p>
      ${input('申请查询码','ticket',`readonly value="${escape(result.ticket)}"`)}`;
    form.insertAdjacentHTML('beforeend','<div class="form-actions">'+button('完成','cancel','primary')+'</div>');
    form.onsubmit = e=>e.preventDefault();
    form.querySelector('input')?.select();
  });
  if (!editor.open) editor.showModal();
}

function applicationsPage(main) {
  const pending = platform.applications.filter(item=>item.status==='待审核');
  main.innerHTML = sectionCard('待审核 · '+pending.length+' 家',
    '<p class="layout-note">开通前请核实联系人和企业信息。审核通过后，请单独把登录地址、账号及初始密码交给申请人。</p>'+makeTable()) +
    sectionCard('审核记录',makeTable());
  const [queue,history] = main.querySelectorAll('table');
  designTable(queue,['申请时间','企业与首个项目','联系人','联系方式','操作'],pending.map(item=>[
    datetime(item.created_at),escape(item.tenant)+'<br>'+escape(item.project),escape(item.name),escape(item.contact),
    `<div class="actions" data-request="${item.id}"><button type="button" class="btn primary" value="approve">审核开通</button>
       <button type="button" class="btn" value="reject">退回</button></div>`
  ]),'没有待审核申请');
  designTable(history,['处理时间','企业','联系人','结果','说明'],platform.applications.filter(item=>item.reviewed_at).map(item=>[
    datetime(item.reviewed_at),escape(item.tenant),escape(item.name),badge(item.status),escape(item.reply)
  ]));
  queue.onclick = event=>{
    const control = event.target.closest('button');
    if (!control) return;
    const item = pending.find(x=>x.id===Number(control.parentElement.dataset.request));
    const approve = control.value==='approve';
    modal(approve?'审核开通':'退回申请',
      `<p>${escape(item.tenant)} · ${escape(item.project)}</p><p class="muted">${escape(item.name)}　${escape(item.contact)}</p>`+
      (approve?adminFields():area('退回原因','reply',true)),async data=>{
        const result = await api('platform/applications/'+item.id,{...data,decision:control.value});
        if (approve) {
          tenantSelection = result.id;
          go('tenants');
        } else await render();
        announce(approve?'企业已开通，请将账号交给申请人':'申请已退回');
      },approve?'确认开通':'确认退回');
    if (approve) editor.querySelector('[name=name]').value=item.name;
  };
}

function accountActions(person) {
  const protectedUser = person.id===session.user.id || (person.platform && person.tenant_id);
  return `<div class="actions account-actions" data-account-id="${person.id}">
    <button type="button" value="edit">编辑</button>
    ${protectedUser?'':`<button type="button" value="reset">重置密码</button>
    <button type="button" value="${person.enabled?'disable':'enable'}">${person.enabled?'停用':'启用'}</button>`}
  </div>`;
}

function manageAccounts(container,people,saas) {
  container.onclick = event=>{
    const control = event.target.closest('[data-account-id] button');
    if (!control) return;
    const person = people.find(item=>item.id===Number(control.parentElement.dataset.accountId));
    const action = control.value;
    let fields = `<p>${escape(person.name)} · ${escape(person.account)}</p>`;
    if (action==='edit') {
      fields += input('姓名','name',`required maxlength="50" value="${escape(person.name)}"`)+
        input('部门或班组','department',`maxlength="80" value="${escape(person.department)}"`);
    } else if (action==='reset') {
      fields += input('新密码','password','type="password" required minlength="10" maxlength="128" autocomplete="new-password"')+
        input('确认新密码','confirmation','type="password" required minlength="10" maxlength="128" autocomplete="new-password"')+
        '<p class="muted">重置后该账号会在所有设备上退出，请单独通知本人登录并修改密码。</p>';
    } else if (action==='disable') {
      fields += '<p>停用后该账号会退出所有设备，已完成的记录将保留。</p>';
      if (person.pending) {
        fields += select('交接 '+person.pending+' 项未完成任务给','replacement',[['','请选择接手人'],
          ...people.filter(p=>p.role==='field' && p.enabled && p.id!==person.id).map(p=>[p.id,p.name+' · '+p.account])])+
          '<p class="muted">任务交接会记录在任务历史中，重新启用账号时不会撤销交接。闸机权限需单独在设备端管理。</p>';
      }
    } else fields += '<p>重新启用后，该人员可以再次登录。</p>';
    modal(control.textContent+' · '+person.account,fields,async data=>{
      if (action==='reset' && data.password!==data.confirmation) throw new Error('两次密码不一致');
      delete data.confirmation;
      if (data.replacement) data.replacement=Number(data.replacement);
      await api((saas?'platform/accounts/':'users/')+person.id,{...data,action,version:person.version});
      if (person.id===session.user.id) session=await api('session');
      await reloadWorkspace();
      await render();
      announce('已更新账号 '+person.account);
    },action==='edit'?'保存':'确认'+control.textContent);
  };
}

function managerTable(target,people) {
  designTable(target,['姓名','管理员账号','状态','操作'],people.map(person=>[
    escape(person.name),escape(person.account),badge(person.enabled?'启用':'停用'),accountActions(person)
  ]));
  manageAccounts(target,people,true);
}

function projectDialog(project) {
  modal(project?'编辑项目档案':'新增项目',
    input('项目名称','name',`required maxlength="100" value="${escape(project?.name)}"`)+
    input('负责人','owner',`maxlength="50" value="${escape(project?.owner)}"`)+
    input('项目地址','address',`maxlength="200" value="${escape(project?.address)}"`),
    async data=>{
      await api('projects'+(project?'/'+project.id:''),project?{...data,version:project.version}:data);
      await reloadWorkspace();
      await render();
      announce('项目档案已保存');
    });
}

async function businessDirectory(page,request) {
  const root = mount('org');
  const {main,header} = setupDesktop(root,page,false,'项目与人员');
  header.querySelector('.page-actions').innerHTML = button('新增项目','new-project')+button('新增现场人员','new-user','primary');
  const enabled = workspace.staff.filter(person=>person.role==='field').length;
  main.innerHTML = `<div class="cards">${[['企业',session.user.tenant],['在建项目',workspace.projects.length],
    ['启用的现场人员',enabled],['已授权业务模块',workspace.kinds.length]].map(([label,value])=>
    `<article class="metric"><span>${label}</span><strong>${escape(value)}</strong></article>`).join('')}</div>`+
    sectionCard('企业人员',`<div class="filters">${input('搜索人员','search','type="search" placeholder="姓名、账号或班组"')}
      ${select('账号状态','status',[['','全部'],['1','启用'],['0','停用']])}
      <a href="#attendance" class="btn">考勤与批量导入</a><button type="button" class="btn" data-download>导出人员</button></div>
      <div class="member-results">正在读取人员档案…</div>`)+sectionCard('项目档案','<div id="directory-projects">'+makeTable()+'</div>');
  const projects=main.querySelector('#directory-projects table');
  designTable(projects,['名称','负责人','项目地址','操作'],workspace.projects.map(p=>[
    escape(p.name),escape(p.owner||'—'),escape(p.address||'—'),`<button class="btn" data-project-id="${p.id}">编辑项目</button>`
  ]));
  projects.onclick=event=>{
    const id=Number(event.target.dataset.projectId);
    if (id) projectDialog(workspace.projects.find(p=>p.id===id));
  };
  const results = main.querySelector('.member-results');
  try {
    const {members} = await api('users');
    if (request!==renderId) return;
    const role = p=>p.role==='manager'?'项目管理员':'现场人员';
    const columns = p=>[p.name,p.account,p.department||'—',role(p),p.enabled?'启用':'停用',p.pending];
    const headings = ['姓名','账号','部门或班组','角色','状态','未完成任务'];
    let visible;
    results.innerHTML = makeTable();
    const table = results.querySelector('table');
    function draw() {
      const query = main.querySelector('[name=search]').value.trim().toLowerCase();
      const status = main.querySelector('[name=status]').value;
      visible = members.filter(p=>(!status || String(p.enabled)===status) &&
        [p.name,p.account,p.department].some(value=>value.toLowerCase().includes(query)));
      designTable(table,[...headings,'操作'],visible.map(person=>[...columns(person).map(escape),
        person.role==='field'?accountActions(person):'<span class="muted">由平台管理</span>']),'暂无匹配人员');
    }
    draw();
    manageAccounts(table,members,false);
    main.querySelector('.filters').oninput=draw;
    main.querySelector('[data-download]').onclick=()=>downloadCsv('企业人员.csv',headings,visible.map(columns));
  } catch (error) { results.textContent=error.message; }
}
