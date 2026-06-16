const {
  getUserId,
  getChannelsPage,
  getMyNickname,
  processData,
  checkAuth,
  hasAppDataAccess,
  requireActiveSession,
} = require('../../utils/channel-service');

const SORT_OPTIONS = ['序号升序', '序号降序', '省份A-Z', '省份Z-A'];

function hasDataAccess(auth = {}) {
  return hasAppDataAccess(auth);
}

function decodeValue(value, fallback = '') {
  try {
    return decodeURIComponent(value || fallback);
  } catch (err) {
    return value || fallback;
  }
}

function decodeJsonArray(value) {
  const text = decodeValue(value);
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
  } catch (err) {
    return [];
  }
}

Page({
  data: {
    allData: [],
    groupedData: [],
    loading: true,
    refreshing: false,
    page: 1,
    pageSize: 50,
    total: 0,
    hasMore: false,
    loadingMore: false,

    quickTags: [
      '知识工作者，销售技巧熟练',
      '主动叫卖，态度积极',
      '尚可胜任，有待提升',
      '态度好，成长快',
    ],

    currentUserId: '',
    expandedComments: {},
    commentTexts: {},
    commentExpanded: {},
    searchParams: {},
    authorized: false,
  },

  onLoad(options) {
    wx.setNavigationBarTitle({ title: '查询结果' });
    this.setData({ searchParams: options || {} });
  },

  async onShow() {
    if (!requireActiveSession('请先登录后再查看')) {
      this.setData({ authorized: false, currentUserId: '', allData: [], groupedData: [], loading: false });
      return;
    }

    const auth = await checkAuth();
    if (!hasDataAccess(auth)) {
      this.setData({ authorized: false, currentUserId: '', allData: [], groupedData: [], loading: false });
      wx.showToast({ title: '请先登录并申请授权', icon: 'none' });
      setTimeout(() => wx.navigateTo({ url: '/pages/settings/settings' }), 800);
      return;
    }

    this.setData({ authorized: true, currentUserId: await getUserId() });
    await this.fetchData();
  },

  decodeParams() {
    const params = this.data.searchParams || {};
    const status = decodeValue(params.status);
    return {
      searchText: decodeValue(params.searchText),
      selectedTag: decodeValue(params.tag),
      selectedHired: !!params.hired || status === 'hired',
      status,
      province: decodeValue(params.province, '全部省份'),
      city: decodeValue(params.city, '全部城市'),
      district: decodeValue(params.district, '全部区镇'),
      street: decodeValue(params.street),
      ageMin: decodeValue(params.ageMin || params.selectedAgeMin),
      ageMax: decodeValue(params.ageMax || params.selectedAgeMax),
      kaTags: decodeJsonArray(params.kaTags || params.selectedKaTags),
      healthCertStatus: decodeValue(params.healthCertStatus),
      sortIndex: parseInt(params.sort || '0', 10),
    };
  },

  mergeRecords(oldList, newList) {
    const map = new Map();
    oldList.forEach((item) => map.set(item.id, item));
    newList.forEach((item) => map.set(item.id, item));
    return Array.from(map.values());
  },

  renderGroups() {
    const params = this.decodeParams();
    const groups = processData({
      allData: this.data.allData,
      searchText: params.searchText,
      selectedTag: params.selectedTag,
      selectedHired: params.selectedHired,
      selectedProvince: params.province,
      selectedCity: params.city,
      selectedDistrict: params.district,
      selectedStreet: params.street,
      selectedAgeMin: params.ageMin,
      selectedAgeMax: params.ageMax,
      selectedKaTags: params.kaTags,
      sortIndex: params.sortIndex,
      sortOptions: SORT_OPTIONS,
      currentUserId: this.data.currentUserId,
    });
    this.setData({ groupedData: groups });
  },

  async fetchData(options = {}) {
    if (!requireActiveSession('请先登录后再查看')) {
      this.setData({ allData: [], groupedData: [], loading: false });
      return;
    }
    if (!this.data.authorized) {
      this.setData({ allData: [], groupedData: [], loading: false });
      return;
    }

    const append = !!options.append;
    if (append) {
      if (this.data.loadingMore || !this.data.hasMore) return;
      this.setData({ loadingMore: true });
    } else {
      this.setData({ loading: true, page: 1, total: 0, hasMore: false, loadingMore: false });
    }

    const params = this.decodeParams();
    const page = append ? this.data.page + 1 : 1;
    const result = await getChannelsPage({
      ...params,
      page,
      pageSize: this.data.pageSize,
    });
    const records = result.data || [];
    const nextData = append ? this.mergeRecords(this.data.allData, records) : records;

    this.setData({
      allData: nextData,
      page: result.page || page,
      total: result.total || 0,
      hasMore: !!result.hasMore,
    });
    this.renderGroups();
    this.setData({ loading: false, loadingMore: false });
  },

  async refreshData() {
    if (!requireActiveSession('请先登录后再刷新')) {
      this.setData({ allData: [], groupedData: [] });
      return;
    }
    if (!this.data.authorized) {
      this.setData({ allData: [], groupedData: [] });
      return;
    }
    await this.fetchData();
  },

  loadMoreData() {
    this.fetchData({ append: true });
  },

  async onPullDownRefresh() {
    this.setData({ refreshing: true });
    try {
      await this.refreshData();
    } finally {
      this.setData({ refreshing: false });
      wx.stopPullDownRefresh();
    }
  },

  copyPhone(e) {
    const { phone } = e.currentTarget.dataset;
    wx.setClipboardData({
      data: String(phone),
      success: () => wx.showToast({ title: '电话已复制' }),
    });
  },

  copyWechat(e) {
    const { wechat } = e.currentTarget.dataset;
    wx.setClipboardData({
      data: String(wechat),
      success: () => wx.showToast({ title: '微信号已复制' }),
    });
  },

  toggleCommentInput(e) {
    const id = String(e.currentTarget.dataset.id);
    const key = `commentExpanded.${id}`;
    this.setData({ [key]: !this.data.commentExpanded[id] });
  },

  toggleComments(e) {
    const id = String(e.currentTarget.dataset.id);
    const key = `expandedComments.${id}`;
    this.setData({ [key]: !this.data.expandedComments[id] });
  },

  onCommentInput(e) {
    const id = String(e.currentTarget.dataset.id);
    this.setData({ [`commentTexts.${id}`]: e.detail.value });
  },

  onQuickTagTap(e) {
    const id = String(e.currentTarget.dataset.id);
    const tag = e.currentTarget.dataset.tag;
    this.setData({ [`commentTexts.${id}`]: tag });
  },

  async addComment(e) {
    if (!requireActiveSession('请先登录后再备注')) return;

    const id = Number(e.currentTarget.dataset.id);
    const key = String(id);
    const content = (this.data.commentTexts[key] || '').trim();
    if (!content) return;

    const nickname = getMyNickname();
    const time = new Date().toLocaleString('zh-CN');
    const newComment = {
      id: Date.now(),
      userId: this.data.currentUserId,
      nickname,
      content,
      time,
      _avatarChar: (nickname || '?').slice(0, 1),
    };

    const allData = this.data.allData.map((item) => {
      if (item.id !== id) return item;
      const comments = [...(item.comments || []), newComment];
      return { ...item, comments };
    });
    this.setData({ allData, [`commentTexts.${key}`]: '' });
    this.renderGroups();

    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'addComment', data: { id, nickname, content, time } },
      });
      const result = res.result || {};
      if (!result.success) {
        wx.showToast({ title: result.message || '备注失败', icon: 'none' });
        this.refreshData();
      }
    } catch (err) {
      wx.showToast({ title: '备注失败，请重试', icon: 'none' });
      this.refreshData();
    }
  },

  async deleteComment(e) {
    if (!requireActiveSession('请先登录后再删除备注')) return;

    const id = Number(e.currentTarget.dataset.id);
    const commentId = Number(e.currentTarget.dataset.commentId);

    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'deleteComment', data: { id, commentId } },
      });
      const result = res.result || {};
      if (result.success) {
        this.refreshData();
      } else {
        wx.showToast({ title: result.message || '删除失败', icon: 'none' });
      }
    } catch (err) {
      wx.showToast({ title: '删除失败，请重试', icon: 'none' });
    }
  },
});
