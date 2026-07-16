const { db, SETUP_TOKEN } = require('./constants');

function normalizeOpenid(input) {
  if (typeof input === 'string') return input;
  return (input && input.openid) || '';
}

async function isAdmin(openidInput) {
  const openid = normalizeOpenid(openidInput);
  if (!openid) return false;

  try {
    const res = await db.collection('users').where({ openid }).get();
    return res.data.length > 0 && res.data[0].role === 'admin';
  } catch (e) {
    return false;
  }
}

async function ensureAdminExists(openidInput, token) {
  const openid = normalizeOpenid(openidInput);
  const countRes = await db.collection('users').where({ role: 'admin' }).count();
  if (countRes.total > 0) {
    return { success: true, message: '管理员已存在' };
  }

  if (!SETUP_TOKEN || token !== SETUP_TOKEN) {
    return { success: false, message: '管理员设置令牌无效' };
  }

  try {
    await db.collection('users').add({
      data: { openid, role: 'admin', createdAt: Date.now() },
    });
    return { success: true, message: '已成为管理员' };
  } catch (e) {
    return { success: false, message: '注册失败' };
  }
}

async function getUserRole(openidInput) {
  const openid = normalizeOpenid(openidInput);
  if (!openid) return null;

  if (await isAdmin(openid)) return 'admin';

  try {
    const res = await db.collection('users').where({ openid }).limit(1).get();
    const role = res.data.length > 0 ? String(res.data[0].role || '') : '';
    if (role === 'viewer') return 'viewer';
    if (
      role === 'wecom_viewer'
      && Number(res.data[0].wecomExpiresAt || 0) > Date.now()
      && res.data[0].wecomUserId
    ) {
      return 'wecom_viewer';
    }
  } catch (e) {}

  const verifiedPhones = new Set();

  try {
    const res = await db.collection('whitelist_users').where({ openid }).get();
    for (const user of res.data) {
      const phone = String((user && user.phone) || '').trim();
      if (phone) verifiedPhones.add(phone);
    }
  } catch (e) {}

  try {
    const res = await db.collection('phone_users').where({ openid }).get();
    for (const user of res.data) {
      const phone = String((user && user.phone) || '').trim();
      if (phone) verifiedPhones.add(phone);
    }
  } catch (e) {}

  for (const phone of verifiedPhones) {
    try {
      const wlRes = await db.collection('whitelist').where({ phone }).limit(1).get();
      if (wlRes.data.length > 0) return 'viewer';
    } catch (e) {}
  }

  return null;
}

async function isBasicMember(openidInput) {
  const openid = normalizeOpenid(openidInput);
  if (!openid) return false;

  try {
    const phoneRes = await db.collection('phone_users').where({ openid }).limit(1).get();
    if (phoneRes.data.length > 0) return true;
  } catch (e) {}

  return false;
}

async function authCheck(openidInput) {
  const openid = normalizeOpenid(openidInput);
  try {
    const role = await getUserRole(openid);
    if (role === 'admin') {
      return {
        success: true,
        isAdmin: true,
        isViewer: false,
        isMember: true,
        canUseOwnData: true,
        canViewTeamData: true,
        registered: true,
        role: 'admin',
        openid,
      };
    }
    if (role === 'viewer' || role === 'wecom_viewer') {
      return {
        success: true,
        isAdmin: false,
        isViewer: true,
        isMember: true,
        canUseOwnData: true,
        canViewTeamData: true,
        registered: true,
        role: 'viewer',
        enterpriseMember: role === 'wecom_viewer',
        authSource: role === 'wecom_viewer' ? 'wecom' : 'approval',
        openid,
      };
    }
    const member = await isBasicMember(openid);
    return {
      success: true,
      isAdmin: false,
      isViewer: false,
      isMember: true,
      canUseOwnData: true,
      canViewTeamData: false,
      registered: true,
      role: 'member',
      phoneVerified: member,
      authSource: member ? 'phone' : 'wechat_self_service',
      openid,
    };
  } catch (e) {
    return {
      success: true,
      isAdmin: false,
      isViewer: false,
      isMember: true,
      canUseOwnData: true,
      canViewTeamData: false,
      registered: true,
      role: 'member',
      authSource: 'wechat_self_service',
      openid,
    };
  }
}

async function authInit(openidInput, data) {
  const result = await ensureAdminExists(openidInput, (data && data.token) || '');
  return {
    success: result.success,
    message: result.message,
  };
}

async function authAddUser(adminOpenidInput, data) {
  const adminOpenid = normalizeOpenid(adminOpenidInput);
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  const targetOpenid = String((data && data.openid) || '').trim();
  const role = String((data && data.role) || 'admin').trim() || 'admin';
  if (!targetOpenid) {
    return { success: false, message: '请提供 OPENID' };
  }

  const existing = await db.collection('users').where({ openid: targetOpenid }).get();
  if (existing.data.length > 0) {
    const targetUser = existing.data[0];
    if (targetUser.role === role) {
      return { success: false, message: role === 'admin' ? '该用户已经是管理员' : '该用户已拥有此权限' };
    }
    await db.collection('users').doc(targetUser._id).update({
      data: {
        role,
        updatedAt: Date.now(),
        addedBy: adminOpenid,
        previousRole: targetUser.role || '',
      },
    });
    return { success: true, upgraded: true, role };
  }

  await db.collection('users').add({
    data: {
      openid: targetOpenid,
      role,
      createdAt: Date.now(),
      addedBy: adminOpenid,
    },
  });
  return { success: true };
}

async function authRemoveUser(adminOpenidInput, data) {
  const adminOpenid = normalizeOpenid(adminOpenidInput);
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  const targetOpenid = String((data && data.openid) || '').trim();
  if (!targetOpenid) {
    return { success: false, message: '请提供 OPENID' };
  }

  const res = await db.collection('users').where({ openid: targetOpenid }).get();
  if (res.data.length === 0) {
    return { success: false, message: '用户不存在' };
  }

  const targetUser = res.data[0];
  await db.collection('users').doc(targetUser._id).remove();

  if (targetUser.role === 'viewer') {
    try {
      const applications = await db.collection('whitelist_applications').where({ openid: targetOpenid }).get();
      for (const application of applications.data || []) {
        const grantMode = application.grantMode || (application.phoneVerified ? 'phone' : 'openid');
        if ((application.status || 'pending') !== 'approved' || grantMode !== 'openid') continue;
        await db.collection('whitelist_applications').doc(application._id).update({
          data: {
            status: 'revoked',
            reviewedAt: Date.now(),
            reviewedBy: adminOpenid,
            rejectReason: '管理员已撤销微信账号授权',
            updatedAt: Date.now(),
          },
        });
      }
    } catch (e) {}
  }

  return { success: true };
}

async function authListUsers(adminOpenidInput) {
  const adminOpenid = normalizeOpenid(adminOpenidInput);
  if (!(await isAdmin(adminOpenid))) {
    return { success: false, message: '无权限' };
  }

  const res = await db.collection('users').get();
  return { success: true, data: res.data };
}

module.exports = {
  isAdmin,
  isBasicMember,
  ensureAdminExists,
  getUserRole,
  authCheck,
  authInit,
  authAddUser,
  authRemoveUser,
  authListUsers,
};
