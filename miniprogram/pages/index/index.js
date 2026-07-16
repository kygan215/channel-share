const {
  getAllChannels,
  getChannelStats,
  checkAuth,
  hasAppDataAccess,
  hasTeamDataAccess,
  loginByWechat,
} = require('../../utils/channel-service');
const {
  applyAdminTaskTabBadge,
  refreshAdminTaskSummary,
} = require('../../utils/admin-tasks');

const EMPTY_STATS = { total: 0, hired: 0, quality: 0, provinces: 0, avgAge: '-', ageCount: 0 };

Page({
  data: {
    stats: EMPTY_STATS,
    privacyAgreed: false,
    privacyChecked: false,
    authChecked: false,
    authorized: false,
    isTeamAuthorized: false,
    isAdmin: false,
    whitelistApplicationSubmitted: false,
  },

  onLoad() {
    const agreed = wx.getStorageSync('privacy_agreed');
    if (agreed) {
      this.setData({ privacyAgreed: true });
    }

    if (wx.onNeedPrivacyAuthorization) {
      wx.onNeedPrivacyAuthorization((resolve) => {
        if (wx.getStorageSync('privacy_agreed')) {
          resolve({ event: 'agree', buttonId: 'agree-btn' });
        } else {
          if (this._privacyResolve) {
            this._privacyResolve({ event: 'cancel' });
          }
          this._privacyResolve = resolve;
          this.setData({ privacyAgreed: false });
        }
      });
    }
  },

  async onShow() {
    await this.ensureOpenid();

    const userInfo = wx.getStorageSync('userInfo') || {};
    const openid = userInfo.openid || wx.getStorageSync('_openid') || '';
    if (!openid) {
      wx.removeStorageSync('auth_status');
      wx.removeStorageSync('channels_cache');
      wx.removeStorageSync('admin_task_summary');
      applyAdminTaskTabBadge(0);
      this.setData({
        authChecked: true,
        authorized: false,
        isTeamAuthorized: false,
        isAdmin: false,
        whitelistApplicationSubmitted: false,
        stats: EMPTY_STATS,
      });
      return;
    }

    const storedApplications = wx.getStorageSync('whitelist_application_submitted') || {};
    const applicationMap = typeof storedApplications === 'object' ? storedApplications : {};
    this.setData({
      whitelistApplicationSubmitted: !!applicationMap[openid],
    });

    if (this.data.privacyAgreed) {
      const authorized = await this._checkAccess();
      if (authorized) {
        await this.loadStats();
      } else {
        this.setData({ stats: EMPTY_STATS });
      }
    }
  },

  async ensureOpenid() {
    if (wx.getStorageSync('account_logged_out')) return;

    const userInfo = wx.getStorageSync('userInfo') || {};
    if (userInfo.openid || wx.getStorageSync('_openid')) return;

    try {
      await loginByWechat();
    } catch (err) {
      console.error('微信登录失败:', err);
    }
  },

  async _checkAccess() {
    try {
      const result = await checkAuth();
      if (result && result.openid) {
        wx.setStorageSync('_openid', result.openid);
        const userInfo = wx.getStorageSync('userInfo') || {};
        wx.setStorageSync('userInfo', { ...userInfo, openid: result.openid });
      }

      const authorized = result && hasAppDataAccess(result);
      const teamAuthorized = result && hasTeamDataAccess(result);
      if (result && result.isAdmin) {
        await refreshAdminTaskSummary({ confirmedAdmin: true });
      } else {
        wx.removeStorageSync('admin_task_summary');
        applyAdminTaskTabBadge(0);
      }

      this.setData({
        authChecked: true,
        authorized: !!authorized,
        isTeamAuthorized: !!teamAuthorized,
        isAdmin: !!(result && result.isAdmin),
      });

      wx.setStorageSync('auth_status', {
        checked: true,
        authorized: !!authorized,
        teamAuthorized: !!teamAuthorized,
        role: (result && result.role) || null,
        timestamp: Date.now(),
      });
      return !!authorized;
    } catch (err) {
      console.error('权限验证失败:', err);
      this.setData({
        authChecked: true,
        authorized: false,
        isTeamAuthorized: false,
        isAdmin: false,
        stats: EMPTY_STATS,
      });
      wx.removeStorageSync('admin_task_summary');
      applyAdminTaskTabBadge(0);
      wx.setStorageSync('auth_status', {
        checked: true,
        authorized: false,
        teamAuthorized: false,
        timestamp: Date.now(),
      });
      return false;
    }
  },

  async loadStats() {
    if (!this.data.authorized) {
      this.setData({ stats: EMPTY_STATS });
      return;
    }

    const stats = await getChannelStats();
    if (!stats || !stats.total) {
      this.setData({ stats: EMPTY_STATS });
      return;
    }

    this.setData({ stats });
  },

  goToPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' });
  },

  toggleAgree() {
    this.setData({ privacyChecked: !this.data.privacyChecked });
  },

  async confirmPrivacy() {
    if (!this.data.privacyChecked) return;

    wx.setStorageSync('privacy_agreed', true);
    this.setData({ privacyAgreed: true });
    if (this._privacyResolve) {
      this._privacyResolve({ event: 'agree', buttonId: 'agree-btn' });
      this._privacyResolve = null;
    }

    wx.showLoading({ title: '验证身份中...', mask: true });
    await this.ensureOpenid();
    const authorized = await this._checkAccess();
    wx.hideLoading();

    if (authorized) {
      await this.loadStats();
    } else {
      this.setData({ stats: EMPTY_STATS });
    }
  },

  requireAuthorizedData(message) {
    if (this.data.authorized) return true;

    wx.showModal({
      title: '需要授权',
      content: message || '请先到设置页使用微信快捷登录并提交团队权限申请，管理员审批通过后即可使用。',
      confirmText: '去设置',
      cancelText: '稍后',
      success: (res) => {
        if (res.confirm) this.goToSettings();
      },
    });
    return false;
  },

  goToQuery() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/query/query' });
  },

  goToAdd() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/add/add' });
  },

  goToImport() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/import/import' });
  },

  goToManage() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/manage/manage' });
  },

  goToMap() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/promoter-map/promoter-map' });
  },

  goToSettings() {
    wx.navigateTo({ url: '/pages/settings/settings' });
  },

  goToAllPromoters() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/query-results/query-results' });
  },

  goToHired() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/query-results/query-results?hired=1' });
  },

  goToQuality() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    wx.navigateTo({ url: '/pages/query-results/query-results?tag=quality' });
  },

  async exportData() {
    if (!this.requireAuthorizedData('请先登录并提交授权申请')) return;
    const channels = await getAllChannels();

    if (channels.length === 0) {
      wx.showToast({ title: '暂无数据可导出', icon: 'none' });
      return;
    }

    wx.showLoading({ title: '导出中...' });

    const headers = ['序号', '姓名', '省份', '城市', '区/镇', '地址', '电话', '微信号', '备注', '卖场经验', '底薪', '内部标注', '点赞数', '备注数', '状态'];
    const rows = channels.map((r) => [
      r.sn || '',
      r.name || '',
      r.province || '',
      r.city || '',
      r.district || '',
      r.street || '',
      r.phone || '',
      r.wechat || '',
      r.remark || '',
      (r.kaTags || []).join('、'),
      r.baseSalary || '',
      r.blacklisted ? '风险标记' : (r.quality ? '优质' : ''),
      (r.likes || []).length,
      (r.comments || []).length,
      (r.hireHistory && r.hireHistory.length > 0) || r.hired || (r.comments && r.comments.length > 0) ? '已聘用过' : '',
    ]);

    const csvContent = [headers, ...rows]
      .map((row) =>
        row.map((cell) => {
          const str = String(cell);
          return str.indexOf(',') !== -1 || str.indexOf('"') !== -1
            ? '"' + str.replace(/"/g, '""') + '"'
            : str;
        }).join(',')
      )
      .join('\n');

    const fs = wx.getFileSystemManager();
    const fileName = `促销员数据_${new Date().toLocaleDateString('zh-CN').replace(/\//g, '-')}.csv`;
    const filePath = wx.env.USER_DATA_PATH + '/' + fileName;

    try {
      fs.writeFileSync(filePath, '\ufeff' + csvContent, 'utf8');
      wx.hideLoading();

      if (wx.saveFileToDisk) {
        wx.saveFileToDisk({
          filePath,
          success: () => wx.showToast({ title: '导出成功' }),
          fail: () => this.shareOrCopy(filePath, csvContent),
        });
      } else {
        this.shareOrCopy(filePath, csvContent);
      }
    } catch (err) {
      wx.hideLoading();
      console.error('导出失败', err);
      wx.showToast({ title: '导出失败', icon: 'none' });
    }
  },

  shareOrCopy(filePath, csvContent) {
    wx.showActionSheet({
      itemList: ['分享到微信', '复制数据到剪贴板'],
      success: (res) => {
        if (res.tapIndex === 0) {
          wx.shareFileMessage({
            filePath,
            fileName: '促销员数据.csv',
            success: () => wx.showToast({ title: '分享成功' }),
            fail: () => this.copyToClipboard(csvContent),
          });
        } else {
          this.copyToClipboard(csvContent);
        }
      },
      fail: () => {
        wx.showModal({
          title: '导出提示',
          content: '可将 CSV 数据复制到剪贴板，粘贴到文本文件保存为 .csv',
          confirmText: '复制数据',
          success: (r) => {
            if (r.confirm) this.copyToClipboard(csvContent);
          },
        });
      },
    });
  },

  copyToClipboard(csvContent) {
    wx.setClipboardData({
      data: csvContent,
      success: () => wx.showToast({ title: 'CSV 数据已复制' }),
    });
  },
});
