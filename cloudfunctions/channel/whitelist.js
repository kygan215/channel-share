const crypto = require('crypto');
const { cloud, db, _ } = require('./constants');
const { isAdmin } = require('./auth');

const PHONE_CODE_TTL = 10 * 60 * 1000;
const PHONE_CODE_RESEND_INTERVAL = 60 * 1000;
const PHONE_CODE_MAX_ATTEMPTS = 5;
const PHONE_CODE_DAILY_LIMIT = 10;
// 临时体验版测试开关：true 时验证码不会发短信，也不会返回给前端。
// 正式上线前必须改回 false，并改用 SMS_PROVIDER=cloudbase 等真实短信配置。
const TEMP_ENABLE_SMS_DEBUG_CODE = false;

function normalizePhone(phone) {
  let value = String(phone || '').trim().replace(/[\s-]/g, '');
  if (value.indexOf('+86') === 0) value = value.slice(3);
  if (value.indexOf('86') === 0 && value.length === 13) value = value.slice(2);
  return value;
}

function isValidPhone(phone) {
  return /^1\d{10}$/.test(phone);
}

function normalizeCode(code) {
  return String(code || '').trim();
}

function generateSmsCode() {
  if (crypto.randomInt) return String(crypto.randomInt(100000, 1000000));
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getCodeSecret() {
  return process.env.PHONE_CODE_SECRET || process.env.SMS_CODE_SECRET || '';
}

function ensureCodeSecret() {
  const secret = getCodeSecret();
  if (!secret) {
    throw new Error('验证码服务未配置，请联系管理员');
  }
  return secret;
}

function hashSmsCode(phone, code) {
  return crypto
    .createHash('sha256')
    .update(`${phone}:${code}:${ensureCodeSecret()}`)
    .digest('hex');
}

async function ensureCollection(name) {
  if (!db.createCollection) return;
  try {
    await db.createCollection(name);
  } catch (e) {
    const message = String((e && (e.errMsg || e.message)) || '');
    if (
      message.indexOf('exist') !== -1
      || message.indexOf('already') !== -1
      || message.indexOf('-501001') !== -1
    ) {
      return;
    }
    console.warn(`ensureCollection ${name} failed:`, e);
  }
}

async function fetchAll(collectionName, buildQuery) {
  const pageSize = 100;
  let offset = 0;
  let rows = [];

  while (true) {
    let query = db.collection(collectionName);
    if (buildQuery) query = buildQuery(query);
    const res = await query.skip(offset).limit(pageSize).get();
    const data = res.data || [];
    rows = rows.concat(data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }

  return rows;
}

function buildApplicationReason(data) {
  const region = String((data && data.region) || '').trim();
  const department = String((data && (data.department || data.channelDepartment)) || '').trim();
  const position = String((data && data.position) || '').trim();
  const realName = String((data && data.realName) || '').trim();
  const reason = String((data && data.reason) || '').trim();
  const fallback = String((data && data.applicationReason) || '').trim();
  if (fallback) return fallback;

  const personalTag = [region, department, position, realName].filter(Boolean).join('');
  return `${personalTag || '未填写个人标签'}因为${reason || '业务需要'}申请开通授权`;
}

async function getWhitelistDoc(phone) {
  try {
    const res = await db.collection('whitelist').where({ phone }).get();
    return res.data[0] || null;
  } catch (e) {
    return null;
  }
}

async function getWhitelistPhoneSet() {
  try {
    const rows = await fetchAll('whitelist');
    return new Set(rows.map(item => normalizePhone(item.phone)).filter(Boolean));
  } catch (e) {
    return new Set();
  }
}

async function addPhoneToWhitelist(adminOpenid, phone, source) {
  await ensureCollection('whitelist');
  const existing = await getWhitelistDoc(phone);
  if (existing) return { added: false, doc: existing };

  const now = Date.now();
  const res = await db.collection('whitelist').add({
    data: {
      phone,
      addedBy: adminOpenid,
      source: source || 'manual',
      createdAt: now,
      updatedAt: now,
    },
  });
  return { added: true, _id: res._id };
}

async function bindWhitelistUser(openid, phone, verifiedBy) {
  if (!openid) return;
  await ensureCollection('whitelist_users');

  const now = Date.now();
  const existing = await db.collection('whitelist_users').where({ openid }).get();
  const data = {
    phone,
    role: 'viewer',
    verifiedAt: now,
    updatedAt: now,
    verifiedBy: verifiedBy || 'sms',
  };

  if (existing.data.length === 0) {
    await db.collection('whitelist_users').add({
      data: { openid, ...data, createdAt: now },
    });
    return;
  }

  await db.collection('whitelist_users').doc(existing.data[0]._id).update({ data });
}

async function bindPhoneUser(openid, phone) {
  if (!openid) return;
  await ensureCollection('phone_users');

  const now = Date.now();
  const existing = await db.collection('phone_users').where({ openid }).get();
  const data = {
    phone,
    verifiedAt: now,
    updatedAt: now,
    verifiedBy: 'sms',
  };

  if (existing.data.length === 0) {
    await db.collection('phone_users').add({
      data: { openid, ...data, createdAt: now },
    });
    return;
  }

  await db.collection('phone_users').doc(existing.data[0]._id).update({ data });
}

async function grantOpenidViewer(openid, adminOpenid, source) {
  if (!openid) return;
  await ensureCollection('users');

  const now = Date.now();
  const data = {
    role: 'viewer',
    updatedAt: now,
    source: source || 'application',
  };
  if (adminOpenid) data.addedBy = adminOpenid;

  const existing = await db.collection('users').where({ openid }).limit(1).get();

  if (existing.data.length === 0) {
    await db.collection('users').add({
      data: { openid, ...data, createdAt: now },
    });
    return;
  }

  if (existing.data[0].role === 'admin') return;
  await db.collection('users').doc(existing.data[0]._id).update({ data });
}

async function isPhoneVerified(openid, phone) {
  if (!openid || !phone) return false;

  try {
    const phoneRes = await db.collection('phone_users').where({ openid, phone }).get();
    if (phoneRes.data.length > 0) return true;
  } catch (e) {}

  try {
    const wlRes = await db.collection('whitelist_users').where({ openid, phone }).get();
    if (wlRes.data.length > 0) return true;
  } catch (e) {}

  return false;
}

async function sendSmsCode(phone, code) {
  if (process.env.SMS_DEBUG_CODE === 'true' || TEMP_ENABLE_SMS_DEBUG_CODE) {
    return {
      success: true,
      provider: 'debug',
      message: '调试模式已启用，但验证码不会返回给前端',
    };
  }

  if (process.env.SMS_PROVIDER === 'cloudbase') {
    if (!cloud.openapi || !cloud.openapi.cloudbase || !cloud.openapi.cloudbase.sendSms) {
      return { success: false, message: '当前 wx-server-sdk 不支持 cloudbase.sendSms' };
    }

    const envId = process.env.SMS_ENV || 'cloud1-d5gfb7v1q8f907e71';
    const payload = {
      env: envId,
      phoneNumberList: [`+86${phone}`],
      useShortName: process.env.SMS_USE_SHORT_NAME !== 'false',
    };
    if (process.env.SMS_TEMPLATE_ID) {
      payload.smsType = process.env.SMS_TYPE || 'Notification';
      payload.templateId = process.env.SMS_TEMPLATE_ID;
      payload.templateParamList = (process.env.SMS_TEMPLATE_PARAMS || '{code}')
        .split(',')
        .map(item => item.trim().replace(/\{code\}/g, code))
        .filter(Boolean);
    } else {
      payload.smsType = process.env.SMS_TYPE || 'Marketing';
      payload.content = (process.env.SMS_CONTENT || '您的验证码是 {code}，10分钟内有效。')
        .replace(/\{code\}/g, code);
      if (process.env.SMS_PATH) payload.path = process.env.SMS_PATH;
    }

    const result = await cloud.openapi.cloudbase.sendSms(payload);
    const errcode = result.errcode !== undefined ? result.errcode : result.errCode;
    if (errcode && errcode !== 0) {
      return { success: false, message: result.errmsg || result.errMsg || '短信发送失败', raw: result };
    }
    return { success: true, provider: 'cloudbase', raw: result };
  }

  return {
    success: false,
    message: '短信服务未配置。体验版完整测试请临时给 channel 云函数配置 SMS_DEBUG_CODE=true；正式上线前再改为真实短信服务。',
  };
}

async function sendPhoneCode(openid, data) {
  const phone = normalizePhone(data && data.phone);
  if (!phone) return { success: false, message: '请输入手机号' };
  if (!isValidPhone(phone)) return { success: false, message: '手机号格式不正确' };

  try {
    await ensureCollection('phone_verification_codes');

    const now = Date.now();
    ensureCodeSecret();
    const recentRes = await db.collection('phone_verification_codes').where({ phone }).get();
    const recent = (recentRes.data || [])
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
    if (recent && recent.createdAt && now - recent.createdAt < PHONE_CODE_RESEND_INTERVAL) {
      const waitSeconds = Math.ceil((PHONE_CODE_RESEND_INTERVAL - (now - recent.createdAt)) / 1000);
      return { success: false, message: `验证码发送太频繁，请 ${waitSeconds} 秒后再试` };
    }

    const dayCount = await db.collection('phone_verification_codes')
      .where({ phone, createdAt: _.gte(now - 24 * 60 * 60 * 1000) })
      .count();
    if (dayCount.total >= PHONE_CODE_DAILY_LIMIT) {
      return { success: false, message: '今天验证码发送次数已达上限，请明天再试' };
    }

    const code = generateSmsCode();
    const sendResult = await sendSmsCode(phone, code);
    if (!sendResult.success) return sendResult;

    await db.collection('phone_verification_codes').add({
      data: {
        openid,
        phone,
        purpose: 'login',
        codeHash: hashSmsCode(phone, code),
        attempts: 0,
        used: false,
        provider: sendResult.provider || '',
        createdAt: now,
        expiresAt: now + PHONE_CODE_TTL,
      },
    });

    return {
      success: true,
      message: '验证码已发送',
      expiresIn: Math.floor(PHONE_CODE_TTL / 1000),
    };
  } catch (e) {
    console.error('sendPhoneCode error:', e);
    return { success: false, message: (e && e.message) || '验证码发送失败，请稍后重试' };
  }
}

async function verifyPhoneCode(openid, data) {
  const phone = normalizePhone(data && data.phone);
  const code = normalizeCode(data && (data.code || data.smsCode || data.verificationCode || data.verifyCode));
  if (!phone) return { success: false, message: '请输入手机号' };
  if (!isValidPhone(phone)) return { success: false, message: '手机号格式不正确' };
  if (!/^\d{6}$/.test(code)) return { success: false, message: '请输入6位短信验证码' };

  try {
    const codeRes = await db.collection('phone_verification_codes')
      .where({ openid, phone, used: false })
      .get();
    const record = (codeRes.data || [])
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
    if (!record) return { success: false, message: '请先发送短信验证码' };
    if (record.expiresAt && Date.now() > record.expiresAt) {
      return { success: false, message: '验证码已过期，请重新发送' };
    }
    if ((record.attempts || 0) >= PHONE_CODE_MAX_ATTEMPTS) {
      return { success: false, message: '验证码尝试次数过多，请重新发送' };
    }

    if (record.codeHash !== hashSmsCode(phone, code)) {
      await db.collection('phone_verification_codes').doc(record._id).update({
        data: { attempts: (record.attempts || 0) + 1, lastAttemptAt: Date.now() },
      });
      return { success: false, message: '验证码不正确' };
    }

    await db.collection('phone_verification_codes').doc(record._id).update({
      data: { used: true, usedAt: Date.now() },
    });
    await bindPhoneUser(openid, phone);

    const whitelistDoc = await getWhitelistDoc(phone);
    const authorized = !!whitelistDoc;
    if (authorized) {
      await bindWhitelistUser(openid, phone, 'sms');
    }

    return {
      success: true,
      phone,
      phoneVerified: true,
      authorized,
      role: authorized ? 'viewer' : null,
      message: authorized ? '手机号验证成功，已开通团队数据权限' : '手机号验证成功，可提交授权申请',
    };
  } catch (e) {
    console.error('verifyPhoneCode error:', e);
    return { success: false, message: (e && e.message) || '验证码校验失败，请稍后重试' };
  }
}

async function getWechatPhoneNumber(code) {
  if (!code) return { success: false, message: '未获取到微信手机号授权码' };

  try {
    if (
      cloud.openapi
      && cloud.openapi.phonenumber
      && cloud.openapi.phonenumber.getPhoneNumber
    ) {
      const result = await cloud.openapi.phonenumber.getPhoneNumber({ code });
      const errcode = result.errcode !== undefined ? result.errcode : result.errCode;
      if (errcode && errcode !== 0) {
        return { success: false, message: result.errmsg || result.errMsg || '微信手机号获取失败' };
      }
      const phoneInfo = result.phone_info || result.phoneInfo || {};
      return {
        success: true,
        phone: normalizePhone(phoneInfo.phoneNumber || phoneInfo.purePhoneNumber || ''),
        raw: result,
      };
    }
  } catch (e) {
    return { success: false, message: (e && (e.errMsg || e.message)) || '微信手机号获取失败' };
  }

  return { success: false, message: '当前云函数 SDK 暂不支持微信手机号授权，请手动填写手机号' };
}

async function bindWechatPhone(openid, data) {
  const code = String((data && data.code) || '').trim();
  const result = await getWechatPhoneNumber(code);
  if (!result.success) return result;
  const phone = normalizePhone(result.phone);
  if (!isValidPhone(phone)) {
    return { success: false, message: '未识别到有效手机号，请手动填写' };
  }

  try {
    await bindPhoneUser(openid, phone);
    const whitelistDoc = await getWhitelistDoc(phone);
    const authorized = !!whitelistDoc;
    if (authorized) {
      await bindWhitelistUser(openid, phone, 'wechat_phone');
    }
    return {
      success: true,
      phone,
      phoneVerified: true,
      authorized,
      role: authorized ? 'viewer' : null,
      message: authorized ? '手机号已验证，已开通团队数据权限' : '手机号已验证，可作为申请辅助信息',
    };
  } catch (e) {
    console.error('bindWechatPhone error:', e);
    return { success: false, message: (e && e.message) || '手机号绑定失败，请稍后重试' };
  }
}

async function whitelistCheck(openid, data) {
  const result = await verifyPhoneCode(openid, data);
  if (!result.success) return result;
  if (!result.authorized) {
    return {
      ...result,
      success: false,
      message: '手机号已验证，但不在授权名单中。请先提交授权申请。',
    };
  }
  return result;
}

async function whitelistApply(openid, data) {
  const phone = normalizePhone(data && data.phone);
  const requestedLoginMethod = String((data && data.loginMethod) || '').trim();
  const loginMethod = requestedLoginMethod === 'wechat' || requestedLoginMethod === 'phone'
    ? requestedLoginMethod
    : (phone ? 'phone' : 'wechat');
  if (phone && !isValidPhone(phone)) return { success: false, message: '手机号格式不正确' };
  if (!phone && !openid) return { success: false, message: '请先登录后再提交授权申请' };

  const phoneVerified = phone ? await isPhoneVerified(openid, phone) : false;
  if (loginMethod === 'phone' && !phoneVerified) {
    return { success: false, message: '请先用短信验证码验证手机号，再提交授权申请' };
  }

  const reason = String((data && data.reason) || '').trim();
  const applicationReason = buildApplicationReason(data);
  const now = Date.now();

  try {
    const inWhitelist = phone && phoneVerified ? await getWhitelistDoc(phone) : null;
    if (inWhitelist) {
      await bindWhitelistUser(openid, phone, 'sms_verified_whitelist');
      return { success: true, authorized: true, message: '该手机号已在授权名单中，已为你开通权限' };
    }

    await ensureCollection('whitelist_applications');

    const payload = {
      openid,
      phone,
      nickname: String((data && data.nickname) || '').trim(),
      realName: String((data && data.realName) || '').trim(),
      department: String((data && (data.department || data.channelDepartment)) || '').trim(),
      channelDepartment: String((data && (data.channelDepartment || data.department)) || '').trim(),
      position: String((data && data.position) || '').trim(),
      region: String((data && data.region) || '').trim(),
      province: String((data && data.province) || '').trim(),
      city: String((data && data.city) || '').trim(),
      district: String((data && data.district) || '').trim(),
      loginMethod,
      reason,
      applicationReason,
      status: 'pending',
      phoneVerified,
      updatedAt: now,
    };

    const byOpenid = await db.collection('whitelist_applications').where({ openid }).get();
    const byPhone = phone && phoneVerified
      ? await db.collection('whitelist_applications').where({ phone }).get()
      : { data: [] };
    const existing = byOpenid.data[0] || byPhone.data[0];

    if (existing && existing.status === 'approved') {
      const existingGrantMode = existing.grantMode || (existing.phoneVerified ? 'phone' : 'openid');
      if (existingGrantMode === 'openid' && existing.openid === openid) {
        await grantOpenidViewer(openid, '', 'approved_application_sync');
        return { success: true, authorized: true, message: '申请已通过，已为你开通权限' };
      }
      const approvedWhitelist = phone ? await getWhitelistDoc(phone) : null;
      if (phone && approvedWhitelist && phoneVerified) {
        await bindWhitelistUser(openid, phone, 'approved_application');
        return { success: true, authorized: true, message: '申请已通过，已为你开通权限' };
      }
      return { success: true, authorized: false, message: '申请已通过，请等待权限同步或联系管理员' };
    }

    if (existing) {
      await db.collection('whitelist_applications').doc(existing._id).update({
        data: {
          ...payload,
          createdAt: existing.createdAt || now,
          reviewedAt: null,
          reviewedBy: '',
          rejectReason: '',
        },
      });
      return { success: true, message: '申请已更新，请等待管理员审批' };
    }

    await db.collection('whitelist_applications').add({
      data: {
        ...payload,
        createdAt: now,
        reviewedAt: null,
        reviewedBy: '',
        rejectReason: '',
      },
    });
    return { success: true, message: '申请已提交，请等待管理员审批' };
  } catch (e) {
    console.error('whitelistApply error:', e);
    return { success: false, message: (e && e.message) || '提交失败，请稍后重试' };
  }
}

async function whitelistAdd(adminOpenid, data) {
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  const phones = (data && data.phones) || [];
  if (phones.length === 0) return { success: false, message: '请提供手机号' };

  let added = 0;
  const errors = [];
  for (const phone of phones) {
    const trimmed = normalizePhone(phone);
    if (!trimmed) continue;
    if (!isValidPhone(trimmed)) {
      errors.push(`${trimmed}（手机号格式不正确）`);
      continue;
    }
    try {
      const result = await addPhoneToWhitelist(adminOpenid, trimmed, 'manual');
      if (result.added) added++;
    } catch (e) {
      console.error(`whitelistAdd error for ${trimmed}:`, e);
      errors.push(`${trimmed}（${e.message || '添加失败'}）`);
    }
  }

  return { success: true, added, total: phones.length, errors: errors.length > 0 ? errors : undefined };
}

async function whitelistApplicationList(adminOpenid) {
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  try {
    await ensureCollection('whitelist_applications');
    const applications = await fetchAll(
      'whitelist_applications',
      query => query.orderBy('updatedAt', 'desc'),
    );

    const now = Date.now();
    const whitelistPhones = await getWhitelistPhoneSet();
    const normalized = [];

    for (const application of applications) {
      const phone = normalizePhone(application.phone);
      const grantMode = application.grantMode || (application.phoneVerified ? 'phone' : 'openid');
      if (application.status === 'approved' && grantMode === 'phone' && (!phone || !whitelistPhones.has(phone))) {
        const revoked = {
          ...application,
          status: 'revoked',
          reviewedAt: now,
          reviewedBy: adminOpenid,
          rejectReason: application.rejectReason || '手机号已不在授权名单',
          updatedAt: now,
        };
        normalized.push(revoked);
        try {
          await db.collection('whitelist_applications').doc(application._id).update({
            data: {
              status: revoked.status,
              reviewedAt: revoked.reviewedAt,
              reviewedBy: revoked.reviewedBy,
              rejectReason: revoked.rejectReason,
              updatedAt: revoked.updatedAt,
            },
          });
        } catch (e) {}
      } else {
        normalized.push(application);
      }
    }

    normalized.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return { success: true, data: normalized, total: normalized.length };
  } catch (e) {
    console.error('whitelistApplicationList error:', e);
    return { success: false, message: (e && (e.errMsg || e.message)) || '读取申请列表失败' };
  }
}

async function whitelistApplicationApprove(adminOpenid, data) {
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  const applicationId = (data && (data.applicationId || data.id)) || '';
  if (!applicationId) return { success: false, message: '缺少申请ID' };

  const appRes = await db.collection('whitelist_applications').doc(applicationId).get();
  const application = appRes.data;
  if (!application) return { success: false, message: '申请不存在' };
  if ((application.status || 'pending') !== 'pending') {
    return { success: false, message: '只能处理待审批申请' };
  }

  const phone = normalizePhone(application.phone);
  const phoneVerified = !!application.phoneVerified && phone && application.openid
    ? await isPhoneVerified(application.openid, phone)
    : false;
  const shouldGrantByPhone = !!(phone && phoneVerified);
  const shouldGrantByOpenid = !!(application.openid && !shouldGrantByPhone);

  if (!shouldGrantByPhone && !shouldGrantByOpenid) {
    return { success: false, message: '申请缺少可授权身份，请驳回后让用户重新登录申请' };
  }

  if (shouldGrantByPhone) {
    await addPhoneToWhitelist(adminOpenid, phone, 'application');
    await bindWhitelistUser(application.openid, phone, 'approved_application');
  } else {
    await grantOpenidViewer(application.openid, adminOpenid, 'wechat_application');
  }

  await db.collection('whitelist_applications').doc(applicationId).update({
    data: {
      status: 'approved',
      reviewedAt: Date.now(),
      reviewedBy: adminOpenid,
      grantMode: shouldGrantByPhone ? 'phone' : 'openid',
      rejectReason: '',
      updatedAt: Date.now(),
    },
  });

  return {
    success: true,
    message: shouldGrantByPhone
      ? '已通过并加入授权手机号名单，申请人重新进入后即可使用团队数据权限'
      : '已通过并授权该微信账号，申请人重新进入后即可使用团队数据权限',
  };
}

async function whitelistApplicationReject(adminOpenid, data) {
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  const applicationId = (data && (data.applicationId || data.id)) || '';
  if (!applicationId) return { success: false, message: '缺少申请ID' };

  const appRes = await db.collection('whitelist_applications').doc(applicationId).get();
  const application = appRes.data;
  if (!application) return { success: false, message: '申请不存在' };
  if ((application.status || 'pending') !== 'pending') {
    return { success: false, message: '只能处理待审批申请' };
  }

  await db.collection('whitelist_applications').doc(applicationId).update({
    data: {
      status: 'rejected',
      reviewedAt: Date.now(),
      reviewedBy: adminOpenid,
      rejectReason: String((data && data.rejectReason) || '').trim() || '管理员驳回',
    },
  });

  return { success: true, message: '已驳回申请' };
}

async function whitelistRemove(adminOpenid, data) {
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  const phone = normalizePhone(data && data.phone);
  if (!phone) return { success: false, message: '请提供手机号' };

  const whitelistDocs = await fetchAll('whitelist', query => query.where({ phone }));
  if (whitelistDocs.length === 0) return { success: false, message: '该手机号不在授权名单中' };
  for (const whitelistDoc of whitelistDocs) {
    await db.collection('whitelist').doc(whitelistDoc._id).remove();
  }

  const whitelistUsers = await fetchAll('whitelist_users', query => query.where({ phone }));
  for (const user of whitelistUsers) {
    await db.collection('whitelist_users').doc(user._id).remove();
  }

  try {
    const applications = await fetchAll('whitelist_applications', query => query.where({ phone }));
    for (const application of applications) {
      if ((application.grantMode || (application.phoneVerified ? 'phone' : 'openid')) !== 'phone') continue;
      await db.collection('whitelist_applications').doc(application._id).update({
        data: {
          status: 'revoked',
          reviewedAt: Date.now(),
          reviewedBy: adminOpenid,
          rejectReason: '管理员已移出授权名单',
          updatedAt: Date.now(),
        },
      });
    }
  } catch (e) {}

  return { success: true };
}

async function whitelistList(adminOpenid) {
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  try {
    const rows = await fetchAll('whitelist');
    return { success: true, data: rows, total: rows.length };
  } catch (e) {
    return { success: true, data: [], total: 0 };
  }
}

async function deleteAccount(openid) {
  const userRes = await db.collection('users').where({ openid }).get();
  for (const user of userRes.data) {
    await db.collection('users').doc(user._id).remove();
  }

  const wlUserRes = await db.collection('whitelist_users').where({ openid }).get();
  for (const user of wlUserRes.data) {
    await db.collection('whitelist_users').doc(user._id).remove();
  }

  try {
    const phoneUserRes = await db.collection('phone_users').where({ openid }).get();
    for (const user of phoneUserRes.data) {
      await db.collection('phone_users').doc(user._id).remove();
    }
  } catch (e) {}

  return { success: true, message: '账号已注销' };
}

module.exports = {
  sendPhoneCode,
  verifyPhoneCode,
  bindWechatPhone,
  whitelistCheck,
  whitelistApply,
  whitelistAdd,
  whitelistRemove,
  whitelistList,
  whitelistApplicationList,
  whitelistApplicationApprove,
  whitelistApplicationReject,
  deleteAccount,
};
