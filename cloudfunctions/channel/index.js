const { publicActions, actionPermissions } = require('./constants');
const auth = require('./auth');
const records = require('./records');
const comments = require('./comments');
const hire = require('./hire');
const batch = require('./batch');
const xlsx = require('./xlsx');
const healthCert = require('./healthCert');
const whitelist = require('./whitelist');
const promoterMap = require('./map');
const wecom = require('./wecom');

const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event = {}) => {
  const { action, data } = event;
  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID || '';

  try {
    const isAutoExpireTimer = !openid
      && !action
      && (event.TriggerName === 'autoExpireHired' || event.Type === 'Timer');
    const isAutoGeocodeTimer = !openid
      && !action
      && event.TriggerName === 'autoGeocodePromoters';

    if (action === 'autoGeocode' || isAutoGeocodeTimer) {
      const token = data && data.token;
      const expectedToken = process.env.AUTO_GEOCODE_TOKEN || process.env.AUTO_EXPIRE_TOKEN || '';
      if (!openid && !isAutoGeocodeTimer && (!expectedToken || token !== expectedToken)) {
        return { success: false, message: 'Missing scheduler token' };
      }
      return await promoterMap.geocodePromoters({
        ...(data || {}),
        limit: 3,
        retryFailed: true,
        deadlineMs: 2200,
      }, openid);
    }

    if (action === 'autoExpire' || isAutoExpireTimer) {
      const token = data && data.token;
      const expectedToken = process.env.AUTO_EXPIRE_TOKEN || '';
      if (!openid && !isAutoExpireTimer && (!expectedToken || token !== expectedToken)) {
        return { success: false, message: 'Missing scheduler token' };
      }
      if (openid) {
        const userRole = await auth.getUserRole(openid);
        if (userRole !== 'admin') return { success: false, message: '无权限，请联系管理员' };
      }
      return await hire.autoExpireHired();
    }

    if (!openid) {
      return { success: false, message: '无法识别当前用户身份' };
    }

    if (action === 'bindWechatPhone') {
      return await whitelist.bindWechatPhone(openid, data);
    }

    if (action === 'wecomLogin') {
      return await wecom.login(openid, data);
    }

    if (publicActions.includes(action)) {
      switch (action) {
        case 'sendPhoneCode': return await whitelist.sendPhoneCode(openid, data);
        case 'verifyPhoneCode': return await whitelist.verifyPhoneCode(openid, data);
        case 'whitelistCheck': return await whitelist.whitelistCheck(openid, data);
        case 'whitelistApply': return await whitelist.whitelistApply(openid, data);
        case 'authCheck': return await auth.authCheck(openid);
        case 'authInit': return await auth.authInit(openid, data);
        case 'deleteAccount': return await whitelist.deleteAccount(openid);
        default: return { success: false, message: 'Unknown action' };
      }
    }

    const userRole = await auth.getUserRole(openid);
    const isTeamAuthorized = userRole === 'admin'
      || userRole === 'viewer'
      || userRole === 'wecom_viewer';
    const isAdmin = userRole === 'admin';
    const isMember = !!openid;
    const basicRequiredMessage = '请先使用微信登录';
    const teamRequiredMessage = '无团队数据权限，请联系管理员';
    const scopeData = (payload = {}) => ({
      ...payload,
      filterOwn: !isTeamAuthorized,
      creatorOpenid: isTeamAuthorized ? '' : openid,
    });

    if (action === 'parseXLSX') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await xlsx.parseXLSX(data);
    }

    if (action === 'generateImportTemplate') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await xlsx.generateImportTemplate();
    }

    if (action === 'batchAdd') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await batch.batchAdd(data, openid, { canReplaceAll: isAdmin });
    }

    if (action === 'list') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await records.listChannels(scopeData(data), openid);
    }

    if (action === 'listAll') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await records.listAllChannels(scopeData(data), openid);
    }

    if (action === 'stats') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await records.getStats(scopeData(data), openid);
    }

    if (action === 'filterOptions') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await records.getFilterOptions(scopeData(data), openid);
    }

    if (action === 'nextSn') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await records.getNextSn(scopeData(data), openid);
    }

    if (action === 'getRecord') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await records.getRecord(data, {
        openid,
        canViewAll: isTeamAuthorized,
      });
    }

    if (action === 'promoterMap') {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      return await promoterMap.getPromoterMap(scopeData(data), openid);
    }

    const memberActions = [
      'add', 'update', 'delete',
      'hire', 'unhire',
      'addComment', 'deleteComment',
      'healthCertUpload', 'healthCertDelete',
    ];
    if (memberActions.includes(action)) {
      if (!isMember) return { success: false, message: basicRequiredMessage };
      switch (action) {
        case 'add': {
          const result = await records.addRecord(data, openid, { canMergeAny: isAdmin });
          if (result && result.success && result.id) {
            const geo = await promoterMap.autoGeocodeRecord(result.id);
            return { ...result, geo };
          }
          return result;
        }
        case 'update': {
          const result = await records.updateRecord(data, openid, { canEditAny: isAdmin });
          if (result && result.success && data && data.id) {
            const geo = await promoterMap.autoGeocodeRecord(data.id);
            return { ...result, geo };
          }
          return result;
        }
        case 'delete': return await records.deleteRecord(data, openid, { canDeleteAny: isAdmin });
        case 'hire':
        case 'unhire':
          if (!isTeamAuthorized) return { success: false, message: teamRequiredMessage };
          return action === 'hire'
            ? await hire.hirePromoter(data, openid)
            : await hire.unhirePromoter(data, openid);
        case 'addComment': return await comments.addComment(data, openid, { canCommentAny: isTeamAuthorized });
        case 'deleteComment': return await comments.deleteComment(data, openid, { canDeleteAny: isTeamAuthorized });
        case 'healthCertUpload': return await healthCert.healthCertUpload(data, openid, { autoApprove: isAdmin, canUploadAny: isTeamAuthorized });
        case 'healthCertDelete': return await healthCert.healthCertDelete(data, openid, { canDeleteAny: isAdmin });
        default: break;
      }
    }

    const allowedRoles = actionPermissions[action] || ['admin'];
    if (!userRole || !allowedRoles.includes(userRole)) {
      return { success: false, message: '无权限，请联系管理员' };
    }

    switch (action) {
      case 'toggleLike': return await comments.toggleLike(data, openid);
      case 'authAddUser': return await auth.authAddUser(openid, data);
      case 'authRemoveUser': return await auth.authRemoveUser(openid, data);
      case 'authListUsers': return await auth.authListUsers(openid);
      case 'batchDelete': return await batch.batchDelete(data, openid, { canDeleteAny: true });
      case 'migrate': return await batch.migrateLocal(data, openid);
      case 'migrateFlatten': return await batch.migrateFlatten(data, openid);
      case 'adminTaskSummary': return await healthCert.adminTaskSummary();
      case 'healthCertPendingList': return await healthCert.healthCertPendingList();
      case 'healthCertUpload': return await healthCert.healthCertUpload(data, openid, { autoApprove: userRole === 'admin' });
      case 'healthCertReview': return await healthCert.healthCertReview(data, openid);
      case 'healthCertDelete': return await healthCert.healthCertDelete(data, openid, { canDeleteAny: userRole === 'admin' });
      case 'whitelistAdd': return await whitelist.whitelistAdd(openid, data);
      case 'whitelistRemove': return await whitelist.whitelistRemove(openid, data);
      case 'whitelistList': return await whitelist.whitelistList(openid);
      case 'whitelistApplicationList': return await whitelist.whitelistApplicationList(openid);
      case 'whitelistApplicationApprove': return await whitelist.whitelistApplicationApprove(openid, data);
      case 'whitelistApplicationReject': return await whitelist.whitelistApplicationReject(openid, data);
      case 'geocodePromoters': return await promoterMap.geocodePromoters(scopeData(data), openid);
      case 'geocodeRecord': return await promoterMap.geocodeRecordById(data && data.id, { auto: false });
      case 'mapConfigCheck': return await promoterMap.checkMapConfig(data);
      case 'deleteAccount': return await whitelist.deleteAccount(openid);
      default: return { success: false, message: 'Unknown action' };
    }
  } catch (err) {
    return { success: false, message: err.message };
  }
};
