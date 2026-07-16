// ============================================================
// 批量操作 & 数据迁移
// ============================================================
// 这个文件处理大数据量的操作：
//   批量导入（batchAdd）— 支持追加模式和覆盖模式
//   批量删除（batchDelete）— 路由层限制为管理员操作
//   本地迁移（migrateLocal）— 从本地存储迁到云
//   扁平化迁移（migrateFlatten）— 旧格式→新格式
// ============================================================

const { db, _ } = require('./constants');
const { getDoc } = require('./records');

const MAX_IMPORT_ROWS = 1000;
const MAX_MIGRATION_ROWS = 1000;

function clean(value) {
  return String(value || '').trim();
}

function buildRecorderMeta(data) {
  const recorder = (data && data.recorder) || {};
  return {
    realName: clean(recorder.realName || recorder.recorderRealName),
    nickname: clean(recorder.nickname || recorder.recorderNickname),
    department: clean(recorder.department || recorder.channelDepartment || recorder.recorderDepartment || recorder.recorderChannelDepartment),
    position: clean(recorder.position || recorder.recorderPosition),
    province: clean(recorder.province || recorder.region || recorder.recorderProvince),
    city: clean(recorder.city || recorder.recorderCity),
    district: clean(recorder.district || recorder.recorderDistrict),
  };
}

// ============================================================
// batchAdd：批量导入记录
// data：{ records: 记录数组, mode: 'append'或'replace' }
// openid：操作者
// 注意：如果 mode='replace'，管理员清空全部数据
// ============================================================
async function batchAdd(data, openid, options = {}) {
  const records = data.records || [];
  if (records.length === 0) return { success: false, message: '无数据' };
  if (records.length > MAX_IMPORT_ROWS) {
    return { success: false, message: `单次最多导入${MAX_IMPORT_ROWS}条，请拆分文件后再导入` };
  }
  const recorder = buildRecorderMeta(data);

  // 覆盖模式：先清空对应范围的现有数据
  if (data.mode === 'replace') {
    const MAX_LIMIT = 100;
    const canReplaceAll = !!options.canReplaceAll;
    while (true) {
      let query = db.collection('channels');
      if (!canReplaceAll) {
        query = query.where({ creatorUserId: openid });
      }
      const res = await query.limit(MAX_LIMIT).get();
      if (res.data.length === 0) break;
      const removeTasks = res.data.map((doc) => db.collection('channels').doc(doc._id).remove());
      await Promise.all(removeTasks);
    }
  }

  // 组装新记录
  const now = Date.now();
  const docs = records.map((item, index) => ({
    id: now + index,                                            // 每条的ID = 时间戳 + 序号
    sn: item.sn || index + 1,                                   // 序号
    name: item.name || '', province: item.province || '',
    city: item.city || '', district: item.district || '', street: item.street || '',
    phone: item.phone || '', wechat: item.wechat || '',
    age: item.age || '', remark: item.remark || '',
    baseSalary: item.baseSalary || '',
    blacklisted: item.blacklisted || /风险标记|黑名单/.test(item.internalTag || ''),
    quality: item.quality || /优质/.test(item.internalTag || ''),
    kaTags: Array.isArray(item.kaTags)
      ? item.kaTags
      : (typeof item.kaTags === 'string'
        ? item.kaTags.split(/[,，、]/).map((s) => s.trim()).filter(Boolean)
        : []),
    healthCert: { status: 'none' },
    hired: false, hiredBy: '', hiredAt: '',
    likes: [], comments: [], hireHistory: [],
    recorderUserId: openid,
    recorderRealName: item.recorderRealName || item.recorderName || item.realName || recorder.realName,
    recorderNickname: item.recorderNickname || item.nickname || recorder.nickname,
    recorderDepartment: item.recorderDepartment || item.recorderChannelDepartment || item.department || recorder.department,
    recorderChannelDepartment: item.recorderChannelDepartment || item.recorderDepartment || item.department || recorder.department,
    recorderPosition: item.recorderPosition || item.position || recorder.position,
    recorderProvince: item.recorderProvince || item.recorderRegion || recorder.province,
    recorderCity: item.recorderCity || recorder.city,
    recorderDistrict: item.recorderDistrict || recorder.district,
    creatorUserId: openid,
    createdAt: now,
    updatedAt: now,
    geo: {
      status: 'pending',
      addressKey: [item.province || '', item.city || '', item.district || '', item.street || ''].map(clean).join('|'),
      message: '等待自动补全坐标',
      geocodedAt: now,
    },
  }));

  // 分批写入（每次最多写 100 条，微信数据库限制）
  const batchSize = 100;
  for (let i = 0; i < docs.length; i += batchSize) {
    const batch = docs.slice(i, i + batchSize);
    const promises = batch.map((d) => db.collection('channels').add({ data: d }));
    await Promise.all(promises);
  }

  return { success: true, count: docs.length };
}

