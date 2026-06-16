function normalizeCount(value) {
  const count = Number(value || 0);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function normalizeSummary(result) {
  const pendingHealthCertCount = normalizeCount(result && result.pendingHealthCertCount);
  const pendingWhitelistApplicationCount = normalizeCount(result && result.pendingWhitelistApplicationCount);
  const total = normalizeCount(
    result && result.total !== undefined
      ? result.total
      : pendingHealthCertCount + pendingWhitelistApplicationCount
  );
  return {
    pendingHealthCertCount,
    pendingWhitelistApplicationCount,
    total,
  };
}

function formatBadgeText(total) {
  const count = normalizeCount(total);
  if (count > 99) return '99+';
  return String(count);
}

function applyAdminTaskTabBadge(total) {
  if (typeof wx === 'undefined') return;
  const count = normalizeCount(total);
  const api = count > 0 ? wx.showTabBarRedDot : wx.hideTabBarRedDot;
  if (!api) return;

  api({
    index: 1,
    fail: () => {},
  });
}

function getStoredAdminTaskSummary() {
  return normalizeSummary(wx.getStorageSync('admin_task_summary') || {});
}

async function refreshAdminTaskSummary(options = {}) {
  const empty = normalizeSummary({});
  if (!options.confirmedAdmin) {
    wx.setStorageSync('admin_task_summary', empty);
    applyAdminTaskTabBadge(0);
    return empty;
  }

  try {
    const res = await wx.cloud.callFunction({
      name: 'channel',
      data: { action: 'adminTaskSummary' },
    });
    const result = res.result || {};
    if (!result.success) {
      wx.setStorageSync('admin_task_summary', empty);
      applyAdminTaskTabBadge(0);
      return empty;
    }

    const summary = normalizeSummary(result);
    wx.setStorageSync('admin_task_summary', summary);
    applyAdminTaskTabBadge(summary.total);
    return summary;
  } catch (err) {
    wx.setStorageSync('admin_task_summary', empty);
    applyAdminTaskTabBadge(0);
    return empty;
  }
}

module.exports = {
  applyAdminTaskTabBadge,
  formatBadgeText,
  getStoredAdminTaskSummary,
  refreshAdminTaskSummary,
};
