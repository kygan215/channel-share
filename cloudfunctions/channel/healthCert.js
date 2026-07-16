// ============================================================
// 健康证上传 & 审核
// ============================================================
// 这个文件处理健康证流程：
//   1. 管理员上传健康证 → 直接认证
//   2. 非管理员上传健康证 → 状态设为"待审核"
//   3. 管理员审核 → 通过或驳回
// ============================================================

const { cloud, db, _ } = require('./constants');
const { getDoc } = require('./records');

const ALLOWED_FILE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'pdf', 'doc', 'docx'];
const IMAGE_FILE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'];
const MAX_FILE_SIZE = 20 * 1024 * 1024;

function normalizeFileExt(ext) {
  return String(ext || '').trim().replace(/^\./, '').toLowerCase();
}

async function fetchPendingHealthCertDocs() {
  const pageSize = 100;
  const rows = [];
  let skip = 0;

  while (true) {
    const res = await db.collection('channels')
      .where({ 'healthCert.status': 'pending' })
      .skip(skip)
      .limit(pageSize)
      .get();
    const data = res.data || [];
    rows.push(...data);
    if (data.length < pageSize) break;
    skip += data.length;
  }

  rows.sort((a, b) => {
    const aTime = (a.healthCert && a.healthCert.uploadTime) || a.updatedAt || a.createdAt || 0;
    const bTime = (b.healthCert && b.healthCert.uploadTime) || b.updatedAt || b.createdAt || 0;
    return bTime - aTime;
  });
  return rows;
}

async function countWhere(collectionName, where) {
  try {
    const res = await db.collection(collectionName).where(where).count();
    return Number(res.total || 0);
  } catch (err) {
    return 0;
  }
}

