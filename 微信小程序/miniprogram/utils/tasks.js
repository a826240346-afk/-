function formatDate(value) {
  return new Date(new Date(value).getTime() + 8 * 3600000).toISOString().slice(0,16).replace('T',' ');
}

function decorate(task) {
  const past = task.status !== '已销项' && Date.parse(task.deadline) < Date.now();
  return { ...task, deadlineText: formatDate(task.deadline), past };
}

function available(task, user) {
  const sender = task.assignee_id === user.id;
  if (task.kind === '工作面移交') {
    if (sender && ['待检查','待整改'].includes(task.status)) return [['handover_submit','提交移交申请']];
    if (task.receiver_id === user.id && task.status === '待接收') {
      return [['handover_return','接收退回'],['handover_receive','核验并确认接收']];
    }
    return [];
  }
  if (!sender) return [];
  if (task.kind === '工序验收' && task.spec && task.spec.process) {
    return ['待检查','待整改'].includes(task.status) ? [['process_submit','提交工序报验']] : [];
  }
  if (task.kind === '实测实量') {
    if (task.status === '待检查') return [['measure','录入实测']];
    if (task.status === '待整改') return [['remeasure','录入爆点复测']];
    return [];
  }
  if (task.status === '待整改') return [['rectify','提交整改']];
  if (task.status === '待检查') return [['pass','检查合格'],['issue','登记问题']];
  return [];
}

const labels = {
  process:'工序名称',stage:'施工段',material:'材料名称',batch:'进场批次',specification:'规格型号',
  supplier:'供应商',quantity:'进场数量',building:'楼栋',unit:'单元',room:'房号',layout:'户型',
  handoff_scope:'移交范围',completed:'完成情况',punch_list:'遗留问题清单',
  acceptance_scope:'查验范围',acceptance_round:'查验轮次',delivery_to:'接收单位'
};
function fields(task) {
  const values = Object.entries(task.spec || {}).map(([key,value]) => ({ label: labels[key], value }))
    .filter(item => item.label && item.value);
  if (task.receiver) values.push({ label:'接收人',value:task.receiver });
  if (task.template_name) values.push({ label:'检查模板',value:task.template_name });
  return values;
}

module.exports = { formatDate, decorate, available, fields };
