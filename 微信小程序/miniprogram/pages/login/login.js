const { navigationInset } = require('../../utils/layout');
const api = require('../../utils/api');
const { lastAccountKey } = api;
Page({
  data: { headerInset:64, account:'', password:'', remember:false, busy:false, error:'',
    canConfigure:false, editingServer:false, origin:'', server:'', serverError:'' },
  onLoad(options={}) {
    this.setData({headerInset:navigationInset(),canConfigure:api.canConfigureServer(),origin:api.getOrigin(),
      error:options.expired ? '登录已过期，请重新登录' : ''});
    if (api.hasSession()) { wx.reLaunch({ url:'/pages/home/home' }); return; }
    const saved = wx.getStorageSync(lastAccountKey);
    if (saved && saved.origin===this.data.origin) this.setData({account:saved.account,remember:true});
  },
  toggleServer() {
    if (this.data.busy) return;
    this.setData({editingServer:!this.data.editingServer,server:this.data.origin,serverError:'',password:''});
  },
  useDefault() {
    this.setData({server:api.defaultOrigin,serverError:''});
  },
  async saveServer() {
    if (this.data.busy) return;
    this.setData({busy:true,serverError:''});
    try {
      const origin = await api.changeServer(this.data.server);
      if (origin!==this.data.origin) this.setData({account:'',remember:false});
      this.setData({editingServer:false,origin,error:'',password:''});
      wx.showToast({title:'连接成功'});
    } catch (error) { this.setData({serverError:error.message}); }
    finally { this.setData({busy:false}); }
  },
  edit(event) {
    this.setData({ [event.currentTarget.dataset.key]:event.detail.value });
  },
  rememberAccount(event) {
    this.setData({remember:event.detail.value.includes('enabled')});
    if (!this.data.remember) wx.removeStorageSync(lastAccountKey);
  },
  registration() {
    if (!this.data.busy) wx.navigateTo({url:'/pages/registration/registration'});
  },
  forgotPassword() {
    wx.showModal({title:'忘记密码',content:'请联系企业项目管理员核对账号并处理登录问题。',showCancel:false});
  },
  async signIn() {
    const { account,password,busy } = this.data;
    if (busy || this.data.editingServer) return;
    if (!account.trim() || !password) {
      this.setData({ error:'请填写账号和密码' });
      return;
    }
    this.setData({ busy:true,error:'' });
    try {
      await api.login(account.trim(),password);
      if (this.data.remember) wx.setStorageSync(lastAccountKey,{origin:api.getOrigin(),account:account.trim()});
      this.setData({ password:'' });
      wx.reLaunch({ url:'/pages/home/home' });
    } catch (error) {
      this.setData({ error:error.message });
    } finally {
      this.setData({ busy:false });
    }
  }
});
