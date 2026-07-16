const { db, _ } = require('./constants');

const COLLECTION = 'channels';
const DB_LIMIT = 100;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const EXPORT_PAGE_SIZE = 100;
const ALL_PROVINCES = '\u5168\u90e8\u7701\u4efd';
const ALL_CITIES = '\u5168\u90e8\u57ce\u5e02';
const ALL_DISTRICTS = '\u5168\u90e8\u533a\u9547';

function toPositiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function normalizeText(value) {
  return String(value || '').trim();
}

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '');
}

function normalizeAllText(value) {
  return String(value || '').trim().toLowerCase();
}

function splitKeywords(value) {
  return normalizeAllText(value).split(/\s+/).filter(Boolean).slice(0, 5);
}

function normalizeAllRecord(record) {
  const kaTags = Array.isArray(record.kaTags) ? record.kaTags : [];
  const healthCertStatus = record.healthCert && record.healthCert.status ? record.healthCert.status : 'none';
  return [
    record.sn,
    record.name,
    record.province,
    record.city,
    record.district,
    record.street,
    record.phone,
    record.wechat,
    record.age,
    record.remark,
    record.baseSalary,
    record.recorderRealName,
    record.recorderNickname,
    record.recorderDepartment,
    record.recorderChannelDepartment,
    record.recorderPosition,
    record.recorderProvince,
    record.recorderCity,
    record.recorderDistrict,
    record.blacklisted ? 'blacklist' : '',
    record.quality ? 'quality' : '',
    record.hired ? 'hired' : '',
    healthCertStatus,
    kaTags.join(' '),
  ].filter((v) => v !== undefined && v !== null).join(' ').toLowerCase();
}

function matchesClientOnlyFilters(record, filters) {
  if (filters.searchKeywords.length > 0) {
    const haystack = normalizeAllRecord(record);
    if (!filters.searchKeywords.every((kw) => haystack.indexOf(kw) !== -1)) return false;
  }

  if (filters.street) {
    const street = normalizeAllText(record.street);
    if (street.indexOf(filters.street) === -1) return false;
  }

  if (filters.ageMin || filters.ageMax) {
    const age = Number(record.age);
    if (!age) return false;
    if (filters.ageMin && age < filters.ageMin) return false;
    if (filters.ageMax && age > filters.ageMax) return false;
  }

  if (filters.kaTags.length > 0) {
    const tags = Array.isArray(record.kaTags) ? record.kaTags : [];
    if (!filters.kaTags.every((tag) => tags.includes(tag))) return false;
  }

  return true;
}

function normalizeFilters(params) {
  const selectedTag = normalizeText(params.selectedTag || params.tag);
  const healthCertStatus = normalizeText(params.healthCertStatus || params.healthCert);
  return {
    selectedTag,
    healthCertStatus,
    searchKeywords: splitKeywords(params.searchText || params.keyword || params.search),
    street: normalizeAllText(params.street || params.selectedStreet),
    ageMin: Number(params.ageMin || params.selectedAgeMin || 0) || 0,
    ageMax: Number(params.ageMax || params.selectedAgeMax || 0) || 0,
    kaTags: Array.isArray(params.kaTags || params.selectedKaTags)
      ? (params.kaTags || params.selectedKaTags).filter(Boolean)
      : [],
  };
}

function buildWhere(params, openid) {
  const where = {};
  const restrictOpenid = normalizeText(params.creatorOpenid || openid);

  if (params.filterOwn) {
    if (!restrictOpenid) return null;
    where.creatorUserId = restrictOpenid;
  }

  const province = normalizeText(params.province || params.selectedProvince);
  const city = normalizeText(params.city || params.selectedCity);
  const district = normalizeText(params.district || params.selectedDistrict);

  if (province && province !== ALL_PROVINCES) where.province = province;
  if (city && city !== ALL_CITIES) where.city = city;
  if (district && district !== ALL_DISTRICTS) where.district = district;

  const filters = normalizeFilters(params);
  if (params.status === 'hired' || params.hired || params.selectedHired || filters.selectedTag === 'hired') {
    where.hired = true;
  } else if (params.status === 'idle') {
    where.hired = false;
  }
  if (filters.selectedTag === 'blacklist') where.blacklisted = true;
  if (filters.selectedTag === 'quality') where.quality = true;
  if (filters.healthCertStatus) where['healthCert.status'] = filters.healthCertStatus;

  return where;
}

