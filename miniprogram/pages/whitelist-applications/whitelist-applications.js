const { checkAuth } = require('../../utils/channel-service');
const { refreshAdminTaskSummary } = require('../../utils/admin-tasks');

const STATUS_TEXT = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  revoked: '已撤销',
};

const STATUS_ORDER = ['pending', 'approved', 'rejected', 'revoked'];

function formatTime(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('zh-CN');
}

function normalize(value) {
  return String(value || '').trim();
}

function buildRegion(application) {
  const parts = [
    application.province || application.region,
    application.city,
    application.district,
  ].filter(Boolean);
  return parts.join(' / ');
}

function formatApplication(application) {
  const status = application.status || 'pending';
  const grantMode = application.grantMode || (application.phoneVerified ? 'phone' : 'openid');
  const loginMethod = application.loginMethod || (application.phoneVerified ? 'phone' : 'wechat');
  const phone = application.phone || '';
  const phoneText = phone || '未填写手机号';
  const phoneVerifiedText = application.phoneVerified
    ? '手机号已验证'
    : (loginMethod === 'wechat' ? '微信账号申请' : '手机号未验证');
  return {
    ...application,
    status,
    grantMode,
    loginMethod,
    _grantModeText: grantMode === 'phone' ? '手机号授权' : '微信账号授权',
    _loginMethodText: loginMethod === 'phone' ? '手机号登录' : '微信快捷登录',
    _phoneText: phoneText,
    _phoneVerifiedText: phoneVerifiedText,
    _displayPhone: phone || (loginMethod === 'wechat' ? '微信快捷登录用户' : '未填写手机号'),
    _statusText: STATUS_TEXT[status] || '待审批',
    _regionText: buildRegion(application) || '未填写区域',
    _createdAt: formatTime(application.createdAt),
    _updatedAt: formatTime(application.updatedAt),
    _reviewedAt: formatTime(application.reviewedAt),
    _applicantName: application.realName || application.nickname || '未填写姓名',
    _departmentText: application.department || application.channelDepartment || '未填写渠道/部门',
    _profileLine: [
      buildRegion(application) || '未填写区域',
      application.department || application.channelDepartment || '未填写渠道/部门',
      application.position || '未填写职位',
      application.realName || application.nickname || '未填写姓名',
    ].join(' · '),
    _reasonText: application.applicationReason || application.reason || '未填写申请理由',
  };
}

