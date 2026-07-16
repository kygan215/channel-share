const { getProvinces, getCities, getDistricts } = require('../../utils/regions');
const { getUserId } = require('../../utils/user');
const { checkAuth } = require('../../utils/channel-service');
const {
  applyAdminTaskTabBadge,
  formatBadgeText,
  refreshAdminTaskSummary,
} = require('../../utils/admin-tasks');

function clean(value) {
  return String(value || '').trim();
}

function buildRegionLabel(province, city, district) {
  return [province, city, district].filter(Boolean).join(' / ');
}

function buildRegionText(province, city, district) {
  return [province, city, district].filter(Boolean).join('');
}

function buildPersonalTag(province, city, district, department, position, realName) {
  const regionText = buildRegionText(province, city, district);
  return [regionText, department, position, realName].filter(Boolean).join('');
}

async function uploadAvatarIfNeeded(filePath) {
  const avatar = clean(filePath);
  if (!avatar || avatar.indexOf('cloud://') === 0 || avatar.indexOf('http://') === 0 || avatar.indexOf('https://') === 0) {
    return avatar;
  }

  try {
    const cloudPath = `avatars/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
    const uploadRes = await wx.cloud.uploadFile({ cloudPath, filePath: avatar });
    return uploadRes.fileID || avatar;
  } catch (err) {
    console.error('upload avatar failed:', err);
    return avatar;
  }
}

function parseWechatProfile(res = {}) {
  let rawProfile = {};
  try {
    rawProfile = res.rawData ? JSON.parse(res.rawData) : {};
  } catch (err) {
    rawProfile = {};
  }
  return {
    ...rawProfile,
    ...(res.userInfo || {}),
  };
}

function buildWechatProfilePatch(userInfo = {}, wxProfile = {}) {
  const nickName = clean(wxProfile.nickName || wxProfile.nickname);
  const avatarUrl = clean(wxProfile.avatarUrl || wxProfile.avatar);
  const currentNickname = clean(userInfo.nickname);
  const currentAvatar = clean(userInfo.avatarUrl);
  const previousWechatNickname = clean(userInfo.wechatNickname);
  const previousWechatAvatar = clean(userInfo.wechatAvatarUrl);
  const patch = {};

  if (nickName) {
    patch.wechatNickname = nickName;
    if (!currentNickname || currentNickname === previousWechatNickname || currentNickname === '微信用户' || currentNickname === '匿名用户') {
      patch.nickname = nickName;
    }
  }

  if (avatarUrl) {
    patch.wechatAvatarUrl = avatarUrl;
    if (!currentAvatar || currentAvatar === previousWechatAvatar) {
      patch.avatarUrl = avatarUrl;
    }
  }

  return patch;
}

Page({
  data: {
    isLoggedIn: false,
    profileComplete: false,
    openid: '',
    nickname: '',
    realName: '',
    avatarInitial: '?',
    avatarUrl: '',
    department: '',
    position: '',
    region: '',
    province: '',
    city: '',
    district: '',
    regionLabel: '',
    personalTag: '',

    showSetup: false,
    setupNickname: '',
    setupRealName: '',
    setupAvatarUrl: '',
    setupDepartment: '',
    setupPosition: '',
    setupRegion: '',
    setupProvinceList: [],
    setupProvinceIndex: 0,
    setupCity: '',
    setupDistrict: '',
    setupCityList: [],
    setupDistrictList: [],
    setupCityIndex: 0,
    setupDistrictIndex: 0,

    showEditRegion: false,
    editRegionList: [],
    editRegionIndex: 0,
    editRegionValue: '',
    editCityValue: '',
    editDistrictValue: '',
    editCityList: [],
    editDistrictList: [],
    editCityIndex: 0,
    editDistrictIndex: 0,

    showDeleteAccount: false,
    adminTaskTotal: 0,
    adminTaskBadgeText: '',
  },

  onLoad() {
    const provinceList = getProvinces();
    this.setData({
      setupProvinceList: provinceList,
      editRegionList: provinceList,
    });
  },

  async onShow() {
    this.loadUserInfo();
    await this.refreshAdminTasks();
  },

  loadUserInfo() {
    const userInfo = wx.getStorageSync('userInfo') || {};
    const nickname = userInfo.nickname || userInfo.wechatNickname || '';
    const realName = userInfo.realName || '';
    const province = userInfo.province || userInfo.region || '';
    const city = userInfo.city || '';
    const district = userInfo.district || '';
    const department = userInfo.department || userInfo.channelDepartment || '';
    const position = userInfo.position || '';
    const regionLabel = buildRegionLabel(province, city, district);
    const personalTag = buildPersonalTag(province, city, district, department, position, realName);
    const initialSource = nickname || realName || '?';
    const profileComplete = !!(nickname && realName && department && position && province);

    this.setData({
      isLoggedIn: !!userInfo.openid,
      profileComplete,
      openid: userInfo.openid || '',
      nickname,
      realName,
      avatarInitial: initialSource.slice(0, 1),
      avatarUrl: userInfo.avatarUrl || userInfo.wechatAvatarUrl || '',
      department,
      position,
      region: province,
      province,
      city,
      district,
      regionLabel,
      personalTag,
    });
  },

  clearAdminTasks() {
    wx.removeStorageSync('admin_task_summary');
    applyAdminTaskTabBadge(0);
    this.setData({ adminTaskTotal: 0, adminTaskBadgeText: '' });
  },

  async refreshAdminTasks() {
    if (!this.data.isLoggedIn) {
      this.clearAdminTasks();
      return;
    }

    const auth = await checkAuth();
    if (!auth.isAdmin) {
      this.clearAdminTasks();
      return;
    }

    const summary = await refreshAdminTaskSummary({ confirmedAdmin: true });
    const total = Number(summary.total || 0);
    this.setData({
      adminTaskTotal: total,
      adminTaskBadgeText: total > 0 ? formatBadgeText(total) : '',
    });
  },

  saveUserInfo(userInfo) {
    wx.setStorageSync('userInfo', userInfo);
    this.loadUserInfo();
  },

  updateUserInfo(patch) {
    const currentInfo = wx.getStorageSync('userInfo') || {};
    this.saveUserInfo({ ...currentInfo, ...patch });
  },

  startCreateAccount() {
    const userInfo = wx.getStorageSync('userInfo') || {};
    const provinceList = this.data.setupProvinceList.length ? this.data.setupProvinceList : getProvinces();
    const province = userInfo.province || userInfo.region || '';
    const city = userInfo.city || '';
    const district = userInfo.district || '';
    const cityList = province ? getCities(province) : [];
    const districtList = city ? getDistricts(city) : [];

    this.setData({
      showSetup: true,
      setupNickname: userInfo.nickname || userInfo.wechatNickname || '',
      setupRealName: userInfo.realName || '',
      setupAvatarUrl: userInfo.avatarUrl || userInfo.wechatAvatarUrl || '',
      setupDepartment: userInfo.department || userInfo.channelDepartment || '',
      setupPosition: userInfo.position || '',
      setupRegion: province,
      setupProvinceList: provinceList,
      setupProvinceIndex: Math.max(provinceList.indexOf(province), 0),
      setupCity: city,
      setupDistrict: district,
      setupCityList: cityList,
      setupDistrictList: districtList,
      setupCityIndex: Math.max(cityList.indexOf(city), 0),
      setupDistrictIndex: Math.max(districtList.indexOf(district), 0),
    });
  },

  cancelCreateAccount() {
    this.setData({ showSetup: false });
  },

  noop() {},

  onAvatarTap() {
    if (!this.data.isLoggedIn) {
      this.startWechatLogin();
      return;
    }
    if (this.data.isLoggedIn) this.changeAvatar();
  },

  onNameTap() {
    if (!this.data.isLoggedIn) {
      this.startWechatLogin();
      return;
    }
    if (this.data.isLoggedIn) this.editNickname();
  },

  confirmLoginTerms() {
    return new Promise((resolve) => {
      if (wx.getStorageSync('settings_login_terms_agreed')) {
        resolve(true);
        return;
      }
      wx.showModal({
        title: '登录前请确认',
        content: '登录表示你已阅读并同意《用户协议》和《隐私政策》。我们会处理你的微信 OpenID、头像、昵称和手机号绑定状态，用于账号识别、个人数据管理和权限申请。',
        confirmText: '同意并登录',
        cancelText: '取消',
        success: (res) => {
          if (res.confirm) {
            wx.setStorageSync('settings_login_terms_agreed', true);
            wx.setStorageSync('privacy_agreed', true);
          }
          resolve(!!res.confirm);
        },
        fail: () => resolve(false),
      });
    });
  },

  requestWechatProfile() {
    return new Promise((resolve, reject) => {
      if (!wx.getUserProfile) {
        resolve({ unsupported: true, userInfo: {} });
        return;
      }

      wx.getUserProfile({
        desc: '用于账号登录',
        lang: 'zh_CN',
        success: (res) => {
          resolve({ unsupported: false, userInfo: parseWechatProfile(res) });
        },
        fail: reject,
      });
    });
  },

  async startWechatLogin() {
    const agreed = await this.confirmLoginTerms();
    if (!agreed) return;

    wx.showLoading({ title: '登录中...' });
    try {
      let profileAuth = { unsupported: true, userInfo: {} };
      try {
        profileAuth = await this.requestWechatProfile();
      } catch (profileErr) {
        const msg = String((profileErr && (profileErr.errMsg || profileErr.message)) || '');
        if (msg.indexOf('auth deny') !== -1 || msg.indexOf('deny') !== -1 || msg.indexOf('cancel') !== -1) {
          wx.hideLoading();
          wx.showModal({
            title: '微信授权未完成',
            content: '需要你同意微信授权后才能自动同步头像和昵称。',
            showCancel: false,
          });
          return;
        }
        throw profileErr;
      }

      wx.removeStorageSync('account_logged_out');
      const openid = await getUserId();
      if (!openid) {
        wx.hideLoading();
        wx.showToast({ title: '微信登录失败，请重试', icon: 'none' });
        return;
      }

      const existingInfo = wx.getStorageSync('userInfo') || {};
      const patch = buildWechatProfilePatch(existingInfo, profileAuth.userInfo || {});
      wx.setStorageSync('userInfo', {
        ...existingInfo,
        ...patch,
        openid,
        loginMethod: existingInfo.loginMethod || 'wechat',
      });
      wx.removeStorageSync('auth_status');
      this.loadUserInfo();
      await this.refreshAdminTasks();
      wx.hideLoading();

      const latestInfo = wx.getStorageSync('userInfo') || {};
      const syncedProfile = !!(latestInfo.nickname || latestInfo.wechatNickname || latestInfo.avatarUrl || latestInfo.wechatAvatarUrl);
      wx.showModal({
        title: '微信登录成功',
        content: syncedProfile
          ? '已同步微信头像和昵称。请完善资料后提交团队权限申请。'
          : '已完成微信登录。当前微信未返回头像昵称，请在本页完善资料后继续使用。',
        showCancel: false,
      });
    } catch (err) {
      wx.hideLoading();
      console.error('wechat login failed:', err);
      wx.showToast({ title: '微信登录失败', icon: 'none' });
    }
  },

  onChooseAvatar(e) {
    this.setData({ setupAvatarUrl: e.detail.avatarUrl });
  },

  onSetupNicknameInput(e) {
    this.setData({ setupNickname: e.detail.value });
  },

  onSetupNicknameBlur(e) {
    if (e.detail.value) this.setData({ setupNickname: e.detail.value });
  },

  onSetupRealNameInput(e) {
    this.setData({ setupRealName: e.detail.value });
  },

  onSetupDepartmentInput(e) {
    this.setData({ setupDepartment: e.detail.value });
  },

  onSetupPositionInput(e) {
    this.setData({ setupPosition: e.detail.value });
  },

  onSetupRegionChange(e) {
    const index = Number(e.detail.value);
    const province = this.data.setupProvinceList[index] || '';
    const cityList = province ? getCities(province) : [];
    this.setData({
      setupProvinceIndex: index,
      setupRegion: province,
      setupCityList: cityList,
      setupCityIndex: 0,
      setupCity: '',
      setupDistrictList: [],
      setupDistrictIndex: 0,
      setupDistrict: '',
    });
  },

  onSetupRegionTap() {
    if (this.data.setupRegion || this.data.setupProvinceList.length === 0) return;
    const index = Math.max(this.data.setupProvinceIndex, 0);
    const province = this.data.setupProvinceList[index] || '';
    const cityList = province ? getCities(province) : [];
    this.setData({
      setupProvinceIndex: index,
      setupRegion: province,
      setupCityList: cityList,
      setupCityIndex: 0,
      setupCity: '',
      setupDistrictList: [],
      setupDistrictIndex: 0,
      setupDistrict: '',
    });
  },

  onSetupCityChange(e) {
    const index = Number(e.detail.value);
    const city = this.data.setupCityList[index] || '';
    const districtList = city ? getDistricts(city) : [];
    this.setData({
      setupCityIndex: index,
      setupCity: city,
      setupDistrictList: districtList,
      setupDistrictIndex: 0,
      setupDistrict: '',
    });
  },

  onSetupCityTap() {
    if (this.data.setupCity || this.data.setupCityList.length === 0) return;
    const index = Math.max(this.data.setupCityIndex, 0);
    const city = this.data.setupCityList[index] || '';
    const districtList = city ? getDistricts(city) : [];
    this.setData({
      setupCityIndex: index,
      setupCity: city,
      setupDistrictList: districtList,
      setupDistrictIndex: 0,
      setupDistrict: '',
    });
  },

  onSetupDistrictChange(e) {
    const index = Number(e.detail.value);
    this.setData({
      setupDistrictIndex: index,
      setupDistrict: this.data.setupDistrictList[index] || '',
    });
  },

  onSetupDistrictTap() {
    if (this.data.setupDistrict || this.data.setupDistrictList.length === 0) return;
    const index = Math.max(this.data.setupDistrictIndex, 0);
    this.setData({
      setupDistrictIndex: index,
      setupDistrict: this.data.setupDistrictList[index] || '',
    });
  },

  async confirmCreateAccount() {
    const nickname = clean(this.data.setupNickname);
    const realName = clean(this.data.setupRealName);
    const department = clean(this.data.setupDepartment);
    const position = clean(this.data.setupPosition);
    const province = clean(this.data.setupRegion);
    const city = clean(this.data.setupCity);
    const district = clean(this.data.setupDistrict);

    if (!nickname) {
      wx.showToast({ title: '请输入昵称', icon: 'none' });
      return;
    }
    if (!realName) {
      wx.showToast({ title: '请输入真实姓名', icon: 'none' });
      return;
    }
    if (!department) {
      wx.showToast({ title: '请输入渠道/部门', icon: 'none' });
      return;
    }
    if (!position) {
      wx.showToast({ title: '请输入职位', icon: 'none' });
      return;
    }
    if (!province) {
      wx.showToast({ title: '请选择省份', icon: 'none' });
      return;
    }

    wx.showLoading({ title: '保存中...' });
    try {
      const existingInfo = wx.getStorageSync('userInfo') || {};
      wx.removeStorageSync('account_logged_out');
      const openid = await getUserId();
      const avatarUrl = await uploadAvatarIfNeeded(this.data.setupAvatarUrl || existingInfo.avatarUrl || '');
      this.saveUserInfo({
        ...existingInfo,
        openid,
        nickname,
        realName,
        avatarUrl,
        department,
        channelDepartment: department,
        position,
        region: province,
        province,
        city,
        district,
      });
      this.setData({ showSetup: false });
      wx.hideLoading();
      wx.showToast({ title: '账号创建成功', icon: 'success' });
    } catch (err) {
      wx.hideLoading();
      console.error('create account failed:', err);
      wx.showToast({ title: '创建失败，请重试', icon: 'none' });
    }
  },

  changeAvatar() {
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: async (res) => {
        const tempPath = res.tempFilePaths[0];
        wx.showLoading({ title: '上传中...' });
        try {
          const avatarUrl = await uploadAvatarIfNeeded(tempPath);
          this.updateUserInfo({ avatarUrl });
          wx.hideLoading();
          wx.showToast({ title: '头像已更新', icon: 'success' });
        } catch (err) {
          wx.hideLoading();
          console.error('change avatar failed:', err);
          wx.showToast({ title: '上传失败，请重试', icon: 'none' });
        }
      },
    });
  },

  editNickname() {
    wx.showModal({
      title: '修改昵称',
      content: ' ',
      editable: true,
      placeholderText: this.data.nickname || '输入新的昵称',
      confirmText: '确定',
      success: (res) => {
        const value = clean(res.content);
        if (!res.confirm) return;
        if (!value) {
          wx.showToast({ title: '昵称不能为空', icon: 'none' });
          return;
        }
        this.updateUserInfo({ nickname: value });
        wx.showToast({ title: '昵称已更新', icon: 'success' });
      },
    });
  },

  editRealName() {
    wx.showModal({
      title: '修改真实姓名',
      content: ' ',
      editable: true,
      placeholderText: this.data.realName || '输入真实姓名',
      confirmText: '确定',
      success: (res) => {
        const value = clean(res.content);
        if (!res.confirm) return;
        if (!value) {
          wx.showToast({ title: '真实姓名不能为空', icon: 'none' });
          return;
        }
        this.updateUserInfo({ realName: value });
        wx.showToast({ title: '真实姓名已更新', icon: 'success' });
      },
    });
  },

  editDepartment() {
    wx.showModal({
      title: '修改渠道/部门',
      content: ' ',
      editable: true,
      placeholderText: this.data.department || '输入渠道或部门',
      confirmText: '确定',
      success: (res) => {
        const value = clean(res.content);
        if (!res.confirm) return;
        if (!value) {
          wx.showToast({ title: '渠道/部门不能为空', icon: 'none' });
          return;
        }
        this.updateUserInfo({ department: value, channelDepartment: value });
        wx.showToast({ title: '渠道/部门已更新', icon: 'success' });
      },
    });
  },

  editPosition() {
    wx.showModal({
      title: '修改职位',
      content: ' ',
      editable: true,
      placeholderText: this.data.position || '输入你的职位',
      confirmText: '确定',
      success: (res) => {
        const value = clean(res.content);
        if (!res.confirm) return;
        if (!value) {
          wx.showToast({ title: '职位不能为空', icon: 'none' });
          return;
        }
        this.updateUserInfo({ position: value });
        wx.showToast({ title: '职位已更新', icon: 'success' });
      },
    });
  },

  showEditRegion() {
    const userInfo = wx.getStorageSync('userInfo') || {};
    const provinceList = this.data.editRegionList.length ? this.data.editRegionList : getProvinces();
    const province = userInfo.province || userInfo.region || '';
    const city = userInfo.city || '';
    const district = userInfo.district || '';
    const cityList = province ? getCities(province) : [];
    const districtList = city ? getDistricts(city) : [];

    this.setData({
      showEditRegion: true,
      editRegionList: provinceList,
      editRegionIndex: Math.max(provinceList.indexOf(province), 0),
      editRegionValue: province,
      editCityList: cityList,
      editCityIndex: Math.max(cityList.indexOf(city), 0),
      editCityValue: city,
      editDistrictList: districtList,
      editDistrictIndex: Math.max(districtList.indexOf(district), 0),
      editDistrictValue: district,
    });
  },

  onEditRegionChange(e) {
    const index = Number(e.detail.value);
    const province = this.data.editRegionList[index] || '';
    const cityList = province ? getCities(province) : [];
    this.setData({
      editRegionIndex: index,
      editRegionValue: province,
      editCityList: cityList,
      editCityIndex: 0,
      editCityValue: '',
      editDistrictList: [],
      editDistrictIndex: 0,
      editDistrictValue: '',
    });
  },

  onEditRegionTap() {
    if (this.data.editRegionValue || this.data.editRegionList.length === 0) return;
    const index = Math.max(this.data.editRegionIndex, 0);
    const province = this.data.editRegionList[index] || '';
    const cityList = province ? getCities(province) : [];
    this.setData({
      editRegionIndex: index,
      editRegionValue: province,
      editCityList: cityList,
      editCityIndex: 0,
      editCityValue: '',
      editDistrictList: [],
      editDistrictIndex: 0,
      editDistrictValue: '',
    });
  },

  onEditCityChange(e) {
    const index = Number(e.detail.value);
    const city = this.data.editCityList[index] || '';
    const districtList = city ? getDistricts(city) : [];
    this.setData({
      editCityIndex: index,
      editCityValue: city,
      editDistrictList: districtList,
      editDistrictIndex: 0,
      editDistrictValue: '',
    });
  },

  onEditCityTap() {
    if (this.data.editCityValue || this.data.editCityList.length === 0) return;
    const index = Math.max(this.data.editCityIndex, 0);
    const city = this.data.editCityList[index] || '';
    const districtList = city ? getDistricts(city) : [];
    this.setData({
      editCityIndex: index,
      editCityValue: city,
      editDistrictList: districtList,
      editDistrictIndex: 0,
      editDistrictValue: '',
    });
  },

  onEditDistrictChange(e) {
    const index = Number(e.detail.value);
    this.setData({
      editDistrictIndex: index,
      editDistrictValue: this.data.editDistrictList[index] || '',
    });
  },

  onEditDistrictTap() {
    if (this.data.editDistrictValue || this.data.editDistrictList.length === 0) return;
    const index = Math.max(this.data.editDistrictIndex, 0);
    this.setData({
      editDistrictIndex: index,
      editDistrictValue: this.data.editDistrictList[index] || '',
    });
  },

  confirmEditRegion() {
    const province = clean(this.data.editRegionValue);
    const city = clean(this.data.editCityValue);
    const district = clean(this.data.editDistrictValue);
    this.updateUserInfo({
      region: province,
      province,
      city,
      district,
    });
    this.setData({ showEditRegion: false });
    wx.showToast({ title: province ? '区域已更新' : '区域已清除', icon: 'success' });
  },

  cancelEditRegion() {
    this.setData({ showEditRegion: false });
  },

  logout() {
    wx.showModal({
      title: '退出登录',
      content: '确定要退出当前账号吗？',
      confirmText: '退出',
      confirmColor: '#e64340',
      success: (res) => {
        if (!res.confirm) return;
        wx.removeStorageSync('userInfo');
        wx.removeStorageSync('_openid');
        wx.setStorageSync('account_logged_out', true);
        wx.removeStorageSync('auth_status');
        wx.removeStorageSync('channels_cache');
        wx.removeStorageSync('channels');
        wx.removeStorageSync('whitelist_application_submitted');
        this.clearAdminTasks();
        this.loadUserInfo();
        wx.showToast({ title: '已退出', icon: 'success' });
        setTimeout(() => {
          wx.switchTab({ url: '/pages/index/index' });
        }, 500);
      },
    });
  },

  showDeleteAccount() {
    this.setData({ showDeleteAccount: true });
  },

  cancelDeleteAccount() {
    this.setData({ showDeleteAccount: false });
  },

  async confirmDeleteAccount() {
    wx.showModal({
      title: '注销账号',
      content: '此操作不可恢复，确定注销账号吗？',
      confirmText: '确认注销',
      confirmColor: '#e64340',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          wx.showLoading({ title: '处理中...' });
          await wx.cloud.callFunction({
            name: 'channel',
            data: { action: 'deleteAccount' },
          });
          wx.hideLoading();
          wx.removeStorageSync('userInfo');
          wx.removeStorageSync('_openid');
          wx.setStorageSync('account_logged_out', true);
          wx.removeStorageSync('auth_status');
          wx.removeStorageSync('channels_cache');
          wx.removeStorageSync('channels');
          wx.removeStorageSync('whitelist_application_submitted');
          wx.removeStorageSync('privacy_agreed');
          this.clearAdminTasks();
          this.setData({ showDeleteAccount: false });
          wx.showToast({ title: '账号已注销', icon: 'success' });
          setTimeout(() => this.loadUserInfo(), 1500);
        } catch (err) {
          wx.hideLoading();
          console.error('delete account failed:', err);
          wx.showToast({ title: '注销失败，请重试', icon: 'none' });
        }
      },
    });
  },

  goToSettings() {
    wx.navigateTo({ url: '/pages/settings/settings' });
  },

  goToAbout() {
    wx.navigateTo({ url: '/pages/about/about' });
  },
});