// ============================================================
// batchDelete：批量删除
// data：{ ids: 要删除的记录ID数组 }
// openid：操作者
// options.canDeleteAny=true 时允许管理员删除团队记录
// ============================================================
async function batchDelete(data, openid, options = {}) {
  const ids = data.ids || [];
  if (ids.length === 0) return { success: false, message: '无ID' };

  let deleted = 0;
  const batchSize = 100;
  const canDeleteAny = !!options.canDeleteAny;
  // 分批处理
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    // 查找这些ID的记录
    const res = await db.collection('channels').where({ id: _.in(batch) }).get();
    // 普通用户只删除自己创建的；管理员删除本批次全部命中的记录
    const tasks = res.data
      .filter((doc) => canDeleteAny || doc.creatorUserId === openid)
      .map((doc) => db.collection('channels').doc(doc._id).remove());
    await Promise.all(tasks);
    deleted += tasks.length;
  }

  return { success: true, count: deleted };
}

// ============================================================
// migrateLocal：从本地存储迁移数据到云端
// data：{ records: 本地存储的记录数组 }
// openid：操作者
// ============================================================
async function migrateLocal(data, openid) {
  if (!data.records || data.records.length === 0) {
    return { success: false, message: '无数据可迁移' };
  }
  if (data.records.length > MAX_MIGRATION_ROWS) {
    return { success: false, message: `单次最多迁移${MAX_MIGRATION_ROWS}条，请分批迁移` };
  }

  const now = Date.now();
  const recorder = buildRecorderMeta(data);
  const docs = data.records.map((item, index) => ({
    id: item.id || now + index,
    sn: item.sn || 0,
    name: item.name || '', province: item.province || '',
    city: item.city || '', district: item.district || '', street: item.street || '',
    phone: item.phone || '', wechat: item.wechat || '',
    age: item.age || '', remark: item.remark || '',
    baseSalary: item.baseSalary || '',
    blacklisted: item.blacklisted || false, quality: item.quality || false,
    kaTags: Array.isArray(item.kaTags) ? item.kaTags : [],
    hired: item.hired || false, hiredBy: item.hiredBy || '', hiredAt: item.hiredAt || '',
    likes: item.likes || [], comments: item.comments || [], hireHistory: item.hireHistory || [],
    recorderUserId: item.recorderUserId || openid,
    recorderRealName: item.recorderRealName || item.recorderName || item.realName || recorder.realName,
    recorderNickname: item.recorderNickname || item.nickname || recorder.nickname,
    recorderDepartment: item.recorderDepartment || item.recorderChannelDepartment || item.department || recorder.department,
    recorderChannelDepartment: item.recorderChannelDepartment || item.recorderDepartment || item.department || recorder.department,
    recorderPosition: item.recorderPosition || item.position || recorder.position,
    recorderProvince: item.recorderProvince || item.recorderRegion || recorder.province,
    recorderCity: item.recorderCity || recorder.city,
    recorderDistrict: item.recorderDistrict || recorder.district,
    creatorUserId: item.creatorUserId || openid,
    createdAt: now,
    updatedAt: now,
    geo: {
      status: 'pending',
      addressKey: [item.province || '', item.city || '', item.district || '', item.street || ''].map(clean).join('|'),
      message: '等待自动补全坐标',
      geocodedAt: now,
    },
  }));

  // 分批写入
  const batchSize = 100;
  for (let i = 0; i < docs.length; i += batchSize) {
    const batch = docs.slice(i, i + batchSize);
    const promises = batch.map((d) => db.collection('channels').add({ data: d }));
    await Promise.all(promises);
  }

  return { success: true, count: docs.length };
}

