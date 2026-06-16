const {
  checkAuth,
  hasAppDataAccess,
  getPromoterMap,
  geocodePromoters,
  requireActiveSession,
} = require('../../utils/channel-service');

const DEFAULT_CENTER = { latitude: 35.8617, longitude: 104.1954 };

Page({
  data: {
    loading: true,
    geocoding: false,
    authorized: false,
    isAdmin: false,
    mapLoaded: false,

    latitude: DEFAULT_CENTER.latitude,
    longitude: DEFAULT_CENTER.longitude,
    scale: 4,
    markers: [],
    selectedMarkerId: 0,
    selectedRecord: null,

    total: 0,
    geocoded: 0,
    pending: 0,
    failed: 0,
    noAddress: 0,
    updatedAtText: '',
    statusDesc: '',

    statusFilter: 'all',
    statusOptions: [
      { key: 'all', label: '全部' },
      { key: 'hired', label: '在岗' },
      { key: 'idle', label: '空闲' },
      { key: 'quality', label: '优质' },
      { key: 'risk', label: '风险' },
    ],
  },

  async onLoad() {
    await this.preparePage();
  },

  async onPullDownRefresh() {
    try {
      await this.loadMapData();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async preparePage() {
    if (!requireActiveSession('请先登录后再查看地图')) {
      this.setData({ loading: false, authorized: false });
      return;
    }

    const auth = await checkAuth();
    const authorized = !!(auth && hasAppDataAccess(auth));
    this.setData({
      authorized,
      isAdmin: !!(auth && auth.isAdmin),
    });

    if (!authorized) {
      this.setData({ loading: false });
      wx.showToast({ title: '请先登录并申请授权', icon: 'none' });
      return;
    }

    await this.loadMapData();
  },

  buildQuery() {
    const filter = this.data.statusFilter;
    if (filter === 'hired') return { status: 'hired' };
    if (filter === 'idle') return { status: 'idle' };
    if (filter === 'quality') return { selectedTag: 'quality' };
    if (filter === 'risk') return { selectedTag: 'blacklist' };
    return {};
  },

  async loadMapData() {
    this.setData({ loading: true, selectedRecord: null, selectedMarkerId: 0 });
    const result = await getPromoterMap(this.buildQuery());
    if (!result || !result.success) {
      this.setData({ loading: false, markers: [] });
      wx.showToast({ title: (result && result.message) || '地图加载失败', icon: 'none' });
      return;
    }

    const center = result.center || DEFAULT_CENTER;
    const markers = (result.markers || []).map((marker) => ({
      ...marker,
      iconPath: '/images/logo.png',
      width: 26,
      height: 34,
      joinCluster: true,
    }));
    const geocoded = result.geocoded || markers.length;
    const pending = result.pending || 0;
    const failed = result.failed || 0;
    const noAddress = result.noAddress || 0;
    const hasIssues = pending || failed || noAddress;

    this.setData({
      markers,
      total: result.total || 0,
      geocoded,
      pending,
      failed,
      noAddress,
      latitude: center.latitude || DEFAULT_CENTER.latitude,
      longitude: center.longitude || DEFAULT_CENTER.longitude,
      scale: markers.length > 1 ? 5 : 11,
      updatedAtText: this.formatTime(result.updatedAt),
      statusDesc: `${geocoded} 个点位已展示${hasIssues ? '，仍有记录需要补全地址或坐标' : ''}`,
      loading: false,
    });

    if (markers.length > 0) {
      setTimeout(() => this.includeAllMarkers(), 250);
    }
  },

  formatTime(value) {
    if (!value) return '';
    const date = new Date(value);
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  },

  includeAllMarkers() {
    if (!this.data.markers.length) return;
    const context = wx.createMapContext('promoterMap', this);
    context.includePoints({
      points: this.data.markers.map((marker) => ({
        latitude: marker.latitude,
        longitude: marker.longitude,
      })),
      padding: [80, 60, 360, 60],
    });
  },

  onMapUpdated() {
    if (this.data.mapLoaded) return;
    this.setData({ mapLoaded: true });
    this.includeAllMarkers();
  },

  onMarkerTap(e) {
    const markerId = Number(e.detail.markerId);
    const marker = this.data.markers.find((item) => item.id === markerId);
    if (!marker) return;
    this.setData({
      selectedMarkerId: markerId,
      selectedRecord: marker,
      latitude: marker.latitude,
      longitude: marker.longitude,
      scale: Math.max(this.data.scale, 12),
    });
  },

  clearSelected() {
    this.setData({ selectedMarkerId: 0, selectedRecord: null });
  },

  onStatusFilterTap(e) {
    const key = e.currentTarget.dataset.key || 'all';
    if (key === this.data.statusFilter) return;
    this.setData({ statusFilter: key });
    this.loadMapData();
  },

  async onGeocodeTap() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '仅管理员可补全坐标', icon: 'none' });
      return;
    }
    if (this.data.geocoding) return;

    wx.showModal({
      title: '补全地图坐标',
      content: '系统会把促销员地址提交给腾讯地图服务解析为经纬度。本次最多处理50条未定位记录。',
      confirmText: '开始',
      success: async (res) => {
        if (!res.confirm) return;
        await this.runGeocode();
      },
    });
  },

  async runGeocode() {
    this.setData({ geocoding: true });
    wx.showLoading({ title: '补全坐标中...' });
    const result = await geocodePromoters({
      ...this.buildQuery(),
      limit: 50,
    });
    wx.hideLoading();
    this.setData({ geocoding: false });

    if (!result || !result.success) {
      wx.showModal({
        title: '补全失败',
        content: (result && result.message) || '请稍后重试',
        showCancel: false,
      });
      return;
    }

    wx.showToast({ title: result.message || '已处理', icon: 'none' });
    await this.loadMapData();
  },

  goToRecord() {
    const record = this.data.selectedRecord;
    if (!record || !record.recordId) return;
    wx.navigateTo({ url: `/pages/add/add?id=${record.recordId}` });
  },
});
