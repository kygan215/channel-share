const {
  checkAuth,
  getHealthCertFileMeta,
  requireActiveSession,
} = require('../../utils/channel-service');
const { refreshAdminTaskSummary } = require('../../utils/admin-tasks');

const HEALTH_CERT_IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'];
const HEALTH_CERT_OPEN_DOC_EXTS = ['pdf', 'doc', 'docx'];

function normalize(value) {
  return String(value || '').trim();
}

function formatTime(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('zh-CN');
}

function getFileExt(value) {
  const text = String(value || '').split('?')[0].split('#')[0];
  const dotIndex = text.lastIndexOf('.');
  if (dotIndex < 0) return '';
  return text.slice(dotIndex + 1).toLowerCase();
}

function buildRegion(record) {
  return [
    record.province,
    record.city,
    record.district,
    record.town,
    record.community,
  ].filter(Boolean).join(' / ');
}

function decorateRecord(record) {
  const meta = getHealthCertFileMeta(record && record.healthCert);
  const regionText = buildRegion(record);
  const uploadTime = record.healthCert && record.healthCert.uploadTime;
  return {
    ...record,
    _regionText: regionText || '未填写区域',
    _uploadTime: formatTime(uploadTime),
    _updatedAt: formatTime(record.updatedAt),
    _profileLine: [
      regionText || '未填写区域',
      record.phone || '未填写电话',
      record.recorderDepartment || '未填写渠道/部门',
      record.recorderName || record.creatorUserId || '未记录上传人',
    ].filter(Boolean).join(' · '),
    _storesText: record.stores || '未填写卖场经验',
    _healthCertFileName: meta.fileName,
    _healthCertFileExt: meta.fileExt,
    _healthCertFileType: meta.fileType,
    _healthCertFileSizeText: meta.fileSizeText,
    _healthCertIsImage: meta.isImage,
  };
}

Page({
  data: {
    isAdmin: false,
    loading: true,
    refreshing: false,
    records: [],
    visibleRecords: [],
    searchText: '',
    listError: '',
    detail: null,
    showDetail: false,
    rejectReason: '',
  },

  async onLoad() {
    wx.setNavigationBarTitle({ title: '健康证审核' });
  },

  async onShow() {
    await this.loadRecords();
  },

  async onPullDownRefresh() {
    this.setData({ refreshing: true });
    try {
      await this.loadRecords(false);
    } finally {
      this.setData({ refreshing: false });
      wx.stopPullDownRefresh();
    }
  },

  async loadRecords(showLoading = true) {
    if (showLoading) this.setData({ loading: true });

    const auth = await checkAuth();
    if (!auth.isAdmin) {
      this.setData({
        isAdmin: false,
        loading: false,
        records: [],
        visibleRecords: [],
        detail: null,
        showDetail: false,
        rejectReason: '',
        listError: '无权限查看健康证审核',
      });
      return;
    }

    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'healthCertPendingList' },
      });
      const result = res.result || {};
      if (!result.success) {
        this.setData({
          isAdmin: true,
          loading: false,
          listError: result.message || '健康证待审核列表加载失败',
        });
        return;
      }

      const records = (result.data || []).map(decorateRecord);
      this.setData({
        isAdmin: true,
        loading: false,
        records,
        listError: '',
      });
      this.applyFilters();
      await refreshAdminTaskSummary({ confirmedAdmin: true });
    } catch (err) {
      this.setData({
        isAdmin: true,
        loading: false,
        listError: '健康证待审核列表加载失败',
      });
    }
  },

  applyFilters() {
    const keyword = normalize(this.data.searchText).toLowerCase();
    const visibleRecords = this.data.records.filter((item) => {
      if (!keyword) return true;
      const text = [
        item.name,
        item.phone,
        item._regionText,
        item._storesText,
        item.recorderDepartment,
        item.recorderName,
        item.creatorUserId,
        item._healthCertFileName,
      ].join(' ').toLowerCase();
      return text.indexOf(keyword) !== -1;
    });
    this.setData({ visibleRecords });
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
    const id = Number(e.currentTarget.dataset.id);
    const detail = this.data.records.find(item => item.id === id);
    if (!detail) return;
    this.setData({ detail, showDetail: true, rejectReason: '' });
  },

  closeDetail() {
    this.setData({ detail: null, showDetail: false, rejectReason: '' });
  },

  viewHealthCert(e) {
    if (!requireActiveSession('请先登录后再查看')) return;
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限查看健康证审核', icon: 'none' });
      return;
    }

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
      wx.previewImage({
        current: fileId,
        urls: [fileId],
        showmenu: true,
      });
      return;
    }

    wx.showLoading({ title: '打开中...' });
    wx.cloud.downloadFile({
      fileID: fileId,
      success: (res) => {
        wx.hideLoading();
        const options = {
          filePath: res.tempFilePath,
          showMenu: true,
          fail: () => {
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
        wx.openDocument(options);
      },
      fail: () => {
        wx.hideLoading();
        wx.showToast({ title: '文件下载失败', icon: 'none' });
      },
    });
  },

  onRejectReasonInput(e) {
    this.setData({ rejectReason: e.detail.value || '' });
  },

  async reviewHealthCert(status) {
    if (!requireActiveSession('请先登录后再审核')) return;
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无审核权限', icon: 'none' });
      return;
    }
    const detail = this.data.detail;
    if (!detail || !detail.id) {
      wx.showToast({ title: '记录ID无效', icon: 'none' });
      return;
    }

    const isReject = status === 'rejected';
    const rejectReason = normalize(this.data.rejectReason) || '未通过审核';
    wx.showLoading({ title: '审核中...' });
    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: {
          action: 'healthCertReview',
          data: {
            id: detail.id,
            status,
            rejectReason: isReject ? rejectReason : '',
          },
        },
      });
      wx.hideLoading();

      const result = res.result || {};
      if (!result.success) {
        wx.showToast({ title: result.message || '审核失败', icon: 'none' });
        return;
      }

      const records = this.data.records.filter(item => item.id !== detail.id);
      this.setData({ records });
      this.applyFilters();
      this.closeDetail();
      wx.showToast({ title: isReject ? '已驳回' : '已认证', icon: 'success' });
      await refreshAdminTaskSummary({ confirmedAdmin: true });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: '审核失败', icon: 'none' });
    }
  },

  approveHealthCert() {
    wx.showModal({
      title: '认证健康证',
      content: '确认该健康证材料审核通过吗？',
      confirmText: '认证',
      success: (res) => {
        if (res.confirm) this.reviewHealthCert('approved');
      },
    });
  },

  rejectHealthCert() {
    this.reviewHealthCert('rejected');
  },
});
