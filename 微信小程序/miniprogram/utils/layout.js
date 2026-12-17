const navItems = [
  { key:'待办',label:'待办',icon:'todo' },
  { key:'台账',label:'巡检',icon:'patrol' },
  { key:'看板',label:'看板',icon:'dashboard' },
  { key:'我的',label:'我的',icon:'profile' }
];

function navigationInset() {
  const menu = typeof wx.getMenuButtonBoundingClientRect === 'function' ?
    wx.getMenuButtonBoundingClientRect() : null;
  return menu && Number.isFinite(menu.bottom) && menu.bottom >= 40 && menu.bottom <= 130 ?
    Math.ceil(menu.bottom) : 64;
}

module.exports = { navItems,navigationInset };