// ============================================================
// migrateFlatten：扁平化迁移
// 旧格式：一条记录里嵌套了 promoters 数组
// 新格式：每条记录只有一个人
// 这个函数把旧数据全部读取 → 原地更新第一条记录 → 额外人员追加为新记录
// ============================================================
async function migrateFlatten(data, openid) {
  const countResult = await db.collection('channels').count();
  const total = countResult.total;
  if (total === 0) return { success: true, count: 0, message: '无数据' };

  const MAX_LIMIT = 100;
  const batchTimes = Math.ceil(total / MAX_LIMIT);
  const allDocs = [];
  for (let i = 0; i < batchTimes; i++) {
    const res = await db.collection('channels').skip(i * MAX_LIMIT).limit(MAX_LIMIT).get();
    allDocs.push(...res.data);
  }

  const now = Date.now();
  let snCounter = 0;
  let updated = 0;
  let added = 0;
  let skipped = 0;

  const buildRecord = (oldDoc, promoter, sn, id, preserveOldSn = false) => {
    const p = promoter || {};
    const province = oldDoc.province || p.province || p.recorderProvince || '';
    const city = oldDoc.city || p.city || p.recorderCity || '';
    const district = oldDoc.district || p.district || p.recorderDistrict || '';
    const street = oldDoc.street || p.street || '';
    const backup = Array.isArray(oldDoc.promoters)
      ? {
        sourceDocId: oldDoc._id,
        sourceId: oldDoc.id || '',
        sourcePromoters: oldDoc.promoters,
        migratedAt: now,
      }
      : undefined;

    return {
      id,
      sn: preserveOldSn && oldDoc.sn ? oldDoc.sn : sn,
      name: p.name || oldDoc.name || '',
      province,
      city,
      district,
      street,
      phone: p.phone || oldDoc.phone || '',
      wechat: p.wechat || oldDoc.wechat || '',
      age: p.age || oldDoc.age || '',
      remark: p.remark || oldDoc.remark || '',
      baseSalary: p.baseSalary || oldDoc.baseSalary || '',
      blacklisted: p.blacklisted !== undefined ? p.blacklisted : !!oldDoc.blacklisted,
      quality: p.quality !== undefined ? p.quality : !!oldDoc.quality,
      kaTags: Array.isArray(p.kaTags)
        ? p.kaTags
        : (Array.isArray(oldDoc.kaTags) ? oldDoc.kaTags : []),
      healthCert: oldDoc.healthCert || { status: 'none' },
      hired: p.hired !== undefined ? p.hired : !!oldDoc.hired,
      hiredBy: p.hiredBy || oldDoc.hiredBy || '',
      hiredAt: p.hiredAt || oldDoc.hiredAt || '',
      likes: p.likes || oldDoc.likes || [],
      comments: p.comments || oldDoc.comments || [],
      hireHistory: p.hireHistory || oldDoc.hireHistory || [],
      recorderUserId: p.recorderUserId || oldDoc.recorderUserId || oldDoc.creatorUserId || openid,
      recorderRealName: p.recorderRealName || oldDoc.recorderRealName || '',
      recorderNickname: p.recorderNickname || oldDoc.recorderNickname || '',
      recorderDepartment: p.recorderDepartment || p.recorderChannelDepartment || oldDoc.recorderDepartment || oldDoc.recorderChannelDepartment || '',
      recorderChannelDepartment: p.recorderChannelDepartment || p.recorderDepartment || oldDoc.recorderChannelDepartment || oldDoc.recorderDepartment || '',
      recorderPosition: p.recorderPosition || oldDoc.recorderPosition || '',
      recorderProvince: p.recorderProvince || oldDoc.recorderProvince || province,
      recorderCity: p.recorderCity || oldDoc.recorderCity || city,
      recorderDistrict: p.recorderDistrict || oldDoc.recorderDistrict || district,
      creatorUserId: oldDoc.creatorUserId || openid,
      createdAt: oldDoc.createdAt || now,
      updatedAt: now,
      geo: oldDoc.geo || {
        status: 'pending',
        addressKey: [province, city, district, street].map(clean).join('|'),
        message: '等待自动补全坐标',
        geocodedAt: now,
      },
      promoters: [],
      migrationFlattenedAt: now,
      ...(backup ? { migrationBackup: backup } : {}),
    };
  };

  for (const oldDoc of allDocs) {
    if (oldDoc.migrationFlattenedAt || !Array.isArray(oldDoc.promoters)) {
      skipped++;
      continue;
    }

    const promoters = oldDoc.promoters;
    snCounter++;
    const firstRecord = buildRecord(oldDoc, promoters[0] || null, snCounter, oldDoc.id || now + snCounter, true);
    await db.collection('channels').doc(oldDoc._id).update({ data: firstRecord });
    updated++;

    const extraDocs = promoters.slice(1).map((promoter) => {
      snCounter++;
      return buildRecord(oldDoc, promoter, snCounter, now + snCounter);
    });
    for (let i = 0; i < extraDocs.length; i += MAX_LIMIT) {
      const batch = extraDocs.slice(i, i + MAX_LIMIT);
      const promises = batch.map((d) => db.collection('channels').add({ data: d }));
      await Promise.all(promises);
      added += batch.length;
    }
  }

  return {
    success: true,
    count: updated + added,
    updated,
    added,
    skipped,
    oldCount: allDocs.length,
  };
}

module.exports = {
  batchAdd,          // 批量导入
  batchDelete,       // 批量删除
  migrateLocal,      // 本地数据迁移
  migrateFlatten,    // 旧格式扁平化迁移
};