function normalizeSort(params) {
  const sort = normalizeText(params.sort || params.sortMode);
  const sortIndex = Number(params.sortIndex);
  if (sort === 'sn_desc' || sortIndex === 1) return { field: 'sn', order: 'desc' };
  if (sort === 'province_asc' || sortIndex === 2) return { field: 'province', order: 'asc' };
  if (sort === 'province_desc' || sortIndex === 3) return { field: 'province', order: 'desc' };
  if (sort === 'updated_desc') return { field: 'updatedAt', order: 'desc' };
  if (sort === 'created_desc') return { field: 'createdAt', order: 'desc' };
  return { field: 'sn', order: 'asc' };
}

function applySort(items, params) {
  const sort = normalizeSort(params);
  const direction = sort.order === 'desc' ? -1 : 1;
  return items.sort((a, b) => {
    const av = a[sort.field];
    const bv = b[sort.field];
    if (sort.field === 'province') {
      return String(av || '').localeCompare(String(bv || ''), 'zh') * direction;
    }
    const an = Number(av || 0);
    const bn = Number(bv || 0);
    if (an !== bn) return (an - bn) * direction;
    return Number(a.id || 0) - Number(b.id || 0);
  });
}

async function fetchAllByWhere(where, params) {
  const countResult = await db.collection(COLLECTION).where(where).count();
  const total = countResult.total || 0;
  if (total === 0) return [];

  const tasks = [];
  for (let offset = 0; offset < total; offset += DB_LIMIT) {
    tasks.push(db.collection(COLLECTION).where(where).skip(offset).limit(DB_LIMIT).get());
  }
  const results = await Promise.all(tasks);
  let items = [];
  results.forEach((r) => { items = items.concat(r.data || []); });
  return applySort(items, params);
}

async function fetchPageByWhere(where, params, page, pageSize) {
  const sort = normalizeSort(params);
  const skip = (page - 1) * pageSize;
  const countResult = await db.collection(COLLECTION).where(where).count();
  const total = countResult.total || 0;
  if (total === 0) return { items: [], total };

  let query = db.collection(COLLECTION).where(where).orderBy(sort.field, sort.order);
  if (sort.field !== 'id') query = query.orderBy('id', 'asc');
  try {
    const res = await query.skip(skip).limit(pageSize).get();
    return { items: res.data || [], total };
  } catch (err) {
    console.warn('ordered page query failed, fallback to in-memory paging:', err.message);
    const items = await fetchAllByWhere(where, params);
    return { items: items.slice(skip, skip + pageSize), total: items.length };
  }
}

async function getDoc(numericId) {
  const id = Number(numericId);
  if (!id) return null;
  const res = await db.collection(COLLECTION).where({ id }).limit(1).get();
  return res.data[0] || null;
}

