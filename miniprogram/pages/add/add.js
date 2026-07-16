// ============================================================
// 新增 / 编辑促销员页面
// ============================================================
// 这个页面既可以"新增"也可以"编辑"。
// 如果从首页点"添加"进来 → 新增模式
// 如果从管理页面点"编辑"进来 → 编辑模式（自动填好已有数据）
// ============================================================

// 导入省市区数据（全国省市区列表）
const { getProvinces, getCities, getDistricts } = require('../../utils/regions');
// 导入公共函数
const {
  getUserId,
  getSettings,
  checkAuth,
  hasAppDataAccess,
  requireActiveSession,
} = require('../../utils/channel-service');

Page({
  // ============================================================
  // data：页面的所有数据
  // ============================================================
  data: {
    editMode: false,   // true=编辑模式，false=新增模式
    editId: null,       // 编辑模式下，要修改的记录的ID
    readOnlyMode: false, // true=只读查看模式

    // 表单字段
    name: '',
    remark: '',
    cityList: [],
    districtList: [],
    provinceIndex: -1,
    cityIndex: -1,
    districtIndex: -1,
    province: '',
    city: '',
    district: '',
    street: '',
    phone: '',
    wechat: '',
    age: '',
    submitting: false,          // true=正在提交中（防止重复提交）
    showFormatGuide: false,     // true=显示导入格式说明

    // KA 系统经验标签（卖场经验）
    kaTagOptions: [
      '沃尔玛', '家乐福', '大润发', '永辉超市', '华润万家',
      '物美', '联华', '华联', '苏果', '欧尚',
      '麦德龙', '人人乐', '步步高', '盒马鲜生', '京东7鲜',
      '苏宁', '国美', '中百仓储', '红旗连锁', '家家悦',
      '利群', '永旺', '伊藤洋华堂', '山姆会员店', 'Costco',
      '便利店系统', '母婴系统', '其他',
    ],
    kaTags: [],              // 已选的卖场经验
    kaCustomInput: '',        // 自定义卖场输入框的值
    baseSalary: '',           // 底薪
    blacklisted: false,       // 是否黑名单
    quality: false,           // 是否优质

    // 搜索过滤（省市区搜索框）
    provinceSearchText: '',
    citySearchText: '',
    districtSearchText: '',
    filteredProvinceList: [],
    filteredCityList: [],
    filteredDistrictList: [],
    isAdmin: false,
  },

  // ============================================================
  // onLoad：页面加载时执行（只执行一次）
  // options：从上一个页面传过来的参数
  // ============================================================
  async onLoad(options) {
    if (!requireActiveSession('请先登录后再添加信息')) {
      setTimeout(() => wx.navigateBack(), 800);
      return;
    }

    const auth = await checkAuth();
    const authorized = auth && hasAppDataAccess(auth);
    if (!authorized) {
      wx.showToast({ title: '请先登录并申请授权', icon: 'none' });
      setTimeout(() => wx.navigateTo({ url: '/pages/settings/settings' }), 800);
      return;
    }
    this.setData({ isAdmin: !!auth.isAdmin });

    // 获取全国省份列表
    const provinceList = getProvinces();
    this.setData({
      provinceList,
      filteredProvinceList: provinceList,
      filteredCityList: [],
      filteredDistrictList: [],
    });

    const readOnlyMode = options.readonly === '1' || options.readOnly === '1' || options.mode === 'view';
    if (readOnlyMode) {
      this.setData({ readOnlyMode: true });
    }

    // 如果传了 id 参数 → 编辑/查看已有记录
    if (options.id) {
      // 检查有没有编辑权限
      const settings = getSettings();
      if (!readOnlyMode && !settings.canEdit) {
        wx.showToast({ title: '无编辑权限', icon: 'none' });
        setTimeout(() => wx.navigateBack(), 1500);
        return;
      }
      // 加载要编辑的记录数据
      const editId = Number(options.id);
      this.loadEditRecord(editId);
    }
  },

  // ============================================================
  // loadEditRecord：编辑模式下加载已有数据
  // editId：要编辑的记录的ID
  // ============================================================
  async loadEditRecord(editId) {
    if (!requireActiveSession(this.data.readOnlyMode ? '请先登录后再查看信息' : '请先登录后再编辑信息')) return;

    // 调用云函数获取这条记录的完整数据
    const { result } = await wx.cloud.callFunction({
      name: 'channel',
      data: { action: 'getRecord', data: { id: editId } },
    });

    const record = result && result.data;
    if (!record) {
      wx.showToast({ title: '记录不存在', icon: 'none' });
      return;
    }

    // 根据已有数据生成城市和区镇列表
    const cityList = getCities(record.province);
    const districtList = getDistricts(record.city);

    // 把记录数据填入表单
    this.setData({
      editMode: true,
      editId,
      name: record.name || '',
      remark: record.remark || '',
      kaTags: record.kaTags || [],
      baseSalary: record.baseSalary || '',
      blacklisted: record.blacklisted || false,
      quality: record.quality || false,
      province: record.province,
      city: record.city,
      district: record.district || '',
      street: record.street || '',
      phone: record.phone || '',
      wechat: record.wechat || '',
      age: record.age || '',
      provinceSearchText: record.province,
      citySearchText: record.city,
      districtSearchText: record.district || '',
      cityList,
      filteredCityList: cityList,
      districtList,
      filteredDistrictList: districtList,
    });
    // 修改页面标题
    wx.setNavigationBarTitle({ title: this.data.readOnlyMode ? '促销员资料' : '编辑促销员' });
  },

  // ============================================================
  // 位置填写提示
  // ============================================================

  autoLocate() {
    if (this.data.readOnlyMode) return;
    wx.showModal({
      title: '手动填写位置',
      content: '正式版暂未启用地图选点。请在下方依次选择省份、城市和区/镇，并填写详细街道或门店地址。',
      showCancel: false,
    });
  },

  // _parseAndFillAddress：从地址字符串中解析省市区
  // 比如 "广东省深圳市南山区粤海街道科技园" → 省=广东省、市=深圳市、区=南山区
  _parseAndFillAddress(address) {
    if (this.data.readOnlyMode) return;
    const provinceList = this.data.provinceList;

    // 匹配省份：用最长的优先匹配（因为"湖南"可能包含在"湖北"中）
    let matchedProvince = '';
    const sortedProvinces = [...provinceList].sort((a, b) => b.length - a.length);
    for (const p of sortedProvinces) {
      if (address.indexOf(p) !== -1) {
        matchedProvince = p;
        break;
      }
    }
    if (!matchedProvince) {
      wx.showToast({ title: '未能识别省份，请手动选择', icon: 'none' });
      return;
    }

    // 匹配城市
    const cityList = getCities(matchedProvince);
    let matchedCity = '';
    const sortedCities = [...cityList].sort((a, b) => b.length - a.length);
    for (const c of sortedCities) {
      const cityName = c.replace('市', '');
      if (address.indexOf(cityName) !== -1 || address.indexOf(c) !== -1) {
        matchedCity = c;
        break;
      }
    }
    if (!matchedCity) {
      // 直辖市特殊处理（北京、天津、上海、重庆的城市名和省名一样）
      if (['北京市', '天津市', '上海市', '重庆市'].indexOf(matchedProvince) !== -1) {
        matchedCity = matchedProvince;
      } else {
        wx.showToast({ title: '未能识别城市，请手动选择', icon: 'none' });
        return;
      }
    }

    // 匹配区/镇
    const districtList = getDistricts(matchedCity);
    let matchedDistrict = '';
    const sortedDistricts = [...districtList].sort((a, b) => b.length - a.length);
    for (const d of sortedDistricts) {
      if (address.indexOf(d) !== -1) {
        matchedDistrict = d;
        break;
      }
    }

    // 剩下的地址作为街道
    let street = address;
    if (matchedProvince) street = street.replace(matchedProvince, '');
    if (matchedCity) street = street.replace(matchedCity, '').replace('市', '');
    if (matchedDistrict) street = street.replace(matchedDistrict, '');
    street = street.trim();

    // 更新页面数据
    const newCityList = getCities(matchedProvince);
    const newDistrictList = getDistricts(matchedCity);

    this.setData({
      province: matchedProvince,
      provinceSearchText: matchedProvince,
      parsedProvince: true,
      city: matchedCity,
      citySearchText: matchedCity,
      cityList: newCityList,
      filteredCityList: newCityList,
      district: matchedDistrict,
      districtSearchText: matchedDistrict,
      districtList: newDistrictList,
      filteredDistrictList: newDistrictList,
      street: street || this.data.street,
    });

    wx.showToast({ title: '已自动填写位置', icon: 'success' });
  },

  // ============================================================
  // 微信号智能检测（聚焦输入框时检测剪贴板）
  // ============================================================
  onWechatFocus() {
    if (this.data.readOnlyMode) return;
    // 如果已经填了微信号，就不检测了
    if (this.data.wechat) return;

    // 读取剪贴板内容
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim();
        // 微信号的正则：字母开头，5-19位字母数字下划线
        const wechatRegex = /^[a-zA-Z][a-zA-Z0-9_-]{5,19}$/;

        // 如果剪贴板内容看起来像微信号 → 询问用户是否使用
        if (text && wechatRegex.test(text)) {
          wx.showModal({
            title: '检测到微信号',
            content: `剪贴板中内容「${text}」看起来像微信号，是否使用？`,
            confirmText: '使用',
            cancelText: '取消',
            success: (r) => {
              if (r.confirm) {
                this.setData({ wechat: text });
              }
            },
          });
        }
      },
      fail: () => {},
    });
  },

  // ============================================================
  // KA 系统经验标签（卖场经验选择器）
  // ============================================================

  // toggleKaTag：点击预设标签，切换选中/取消
  toggleKaTag(e) {
    if (this.data.readOnlyMode) return;
    const tag = e.currentTarget.dataset.tag;
    const kaTags = [...this.data.kaTags];
    const idx = kaTags.indexOf(tag);
    if (idx !== -1) {
      kaTags.splice(idx, 1);  // 已有 → 移除
    } else {
      kaTags.push(tag);       // 没有 → 添加
    }
    this.setData({ kaTags });
  },

  // 自定义卖场输入框内容变化时
  onKaCustomInput(e) {
    if (this.data.readOnlyMode) return;
    this.setData({ kaCustomInput: e.detail.value });
  },

  // 添加自定义卖场标签
  addKaCustomTag() {
    if (this.data.readOnlyMode) return;
    const tag = this.data.kaCustomInput.trim();
    if (!tag) return;
    const kaTags = [...this.data.kaTags];
    if (!kaTags.includes(tag)) {
      kaTags.push(tag);
    }
    this.setData({ kaTags, kaCustomInput: '' });
  },

  // 删除一个已选的卖场标签
  removeKaTag(e) {
    if (this.data.readOnlyMode) return;
    const tag = e.currentTarget.dataset.tag;
    const kaTags = this.data.kaTags.filter(t => t !== tag);
    this.setData({ kaTags });
  },

  // ============================================================
  // 省份/城市/区镇 搜索和选择
  // ============================================================

  // 省份搜索框输入
  onProvinceSearch(e) {
    if (this.data.readOnlyMode) return;
    const text = e.detail.value;
    const filtered = this.data.provinceList.filter(p => p.indexOf(text) !== -1);
    this.setData({
      provinceSearchText: text,
      filteredProvinceList: filtered,
      province: '', provinceIndex: -1,
      city: '', cityIndex: -1, cityList: [], filteredCityList: [], citySearchText: '',
      district: '', districtIndex: -1, districtList: [], filteredDistrictList: [], districtSearchText: '',
    });
  },

  // 城市搜索框输入
  onCitySearch(e) {
    if (this.data.readOnlyMode) return;
    const text = e.detail.value;
    const filtered = this.data.cityList.filter(c => c.indexOf(text) !== -1);
    this.setData({
      citySearchText: text,
      filteredCityList: filtered,
      city: '', cityIndex: -1,
      district: '', districtIndex: -1, districtList: [], filteredDistrictList: [], districtSearchText: '',
    });
  },

  // 区镇搜索框输入
  onDistrictSearch(e) {
    if (this.data.readOnlyMode) return;
    const text = e.detail.value;
    const filtered = this.data.districtList.filter(d => d.indexOf(text) !== -1);
    this.setData({
      districtSearchText: text,
      filteredDistrictList: filtered,
      district: '', districtIndex: -1,
    });
  },

  // 点击省份标签
  onProvinceTabTap(e) {
    if (this.data.readOnlyMode) return;
    const value = e.currentTarget.dataset.value;
    const idx = this.data.provinceList.indexOf(value);
    if (idx >= 0) this.onProvinceChange({ detail: { value: idx } });
  },

  // 点击城市标签
  onCityTabTap(e) {
    if (this.data.readOnlyMode) return;
    const value = e.currentTarget.dataset.value;
    const idx = this.data.cityList.indexOf(value);
    if (idx >= 0) this.onCityChange({ detail: { value: idx } });
  },

  // 点击区镇标签
  onDistrictTabTap(e) {
    if (this.data.readOnlyMode) return;
    const value = e.currentTarget.dataset.value;
    const idx = this.data.districtList.indexOf(value);
    if (idx >= 0) this.onDistrictChange({ detail: { value: idx } });
  },

  // picker 选择省份
  onProvinceChange(e) {
    if (this.data.readOnlyMode) return;
    const index = parseInt(e.detail.value, 10);
    const province = this.data.provinceList[index];
    const cityList = getCities(province);
    this.setData({
      provinceIndex: index, province,
      provinceSearchText: province, filteredProvinceList: this.data.provinceList,
      city: '', cityIndex: -1, cityList, filteredCityList: cityList, citySearchText: '',
      district: '', districtIndex: -1, districtList: [], filteredDistrictList: [], districtSearchText: '',
    });
  },

  // picker 选择城市
  onCityChange(e) {
    if (this.data.readOnlyMode) return;
    const index = parseInt(e.detail.value, 10);
    const city = this.data.cityList[index];
    const districtList = getDistricts(city);
    this.setData({
      cityIndex: index, city,
      citySearchText: city, filteredCityList: this.data.cityList,
      district: '', districtIndex: -1, districtList, filteredDistrictList: districtList, districtSearchText: '',
    });
  },

  // picker 选择区镇
  onDistrictChange(e) {
    if (this.data.readOnlyMode) return;
    const index = parseInt(e.detail.value, 10);
    this.setData({
      districtIndex: index,
      district: this.data.districtList[index],
      districtSearchText: this.data.districtList[index],
      filteredDistrictList: this.data.districtList,
    });
  },

  // ============================================================
  // 工具：跳转到批量导入页 / 显示格式说明
  // ============================================================
  goToImport() {
    if (!requireActiveSession('请先登录后再导入')) return;
    wx.navigateTo({ url: '/pages/import/import' });
  },
  toggleFormatGuide() {
    this.setData({ showFormatGuide: !this.data.showFormatGuide });
  },

  // ============================================================
  // 内部标记：黑名单 / 优质
  // ============================================================
  toggleBlacklist() {
    if (this.data.readOnlyMode) return;
    this.setData({ blacklisted: !this.data.blacklisted });
  },
  toggleQuality() {
    if (this.data.readOnlyMode) return;
    this.setData({ quality: !this.data.quality });
  },

  // ============================================================
  // 通用输入事件：所有的输入框都通过这个函数更新数据
  // ============================================================
  onInput(e) {
    if (this.data.readOnlyMode) return;
    const { field } = e.currentTarget.dataset;
    this.setData({ [field]: e.detail.value });
  },

  // ============================================================
  // submit：提交表单（新增或保存修改）
  // ============================================================
  async submit() {
    if (!requireActiveSession('请先登录后再提交')) return;
    if (this.data.readOnlyMode) {
      wx.showToast({ title: '当前为查看模式', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;

    const { name, province, city, phone } = this.data;

    // 第一步：校验必填字段
    if (!name.trim()) {
      wx.showToast({ title: '请输入姓名', icon: 'none' });
      return;
    }
    if (!province) {
      wx.showToast({ title: '请选择省份', icon: 'none' });
      return;
    }
    if (!city) {
      wx.showToast({ title: '请选择城市', icon: 'none' });
      return;
    }
    if (!this.data.district) {
      wx.showToast({ title: '请选择区/镇', icon: 'none' });
      return;
    }

    // 第二步：手机号格式验证（非空时才校验）
    if (phone && phone.trim() !== '') {
      if (!/^1[3-9]\d{9}$/.test(phone.trim())) {
        wx.showToast({ title: '请输入正确的11位手机号', icon: 'none' });
        return;
      }
    }

    // 第三步：微信号长度验证（非空时才校验）
    const wechat = this.data.wechat;
    if (wechat && wechat.trim() !== '') {
      if (wechat.trim().length < 6) {
        wx.showToast({ title: '微信号长度至少6位', icon: 'none' });
        return;
      }
    }

    // 第四步：设置为提交中（禁用按钮，防止重复提交）
    this.setData({ submitting: true });

    try {
      if (this.data.editMode) {
        // 编辑模式 → 调用 update 操作
        const { result } = await wx.cloud.callFunction({
          name: 'channel',
          data: {
            action: 'update',
            data: {
              id: this.data.editId,
              name: name.trim(), province, city,
              district: this.data.district, street: this.data.street.trim(),
              phone: phone.trim(), wechat: wechat.trim(), age: this.data.age.trim(),
              remark: this.data.remark.trim(), kaTags: this.data.kaTags,
              baseSalary: this.data.baseSalary,
              blacklisted: this.data.blacklisted, quality: this.data.quality,
            },
          },
        });
        if (!result || !result.success) {
          throw new Error((result && result.message) || '保存失败');
        }
        wx.removeStorageSync('channels_cache');
        wx.showToast({ title: '保存成功', icon: 'success' });
      } else {
        // 新增模式 → 先计算序号，再调用 add 操作
        const currentUserId = await getUserId();
        const userInfo = wx.getStorageSync('userInfo') || {};

        const snRes = await wx.cloud.callFunction({
          name: 'channel',
          data: { action: 'nextSn', data: { province } },
        });
        const nextSn = (snRes.result && snRes.result.success) ? Number(snRes.result.sn || 1) : 1;

        const { result } = await wx.cloud.callFunction({
          name: 'channel',
          data: {
            action: 'add',
            data: {
              sn: nextSn,
              name: name.trim(), province, city,
              district: this.data.district, street: this.data.street.trim(),
              phone: phone.trim(), wechat: wechat.trim(), age: this.data.age.trim(),
              remark: this.data.remark.trim(), kaTags: this.data.kaTags,
              baseSalary: this.data.baseSalary,
              recorderUserId: currentUserId,
              recorderRealName: userInfo.realName || userInfo.name || '',
              recorderNickname: userInfo.nickname || userInfo.wechatNickname || '',
              recorderDepartment: userInfo.department || userInfo.channelDepartment || '',
              recorderChannelDepartment: userInfo.channelDepartment || userInfo.department || '',
              recorderPosition: userInfo.position || '',
              recorderProvince: userInfo.province || userInfo.region || '',
              recorderCity: userInfo.city || '',
              recorderDistrict: userInfo.district || '',
              creatorUserId: currentUserId,
            },
          },
        });
        if (!result || !result.success) {
          throw new Error((result && result.message) || '添加失败');
        }
        wx.removeStorageSync('channels_cache');

        wx.showToast({ title: '添加成功', icon: 'success' });
      }

      // 提交成功后返回上一页
      setTimeout(() => {
        wx.navigateBack();
      }, 1500);
    } catch (err) {
      console.error('提交失败', err);
      wx.showToast({ title: err.message || '提交失败，请重试', icon: 'none' });
    } finally {
      // 不管成功还是失败，都解除提交状态
      this.setData({ submitting: false });
    }
  },
});
