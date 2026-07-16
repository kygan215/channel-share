const {
  checkAuth,
  applyWhitelist,
  loginByWechat,
  hasTeamDataAccess,
} = require('../../utils/channel-service');
const {
  applyAdminTaskTabBadge,
  formatBadgeText,
  refreshAdminTaskSummary,
} = require('../../utils/admin-tasks');

Page({
  data: {
    permAdd: true,
    permEdit: true,
    permDelete: true,
    permPromoter: true,
    permReview: true,

    phone: '',
    phoneVerified: false,
    loginAgreed: false,
    loginMode: '',
    loginMethod: '',
    loginMethodText: '',
    loginReady: false,
    wechatLoginBusy: false,
    applyReason: '',
    applicationPreview: '',
    profileChecklist: [],
    profileComplete: false,

    isAdmin: false,
    isAuthorized: false,
    isMember: false,
    myOpenid: '',
    users: [],
    showAddAdmin: false,
    addOpenid: '',

    whitelist: [],
    whitelistBatchText: '',
    showAddWhitelist: false,
    pendingHealthCertCount: 0,
    pendingApplicationCount: 0,
    applicationTotal: 0,
    adminTaskTotal: 0,
    adminTaskBadgeText: '',
    applicationListError: '',
  },

  async onShow() {
    this.loadSettings();
    this.loadPhone();
    this.loadLoginState();
    this.loadProfileChecklist();
    await this.loadAdminInfo();
  },

  async loadAdminInfo() {
    const auth = await checkAuth();
    const myOpenid = auth.openid || wx.getStorageSync('_openid') || '';
    if (auth.openid) {
      wx.setStorageSync('_openid', auth.openid);
      const userInfo = wx.getStorageSync('userInfo') || {};
      wx.setStorageSync('userInfo', { ...userInfo, openid: auth.openid });
    }

    this.setData({
      isAdmin: !!auth.isAdmin,
      isAuthorized: hasTeamDataAccess(auth),
      isMember: !!(auth.isMember || auth.canUseOwnData || auth.registered || auth.role === 'member'),
      myOpenid,
    });

    if (!auth.isAdmin) {
      wx.removeStorageSync('admin_task_summary');
      applyAdminTaskTabBadge(0);
      this.setData({
        users: [],
        whitelist: [],
        showAddAdmin: false,
        addOpenid: '',
        showAddWhitelist: false,
        whitelistBatchText: '',
        pendingHealthCertCount: 0,
        pendingApplicationCount: 0,
        applicationTotal: 0,
        adminTaskTotal: 0,
        adminTaskBadgeText: '',
        applicationListError: '',
      });
      return;
    }

    try {
      const [userRes, wlRes, appRes, taskSummary] = await Promise.all([
        wx.cloud.callFunction({ name: 'channel', data: { action: 'authListUsers' } }),
        wx.cloud.callFunction({ name: 'channel', data: { action: 'whitelistList' } }),
        wx.cloud.callFunction({ name: 'channel', data: { action: 'whitelistApplicationList' } }),
        refreshAdminTaskSummary({ confirmedAdmin: true }),
      ]);

      const users = (userRes.result && userRes.result.success) ? userRes.result.data : [];
      const whitelist = (wlRes.result && wlRes.result.success) ? wlRes.result.data : [];
      const applications = (appRes.result && appRes.result.success) ? appRes.result.data : [];
      const applicationListError = (appRes.result && !appRes.result.success) ? appRes.result.message : '';
      const pendingHealthCertCount = Number(taskSummary.pendingHealthCertCount || 0);
      const pendingApplicationCount = Number(taskSummary.pendingWhitelistApplicationCount || 0)
        || applications.filter(a => (a.status || 'pending') === 'pending').length;
      const adminTaskTotal = pendingHealthCertCount + pendingApplicationCount;

      this.setData({
        users: users.map(u => ({
          ...u,
          _roleText: u.role === 'admin' ? '管理员' : (u.role === 'viewer' ? '授权成员' : (u.role || '未知角色')),
          _removeText: u.role === 'viewer' ? '撤销授权' : '移除',
          _createdAt: u.createdAt ? new Date(u.createdAt).toLocaleDateString('zh-CN') : '',
        })),
        whitelist: whitelist.map(w => ({
          ...w,
          _createdAt: w.createdAt ? new Date(w.createdAt).toLocaleDateString('zh-CN') : '',
        })),
        pendingHealthCertCount,
        pendingApplicationCount,
        applicationTotal: applications.length,
        adminTaskTotal,
        adminTaskBadgeText: adminTaskTotal > 0 ? formatBadgeText(adminTaskTotal) : '',
        applicationListError,
      });
    } catch (e) {
      console.error('加载管理员数据失败', e);
    }
  },

  loadSettings() {
    const settings = wx.getStorageSync('appSettings') || {};
    this.setData({
      permAdd: settings.permAdd !== false,
      permEdit: settings.permEdit !== false,
      permDelete: settings.permDelete !== false,
      permPromoter: settings.permPromoter !== false,
      permReview: settings.permReview !== false,
    });
  },

  loadPhone() {
    const userInfo = wx.getStorageSync('userInfo') || {};
    this.setData({
      phone: userInfo.phone || '',
      phoneVerified: !!userInfo.phoneVerified,
    });
    this.updateApplicationPreview();
  },

  loadProfileChecklist() {
    const profile = this.buildApplicantProfile();
    const checklist = [
      { key: 'realName', label: '真实姓名', value: profile.realName || '未填写', done: !!profile.realName },
      { key: 'region', label: '负责区域', value: profile.regionText || '未填写', done: !!profile.region },
      { key: 'department', label: '渠道/部门', value: profile.department || '未填写', done: !!profile.department },
      { key: 'position', label: '职位', value: profile.position || '未填写', done: !!profile.position },
      { key: 'phone', label: '手机号', value: this.data.phoneVerified && this.data.phone ? `${this.data.phone}（已验证）` : (this.data.phone || '可选'), done: true },
    ];
    const profileComplete = checklist
      .filter(item => item.key !== 'phone')
      .every(item => item.done);
    this.setData({ profileChecklist: checklist, profileComplete });
  },

  loadLoginState() {
    const userInfo = wx.getStorageSync('userInfo') || {};
    const loginMethod = userInfo.loginMethod === 'wechat' ? 'wechat' : '';
    const loginMethodText = loginMethod === 'wechat' ? '微信快捷登录' : '';
    this.setData({
      loginAgreed: !!wx.getStorageSync('settings_login_terms_agreed'),
      loginMethod,
      loginMethodText,
      loginReady: loginMethod === 'wechat',
      loginMode: loginMethod ? '' : (wx.getStorageSync('settings_login_terms_agreed') ? 'wechat' : ''),
    });
  },

  saveSettings() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    wx.setStorageSync('appSettings', {
      permAdd: this.data.permAdd,
      permEdit: this.data.permEdit,
      permDelete: this.data.permDelete,
      permPromoter: this.data.permPromoter,
      permReview: this.data.permReview,
    });
    wx.showToast({ title: '设置已保存', icon: 'success' });
  },

  togglePerm(e) {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    const field = e.currentTarget.dataset.field;
    const key = `perm${field.charAt(0).toUpperCase() + field.slice(1)}`;
    this.setData({ [key]: !this.data[key] });
    this.saveSettings();
  },

  onPhoneInput(e) {
    const nextPhone = String(e.detail.value || '').trim();
    this.setData({ phone: nextPhone });
    const userInfo = wx.getStorageSync('userInfo') || {};
    wx.setStorageSync('userInfo', {
      ...userInfo,
      phone: nextPhone,
      phoneVerified: userInfo.phone === nextPhone ? !!userInfo.phoneVerified : false,
    });
    this.setData({ phoneVerified: userInfo.phone === nextPhone ? !!userInfo.phoneVerified : false });
    this.updateApplicationPreview();
    this.loadProfileChecklist();
  },

  async onGetPhoneNumber(e) {
    const detail = e.detail || {};
    if (detail.errMsg && detail.errMsg.indexOf('ok') === -1) {
      wx.showToast({ title: '已取消手机号授权，可手动填写', icon: 'none' });
      return;
    }
    if (!detail.code) {
      wx.showToast({ title: '未获取到手机号授权码，请手动填写', icon: 'none' });
      return;
    }

    wx.showLoading({ title: '验证手机号...' });
    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'bindWechatPhone', data: { code: detail.code } },
      });
      wx.hideLoading();
      const result = res.result || {};
      if (!result.success) {
        wx.showModal({
          title: '手机号授权不可用',
          content: result.message || '请手动填写手机号，管理员仍可按微信账号审批。',
          showCancel: false,
        });
        return;
      }

      const userInfo = wx.getStorageSync('userInfo') || {};
      wx.setStorageSync('userInfo', {
        ...userInfo,
        phone: result.phone || '',
        phoneVerified: true,
      });
      this.setData({
        phone: result.phone || '',
        phoneVerified: true,
      });
      this.updateApplicationPreview();
      this.loadProfileChecklist();
      await this.loadAdminInfo();
      wx.showToast({ title: '手机号已验证', icon: 'success' });
    } catch (err) {
      wx.hideLoading();
      wx.showModal({
        title: '手机号授权失败',
        content: '请手动填写手机号，管理员仍可按微信账号审批。',
        showCancel: false,
      });
    }
  },

  toggleLoginAgree() {
    const loginAgreed = !this.data.loginAgreed;
    wx.setStorageSync('settings_login_terms_agreed', loginAgreed);
    this.setData({
      loginAgreed,
      loginMode: loginAgreed ? (this.data.loginMode || 'wechat') : '',
    });
  },

  selectLoginMode(e) {
    if (!this.data.loginAgreed) {
      wx.showToast({ title: '请先阅读并同意登录条款', icon: 'none' });
      return;
    }
    const mode = e.currentTarget.dataset.mode || '';
    this.setData({ loginMode: this.data.loginMode === mode ? '' : mode });
  },

  goToPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' });
  },

  goToAgreement() {
    wx.navigateTo({ url: '/pages/agreement/agreement' });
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
          let rawProfile = {};
          try {
            rawProfile = res.rawData ? JSON.parse(res.rawData) : {};
          } catch (err) {
            rawProfile = {};
          }
          resolve({ unsupported: false, userInfo: { ...rawProfile, ...(res.userInfo || {}) } });
        },
        fail: reject,
      });
    });
  },

  buildWechatProfilePatch(userInfo = {}, wxProfile = {}) {
    const nickName = String(wxProfile.nickName || wxProfile.nickname || '').trim();
    const avatarUrl = String(wxProfile.avatarUrl || wxProfile.avatar || '').trim();
    const currentNickname = String(userInfo.nickname || '').trim();
    const currentAvatar = String(userInfo.avatarUrl || '').trim();
    const previousWechatNickname = String(userInfo.wechatNickname || '').trim();
    const previousWechatAvatar = String(userInfo.wechatAvatarUrl || '').trim();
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
  },

  confirmOpenidOnlyLogin() {
    return new Promise((resolve) => {
      wx.showModal({
        title: '微信授权提示',
        content: '当前微信版本未提供资料授权弹窗，将仅使用微信 OpenID 作为账号标识登录。是否继续？',
        confirmText: '继续登录',
        cancelText: '取消',
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false),
      });
    });
  },

  async loginWithWechat() {
    if (!this.data.loginAgreed) {
      wx.showToast({ title: '请先阅读并同意登录条款', icon: 'none' });
      return;
    }
    if (this.data.wechatLoginBusy) return;

    this.setData({ wechatLoginBusy: true });

    try {
      const profileAuth = await this.requestWechatProfile();
      if (profileAuth.unsupported) {
        const confirmed = await this.confirmOpenidOnlyLogin();
        if (!confirmed) {
          this.setData({ wechatLoginBusy: false });
          return;
        }
      }

      wx.showLoading({ title: '登录中...' });
      wx.removeStorageSync('account_logged_out');
      const openid = await loginByWechat();
      wx.hideLoading();
      this.setData({ wechatLoginBusy: false });

      if (!openid) {
        wx.showToast({ title: '微信登录失败，请重试', icon: 'none' });
        return;
      }

      const userInfo = wx.getStorageSync('userInfo') || {};
      const wxProfile = profileAuth.userInfo || {};
      wx.setStorageSync('userInfo', {
        ...userInfo,
        openid,
        loginMethod: 'wechat',
        ...this.buildWechatProfilePatch(userInfo, wxProfile),
      });
      wx.removeStorageSync('auth_status');
      this.setData({
        loginMode: '',
        loginMethod: 'wechat',
        loginMethodText: '微信快捷登录',
        loginReady: true,
      });
      await this.loadAdminInfo();
      this.loadProfileChecklist();
      wx.showModal({
        title: '微信登录成功',
        content: this.data.isAuthorized
          ? '你已拥有团队数据权限，可以正常使用。'
          : '已完成微信授权登录。请完善资料后提交团队权限申请，管理员审批通过后即可使用。',
        showCancel: false,
      });
    } catch (err) {
      wx.hideLoading();
      this.setData({ wechatLoginBusy: false });
      const message = String((err && (err.errMsg || err.message)) || '');
      if (message.indexOf('auth deny') !== -1 || message.indexOf('deny') !== -1 || message.indexOf('cancel') !== -1) {
        wx.showModal({
          title: '微信授权未完成',
          content: '需要你同意微信授权后才能登录并提交团队权限申请。',
          showCancel: false,
        });
      } else {
        wx.showModal({
          title: '微信登录失败',
          content: message || '登录请求失败，请稍后重试。',
          showCancel: false,
        });
      }
    }
  },

  buildApplicantProfile() {
    const userInfo = wx.getStorageSync('userInfo') || {};
    const province = userInfo.province || userInfo.region || '';
    const city = userInfo.city || '';
    const district = userInfo.district || '';
    const region = [province, city, district].filter(Boolean).join('');
    const regionText = [province, city, district].filter(Boolean).join(' / ');
    const department = userInfo.department || userInfo.channelDepartment || '';
    const position = userInfo.position || userInfo.jobTitle || userInfo.roleName || '';
    const realName = userInfo.realName || userInfo.trueName || '';
    const personalTag = [region, department, position, realName].filter(Boolean).join('');
    return {
      userInfo,
      nickname: userInfo.nickname || userInfo.wechatNickname || '',
      realName,
      department,
      channelDepartment: userInfo.channelDepartment || userInfo.department || '',
      position,
      province,
      city,
      district,
      region,
      regionText,
      personalTag,
    };
  },

  buildApplicationReason(reason) {
    const profile = this.buildApplicantProfile();
    const tagText = profile.personalTag || '未填写个人标签';
    const reasonText = reason || '业务需要';
    return `${tagText}因为${reasonText}申请开通授权`;
  },

  updateApplicationPreview() {
    const reason = (this.data.applyReason || '').trim();
    this.setData({ applicationPreview: this.buildApplicationReason(reason) });
  },

  onApplyReasonInput(e) {
    const applyReason = e.detail.value;
    this.setData({
      applyReason,
      applicationPreview: this.buildApplicationReason(String(applyReason || '').trim()),
    });
  },

  goToMyProfile() {
    wx.switchTab({ url: '/pages/my/my' });
  },

  goToWhitelistApplications() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限查看授权申请', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/whitelist-applications/whitelist-applications' });
  },

  goToHealthCertReviews() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限查看健康证审核', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/health-cert-reviews/health-cert-reviews' });
  },

  async submitWhitelistApplication() {
    if (!this.data.loginReady) {
      wx.showToast({ title: '请先登录后再申请', icon: 'none' });
      return;
    }

    const phone = this.data.phone.trim();
    const reason = this.data.applyReason.trim();
    const profile = this.buildApplicantProfile();

    if (phone && !/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '手机号格式不正确', icon: 'none' });
      return;
    }
    if (!profile.position || !profile.region || !profile.department || !profile.realName) {
      wx.showModal({
        title: '请先完善资料',
        content: '申请授权需要先在“我的”页面填写区域、渠道/部门、职位和真实姓名。',
        confirmText: '去完善',
        success: (res) => {
          if (res.confirm) this.goToMyProfile();
        },
      });
      return;
    }
    if (!reason) {
      wx.showToast({ title: '请填写申请原因', icon: 'none' });
      return;
    }

    const applicationReason = this.buildApplicationReason(reason);
    wx.showLoading({ title: '提交中...' });
    try {
      const result = await applyWhitelist({
        phone,
        reason,
        applicationReason,
        loginMethod: 'wechat',
        nickname: profile.nickname,
        realName: profile.realName,
        department: profile.department,
        channelDepartment: profile.channelDepartment || profile.department,
        position: profile.position,
        region: profile.region,
        province: profile.province,
        city: profile.city,
        district: profile.district,
      });
      wx.hideLoading();
      if (result.success) {
        const userInfo = wx.getStorageSync('userInfo') || {};
        const applicationMap = wx.getStorageSync('whitelist_application_submitted') || {};
        if (userInfo.openid) {
          applicationMap[userInfo.openid] = true;
          wx.setStorageSync('whitelist_application_submitted', applicationMap);
        }
        wx.showModal({
          title: result.authorized ? '已开通权限' : '申请已提交',
          content: result.authorized ? result.message : applicationReason,
          showCancel: false,
        });
        this.setData({ applyReason: '' });
        this.updateApplicationPreview();
        await this.loadAdminInfo();
        this.loadProfileChecklist();
      } else {
        wx.showToast({ title: result.message || '提交失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: '提交失败', icon: 'none' });
    }
  },

  copyOpenid() {
    wx.setClipboardData({
      data: this.data.myOpenid,
      success: () => wx.showToast({ title: '已复制', icon: 'success' }),
    });
  },

  toggleAddAdmin() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    this.setData({ showAddAdmin: !this.data.showAddAdmin, addOpenid: '' });
  },

  onAddOpenidInput(e) {
    this.setData({ addOpenid: e.detail.value });
  },

  async confirmAddAdmin() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    const openid = this.data.addOpenid.trim();
    if (!openid) {
      wx.showToast({ title: '请输入 OPENID', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '添加中...' });
    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'authAddUser', data: { openid } },
      });
      wx.hideLoading();
      if (res.result && res.result.success) {
        wx.showToast({ title: '添加成功', icon: 'success' });
        this.setData({ showAddAdmin: false, addOpenid: '' });
        this.loadAdminInfo();
      } else {
        wx.showToast({ title: res.result.message || '添加失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: '添加失败', icon: 'none' });
    }
  },

  async removeAdmin(e) {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    const openid = e.currentTarget.dataset.openid;
    const role = e.currentTarget.dataset.role || '';
    const isViewer = role === 'viewer';
    if (openid === this.data.myOpenid) {
      wx.showModal({ title: '提示', content: '不能移除自己', showCancel: false });
      return;
    }
    wx.showModal({
      title: isViewer ? '确认撤销授权' : '确认移除',
      content: isViewer ? '确定要撤销该微信账号的数据访问权限吗？' : '确定要移除该管理员吗？',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: isViewer ? '撤销中...' : '移除中...' });
        try {
          const result = await wx.cloud.callFunction({
            name: 'channel',
            data: { action: 'authRemoveUser', data: { openid } },
          });
          wx.hideLoading();
          if (result.result && result.result.success) {
            wx.showToast({ title: isViewer ? '已撤销' : '已移除', icon: 'success' });
            this.loadAdminInfo();
          } else {
            wx.showToast({ title: result.result.message || (isViewer ? '撤销失败' : '移除失败'), icon: 'none' });
          }
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: isViewer ? '撤销失败' : '移除失败', icon: 'none' });
        }
      },
    });
  },

  toggleAddWhitelist() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    this.setData({ showAddWhitelist: !this.data.showAddWhitelist, whitelistBatchText: '' });
  },

  onWhitelistBatchInput(e) {
    this.setData({ whitelistBatchText: e.detail.value });
  },

  async confirmAddWhitelist() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    const text = this.data.whitelistBatchText.trim();
    if (!text) {
      wx.showToast({ title: '请输入手机号', icon: 'none' });
      return;
    }

    const phones = text.split(/[\n,，、\s]+/).map(s => s.trim()).filter(Boolean);
    if (phones.length === 0) {
      wx.showToast({ title: '未识别到有效手机号', icon: 'none' });
      return;
    }

    wx.showLoading({ title: `添加 ${phones.length} 个...` });
    try {
      const res = await wx.cloud.callFunction({
        name: 'channel',
        data: { action: 'whitelistAdd', data: { phones } },
      });
      wx.hideLoading();
      if (res.result && res.result.success) {
        const errors = res.result.errors;
        if (errors && errors.length > 0) {
          wx.showModal({
            title: `成功添加 ${res.result.added} 个`,
            content: `以下手机号添加失败：\n${errors.join('\n')}`,
            showCancel: false,
          });
        } else {
          wx.showToast({ title: `成功添加 ${res.result.added} 个`, icon: 'success' });
        }
        this.setData({ showAddWhitelist: false, whitelistBatchText: '' });
        this.loadAdminInfo();
      } else {
        wx.showToast({ title: res.result.message || '添加失败', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: '添加失败', icon: 'none' });
    }
  },

  async removeWhitelist(e) {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' });
      return;
    }
    const phone = e.currentTarget.dataset.phone;
    wx.showModal({
      title: '确认移除',
      content: `确定要将 ${phone} 移出授权名单吗？`,
      success: async (r) => {
        if (!r.confirm) return;
        wx.showLoading({ title: '移除中...' });
        try {
          const res = await wx.cloud.callFunction({
            name: 'channel',
            data: { action: 'whitelistRemove', data: { phone } },
          });
          wx.hideLoading();
          if (res.result && res.result.success) {
            wx.showToast({ title: '已移除', icon: 'success' });
            this.loadAdminInfo();
          } else {
            wx.showToast({ title: res.result.message || '移除失败', icon: 'none' });
          }
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: '移除失败', icon: 'none' });
        }
      },
    });
  },
});