async function listChannels(data, openid) {
  const params = data || {};
  const page = toPositiveInt(params.page, 1);
  const pageSize = Math.min(toPositiveInt(params.pageSize, DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
  const where = buildWhere(params, openid);
  if (!where) {
    return { success: true, data: [], total: 0, page, pageSize, hasMore: false };
  }

  const filters = normalizeFilters(params);
  const requiresMemoryFilter = filters.searchKeywords.length > 0
    || !!filters.street
    || !!filters.ageMin
    || !!filters.ageMax
    || filters.kaTags.length > 0;

  if (requiresMemoryFilter) {
    const allItems = await fetchAllByWhere(where, params);
    const filtered = allItems.filter((item) => matchesClientOnlyFilters(item, filters));
    const start = (page - 1) * pageSize;
    const pageItems = filtered.slice(start, start + pageSize);
    return {
      success: true,
      data: pageItems,
      total: filtered.length,
      page,
      pageSize,
      hasMore: start + pageItems.length < filtered.length,
    };
  }

  const { items, total } = await fetchPageByWhere(where, params, page, pageSize);
  return {
    success: true,
    data: items,
    total,
    page,
    pageSize,
    hasMore: page * pageSize < total,
  };
}

async function listAllChannels(data, openid) {
  const params = { ...(data || {}), pageSize: EXPORT_PAGE_SIZE };
  const pageSize = EXPORT_PAGE_SIZE;
  let page = 1;
  let all = [];
  let total = 0;

  while (true) {
    const result = await listChannels({ ...params, page, pageSize }, openid);
    if (!result.success) return result;
    const chunk = result.data || [];
    all = all.concat(chunk);
    total = result.total || all.length;
    if (!result.hasMore || chunk.length === 0) break;
    page += 1;
    if (page > 1000) return { success: false, message: 'Too many pages' };
  }

  return { success: true, data: all, total, page: 1, pageSize: all.length, hasMore: false };
}

async function getStats(data, openid) {
  const params = data || {};
  const where = buildWhere(params, openid);
  if (!where) {
    return {
      success: true,
      stats: { total: 0, hired: 0, quality: 0, provinces: 0, avgAge: '-', ageCount: 0 },
    };
  }

  const [totalRes, hiredRes, qualityRes] = await Promise.all([
    db.collection(COLLECTION).where(where).count(),
    db.collection(COLLECTION).where({ ...where, hired: true }).count(),
    db.collection(COLLECTION).where({ ...where, quality: true }).count(),
  ]);

  const total = totalRes.total || 0;
  const provinceSet = new Set();
  let ageSum = 0;
  let ageCount = 0;

  for (let offset = 0; offset < total; offset += DB_LIMIT) {
    const res = await db.collection(COLLECTION)
      .where(where)
      .field({ province: true, age: true })
      .skip(offset)
      .limit(DB_LIMIT)
      .get();
    (res.data || []).forEach((item) => {
      if (item.province) provinceSet.add(item.province);
      const age = Number(item.age);
      if (age > 0) {
        ageSum += age;
        ageCount += 1;
      }
    });
    if ((res.data || []).length < DB_LIMIT) break;
  }

  return {
    success: true,
    stats: {
      total,
      hired: hiredRes.total || 0,
      quality: qualityRes.total || 0,
      provinces: provinceSet.size,
      avgAge: ageCount ? Math.round(ageSum / ageCount) : '-',
      ageCount,
    },
  };
}

async function getFilterOptions(data, openid) {
  const where = buildWhere(data || {}, openid);
  if (!where) return { success: true, kaTags: [] };

  const countResult = await db.collection(COLLECTION).where(where).count();
  const total = countResult.total || 0;
  const kaTagSet = new Set();

  for (let offset = 0; offset < total; offset += DB_LIMIT) {
    const res = await db.collection(COLLECTION)
      .where(where)
      .field({ kaTags: true })
      .skip(offset)
      .limit(DB_LIMIT)
      .get();
    (res.data || []).forEach((item) => {
      const tags = Array.isArray(item.kaTags) ? item.kaTags : [];
      tags.forEach((tag) => {
        if (tag) kaTagSet.add(tag);
      });
    });
    if ((res.data || []).length < DB_LIMIT) break;
  }

  return {
    success: true,
    kaTags: Array.from(kaTagSet).sort(),
  };
}

async function getRecord(data, options = {}) {
  const doc = await getDoc(data && data.id);
  if (!doc) return { success: false, message: '记录不存在' };
  if (!options.canViewAll && options.openid && doc.creatorUserId !== options.openid) {
    return { success: false, message: '只能查看自己创建的内容' };
  }
  return { success: true, data: doc };
}

async function getNextSn(data, openid) {
  const params = data || {};
  const province = normalizeText(params.province);
  if (!province) return { success: false, message: '请选择省份' };

  const where = { province };
  if (params.filterOwn && openid) where.creatorUserId = openid;

  try {
    const res = await db.collection(COLLECTION)
      .where(where)
      .orderBy('sn', 'desc')
      .limit(1)
      .get();
    const maxSn = res.data && res.data[0] ? Number(res.data[0].sn || 0) : 0;
    return { success: true, sn: maxSn + 1 };
  } catch (err) {
    const countResult = await db.collection(COLLECTION).where(where).count();
    const total = countResult.total || 0;
    let maxSn = 0;
    for (let offset = 0; offset < total; offset += DB_LIMIT) {
      const res = await db.collection(COLLECTION)
        .where(where)
        .field({ sn: true })
        .skip(offset)
        .limit(DB_LIMIT)
        .get();
      (res.data || []).forEach((item) => {
        maxSn = Math.max(maxSn, Number(item.sn || 0));
      });
      if ((res.data || []).length < DB_LIMIT) break;
    }
    return { success: true, sn: maxSn + 1 };
  }
}

function buildEditableData(data) {
  const updateData = {};
  [
    'name', 'province', 'city', 'district', 'street', 'phone', 'wechat', 'age',
    'remark', 'kaTags', 'baseSalary', 'blacklisted', 'quality',
  ].forEach((field) => {
    if (data[field] !== undefined) updateData[field] = data[field];
  });
  updateData.updatedAt = Date.now();
  return updateData;
}

async function addRecord(data, openid, options = {}) {
  const payload = data || {};
  const name = normalizeText(payload.name);
  if (!name) {
    return { success: false, message: '请输入姓名' };
  }
  const phone = normalizePhone(payload.phone);

  if (phone) {
    const existing = await db.collection(COLLECTION).where({ phone }).limit(1).get();
    if (existing.data.length > 0) {
      const doc = existing.data[0];
      if (!options.canMergeAny && doc.creatorUserId !== openid) {
        return { success: false, message: '该手机号已存在，只能合并自己创建的记录' };
      }
      const updateData = buildEditableData({ ...payload, phone });
      await db.collection(COLLECTION).doc(doc._id).update({ data: updateData });
      return { success: true, _id: doc._id, id: doc.id, merged: true };
    }
  }

  const now = Date.now();
  const record = {
    id: now,
    sn: payload.sn || 0,
    name,
    province: payload.province || '',
    city: payload.city || '',
    district: payload.district || '',
    street: payload.street || '',
    phone,
    wechat: payload.wechat || '',
    age: payload.age || '',
    remark: payload.remark || '',
    baseSalary: payload.baseSalary || '',
    blacklisted: payload.blacklisted || false,
    quality: payload.quality || false,
    kaTags: payload.kaTags || [],
    healthCert: { status: 'none' },
    hired: false,
    hiredBy: '',
    hiredAt: '',
    likes: [],
    comments: [],
    hireHistory: [],
    recorderUserId: payload.recorderUserId || openid,
    recorderRealName: payload.recorderRealName || payload.recorderName || payload.realName || '',
    recorderNickname: payload.recorderNickname || '',
    recorderDepartment: payload.recorderDepartment || payload.recorderChannelDepartment || payload.department || '',
    recorderChannelDepartment: payload.recorderChannelDepartment || payload.recorderDepartment || payload.department || '',
    recorderPosition: payload.recorderPosition || '',
    recorderProvince: payload.recorderProvince || '',
    recorderCity: payload.recorderCity || '',
    recorderDistrict: payload.recorderDistrict || '',
    creatorUserId: openid,
    createdAt: now,
    updatedAt: now,
  };
  const res = await db.collection(COLLECTION).add({ data: record });
  return { success: true, _id: res._id, id: record.id, merged: false };
}

async function updateRecord(data, openid, options = {}) {
  const doc = await getDoc(data && data.id);
  if (!doc) return { success: false, message: '记录不存在' };
  if (!options.canEditAny && doc.creatorUserId !== openid) {
    return { success: false, message: '只能编辑自己创建的内容' };
  }

  const payload = { ...(data || {}) };
  if (payload.phone !== undefined) {
    payload.phone = normalizePhone(payload.phone);
    if (payload.phone && payload.phone !== doc.phone) {
      const exists = await db.collection(COLLECTION).where({ phone: payload.phone }).limit(1).get();
      if ((exists.data || []).some((item) => item._id !== doc._id)) {
        return { success: false, message: '该手机号已存在，不能重复录入' };
      }
    }
  }

  await db.collection(COLLECTION).doc(doc._id).update({ data: buildEditableData(payload) });
  return { success: true };
}

async function deleteRecord(data, openid, options = {}) {
  const doc = await getDoc(data && data.id);
  if (!doc) return { success: false, message: '记录不存在' };
  if (!options.canDeleteAny && doc.creatorUserId !== openid) {
    return { success: false, message: '只能删除自己创建的内容' };
  }
  await db.collection(COLLECTION).doc(doc._id).remove();
  return { success: true };
}

module.exports = {
  getDoc,
  listChannels,
  listAllChannels,
  getStats,
  getFilterOptions,
  getRecord,
  getNextSn,
  addRecord,
  updateRecord,
  deleteRecord,
};
