App({
  onLaunch() {
    if (!wx.cloud) {
      console.error('请使用 2.2.3 或以上的基础库以使用云能力');
      return;
    }

    wx.cloud.init({
      env: 'cloud1-d7gvio3817ca58eb3',
      traceUser: true,
    });

    if (!wx.getStorageSync('privacy_agreed') || wx.getStorageSync('account_logged_out')) {
      return;
    }

    this.ensureWechatLogin().catch((err) => {
      console.error('云环境连通失败:', err);
      wx.showModal({
        title: '云环境连接失败',
        content: '请检查：\n1. 云开发是否已开通\n2. 环境ID是否匹配（app.js第9行）\n3. login云函数是否已部署\n\n错误：' + (err.errMsg || err.message || 'timeout'),
        showCancel: false,
      });
    });
  },

  async ensureWechatLogin() {
    if (wx.getStorageSync('account_logged_out')) return '';

    const cachedOpenid = wx.getStorageSync('_openid');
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
  },
});
