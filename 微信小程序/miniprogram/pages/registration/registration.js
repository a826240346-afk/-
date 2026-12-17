const api = require('../../utils/api');
const { formatDate } = require('../../utils/tasks');
Page({
  data:{tenant:'',project:'',name:'',contact:'',ticket:'',status:'',reply:'',reviewedAt:'',
    mode:'apply',busy:false,error:'',receipt:''},
  edit(event) {
    const key=event.currentTarget.dataset.key;
    this.setData({[key]:event.detail.value,error:''});
    if (key==='ticket') this.setData({status:'',reply:'',reviewedAt:''});
  },
  choose(event) {
    if (!this.data.busy) this.setData({mode:event.currentTarget.dataset.mode,error:''});
  },
  copy() {
    wx.setClipboardData({data:this.data.receipt,
      fail:()=>this.setData({error:'复制失败，请长按查询码手动保存'})});
  },
  async submit() {
    if (this.data.busy) return;
    const {mode,tenant,project,name,contact,ticket}=this.data;
    this.setData({busy:true,error:''});
    try {
      if (mode==='apply') {
        if ([tenant,project,name,contact].some(s=>!s.trim())) throw new Error('请填写完整的企业申请信息');
        const result=await api.request('tenant-requests',{tenant,project,name,contact});
        this.setData({receipt:result.ticket,ticket:result.ticket,status:'待审核',mode:'status',reply:'',
          reviewedAt:'',tenant:'',project:'',name:'',contact:''});
      } else {
        if (!ticket.trim()) throw new Error('请填写申请查询码');
        const result=await api.request('tenant-requests/status',{ticket:ticket.trim()});
        this.setData({status:result.status,reply:result.reply||'',
          reviewedAt:result.reviewed_at?formatDate(result.reviewed_at):''});
      }
    } catch (error) { this.setData({error:error.message}); }
    finally { this.setData({busy:false}); }
  }
});
