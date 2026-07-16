const {
  checkAuth,
  hasAppDataAccess,
  requireActiveSession,
} = require('../../utils/channel-service');

function text(value, fallback = '') {
  const result = String(value === undefined || value === null ? '' : value).trim();
  return result || fallback;
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

Page({
  data: {
    loading: true,
    loadError: '',
    record: null,
    locationText: '',
    createdAtText: '',
    hasContact: false,
    hasExperience: false,
  },

  async onLoad(options) {
    if (!requireActiveSession('请先登录后再查看资料')) {
      setTimeout(() => wx.navigateBack(), 800);
      return;
    }
    const auth = await checkAuth();
    if (!auth || !hasAppDataAccess(auth)) {
      wx.showToast({ title: '暂无查看权限', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 800);
      return;
    }
    const id = Number(options && options.id);
    if (!Number.isFinite(id) || id <= 0) {
      this.setData({ loading: false, loadError: '资料编号无效' });
      return;
    }
    await this.loadRecord(id);
  },

  async loadRecord(id) {
    this.setData({ loading: true, loadError: '' });
    try {
      const response = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'getRecord', data: { id } },
      });
      const result = response.result || {};
      if (!result.success || !result.data) {
        this.setData({ loading: false, loadError: result.message || '资料不存在或无权查看' });
        return;
      }
      const record = result.data;
      const locationText = [record.province, record.city, record.district, record.street]
        .map((item) => text(item))
        .filter(Boolean)
        .join(' · ');
      this.setData({
        loading: false,
        record: {
          ...record,
          name: text(record.name, '未命名'),
          avatarChar: text(record.name, '未').slice(0, 1),
          phone: text(record.phone),
          wechat: text(record.wechat),
          age: text(record.age),
          baseSalary: text(record.baseSalary),
          remark: text(record.remark),
          sn: text(record.sn),
          kaTags: Array.isArray(record.kaTags) ? record.kaTags.filter(Boolean) : [],
        },
        locationText: locationText || '暂无地址信息',
        createdAtText: formatTime(record.createdAt),
        hasContact: !!(text(record.phone) || text(record.wechat)),
        hasExperience: Array.isArray(record.kaTags) && record.kaTags.some(Boolean),
      });
      wx.setNavigationBarTitle({ title: `${text(record.name, '促销员')}的资料` });
    } catch (err) {
      this.setData({
        loading: false,
        loadError: (err && (err.errMsg || err.message)) || '资料加载失败，请稍后重试',
      });
    }
  },

  copyContact(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const value = text(dataset.value);
    const label = text(dataset.label, '联系方式');
    if (!value) {
      wx.showToast({ title: `暂无${label}`, icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: value,
      success: () => wx.showToast({
        title: label === '微信号' ? '微信号已复制，请到微信添加好友' : `${label}已复制`,
        icon: 'none',
        duration: 2200,
      }),
    });
  },

  callPhone(e) {
    const phoneNumber = text(e && e.currentTarget && e.currentTarget.dataset.phone)
      .replace(/[^\d+]/g, '');
    if (!phoneNumber || phoneNumber.includes('*')) {
      wx.showToast({ title: '暂无可拨打的手机号', icon: 'none' });
      return;
    }
    wx.makePhoneCall({
      phoneNumber,
      fail: (err) => {
        if (!err || !/cancel/i.test(err.errMsg || '')) {
          wx.showToast({ title: '无法调起拨号，请复制号码后重试', icon: 'none' });
        }
      },
    });
  },
});
