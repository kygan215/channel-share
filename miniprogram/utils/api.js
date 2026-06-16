// ============================================================
// API 层 — 云函数调用封装
// ============================================================

const db = wx.cloud.database();

async function getChannelsPage(options = {}) {
  if (wx.getStorageSync('account_logged_out')) return [];

  const page = options.page || 1;
  const pageSize = options.pageSize || 50;

  try {
    const res = await wx.cloud.callFunction({
      name: 'channel',
      data: { action: 'list', data: { ...options, page, pageSize } },
    });
    if (res.result && res.result.success) {
      return {
        data: res.result.data || [],
        total: res.result.total || 0,
        page: res.result.page || page,
        pageSize: res.result.pageSize || pageSize,
        hasMore: !!res.result.hasMore,
      };
    }
    return { data: [], total: 0, page, pageSize, hasMore: false };
  } catch (err) {
    console.error('getChannelsPage error:', err);
    wx.showToast({ title: '网络异常，请检查网络', icon: 'none' });
    return { data: [], total: 0, page, pageSize, hasMore: false };
  }
}

// 获取所有促销员记录，仅用于导出等明确需要全量数据的场景
async function getAllChannels(options = {}) {
  if (wx.getStorageSync('account_logged_out')) return [];

  try {
    const res = await wx.cloud.callFunction({
      name: 'channel',
      data: { action: 'listAll', data: options },
    });
    if (res.result && res.result.success) {
      return res.result.data || [];
    }
    return [];
  } catch (err) {
    console.error('getAllChannels error:', err);
    wx.showToast({ title: '网络异常，请检查网络', icon: 'none' });
    return [];
  }
}

// 检查当前用户权限
async function checkAuth() {
  if (wx.getStorageSync('account_logged_out')) {
    return { success: true, isAdmin: false, isViewer: false, registered: false, role: null, openid: '' };
  }

  try {
    const res = await wx.cloud.callFunction({
      name: 'channel',
      data: { action: 'authCheck' },
    });
    return res.result || { success: false, isAdmin: false, registered: false };
  } catch (err) {
    return { success: false, isAdmin: false, registered: false, error: err.message };
  }
}

// 验证手机号白名单
function buildWhitelistData(input) {
  if (typeof input === 'string') return { phone: input };
  return input || {};
}

async function checkWhitelist(input) {
  try {
    const res = await wx.cloud.callFunction({
      name: 'channel',
      data: { action: 'whitelistCheck', data: buildWhitelistData(input) },
    });
    return res.result || { success: false, message: '验证失败' };
  } catch (err) {
    return { success: false, message: '网络错误，请稍后重试' };
  }
}

// 本地设置
function getSettings() {
  const settings = wx.getStorageSync('appSettings') || {};
  return {
    canAdd: settings.permAdd !== false,
    canEdit: settings.permEdit !== false,
    canDelete: settings.permDelete !== false,
    canPromoter: settings.permPromoter !== false,
    canReview: settings.permReview !== false,
  };
}

module.exports = {
  getChannelsPage,
  getAllChannels,
  checkAuth,
  checkWhitelist,
  getSettings,
};
