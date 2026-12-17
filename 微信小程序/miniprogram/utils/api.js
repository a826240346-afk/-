const { apiOrigin: defaultOrigin } = require('../config');
const tokenKey = 'constructionSession';
const sessionOriginKey = 'constructionSessionOrigin';
const serverKey = 'constructionDevServer';
const lastAccountKey = 'constructionRememberedAccount';

function canConfigureServer() {
  if (!wx.getAccountInfoSync) return false;
  const { miniProgram } = wx.getAccountInfoSync();
  return Boolean(miniProgram && miniProgram.envVersion === 'develop');
}

function getOrigin() {
  const override = canConfigureServer() && wx.getStorageSync(serverKey);
  return (override || defaultOrigin).replace(/\/+$/, '');
}

function normalizeServer(value) {
  const origin = value.trim().toLowerCase().replace(/\/+$/, '');
  const match = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?$/.exec(origin);
  if (!match || Number(match[3]) > 65535 || match[2].split('.').some(part=>
    !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(part))) {
    throw new Error('请输入协议、域名或 IP 和端口，无需填写路径');
  }
  const host = match[2];
  const ip = host.split('.');
  const isPrivate = ip.length===4 && ip.every(part=>/^(0|[1-9]\d{0,2})$/.test(part) && Number(part)<256) &&
    (ip[0]==='10' || ip[0]==='127' || (ip[0]==='192' && ip[1]==='168') ||
      (ip[0]==='172' && Number(ip[1])>=16 && Number(ip[1])<=31));
  if (match[1]==='http' && host!=='localhost' && !isPrivate) {
    throw new Error('公网服务地址请使用 HTTPS');
  }
  return origin;
}

async function changeServer(value) {
  if (!canConfigureServer()) throw new Error('仅开发版可以切换服务');
  const origin = normalizeServer(value);
  // Probe without the current session, remembered account or password.
  const result = await new Promise((resolve,reject)=>wx.request({
    url:origin+'/api/session',method:'GET',timeout:8000,
    success:response=>resolve(response.statusCode===200 && response.data),
    fail:()=>reject(new Error('连接失败，请检查电脑服务、局域网与域名设置'))
  }));
  if (!result || typeof result.setup!=='boolean' || !('user' in result)) {
    throw new Error('未找到智慧营建服务，请核对地址');
  }
  if (result.setup) throw new Error('请先在电脑浏览器初始化企业和管理员');
  if (origin!==getOrigin()) {
    clearSession();
    wx.removeStorageSync(lastAccountKey);
    wx.setStorageSync(serverKey,origin);
  }
  return origin;
}

function clearSession() {
  wx.removeStorageSync(tokenKey);
  wx.removeStorageSync(sessionOriginKey);
}
function getToken() {
  return wx.getStorageSync(sessionOriginKey)===getOrigin() ? wx.getStorageSync(tokenKey) : '';
}
function hasSession() {
  return Boolean(getToken());
}
function expire(token) {
  if (token && token===getToken()) {
    clearSession();
    wx.reLaunch({url:'/pages/login/login?expired=1'});
  }
}

function request(path, data) {
  const anonymous = ['mobile/login','tenant-requests','tenant-requests/status'].includes(path);
  const apiOrigin = getOrigin();
  const token = getToken();
  if (!token && !anonymous) {
    wx.reLaunch({url:'/pages/login/login'});
    return Promise.reject(new Error('请先登录'));
  }
  const header = { 'content-type': 'application/json' };
  if (token && !anonymous) header.Authorization = 'Bearer ' + token;
  return new Promise((resolve, reject) => {
    wx.request({
      url: apiOrigin + '/api/' + path,
      method: data === undefined ? 'GET' : 'POST',
      header,
      data,
      timeout: 18000,
      success(response) {
        if (apiOrigin!==getOrigin() || token!==getToken()) {
          reject(new Error('登录环境已变更'));
          return;
        }
        const body = response.data;
        if (response.statusCode===401 && !anonymous) expire(token);
        if (!body || typeof body!=='object') {
          reject(new Error('服务响应异常，请核对服务地址'));
          return;
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(body);
          return;
        }
        const error = new Error(body.error || '请求未完成，请重试');
        error.status = response.statusCode;
        reject(error);
      },
      fail() {
        reject(new Error('无法连接智慧营建服务，请检查服务器地址和网络'));
      }
    });
  });
}

async function login(account, password) {
  const { token } = await request('mobile/login', { account, password });
  if (!token) throw new Error('服务未返回登录会话');
  wx.setStorageSync(sessionOriginKey,getOrigin());
  wx.setStorageSync(tokenKey, token);
}

function getPhoto(eventId) {
  if (!/^[1-9]\d{0,14}$/.test(String(eventId))) return Promise.reject(new Error('照片编号无效'));
  const token = getToken();
  if (!token) return Promise.reject(new Error('请重新登录'));
  return new Promise((resolve, reject) => {
    wx.downloadFile({
      url: getOrigin() + '/api/photos/' + eventId,timeout:18000,
      header: { Authorization: 'Bearer ' + token },
      success(response) {
        if (response.statusCode===401) expire(token);
        if (token!==getToken()) reject(new Error('请重新登录'));
        else if (response.statusCode === 200 && response.tempFilePath) resolve(response.tempFilePath);
        else reject(new Error('照片读取失败，请重新打开任务'));
      },
      fail() { reject(new Error('无法加载现场照片')); }
    });
  });
}

function showError(error) {
  wx.showToast({ title: error.message || '操作未完成', icon: 'none' });
}

module.exports = { request, login, clearSession, hasSession, getPhoto, showError,
  defaultOrigin, lastAccountKey, getOrigin, canConfigureServer, changeServer };
