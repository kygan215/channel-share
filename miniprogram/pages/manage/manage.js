// ============================================================
// 促销管理页
// 每张卡片 = 一个促销员
// ============================================================

const { getProvinces, getCities, getDistricts } = require('../../utils/regions');
const {
  getUserId,
  getChannelsPage,
  getFilterOptions,
  checkAuth,
  hasAppDataAccess,
  hasTeamDataAccess,
  getMyNickname,
  processData,
  getSettings,
  getHealthCertFileMeta,
  requireActiveSession,
} = require('../../utils/channel-service');
const { refreshAdminTaskSummary } = require('../../utils/admin-tasks');

const HEALTH_CERT_ALLOWED_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'pdf', 'doc', 'docx'];
const HEALTH_CERT_IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'];
const HEALTH_CERT_OPEN_DOC_EXTS = ['pdf', 'doc', 'docx'];
const HEALTH_CERT_MAX_SIZE = 20 * 1024 * 1024;

function getFileExt(value) {
  const text = String(value || '').split('?')[0];
  const match = text.match(/\.([a-zA-Z0-9]+)$/);
  return match ? match[1].toLowerCase() : '';
}

function sanitizeFileName(name, fallbackExt) {
  const fallback = `健康证材料${fallbackExt ? `.${fallbackExt}` : ''}`;
  return String(name || fallback).replace(/[\\/:*?"<>|]/g, '_');
}

Page({
  data: {
    allData: [],
    groupedData: [],
    searchText: '',
    searchFocused: false,
    selectedProvince: '全部省份',
    selectedCity: '全部城市',
    selectedDistrict: '全部区镇',
    provinces: ['全部省份'],
    cities: ['全部城市'],
    districts: ['全部区镇'],
    displayProvinces: ['全部省份'],
    displayCities: ['全部城市'],
    displayDistricts: ['全部区镇'],
    provinceFilterSearchText: '',
    cityFilterSearchText: '',
    districtFilterSearchText: '',
    sortIndex: 0,
    sortOptions: ['序号升序', '序号降序', '省份A-Z', '省份Z-A'],
    tagOptions: ['全部', '⚫ 风险标记', '⭐ 优质临促', '✅ 在岗'],
    selectedTag: '',
    selectedHired: false,
    selectedAgeMin: '',
    selectedAgeMax: '',
    allKaTags: [],
    selectedKaTags: [],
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
    selectedStreet: '',

    // 批量删除
    batchMode: false,
    selectedIds: {},
    selectedCount: 0,

    _searchTimer: null,

    // 权限
    canAdd: true,
    canEdit: true,
    canDelete: true,
    canComment: true,
    canPromoter: true,
    canReview: true,
    canBatchDelete: false,

    // 未授权提示
    showOwnScopeHint: false,

    // 健康证审核
    reviewModal: false,
    reviewRecord: null,
    reviewCertUrl: '',
    rejectReason: '',

    // 搜索状态
    searching: false,
    resultCount: 0,
    scrollToView: '',
    showBackTop: false,

    // 聘用弹窗
    hireModal: false,
    hireRecord: null,
    hireStartDate: '',
    hireEndDate: '',
    todayDate: '',

    // 解聘弹窗
    unhireModal: false,
    unhireRecord: null,
    unhireComment: '',
  },

  onLoad() {
    wx.setNavigationBarTitle({ title: '促销管理' });
    // 设置今天的日期作为日期选择器的最小值
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const d = String(today.getDate()).padStart(2, '0');
    this.setData({ todayDate: `${y}-${m}-${d}` });
  },

  async onShow() {
    if (!requireActiveSession('请先登录后再管理')) {
      this._skipNextOnShowRefresh = false;
      this.setData({
        currentUserId: '',
        userRole: 'normal',
        canAdd: false,
        canEdit: false,
        canDelete: false,
        canComment: false,
        canPromoter: false,
        canReview: false,
        canBatchDelete: false,
        allData: [],
        groupedData: [],
        loading: false,
        batchMode: false,
        selectedIds: {},
        selectedCount: 0,
        hireModal: false,
        unhireModal: false,
        reviewModal: false,
        reviewRecord: null,
        reviewCertUrl: '',
        rejectReason: '',
        showOwnScopeHint: false,
      });
      return;
    }

    if (this._skipNextOnShowRefresh) {
      this._skipNextOnShowRefresh = false;
      return;
    }

    this.setData({
      currentUserId: await getUserId(),
      showOwnScopeHint: false,
    });

    const auth = await checkAuth();

    // 管理员：完整权限，看到全部数据
    if (auth.isAdmin) {
      const settings = getSettings();
      this.setData({
        userRole: 'admin',
        canAdd: settings.canAdd,
        canEdit: settings.canEdit,
        canDelete: settings.canDelete,
        canComment: true,
        canPromoter: settings.canPromoter,
        canReview: settings.canReview,
        canBatchDelete: settings.canDelete,
      });
      this.fetchData();
      return;
    }

    // Viewer（白名单用户）：可查看团队数据；资料编辑/删除仅限自己创建的记录
    if (auth.isViewer || hasTeamDataAccess(auth)) {
      const settings = getSettings();
      this.setData({
        userRole: 'viewer',
        canAdd: settings.canAdd,
        canEdit: settings.canEdit,
        canDelete: settings.canDelete,
        canComment: true,
        canPromoter: settings.canPromoter,
        canReview: false,
        canBatchDelete: false,
        batchMode: false,
        selectedIds: {},
        selectedCount: 0,
        reviewModal: false,
        reviewRecord: null,
        reviewCertUrl: '',
        rejectReason: '',
      });
      this.fetchData();
      return;
    }

    // 已授权的普通用户：个人数据模式，只看和管理自己创建的数据
    if (hasAppDataAccess(auth)) {
      const settings = getSettings();
      this.setData({
        userRole: 'member',
        canAdd: settings.canAdd,
        canEdit: settings.canEdit,
        canDelete: settings.canDelete,
        canComment: true,
        canPromoter: false,
        canReview: false,
        canBatchDelete: false,
        showOwnScopeHint: true,
        batchMode: false,
        selectedIds: {},
        selectedCount: 0,
        hireModal: false,
        hireRecord: null,
        unhireModal: false,
        unhireRecord: null,
        reviewModal: false,
        reviewRecord: null,
        reviewCertUrl: '',
        rejectReason: '',
      });
      this.fetchData();
      return;
    }

    // 未登录/未授权：不能进入业务数据
    this.setData({
      userRole: 'normal',
      canAdd: false,
      canEdit: false,
      canDelete: false,
      canComment: false,
      canPromoter: false,
      canReview: false,           // 普通用户不能审核健康证
      canBatchDelete: false,
      showOwnScopeHint: false,
      allData: [],
      groupedData: [],
      total: 0,
      hasMore: false,
      loading: false,
      batchMode: false,
      selectedIds: {},
      selectedCount: 0,
      hireModal: false,
      hireRecord: null,
      unhireModal: false,
      unhireRecord: null,
      reviewModal: false,
      reviewRecord: null,
      reviewCertUrl: '',
      rejectReason: '',
    });
    wx.showToast({ title: '请先登录并申请授权', icon: 'none' });
  },


  buildListParams() {
    return {
      searchText: this.data.searchText,
      selectedTag: this.data.selectedTag,
      selectedHired: this.data.selectedHired,
      province: this.data.selectedProvince,
      city: this.data.selectedCity,
      district: this.data.selectedDistrict,
      street: this.data.selectedStreet,
      ageMin: this.data.selectedAgeMin,
      ageMax: this.data.selectedAgeMax,
      kaTags: this.data.selectedKaTags,
      sortIndex: this.data.sortIndex,
    };
  },

  async refreshFilterOptions() {
    const result = await getFilterOptions();
    this.setData({ allKaTags: result.kaTags || [] });
  },

  mergeRecords(oldList, newList) {
    const map = new Map();
    oldList.forEach((item) => map.set(item.id, item));
    newList.forEach((item) => map.set(item.id, item));
    return Array.from(map.values());
  },

  async fetchData(options = {}) {
    if (!['admin', 'viewer', 'member'].includes(this.data.userRole)) {
      this.setData({
        allData: [],
        groupedData: [],
        loading: false,
        loadingMore: false,
        hasMore: false,
        total: 0,
      });
      return;
    }

    const append = !!options.append;
    if (append) {
      if (this.data.loadingMore || !this.data.hasMore) return;
      this.setData({ loadingMore: true });
    } else {
      this.setData({
        loading: true,
        page: 1,
        total: 0,
        hasMore: false,
        loadingMore: false,
        selectedIds: {},
        selectedCount: 0,
      });
    }

    const page = append ? this.data.page + 1 : 1;
    const result = await getChannelsPage({
      ...this.buildListParams(),
      page,
      pageSize: this.data.pageSize,
    });
    const channels = result.data || [];
    const nextData = append ? this.mergeRecords(this.data.allData, channels) : channels;
    const provinces = ['全部省份', ...getProvinces()];

    this.setData({
      allData: nextData,
      provinces,
      displayProvinces: this.data.provinceFilterSearchText
        ? provinces.filter(p => p.indexOf(this.data.provinceFilterSearchText) !== -1)
        : provinces,
      page: result.page || page,
      total: result.total || 0,
      hasMore: !!result.hasMore,
    });
    if (!append) this.refreshFilterOptions();
    this.runProcessData();
    this.setData({ loading: false, loadingMore: false });
  },

  runProcessData() {
    const groups = processData({
      allData: this.data.allData,
      searchText: this.data.searchText,
      selectedTag: this.data.selectedTag,
      selectedHired: this.data.selectedHired,
      selectedAgeMin: this.data.selectedAgeMin,
      selectedAgeMax: this.data.selectedAgeMax,
      selectedKaTags: this.data.selectedKaTags,
      selectedProvince: this.data.selectedProvince,
      selectedCity: this.data.selectedCity,
      selectedDistrict: this.data.selectedDistrict,
      selectedStreet: this.data.selectedStreet,
      sortIndex: this.data.sortIndex,
      sortOptions: this.data.sortOptions,
      currentUserId: this.data.currentUserId,
    });
    const count = groups.reduce((sum, g) => sum + g.items.length, 0);
    const resultCount = this.data.total || count;
    this.setData({ groupedData: groups, resultCount });
  },

  // 搜索按钮点击：给用户反馈，自动滚动到结果
  async doSearch() {
    this.setData({ searching: true, scrollToView: '' });
    await this.fetchData();
    // 滚动到列表顶部（展示结果第一条）
    this.setData({ scrollToView: 'result-anchor' });
    setTimeout(() => {
      this.setData({ searching: false });
    }, 600);
  },

  // ==================== 回到顶部 ====================

  // 监听滚动位置，决定是否显示回到顶部按钮
  onScroll(e) {
    const top = e.detail.scrollTop;
    this.setData({ showBackTop: top > 600 });
  },

  // 点击回到顶部
  goToTop() {
    this.setData({ scrollToView: '' });
    // 给筛选区第一个元素加个锚点，滚动到它
    setTimeout(() => {
      this.setData({ scrollToView: 'filter-top-anchor' });
    }, 50);
  },

  async refreshData() {
    if (!requireActiveSession('请先登录后再刷新')) {
      this.setData({ allData: [], groupedData: [], loading: false });
      return;
    }
    if (!['admin', 'viewer', 'member'].includes(this.data.userRole)) {
      this.setData({ allData: [], groupedData: [], loading: false });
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

  // ==================== 搜索（含防抖） ====================

  onSearchIconTap() {
    this.setData({ searchFocused: true });
  },

  onSearchBlur() {
    this.setData({ searchFocused: false });
  },

  onSearchInput(e) {
    const value = e.detail ? e.detail.value : (e.currentTarget.dataset.value || '');
    this.setData({ searchText: value });

    if (this.data._searchTimer) clearTimeout(this.data._searchTimer);
    this.data._searchTimer = setTimeout(() => {
      this.fetchData();
    }, 300);
  },

  // ==================== 筛选与排序 ====================

  onProvinceFilterSearch(e) {
    const text = e.detail.value;
    const filtered = this.data.provinces.filter(p => p.indexOf(text) !== -1);
    this.setData({ provinceFilterSearchText: text, displayProvinces: filtered });
  },

  onProvinceSelect(e) {
    const province = e.currentTarget.dataset.value;
    if (province !== this.data.selectedProvince) {
      const cityList = province === '全部省份'
        ? ['全部城市']
        : ['全部城市', ...getCities(province)];
      this.setData({
        selectedProvince: province,
        selectedCity: '全部城市',
        selectedDistrict: '全部区镇',
        selectedStreet: '',
        cities: cityList,
        displayCities: cityList,
        districts: ['全部区镇'],
        displayDistricts: ['全部区镇'],
        cityFilterSearchText: '',
        districtFilterSearchText: '',
      });
    }
    this.fetchData();
  },

  onCityFilterSearch(e) {
    const text = e.detail.value;
    const filtered = this.data.cities.filter(c => c.indexOf(text) !== -1);
    this.setData({ cityFilterSearchText: text, displayCities: filtered });
  },

  onCitySelect(e) {
    const city = e.currentTarget.dataset.value;
    if (city !== this.data.selectedCity) {
      const districtList = city === '全部城市'
        ? ['全部区镇']
        : ['全部区镇', ...getDistricts(city)];
      this.setData({
        selectedCity: city,
        selectedDistrict: '全部区镇',
        selectedStreet: '',
        districts: districtList,
        displayDistricts: districtList,
        districtFilterSearchText: '',
      });
    }
    this.fetchData();
  },

  onDistrictFilterSearch(e) {
    const text = e.detail.value;
    const filtered = this.data.districts.filter(d => d.indexOf(text) !== -1);
    this.setData({ districtFilterSearchText: text, displayDistricts: filtered });
  },

  onDistrictSelect(e) {
    const district = e.currentTarget.dataset.value;
    this.setData({ selectedDistrict: district, selectedStreet: '' });
    this.fetchData();
  },

  onStreetInput(e) {
    const value = e.detail.value;
    this.setData({ selectedStreet: value });
    if (this.data._searchTimer) clearTimeout(this.data._searchTimer);
    this.data._searchTimer = setTimeout(() => {
      this.fetchData();
    }, 300);
  },

  onSortTabTap(e) {
    this.setData({ sortIndex: parseInt(e.currentTarget.dataset.index, 10) });
    this.fetchData();
  },

  // ==================== 内部标注筛选 ====================

  onTagSelect(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const map = ['', 'blacklist', 'quality', 'hired'];
    const tag = map[idx] || '';
    this.setData({
      selectedTag: tag,
      selectedHired: tag === 'hired',
    });
    this.fetchData();
  },

  // ==================== 年龄范围筛选 ====================

  onAgeMinInput(e) {
    this.setData({ selectedAgeMin: e.detail.value });
    if (this.data._searchTimer) clearTimeout(this.data._searchTimer);
    this.data._searchTimer = setTimeout(() => this.fetchData(), 300);
  },

  onAgeMaxInput(e) {
    this.setData({ selectedAgeMax: e.detail.value });
    if (this.data._searchTimer) clearTimeout(this.data._searchTimer);
    this.data._searchTimer = setTimeout(() => this.fetchData(), 300);
  },

  // ==================== 卖场经验筛选 ====================

  onKaTagSelect(e) {
    const tag = e.currentTarget.dataset.tag;
    let selected = [...this.data.selectedKaTags];
    const idx = selected.indexOf(tag);
    if (idx !== -1) {
      selected.splice(idx, 1);
    } else {
      selected.push(tag);
    }
    this.setData({ selectedKaTags: selected });
    this.fetchData();
  },

  // ==================== 每卡片操作 ====================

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

  editItem(e) {
    if (!requireActiveSession('请先登录后再编辑')) return;
    if (!this.data.canEdit) {
      wx.showToast({ title: '无编辑权限', icon: 'none' });
      return;
    }

    const id = Number(e.currentTarget.dataset.id);
    const record = this.data.allData.find(item => item.id === id);
    if (!record) return;
    if (this.data.userRole !== 'admin' && record.creatorUserId !== this.data.currentUserId) {
      wx.showToast({ title: '仅管理员可编辑团队资料', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: `/pages/add/add?id=${id}` });
  },

  goToAdd() {
    if (!requireActiveSession('请先登录后再添加')) return;
    if (!this.data.canAdd) {
      wx.showToast({ title: '无新增权限', icon: 'none' });
      return;
    }

    wx.navigateTo({ url: '/pages/add/add' });
  },

  goToMap() {
    if (!requireActiveSession('请先登录后再查看地图')) return;
    if (!['admin', 'viewer', 'member'].includes(this.data.userRole)) {
      wx.showToast({ title: '请先登录并申请授权', icon: 'none' });
      return;
    }

    wx.navigateTo({ url: '/pages/promoter-map/promoter-map' });
  },

  goToSettings() {
    wx.navigateTo({ url: '/pages/settings/settings' });
  },

  // ==================== 聘用（带时间区段）====================

  getHireIdentity() {
    const userInfo = wx.getStorageSync('userInfo') || {};
    const parts = [userInfo.province, userInfo.city, userInfo.position, userInfo.nickname || userInfo.wechatNickname].filter(Boolean);
    return parts.join(' · ') || '未知用户';
  },

  // 打开聘用弹窗 — 让用户选择聘用时间区段
  openHireModal(e) {
    if (!this.data.canPromoter) {
      wx.showToast({ title: '无促销员管理权限', icon: 'none' });
      return;
    }

    const id = Number(e.currentTarget.dataset.id);
    const record = this.data.allData.find(item => item.id === id);
    if (!record) return;

    // 默认：起始日期=今天，结束日期=今天+3天
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const d = String(today.getDate()).padStart(2, '0');
    const startDate = `${y}-${m}-${d}`;

    const endDate = new Date(today);
    endDate.setDate(endDate.getDate() + 3);
    const ey = endDate.getFullYear();
    const em = String(endDate.getMonth() + 1).padStart(2, '0');
    const ed = String(endDate.getDate()).padStart(2, '0');
    const endDateStr = `${ey}-${em}-${ed}`;

    this.setData({
      hireModal: true,
      hireRecord: record,
      hireStartDate: startDate,
      hireEndDate: endDateStr,
    });
  },

  // 关闭聘用弹窗
  closeHireModal() {
    this.setData({
      hireModal: false,
      hireRecord: null,
      hireStartDate: '',
      hireEndDate: '',
    });
  },

  // 聘用起始日期变更
  onHireStartDateChange(e) {
    const startDate = e.detail.value;
    // 如果结束日期 < 新的起始日期，自动顺延结束日期
    let endDate = this.data.hireEndDate;
    if (endDate && endDate < startDate) {
      // 把结束日期设为起始日期+3天
      const sd = new Date(startDate);
      const ed = new Date(sd);
      ed.setDate(ed.getDate() + 3);
      const ey = ed.getFullYear();
      const em = String(ed.getMonth() + 1).padStart(2, '0');
      const edStr = String(ed.getDate()).padStart(2, '0');
      endDate = `${ey}-${em}-${edStr}`;
    }
    this.setData({ hireStartDate: startDate, hireEndDate: endDate });
  },

  // 聘用结束日期变更
  onHireEndDateChange(e) {
    const endDate = e.detail.value;
    const startDate = this.data.hireStartDate;
    if (endDate < startDate) {
      wx.showToast({ title: '结束日期不能早于开始日期', icon: 'none' });
      return;
    }
    this.setData({ hireEndDate: endDate });
  },

  // 确认聘用（带时间区段提交）
  async confirmHire() {
    if (!requireActiveSession('请先登录后再聘用')) return;
    if (!this.data.canPromoter) {
      wx.showToast({ title: '无促销员管理权限', icon: 'none' });
      return;
    }

    const record = this.data.hireRecord;
    const hireStartDate = this.data.hireStartDate;
    const hireEndDate = this.data.hireEndDate;

    if (!record) return;
    if (!hireStartDate || !hireEndDate) {
      wx.showToast({ title: '请选择完整的聘用时间', icon: 'none' });
      return;
    }
    if (hireEndDate < hireStartDate) {
      wx.showToast({ title: '结束日期不能早于开始日期', icon: 'none' });
      return;
    }

    const hiredBy = this.getHireIdentity();

    wx.showLoading({ title: '聘用中...', mask: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: {
          action: 'hire',
          data: {
            id: record.id,
            hiredBy,
            hireStartDate,
            hireEndDate,
          },
        },
      });
      wx.hideLoading();
      if (res.result && res.result.success) {
        wx.showToast({ title: `已聘用 ${hireStartDate} ~ ${hireEndDate}` });
        this.closeHireModal();
        this.refreshData();
      } else {
        wx.showToast({ title: res.result?.message || '聘用失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: '聘用失败', icon: 'none' });
    }
  },

  openUnhireModal(e) {
    if (!this.data.canPromoter) {
      wx.showToast({ title: '无促销员管理权限', icon: 'none' });
      return;
    }

    const id = Number(e.currentTarget.dataset.id);
    const record = this.data.allData.find(item => item.id === id);
    this.setData({ unhireModal: true, unhireRecord: record, unhireComment: '' });
  },

  closeUnhireModal() {
    this.setData({ unhireModal: false, unhireRecord: null, unhireComment: '' });
  },

  onUnhireCommentInput(e) {
    this.setData({ unhireComment: e.detail.value });
  },

  async confirmUnhire() {
    if (!requireActiveSession('请先登录后再解聘')) return;
    if (!this.data.canPromoter) {
      wx.showToast({ title: '无促销员管理权限', icon: 'none' });
      return;
    }

    const record = this.data.unhireRecord;
    const comment = this.data.unhireComment.trim();
    if (!record || !comment) {
      wx.showToast({ title: '请填写解聘备注', icon: 'none' });
      return;
    }

    const unhireBy = this.getHireIdentity();

    wx.showLoading({ title: '解聘中...', mask: true });
    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'unhire', data: { id: record.id, comment, unhireBy } },
      });
      wx.hideLoading();
      if (res.result && res.result.success) {
        wx.showToast({ title: '已解聘' });
        this.closeUnhireModal();
        this.refreshData();
      } else {
        wx.showToast({ title: res.result?.message || '解聘失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: '解聘失败', icon: 'none' });
    }
  },

  async deleteSingle(e) {
    if (!requireActiveSession('请先登录后再删除')) return;
    if (!this.data.canDelete) {
      wx.showToast({ title: '无删除权限', icon: 'none' });
      return;
    }

    const id = Number(e.currentTarget.dataset.id);
    const record = this.data.allData.find(item => item.id === id);
    if (!record) return;
    if (this.data.userRole !== 'admin' && record.creatorUserId !== this.data.currentUserId) {
      wx.showToast({ title: '仅管理员可删除团队资料', icon: 'none' });
      return;
    }

    wx.showModal({
      title: '确认删除',
      content: `确定要删除 ${record.name} 吗？此操作不可撤销。`,
      confirmText: '删除',
      confirmColor: '#e64340',
      success: async (r) => {
        if (r.confirm) {
          const res = await wx.cloud.callFunction({
            name: 'channel',
            data: { action: 'delete', data: { id } },
          });
          if (res.result && res.result.success) {
            wx.showToast({ title: '已删除' });
            this.refreshData();
          } else {
            wx.showToast({ title: res.result?.message || '删除失败', icon: 'none' });
          }
        }
      },
    });
  },

  // ============================================================
  // 健康证
  // ============================================================

  uploadHealthCert(e) {
    if (!requireActiveSession('请先登录后再上传')) return;

    const id = Number(e.currentTarget.dataset.id);
    if (!id) {
      wx.showToast({ title: '记录ID无效', icon: 'none' });
      return;
    }

    wx.showActionSheet({
      itemList: ['拍照或相册图片', '选择文件'],
      success: (res) => {
        if (res.tapIndex === 0) this.chooseHealthCertImage(id);
        if (res.tapIndex === 1) this.chooseHealthCertFile(id);
      },
    });
  },

  chooseHealthCertImage(id) {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const tempFile = (res.tempFiles || [])[0];
        this.uploadHealthCertFile(id, {
          filePath: tempFile && tempFile.tempFilePath,
          fileName: `健康证_${Date.now()}.jpg`,
          fileSize: tempFile && tempFile.size,
          fallbackExt: 'jpg',
        });
      },
    });
  },

  chooseHealthCertFile(id) {
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: HEALTH_CERT_ALLOWED_EXTS,
      success: (res) => {
        const tempFile = (res.tempFiles || [])[0];
        this.uploadHealthCertFile(id, {
          filePath: tempFile && tempFile.path,
          fileName: tempFile && tempFile.name,
          fileSize: tempFile && tempFile.size,
        });
      },
    });
  },

  buildHealthCertFile(file) {
    const filePath = file.filePath || '';
    const rawExt = getFileExt(file.fileName) || getFileExt(filePath) || file.fallbackExt || '';
    const fileExt = rawExt.toLowerCase();
    const fileName = sanitizeFileName(file.fileName || `健康证材料.${fileExt || 'jpg'}`, fileExt);
    const fileType = HEALTH_CERT_IMAGE_EXTS.includes(fileExt) ? 'image' : 'document';

    return {
      filePath,
      fileName,
      fileExt,
      fileType,
      fileSize: Number(file.fileSize || 0),
    };
  },

  async uploadHealthCertFile(id, file) {
    if (!requireActiveSession('请先登录后再上传')) return;

    const record = this.data.allData.find(item => item.id === id);
    if (!record) {
      wx.showToast({ title: '记录不存在', icon: 'none' });
      return;
    }

    const certFile = this.buildHealthCertFile(file || {});
    if (!certFile.filePath) {
      wx.showToast({ title: '未选择文件', icon: 'none' });
      return;
    }
    if (!certFile.fileExt || !HEALTH_CERT_ALLOWED_EXTS.includes(certFile.fileExt)) {
      wx.showModal({
        title: '文件格式不支持',
        content: '健康证支持 JPG、PNG、PDF、Word 文件，请重新选择。',
        showCancel: false,
      });
      return;
    }
    if (certFile.fileSize > HEALTH_CERT_MAX_SIZE) {
      wx.showModal({
        title: '文件过大',
        content: '健康证文件不能超过 20MB，请压缩后重新上传。',
        showCancel: false,
      });
      return;
    }

    wx.showLoading({ title: '上传中...' });

    try {
      const cloudPath = `healthcerts/${id}_${Date.now()}.${certFile.fileExt}`;
      const uploadRes = await wx.cloud.uploadFile({
        cloudPath,
        filePath: certFile.filePath,
      });

      const cfRes = await wx.cloud.callFunction({
        name: 'channel',
        data: {
          action: 'healthCertUpload',
          data: {
            id,
            fileId: uploadRes.fileID,
            fileName: certFile.fileName,
            fileType: certFile.fileType,
            fileExt: certFile.fileExt,
            fileSize: certFile.fileSize,
          },
        },
      });

      wx.hideLoading();

      const result = cfRes.result || {};
      if (result.success) {
        const healthCert = result.healthCert || {
          status: result.status || (this.data.userRole === 'admin' ? 'approved' : 'pending'),
          fileId: uploadRes.fileID,
          ...certFile,
          uploaderId: this.data.currentUserId,
          uploadTime: Date.now(),
        };
        this.applyHealthCertUpdate(id, healthCert);
        wx.showToast({
          title: result.message || (healthCert.status === 'approved' ? '已上传并认证' : '已提交审核'),
          icon: 'success',
        });
      } else {
        wx.showToast({ title: result.message || '上传失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      console.error('上传健康证失败', err);
      wx.showToast({ title: '上传失败，请重试', icon: 'none' });
    }
  },

  decorateHealthCertRecord(record) {
    const meta = getHealthCertFileMeta(record && record.healthCert);
    return {
      ...record,
      _healthCertFileName: meta.fileName,
      _healthCertFileExt: meta.fileExt,
      _healthCertFileType: meta.fileType,
      _healthCertFileSizeText: meta.fileSizeText,
      _healthCertIsImage: meta.isImage,
    };
  },

  applyHealthCertUpdate(id, healthCert) {
    const allData = this.data.allData.map(item => (
      item.id === id ? { ...item, healthCert } : item
    ));
    const reviewRecord = this.data.reviewRecord && this.data.reviewRecord.id === id
      ? this.decorateHealthCertRecord({ ...this.data.reviewRecord, healthCert })
      : this.data.reviewRecord;

    this.setData({
      allData,
      reviewRecord,
      reviewCertUrl: reviewRecord && reviewRecord.healthCert ? reviewRecord.healthCert.fileId || '' : this.data.reviewCertUrl,
    });
    this.runProcessData();
  },

  deleteHealthCert(e) {
    if (!requireActiveSession('请先登录后再删除')) return;

    const id = Number(e.currentTarget.dataset.id);
    const record = this.data.allData.find(item => item.id === id);
    if (!record || !record.healthCert || !record.healthCert.fileId) {
      wx.showToast({ title: '健康证文件不存在', icon: 'none' });
      return;
    }

    wx.showModal({
      title: '删除健康证',
      content: '确定删除这份健康证材料吗？删除后可重新上传。',
      confirmText: '删除',
      confirmColor: '#e64340',
      success: async (res) => {
        if (!res.confirm) return;

        wx.showLoading({ title: '删除中...' });
        try {
          const result = await wx.cloud.callFunction({
            name: 'channel',
            data: { action: 'healthCertDelete', data: { id } },
          });
          wx.hideLoading();

          const payload = result.result || {};
          if (payload.success) {
            this.applyHealthCertUpdate(id, payload.healthCert || { status: 'none' });
            wx.showToast({ title: '已删除', icon: 'success' });
            if (this.data.userRole === 'admin' && record.healthCert.status === 'pending') {
              await refreshAdminTaskSummary({ confirmedAdmin: true });
            }
          } else {
            wx.showToast({ title: payload.message || '删除失败', icon: 'none' });
          }
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: '删除失败', icon: 'none' });
        }
      },
    });
  },

  viewHealthCert(e) {
    if (!requireActiveSession('请先登录后再查看')) return;

    const data = e.currentTarget.dataset || {};
    const fileId = data.fileid;
    const fileName = data.filename || '';
    const fileExt = (data.fileext || getFileExt(fileName) || getFileExt(fileId)).toLowerCase();
    const isImage = data.isimage === true || data.isimage === 'true' || HEALTH_CERT_IMAGE_EXTS.includes(fileExt);

    if (!fileId) {
      wx.showToast({ title: '健康证文件不存在', icon: 'none' });
      return;
    }

    if (isImage) {
      this._skipNextOnShowRefresh = true;
      wx.previewImage({
        current: fileId,
        urls: [fileId],
        showmenu: true,
        fail: () => {
          this._skipNextOnShowRefresh = false;
        },
      });
      return;
    }

    wx.showLoading({ title: '打开中...' });
    wx.cloud.downloadFile({
      fileID: fileId,
      success: (res) => {
        wx.hideLoading();
        this._skipNextOnShowRefresh = true;
        const options = {
          filePath: res.tempFilePath,
          showMenu: true,
          fail: () => {
            this._skipNextOnShowRefresh = false;
            wx.showModal({
              title: '无法打开文件',
              content: '当前微信版本可能不支持该文件格式，请换成 PDF 或图片后再上传。',
              showCancel: false,
            });
          },
        };
        if (HEALTH_CERT_OPEN_DOC_EXTS.includes(fileExt)) {
          options.fileType = fileExt;
        }
        this._skipNextOnShowRefresh = true;
        wx.openDocument(options);
      },
      fail: () => {
        wx.hideLoading();
        wx.showToast({ title: '文件下载失败', icon: 'none' });
      },
    });
  },

  // 打开审核弹窗
  openReview(e) {
    if (!requireActiveSession('请先登录后再审核')) return;
    if (!this.data.canReview) {
      wx.showToast({ title: '无审核权限', icon: 'none' });
      return;
    }

    const id = Number(e.currentTarget.dataset.id);
    const record = this.data.allData.find(item => item.id === id);
    if (!record || !record.healthCert || record.healthCert.status !== 'pending') return;

    this.setData({
      reviewModal: true,
      reviewRecord: this.decorateHealthCertRecord(record),
      reviewCertUrl: record.healthCert.fileId || '',
      rejectReason: '',
    });
  },

  // 关闭审核弹窗
  closeReview() {
    this.setData({
      reviewModal: false,
      reviewRecord: null,
      reviewCertUrl: '',
      rejectReason: '',
    });
  },

  // 驳回原因输入
  onRejectReasonInput(e) {
    this.setData({ rejectReason: e.detail.value });
  },

  // 通过审核
  async approveHealthCert() {
    if (!requireActiveSession('请先登录后再审核')) return;
    if (!this.data.canReview) {
      wx.showToast({ title: '无审核权限', icon: 'none' });
      return;
    }

    const record = this.data.reviewRecord;
    if (!record) return;

    wx.showLoading({ title: '审核中...' });

    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: {
          action: 'healthCertReview',
          data: { id: record.id, status: 'approved' },
        },
      });

      wx.hideLoading();

      const result = res.result || {};
      if (result.success) {
        this.applyHealthCertUpdate(record.id, result.healthCert || {
          ...record.healthCert,
          status: 'approved',
          reviewerId: this.data.currentUserId,
          reviewTime: Date.now(),
          rejectReason: '',
        });
        wx.showToast({ title: '已通过审核', icon: 'success' });
        this.closeReview();
        await refreshAdminTaskSummary({ confirmedAdmin: true });
      } else {
        wx.showToast({ title: result.message || '审核失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      console.error('审核失败', err);
      wx.showToast({ title: '审核失败', icon: 'none' });
    }
  },

  // 驳回
  async rejectHealthCert() {
    if (!requireActiveSession('请先登录后再审核')) return;
    if (!this.data.canReview) {
      wx.showToast({ title: '无审核权限', icon: 'none' });
      return;
    }

    const record = this.data.reviewRecord;
    if (!record) return;

    const reason = this.data.rejectReason.trim() || '未通过审核';

    wx.showLoading({ title: '提交中...' });

    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: {
          action: 'healthCertReview',
          data: { id: record.id, status: 'rejected', rejectReason: reason },
        },
      });

      wx.hideLoading();

      const result = res.result || {};
      if (result.success) {
        this.applyHealthCertUpdate(record.id, result.healthCert || {
          ...record.healthCert,
          status: 'rejected',
          reviewerId: this.data.currentUserId,
          reviewTime: Date.now(),
          rejectReason: reason,
        });
        wx.showToast({ title: '已驳回', icon: 'success' });
        this.closeReview();
        await refreshAdminTaskSummary({ confirmedAdmin: true });
      } else {
        wx.showToast({ title: result.message || '操作失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      console.error('驳回失败', err);
      wx.showToast({ title: '操作失败', icon: 'none' });
    }
  },

  // ============================================================
  // 评论
  // ============================================================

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

    const allData = this.data.allData.map(item => {
      if (item.id !== id) return item;
      const comments = [...(item.comments || []), newComment];
      return { ...item, comments };
    });
    this.setData({ allData, [`commentTexts.${key}`]: '' });
    this.runProcessData();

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

  // ============================================================
  // 批量删除
  // ============================================================

  toggleBatchMode() {
    if (!this.data.canBatchDelete) {
      wx.showToast({ title: '仅管理员可批量删除', icon: 'none' });
      return;
    }

    this.setData({
      batchMode: !this.data.batchMode,
      selectedIds: {},
      selectedCount: 0,
    });
  },

  toggleSelect(e) {
    const id = String(e.currentTarget.dataset.id);
    const selectedIds = { ...this.data.selectedIds };
    if (selectedIds[id]) {
      delete selectedIds[id];
    } else {
      selectedIds[id] = true;
    }
    this.setData({
      selectedIds,
      selectedCount: Object.keys(selectedIds).length,
    });
  },

  selectAll() {
    const { selectedCount, groupedData } = this.data;
    let totalItems = 0;
    groupedData.forEach(g => { totalItems += g.items.length; });

    if (selectedCount === totalItems) {
      this.setData({ selectedIds: {}, selectedCount: 0 });
    } else {
      const ids = {};
      groupedData.forEach(g => {
        g.items.forEach(item => { ids[String(item.id)] = true; });
      });
      this.setData({ selectedIds: ids, selectedCount: Object.keys(ids).length });
    }
  },

  async batchDelete() {
    if (!requireActiveSession('请先登录后再删除')) return;
    if (!this.data.canBatchDelete) {
      wx.showToast({ title: '仅管理员可批量删除', icon: 'none' });
      return;
    }

    const ids = Object.keys(this.data.selectedIds).map(Number);
    if (ids.length === 0) return;

    wx.showModal({
      title: '确认批量删除',
      content: `确定要删除选中的 ${ids.length} 条记录吗？此操作不可撤销。`,
      confirmText: '删除',
      confirmColor: '#e64340',
      success: async (r) => {
        if (r.confirm) {
          wx.showLoading({ title: '删除中...' });
          const res = await wx.cloud.callFunction({
            name: 'channel',
            data: { action: 'batchDelete', data: { ids } },
          });
          wx.hideLoading();

          if (res.result && res.result.success) {
            wx.showToast({ title: `已删除 ${res.result.count} 条` });
            this.setData({ batchMode: false, selectedIds: {}, selectedCount: 0 });
            this.refreshData();
          } else {
            wx.showToast({ title: res.result?.message || '删除失败', icon: 'none' });
          }
        }
      },
    });
  },
});