function formatPendingHealthCertRecord(doc) {
  const healthCert = doc.healthCert || {};
  return {
    _id: doc._id,
    id: doc.id,
    name: doc.name || '',
    phone: doc.phone || '',
    province: doc.province || '',
    city: doc.city || '',
    district: doc.district || doc.area || '',
    town: doc.town || '',
    community: doc.community || '',
    baseSalary: doc.baseSalary || '',
    stores: doc.stores || doc.experience || '',
    creatorUserId: doc.creatorUserId || '',
    recorderName: doc.recorderName || doc.creatorName || '',
    recorderDepartment: doc.recorderDepartment || doc.recorderChannelDepartment || '',
    recorderPosition: doc.recorderPosition || '',
    healthCert,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

// ============================================================
// healthCertUpload：上传健康证
// data：{ id, fileId, fileName, fileType, fileExt, fileSize }
// openid：上传者
// ============================================================
async function healthCertUpload(data, openid, options = {}) {
  const payload = data || {};
  // 找到这条促销员记录
  const doc = await getDoc(payload.id);
  if (!doc) return { success: false, message: '记录不存在' };
  if (!payload.fileId) return { success: false, message: '请先上传健康证文件' };
  if (!options.canUploadAny && doc.creatorUserId !== openid) {
    return { success: false, message: '只能给自己添加的记录上传健康证' };
  }

  const fileExt = normalizeFileExt(payload.fileExt);
  const fileSize = Number(payload.fileSize || 0);
  if (!fileExt || !ALLOWED_FILE_EXTS.includes(fileExt)) {
    return { success: false, message: '健康证支持 JPG、PNG、PDF、Word 文件' };
  }
  if (fileSize > MAX_FILE_SIZE) {
    return { success: false, message: '健康证文件不能超过 20MB' };
  }

  const now = Date.now();
  const autoApprove = !!options.autoApprove;
  const status = autoApprove ? 'approved' : 'pending';

  // 构造健康证信息对象
  const healthCert = {
    status,
    fileId: payload.fileId || '',
    fileName: String(payload.fileName || '').trim(),
    fileType: IMAGE_FILE_EXTS.includes(fileExt) ? 'image' : 'document',
    fileExt,
    fileSize,
    uploaderId: openid,
    uploadTime: now,
    reviewerId: autoApprove ? openid : '',
    reviewTime: autoApprove ? now : null,
    rejectReason: '',
  };

  // 更新数据库
  await db.collection('channels').doc(doc._id).update({ data: { healthCert } });
  return {
    success: true,
    status,
    healthCert,
    message: autoApprove ? '已上传并认证' : '已提交审核',
  };
}

// ============================================================
// healthCertReview：审核健康证
// data：{ id: 促销员ID, status: 'approved'或'rejected', rejectReason: 驳回原因 }
// openid：审核者（必须是管理员才能调用）
// ============================================================
async function healthCertReview(data, openid) {
  const payload = data || {};
  // 找到记录
  const doc = await getDoc(payload.id);
  if (!doc) return { success: false, message: '记录不存在' };
  const current = doc.healthCert || {};
  if (!current.fileId) return { success: false, message: '健康证文件不存在' };
  if ((current.status || 'none') !== 'pending') {
    return { success: false, message: '只能审核待审核健康证' };
  }

  const status = payload.status; // 'approved' 通过 或 'rejected' 驳回
  if (!['approved', 'rejected'].includes(status)) {
    return { success: false, message: '审核状态无效' };
  }

  const healthCert = {
    ...current,
    status,
    reviewerId: openid,
    reviewTime: Date.now(),
    rejectReason: '',
  };

  // 如果驳回，记录原因
  if (status === 'rejected') {
    healthCert.rejectReason = payload.rejectReason || '未通过审核';
  }

  // 写入数据库
  await db.collection('channels').doc(doc._id).update({ data: { healthCert } });
  return { success: true, status, healthCert };
}

async function healthCertPendingList() {
  const rows = await fetchPendingHealthCertDocs();
  return {
    success: true,
    data: rows.map(formatPendingHealthCertRecord),
    count: rows.length,
  };
}

async function healthCertDelete(data, openid, options = {}) {
  const payload = data || {};
  const doc = await getDoc(payload.id);
  if (!doc) return { success: false, message: '记录不存在' };

  const current = doc.healthCert || {};
  if (!current.fileId) return { success: false, message: '健康证文件不存在' };

  const canDeleteAny = !!options.canDeleteAny;
  const isOwner = doc.creatorUserId === openid || current.uploaderId === openid;
  if (!canDeleteAny && !isOwner) {
    return { success: false, message: '无权限删除该健康证' };
  }

  const previousFileId = current.fileId;
  const healthCert = {
    status: 'none',
    fileId: '',
    fileName: '',
    fileType: '',
    fileExt: '',
    fileSize: 0,
    uploaderId: '',
    uploadTime: null,
    reviewerId: '',
    reviewTime: null,
    rejectReason: '',
    deletedBy: openid,
    deletedAt: Date.now(),
  };

  await db.collection('channels').doc(doc._id).update({ data: { healthCert } });

  if (previousFileId) {
    try {
      await cloud.deleteFile({ fileList: [previousFileId] });
    } catch (err) {
      console.error('delete health cert file failed:', err);
    }
  }

  return { success: true, healthCert, message: '健康证已删除' };
}

async function adminTaskSummary() {
  const [pendingHealthCertCount, pendingWhitelistApplicationCount, legacyWhitelistApplicationCount] = await Promise.all([
    countWhere('channels', { 'healthCert.status': 'pending' }),
    countWhere('whitelist_applications', { status: 'pending' }),
    countWhere('whitelist_applications', { status: _.exists(false) }),
  ]);
  const pendingWhitelistCount = pendingWhitelistApplicationCount + legacyWhitelistApplicationCount;

  return {
    success: true,
    pendingHealthCertCount,
    pendingWhitelistApplicationCount: pendingWhitelistCount,
    total: pendingHealthCertCount + pendingWhitelistCount,
  };
}

module.exports = {
  healthCertUpload,   // 上传健康证
  healthCertReview,   // 审核健康证（通过/驳回）
  healthCertPendingList,
  healthCertDelete,
  adminTaskSummary,
};
