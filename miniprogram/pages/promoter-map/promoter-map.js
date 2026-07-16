const {
  checkAuth,
  hasAppDataAccess,
  getPromoterMap,
  geocodePromoters,
  requireActiveSession,
} = require('../../utils/channel-service');

const DEFAULT_CENTER = { latitude: 35.8617, longitude: 104.1954 };
const OVERLAP_PRECISION = 5;
const EARTH_METERS_PER_DEGREE = 111320;

function buildCoordinateKey(marker) {
  const latitude = Number(marker.latitude);
  const longitude = Number(marker.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
  return `${latitude.toFixed(OVERLAP_PRECISION)},${longitude.toFixed(OVERLAP_PRECISION)}`;
}

function offsetCoordinate(marker, radiusMeters, angle) {
  const latitude = Number(marker.latitude);
  const longitude = Number(marker.longitude);
  const latOffset = (Math.sin(angle) * radiusMeters) / EARTH_METERS_PER_DEGREE;
  const lngScale = Math.max(Math.cos(latitude * Math.PI / 180), 0.2);
  const lngOffset = (Math.cos(angle) * radiusMeters) / (EARTH_METERS_PER_DEGREE * lngScale);
  return {
    latitude: latitude + latOffset,
    longitude: longitude + lngOffset,
  };
}

function spreadOverlappingMarkers(markers, options = {}) {
  const baseRadiusMeters = options.baseRadiusMeters || 1100;
  const ringStepMeters = options.ringStepMeters || 900;
  const maxRadiusMeters = options.maxRadiusMeters || 4200;
  const groups = new Map();
  markers.forEach((marker, index) => {
    const key = buildCoordinateKey(marker);
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(index);
  });

  const nextMarkers = markers.map((marker) => ({ ...marker }));
  let overlapMarkerCount = 0;
  let overlapGroupCount = 0;

  groups.forEach((indexes) => {
    if (indexes.length <= 1) return;
    overlapGroupCount += 1;
    overlapMarkerCount += indexes.length;

    let placed = 0;
    let ring = 0;
    while (placed < indexes.length) {
      const capacity = Math.min(indexes.length - placed, 8 + ring * 6);
      const radiusMeters = Math.min(maxRadiusMeters, baseRadiusMeters + ring * ringStepMeters);
      for (let i = 0; i < capacity; i += 1) {
        const markerIndex = indexes[placed + i];
        const marker = nextMarkers[markerIndex];
        const angle = (2 * Math.PI * i) / capacity - Math.PI / 2;
        const location = offsetCoordinate(marker, radiusMeters, angle);
        const overlapIndex = placed + i + 1;
        nextMarkers[markerIndex] = {
          ...marker,
          ...location,
          overlapCount: indexes.length,
          overlapIndex,
          label: {
            content: `${overlapIndex}/${indexes.length}`,
            color: '#ffffff',
            fontSize: 10,
            bgColor: '#0f766e',
            borderRadius: 8,
            padding: 3,
            anchorX: 10,
            anchorY: -34,
          },
        };
      }
      placed += capacity;
      ring += 1;
    }
  });

  return {
    markers: nextMarkers,
    overlapMarkerCount,
    overlapGroupCount,
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function formatRadius(value) {
  const meters = Number(value || 0);
  if (meters >= 1000) return `${meters / 1000}公里`;
  return `${meters}米`;
}

function getScaleForRadius(value) {
  const meters = Number(value || 1000);
  if (meters <= 100) return 17;
  if (meters <= 300) return 16;
  if (meters <= 600) return 15;
  if (meters <= 1200) return 14;
  if (meters <= 2500) return 13;
  if (meters <= 6000) return 12;
  if (meters <= 15000) return 11;
  return 10;
}

function buildSearchCenterMarker(center) {
  if (!center) return null;
  const latitude = Number(center.latitude);
  const longitude = Number(center.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    id: 900000001,
    latitude,
    longitude,
    iconPath: '/images/icons/home-active.png',
    width: 30,
    height: 30,
  };
}

function buildNativePromoterMarker(marker) {
  const id = Number(marker && marker.id);
  const latitude = Number(marker && marker.latitude);
  const longitude = Number(marker && marker.longitude);
  if (!Number.isInteger(id) || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }
  return {
    id,
    latitude,
    longitude,
    iconPath: '/images/icons/usercenter-active.png',
    width: 30,
    height: 30,
  };
}

function decorateRadiusOptions(options, radiusMeters, customRadiusText) {
  return (options || []).map((item) => ({
    ...item,
    active: Number(radiusMeters) === Number(item.value) && !customRadiusText,
    className: Number(radiusMeters) === Number(item.value) && !customRadiusText
      ? 'radius-chip active'
      : 'radius-chip',
  }));
}

function decorateStatusOptions(options, statusFilter) {
  return (options || []).map((item) => ({
    ...item,
    active: item.key === statusFilter,
    className: item.key === statusFilter ? 'filter-chip active' : 'filter-chip',
  }));
}

function decorateMarker(marker) {
  const avatarCharText = marker.avatarChar || '?';
  const addressText = marker.address || '暂无地址';
  return {
    ...marker,
    avatarCharText,
    addressText,
  };
}

Page({
  data: {
    loading: true,
    geocoding: false,
    authorized: false,
    isAdmin: false,
    showNoAuthPanel: false,
    mapInitialized: false,

    latitude: DEFAULT_CENTER.latitude,
    longitude: DEFAULT_CENTER.longitude,
    scale: 4,
    markers: [],
    mapMarkers: [],
    circles: [],
    selectedMarkerId: 0,
    selectedRecord: null,
    resultList: [],

    total: 0,
    geocoded: 0,
    pending: 0,
    failed: 0,
    noAddress: 0,
    updatedAtText: '',
    statusDesc: '',
    loadError: '',
    showEmptyPanel: false,
    showAuthorizedEmptyPanel: false,
    emptyTitle: '',
    emptyDesc: '',
    summaryCount: 0,
    summaryLabel: '已定位',
    selectedRecordAccuracyText: '',
    searchButtonLoading: false,
    showGeocodeProgress: false,
    showResultList: false,
    showWarningLine: false,
    warningText: '',
    customRadiusActive: false,
    customRadiusClass: 'custom-radius',
    geocodeProgressText: '',
    searchAddress: '',
    searchCenter: null,
    searchMode: false,
    searchSummary: '',
    radiusMeters: 1000,
    customRadiusText: '',
    radiusOptions: [
      { value: 300, label: '300米' },
      { value: 500, label: '500米' },
      { value: 1000, label: '1公里' },
      { value: 3000, label: '3公里' },
      { value: 5000, label: '5公里' },
    ],

    statusFilter: 'all',
    statusOptions: [
      { key: 'all', label: '所有' },
      { key: 'hired', label: '在岗' },
      { key: 'whitelist', label: '白名单' },
      { key: 'quality', label: '优质' },
      { key: 'risk', label: '风险' },
    ],
  },

  async onLoad() {
    this.refreshControlStates();
    await this.preparePage();
  },

  refreshControlStates(extra = {}) {
    const nextRadiusMeters = extra.radiusMeters !== undefined ? extra.radiusMeters : this.data.radiusMeters;
    const nextCustomRadiusText = extra.customRadiusText !== undefined ? extra.customRadiusText : this.data.customRadiusText;
    const nextStatusFilter = extra.statusFilter !== undefined ? extra.statusFilter : this.data.statusFilter;
    const customRadiusClass = nextCustomRadiusText ? 'custom-radius active' : 'custom-radius';
    this.setData({
      radiusOptions: decorateRadiusOptions(this.data.radiusOptions, nextRadiusMeters, nextCustomRadiusText),
      statusOptions: decorateStatusOptions(this.data.statusOptions, nextStatusFilter),
      customRadiusActive: !!nextCustomRadiusText,
      customRadiusClass,
    });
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
      this.setData({ loading: false, authorized: false, showNoAuthPanel: true });
      return;
    }

    const auth = await checkAuth();
    const authorized = !!(auth && hasAppDataAccess(auth));
    this.setData({
      authorized,
      isAdmin: !!(auth && auth.isAdmin),
      showNoAuthPanel: !authorized,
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
    const query = {};
    if (filter === 'hired') query.status = 'hired';
    if (filter === 'whitelist') query.selectedTag = 'whitelist';
    if (filter === 'quality') query.selectedTag = 'quality';
    if (filter === 'risk') query.selectedTag = 'blacklist';

    if (this.data.searchMode && this.data.searchAddress) {
      query.searchAddress = this.data.searchAddress;
      query.radiusMeters = this.data.radiusMeters;
      if (this.data.searchCenter) {
        query.centerLatitude = this.data.searchCenter.latitude;
        query.centerLongitude = this.data.searchCenter.longitude;
      }
    }
    return query;
  },

  async loadMapData() {
    this.setData({
      loading: true,
      selectedRecord: null,
      selectedMarkerId: 0,
      loadError: '',
      showEmptyPanel: false,
      showAuthorizedEmptyPanel: false,
      searchButtonLoading: !!this.data.searchMode,
    });

    try {
      const result = await getPromoterMap(this.buildQuery());
      if (!result || !result.success) {
        const message = (result && result.message) || '地图加载失败';
        this.setData({
          loading: false,
          markers: [],
          mapMarkers: [],
          resultList: [],
          circles: [],
          loadError: message,
          showEmptyPanel: true,
          showAuthorizedEmptyPanel: true,
          emptyTitle: '地图加载失败',
          emptyDesc: message,
          searchButtonLoading: false,
        });
        wx.showToast({ title: message, icon: 'none' });
        return;
      }

      const center = result.center || DEFAULT_CENTER;
      const searchCenter = result.searchCenter || (this.data.searchMode ? this.data.searchCenter : null);
      const radiusMeters = result.radiusMeters || this.data.radiusMeters;
      const rawMarkers = (result.markers || []).map((marker) => decorateMarker(marker));
      const spreadResult = spreadOverlappingMarkers(rawMarkers, this.data.searchMode
        ? { baseRadiusMeters: 24, ringStepMeters: 18, maxRadiusMeters: 120 }
        : {});
      const markers = spreadResult.markers;
      const searchCenterMarker = buildSearchCenterMarker(searchCenter);
      const nativePromoterMarkers = markers.map(buildNativePromoterMarker).filter(Boolean);
      const mapMarkers = searchCenterMarker
        ? [searchCenterMarker, ...nativePromoterMarkers]
        : nativePromoterMarkers;
      const geocoded = result.geocoded || markers.length;
      const pending = result.pending || 0;
      const failed = result.failed || 0;
      const noAddress = result.noAddress || 0;
      const hasIssues = pending || failed || noAddress;
      const searchMode = !!searchCenter;
      const resultCount = markers.length;
      const overlapDesc = spreadResult.overlapMarkerCount > 0
        ? `，${spreadResult.overlapMarkerCount} 条重叠点位已展开`
        : '';
      const rangeDesc = searchMode
        ? `门店${formatRadius(radiusMeters)}内找到 ${resultCount} 人`
        : `${geocoded} 个点位已展示`;
      const searchSummary = searchMode
        ? `${searchCenter.address || this.data.searchAddress} · ${formatRadius(radiusMeters)} · ${resultCount} 人`
        : '';
      const resultList = markers.slice(0, 30);

      const nextData = {
        markers,
        mapMarkers,
        resultList,
        circles: searchMode ? [{
          latitude: searchCenter.latitude,
          longitude: searchCenter.longitude,
          radius: radiusMeters,
          color: '#0f766e55',
          fillColor: '#0f766e18',
          strokeWidth: 1,
        }] : [],
        total: result.total || 0,
        geocoded,
        pending,
        failed,
        noAddress,
        searchCenter,
        searchMode,
        radiusMeters,
        searchSummary,
        updatedAtText: this.formatTime(result.updatedAt),
        statusDesc: `${rangeDesc}${overlapDesc}${hasIssues ? '，仍有记录需要补全地址或坐标' : ''}`,
        loadError: '',
        showEmptyPanel: markers.length === 0,
        showAuthorizedEmptyPanel: markers.length === 0,
        emptyTitle: searchMode ? '当前范围暂无人员' : '暂无可展示点位',
        emptyDesc: searchMode ? '可以扩大搜索范围，或确认门店地址是否足够精确' : '请先录入促销员地址，并由管理员补全坐标',
        summaryCount: searchMode ? markers.length : geocoded,
        summaryLabel: searchMode ? '范围内' : '已定位',
        searchButtonLoading: false,
        showResultList: searchMode && resultList.length > 0,
        showWarningLine: !!(failed || noAddress),
        warningText: `解析失败 ${failed} 条，缺少地址 ${noAddress} 条`,
        loading: false,
      };

      const shouldFitMarkers = mapMarkers.length > 0 && (!this.data.mapInitialized || searchMode);
      if (searchMode && searchCenter) {
        nextData.latitude = searchCenter.latitude || DEFAULT_CENTER.latitude;
        nextData.longitude = searchCenter.longitude || DEFAULT_CENTER.longitude;
        nextData.scale = getScaleForRadius(radiusMeters);
        nextData.mapInitialized = true;
      } else if (!this.data.mapInitialized) {
        nextData.latitude = center.latitude || DEFAULT_CENTER.latitude;
        nextData.longitude = center.longitude || DEFAULT_CENTER.longitude;
        nextData.scale = markers.length ? 11 : this.data.scale;
        nextData.mapInitialized = true;
      }

      this.setData(nextData);
      if (shouldFitMarkers) {
        setTimeout(() => this.includeAllMarkers(), 250);
      }
    } catch (err) {
      const message = err && (err.errMsg || err.message) ? (err.errMsg || err.message) : '地图加载失败';
      this.setData({
        loading: false,
        markers: [],
        mapMarkers: [],
        resultList: [],
        circles: [],
        loadError: message,
        showEmptyPanel: true,
        showAuthorizedEmptyPanel: true,
        emptyTitle: '地图加载失败',
        emptyDesc: message,
        searchButtonLoading: false,
      });
      wx.showToast({ title: message, icon: 'none' });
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
    const pointsSource = (this.data.searchCenter
      ? [
        {
          latitude: Number(this.data.searchCenter.latitude),
          longitude: Number(this.data.searchCenter.longitude),
        },
        ...this.data.markers,
      ]
      : this.data.markers)
      .map((marker) => ({
        latitude: Number(marker.latitude),
        longitude: Number(marker.longitude),
      }))
      .filter((marker) => Number.isFinite(marker.latitude) && Number.isFinite(marker.longitude));
    if (!pointsSource.length) return;
    if (pointsSource.length === 1) {
      this.setData({
        latitude: pointsSource[0].latitude,
        longitude: pointsSource[0].longitude,
      });
      return;
    }
    const context = wx.createMapContext('promoterMap', this);
    context.includePoints({
      points: pointsSource,
      padding: [80, 60, 360, 60],
    });
    setTimeout(() => this.captureMapViewport(), 350);
  },

  onRegionChange(e) {
    if (!e || e.type !== 'end' || e.causedBy === 'update') return;
    this.captureMapViewport();
  },

  captureMapViewport() {
    const context = wx.createMapContext('promoterMap', this);
    context.getCenterLocation({
      success: (res) => {
        const nextData = {};
        if (typeof res.latitude === 'number') nextData.latitude = res.latitude;
        if (typeof res.longitude === 'number') nextData.longitude = res.longitude;
        if (Object.keys(nextData).length) this.setData(nextData);
      },
    });

    if (typeof context.getScale === 'function') {
      context.getScale({
        success: (res) => {
          if (typeof res.scale === 'number') this.setData({ scale: res.scale });
        },
      });
    }
  },

  onMarkerTap(e) {
    const markerId = Number(e.detail.markerId);
    const marker = this.data.markers.find((item) => item.id === markerId);
    if (!marker) return;
    this.selectMarker(marker);
  },

  selectMarker(marker) {
    if (!marker) return;
    this.setData({
      selectedMarkerId: marker.id,
      selectedRecord: marker,
      selectedRecordAccuracyText: marker.approximate && marker.accuracyText
        ? ` ${marker.accuracyText}`
        : '',
      latitude: marker.latitude,
      longitude: marker.longitude,
      scale: Math.max(this.data.scale || 14, 15),
    });
  },

  clearSelected() {
    this.setData({
      selectedMarkerId: 0,
      selectedRecord: null,
      selectedRecordAccuracyText: '',
    });
  },

  onResultTap(e) {
    const markerId = Number(e.currentTarget.dataset.id);
    const marker = this.data.markers.find((item) => item.id === markerId);
    this.selectMarker(marker);
  },

  copyContact(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const value = String(dataset.value || '').trim();
    const label = dataset.label || '联系方式';
    if (!value) {
      wx.showToast({ title: `暂无${label}`, icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: value,
      success: () => {
        wx.showToast({
          title: label === '微信号' ? '微信号已复制，请到微信添加好友' : `${label}已复制`,
          icon: 'none',
          duration: 2200,
        });
      },
    });
  },

  callPhone(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const phoneNumber = String(dataset.phone || '').trim().replace(/[^\d+]/g, '');
    if (!phoneNumber || phoneNumber.includes('*')) {
      wx.showToast({ title: '暂无可拨打的手机号', icon: 'none' });
      return;
    }
    wx.makePhoneCall({
      phoneNumber,
      fail: (err) => {
        const message = err && err.errMsg && /cancel/i.test(err.errMsg)
          ? ''
          : '无法调起拨号，请复制号码后重试';
        if (message) wx.showToast({ title: message, icon: 'none' });
      },
    });
  },

  onAddressInput(e) {
    this.setData({ searchAddress: (e.detail && e.detail.value) || '' });
  },

  onRadiusTap(e) {
    const value = Number(e.currentTarget.dataset.value);
    if (!Number.isFinite(value) || value <= 0) return;
    this.setData({ radiusMeters: value, customRadiusText: '' });
    this.refreshControlStates({ radiusMeters: value, customRadiusText: '' });
    if (this.data.searchMode && this.data.searchAddress) {
      this.loadMapData();
    }
  },

  onCustomRadiusInput(e) {
    const text = (e.detail && e.detail.value) || '';
    const rawValue = text ? Number(text) : NaN;
    const value = Number.isFinite(rawValue) && rawValue > 0
      ? clamp(rawValue, 50, 50000)
      : this.data.radiusMeters;
    this.setData({
      customRadiusText: text,
      radiusMeters: Math.round(value),
      radiusOptions: decorateRadiusOptions(this.data.radiusOptions, Math.round(value), text),
      customRadiusActive: !!text,
      customRadiusClass: text ? 'custom-radius active' : 'custom-radius',
    });
  },

  async onSearchTap() {
    const address = String(this.data.searchAddress || '').trim();
    if (!address) {
      wx.showToast({ title: '请输入门店地址', icon: 'none' });
      return;
    }

    this.setData({
      searchAddress: address,
      searchMode: true,
      searchCenter: null,
      mapInitialized: true,
    });
    await this.loadMapData();
  },

  async clearSearch() {
    this.setData({
      searchAddress: '',
      searchMode: false,
      searchCenter: null,
      searchSummary: '',
      selectedRecord: null,
      selectedMarkerId: 0,
      circles: [],
      mapInitialized: false,
    });
    await this.loadMapData();
  },

  onStatusFilterTap(e) {
    const key = e.currentTarget.dataset.key || 'all';
    if (key === this.data.statusFilter) return;
    this.setData({ statusFilter: key });
    this.refreshControlStates({ statusFilter: key });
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
      content: '系统会自动识别未解析或解析失败的促销员地址，分批提交给腾讯地图服务补全坐标。',
      confirmText: '开始',
      success: async (res) => {
        if (!res.confirm) return;
        await this.runGeocode();
      },
    });
  },

  async runGeocode() {
    this.setData({ geocoding: true, geocodeProgressText: '准备补全坐标...', showGeocodeProgress: true });
    wx.showLoading({ title: '补全坐标中...' });

    let totalProcessed = 0;
    let totalSucceeded = 0;
    let totalFailed = 0;
    let remaining = 0;
    let lastErrors = [];
    let stoppedByError = '';

    for (let round = 0; round < 20; round++) {
      const result = await geocodePromoters({
        ...this.buildQuery(),
        limit: 3,
        retryFailed: true,
        deadlineMs: 2200,
      });

      if (!result || !result.success) {
        stoppedByError = (result && result.message) || '请稍后重试';
        break;
      }

      totalProcessed += result.processed || 0;
      totalSucceeded += result.succeeded || 0;
      totalFailed += result.failed || 0;
      remaining = result.remaining || 0;
      lastErrors = result.errors || lastErrors;

      this.setData({
        geocodeProgressText: `已处理 ${totalProcessed} 条，成功 ${totalSucceeded} 条，失败 ${totalFailed} 条`,
        showGeocodeProgress: true,
      });

      if ((result.processed || 0) === 0 || remaining <= 0) break;
      if ((result.failed || 0) > 0 && (result.succeeded || 0) === 0) break;
    }

    wx.hideLoading();
    this.setData({ geocoding: false, showGeocodeProgress: false });
    await this.loadMapData();

    if (stoppedByError) {
      wx.showModal({
        title: '补全中断',
        content: stoppedByError,
        showCancel: false,
      });
      return;
    }

    if (totalFailed > 0) {
      const errors = lastErrors
        .map((item) => `${item.name || item.id || '记录'}：${item.message || '解析失败'}`)
        .join('\n');
      wx.showModal({
        title: totalSucceeded > 0 ? '部分补全完成' : '补全失败',
        content: errors || `已处理 ${totalProcessed} 条，成功 ${totalSucceeded} 条，失败 ${totalFailed} 条`,
        showCancel: false,
      });
      return;
    }

    wx.showToast({
      title: totalProcessed ? `已补全 ${totalSucceeded} 条` : '没有待补全地址',
      icon: 'none',
    });
  },

  viewRecord() {
    const record = this.data.selectedRecord;
    if (!record || !record.recordId) return;
    wx.navigateTo({ url: `/pages/promoter-detail/promoter-detail?id=${record.recordId}` });
  },

  editRecord() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '仅管理员可编辑资料', icon: 'none' });
      return;
    }
    const record = this.data.selectedRecord;
    if (!record || !record.recordId) return;
    wx.navigateTo({ url: `/pages/add/add?id=${record.recordId}` });
  },
});