Page({
  data: {
    isAdmin: false,
    loading: true,
    refreshing: false,
    applications: [],
    visibleApplications: [],
    tabs: [],
    statusFilter: 'pending',
    searchText: '',
    applicationListError: '',
    detail: null,
    showDetail: false,
  },

  async onLoad() {
    wx.setNavigationBarTitle({ title: '授权申请' });
  },

  async onShow() {
    await this.loadApplications();
  },

  async onPullDownRefresh() {
    this.setData({ refreshing: true });
    try {
      await this.loadApplications(false);
    } finally {
      this.setData({ refreshing: false });
      wx.stopPullDownRefresh();
    }
  },

  async loadApplications(showLoading = true) {
    if (showLoading) this.setData({ loading: true });

    const auth = await checkAuth();
    if (!auth.isAdmin) {
      this.setData({
        isAdmin: false,
        loading: false,
        applications: [],
        visibleApplications: [],
        tabs: [],
        detail: null,
        showDetail: false,
        applicationListError: '无权限查看授权申请',
      });
      return;
    }

    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'whitelistApplicationList' },
      });
      const result = res.result || {};
      if (!result.success) {
        this.setData({
          isAdmin: true,
          loading: false,
          applicationListError: result.message || '申请列表加载失败',
        });
        return;
      }

      const applications = (result.data || []).map(formatApplication);
      this.setData({
        isAdmin: true,
        loading: false,
        applications,
        applicationListError: '',
        tabs: this.buildTabs(applications),
      });
      this.applyFilters();
    } catch (err) {
      this.setData({
        isAdmin: true,
        loading: false,
        applicationListError: '申请列表加载失败',
      });
    }
  },

  buildTabs(applications) {
    const counts = applications.reduce((map, item) => {
      map[item.status] = (map[item.status] || 0) + 1;
      map.all += 1;
      return map;
    }, { all: 0, pending: 0, approved: 0, rejected: 0, revoked: 0 });

    return [
      { key: 'pending', text: '待审批', count: counts.pending },
      { key: 'all', text: '全部', count: counts.all },
      ...STATUS_ORDER.filter(key => key !== 'pending').map(key => ({
        key,
        text: STATUS_TEXT[key],
        count: counts[key] || 0,
      })),
    ];
  },

  applyFilters() {
    const filter = this.data.statusFilter;
    const keyword = normalize(this.data.searchText).toLowerCase();
    const visibleApplications = this.data.applications.filter((item) => {
      if (filter !== 'all' && item.status !== filter) return false;
      if (!keyword) return true;
      const text = [
        item.phone,
        item._phoneText,
        item._grantModeText,
        item._loginMethodText,
        item._phoneVerifiedText,
        item.openid,
        item.nickname,
        item.realName,
        item.department,
        item.channelDepartment,
        item.position,
        item._regionText,
        item._reasonText,
      ].join(' ').toLowerCase();
      return text.indexOf(keyword) !== -1;
    });
    this.setData({ visibleApplications });
  },

  onTabTap(e) {
    this.setData({ statusFilter: e.currentTarget.dataset.key || 'pending' });
    this.applyFilters();
  },

  onSearchInput(e) {
    this.setData({ searchText: e.detail.value || '' });
    this.applyFilters();
  },

  clearSearch() {
    this.setData({ searchText: '' });
    this.applyFilters();
  },

  noop() {},

  openDetail(e) {
    if (!this.data.isAdmin) return;
    const id = e.currentTarget.dataset.id;
    const detail = this.data.applications.find(item => item._id === id);
    if (!detail) return;
    this.setData({ detail, showDetail: true });
  },

  closeDetail() {
    this.setData({ detail: null, showDetail: false });
  },

  approveApplication(e) {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    const applicationId = e.currentTarget.dataset.id;
    if (!applicationId) {
      wx.showToast({ title: '缺少申请ID', icon: 'none' });
      return;
    }
    const application = this.data.applications.find(item => item._id === applicationId);
    wx.showModal({
      title: '通过申请',
      content: `确定通过 ${application ? application._displayPhone : '该用户'} 的授权申请吗？`,
      confirmText: '通过',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中...' });
        try {
          const result = await wx.cloud.callFunction({
            name: 'channel',
            data: { action: 'whitelistApplicationApprove', data: { applicationId } },
          });
          wx.hideLoading();
          const payload = result.result || {};
          if (payload.success) {
            wx.showToast({ title: '已通过', icon: 'success' });
            this.closeDetail();
            await this.loadApplications(false);
            await refreshAdminTaskSummary({ confirmedAdmin: true });
          } else {
            wx.showToast({ title: payload.message || '操作失败', icon: 'none' });
          }
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: '操作失败', icon: 'none' });
        }
      },
    });
  },

  rejectApplication(e) {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    const applicationId = e.currentTarget.dataset.id;
    if (!applicationId) {
      wx.showToast({ title: '缺少申请ID', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '驳回申请',
      content: ' ',
      editable: true,
      placeholderText: '填写驳回原因（选填）',
      confirmText: '驳回',
      confirmColor: '#e64340',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中...' });
        try {
          const result = await wx.cloud.callFunction({
            name: 'channel',
            data: {
              action: 'whitelistApplicationReject',
              data: { applicationId, rejectReason: normalize(res.content) },
            },
          });
          wx.hideLoading();
          const payload = result.result || {};
          if (payload.success) {
            wx.showToast({ title: '已驳回', icon: 'success' });
            this.closeDetail();
            await this.loadApplications(false);
            await refreshAdminTaskSummary({ confirmedAdmin: true });
          } else {
            wx.showToast({ title: payload.message || '操作失败', icon: 'none' });
          }
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: '操作失败', icon: 'none' });
        }
      },
    });
  },
});
