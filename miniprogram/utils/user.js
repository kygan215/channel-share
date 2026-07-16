async function getUserId() {
  if (wx.getStorageSync('account_logged_out')) return '';

  const cachedOpenid = wx.getStorageSync('_openid') || ((wx.getStorageSync('userInfo') || {}).openid);
  if (cachedOpenid) return cachedOpenid;

  const res = await wx.cloud.callFunction({ name: 'login' });
  const result = res.result || {};
  const openid = result.openid || '';
  if (openid) {
    wx.setStorageSync('_openid', openid);
    const userInfo = wx.getStorageSync('userInfo') || {};
    wx.setStorageSync('userInfo', { ...userInfo, openid });
  }
  return openid;
}

function buildHireByIdentity() {
  const userInfo = wx.getStorageSync('userInfo') || {};
  const province = userInfo.province || '';
  const city = userInfo.city || '';
  const department = userInfo.department || userInfo.channelDepartment || '';
  const position = userInfo.position || '';
  const realName = userInfo.realName || '';
  const nickname = userInfo.nickname || userInfo.wechatNickname || '';
  const parts = [];
  const region = province + city;
  if (region) parts.push(region);
  if (department) parts.push(department);
  if (position) parts.push(position);
  if (realName || nickname) parts.push(realName || nickname);
  return parts.join(' · ') || nickname || '匿名用户';
}

function getMyNickname() {
  const userInfo = wx.getStorageSync('userInfo') || {};
  return userInfo.nickname || userInfo.wechatNickname || '匿名用户';
}

function getMyOpenid() {
  return wx.getStorageSync('_openid') || '';
}

module.exports = {
  getUserId,
  buildHireByIdentity,
  getMyNickname,
  getMyOpenid,
};
