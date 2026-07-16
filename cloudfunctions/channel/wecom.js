const https = require('https');
const { db } = require('./constants');

const CORP_ID = String(process.env.WECOM_CORP_ID || '').trim();
const AGENT_ID = String(process.env.WECOM_AGENT_ID || '').trim();
const SECRET = String(process.env.WECOM_SECRET || '').trim();
const SESSION_TTL_MS = Math.max(
  60 * 60 * 1000,
  Number(process.env.WECOM_SESSION_TTL_HOURS || 24) * 60 * 60 * 1000,
);

let tokenCache = { value: '', expiresAt: 0 };

function requestJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(new Error('企业微信响应解析失败'));
        }
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('企业微信接口超时')));
    req.on('error', reject);
  });
}

function configReady() {
  return !!(CORP_ID && AGENT_ID && SECRET);
}

async function getAccessToken() {
  if (tokenCache.value && tokenCache.expiresAt > Date.now() + 60 * 1000) {
    return tokenCache.value;
  }

  const url = `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(CORP_ID)}&corpsecret=${encodeURIComponent(SECRET)}`;
  const result = await requestJson(url);
  if (!result || Number(result.errcode) !== 0 || !result.access_token) {
    throw new Error((result && result.errmsg) || '企业微信凭证校验失败');
  }

  tokenCache = {
    value: result.access_token,
    expiresAt: Date.now() + Math.max(300, Number(result.expires_in || 7200)) * 1000,
  };
  return tokenCache.value;
}

async function code2Session(code) {
  const accessToken = await getAccessToken();
  const url = `https://qyapi.weixin.qq.com/cgi-bin/miniprogram/jscode2session?access_token=${encodeURIComponent(accessToken)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
  return await requestJson(url);
}

async function saveVerifiedMember(openid, session) {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const res = await db.collection('users').where({ openid }).limit(1).get();
  const existing = res.data && res.data[0];
  const verification = {
    wecomUserId: String(session.userid || ''),
    wecomCorpId: String(session.corpid || ''),
    wecomAgentId: AGENT_ID,
    wecomVerifiedAt: now,
    wecomExpiresAt: expiresAt,
    authSource: 'wecom',
    updatedAt: now,
  };

  if (existing) {
    const protectedRole = existing.role === 'admin' || existing.role === 'viewer';
    await db.collection('users').doc(existing._id).update({
      data: {
        ...verification,
        ...(protectedRole ? {} : { role: 'wecom_viewer' }),
      },
    });
  } else {
    await db.collection('users').add({
      data: {
        openid,
        role: 'wecom_viewer',
        createdAt: now,
        ...verification,
      },
    });
  }

  return expiresAt;
}

async function login(openid, data = {}) {
  if (!configReady()) {
    return { success: false, code: 'wecom_not_configured', message: '企业微信登录尚未配置' };
  }
  const code = String(data.code || '').trim();
  if (!openid || !code) {
    return { success: false, code: 'invalid_request', message: '企业微信登录参数缺失' };
  }

  try {
    const session = await code2Session(code);
    if (!session || Number(session.errcode || 0) !== 0) {
      return {
        success: false,
        code: session && session.errcode,
        message: (session && session.errmsg) || '企业成员身份校验失败',
      };
    }
    if (!session.userid || String(session.corpid || '') !== CORP_ID) {
      return { success: false, code: 'corp_mismatch', message: '当前账号不是本企业可见范围内成员' };
    }

    const expiresAt = await saveVerifiedMember(openid, session);
    return {
      success: true,
      enterpriseMember: true,
      role: 'viewer',
      openid,
      expiresAt,
      message: '企业成员身份验证成功',
    };
  } catch (err) {
    return { success: false, code: 'wecom_login_failed', message: err.message || '企业微信登录失败' };
  }
}

module.exports = {
  login,
};
