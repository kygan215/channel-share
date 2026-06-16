const { db } = require('./constants');
const { getDoc } = require('./records');

const COLLECTION = 'channels';
const DB_LIMIT = 100;

function todayString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function runRecordTransaction(recordId, handler) {
  const baseDoc = await getDoc(recordId);
  if (!baseDoc) return { success: false, message: '记录不存在' };

  if (typeof db.runTransaction === 'function') {
    return await db.runTransaction(async (transaction) => {
      const ref = transaction.collection(COLLECTION).doc(baseDoc._id);
      const res = await ref.get();
      const doc = res.data || null;
      if (!doc) return { success: false, message: '记录不存在' };
      return await handler(doc, ref);
    });
  }

  return await handler(baseDoc, db.collection(COLLECTION).doc(baseDoc._id));
}

async function hirePromoter(data, openid) {
  const payload = data || {};
  const id = Number(payload.id);
  const hiredBy = String(payload.hiredBy || '').trim();
  const start = payload.hireStartDate || todayString();
  const end = payload.hireEndDate || start;

  if (!id) return { success: false, message: '记录ID无效' };
  if (!hiredBy) return { success: false, message: '请填写聘用人' };
  if (end < start) return { success: false, message: '结束日期不能早于开始日期' };

  return await runRecordTransaction(id, async (doc, ref) => {
    if (doc.hired) {
      return { success: false, message: '该促销员当前已在岗，请先解聘后再重新聘用' };
    }

    const hireHistory = Array.isArray(doc.hireHistory) ? [...doc.hireHistory] : [];
    const history = {
      id: Date.now(),
      hiredBy,
      hiredByUserId: openid,
      hiredAt: start,
      hireStartDate: start,
      hireEndDate: end,
      unhireAt: '',
      unhireBy: '',
      comment: '',
    };
    hireHistory.push(history);

    await ref.update({
      data: {
        hired: true,
        hiredBy,
        hiredAt: start,
        hireStartDate: start,
        hireEndDate: end,
        hireHistory,
        updatedAt: Date.now(),
      },
    });

    return { success: true, hireHistory: history };
  });
}

async function unhirePromoter(data, openid) {
  const payload = data || {};
  const id = Number(payload.id);
  const comment = String(payload.comment || '').trim();
  const unhireBy = String(payload.unhireBy || '').trim() || '未知用户';
  const date = todayString();

  if (!id) return { success: false, message: '记录ID无效' };
  if (!comment) return { success: false, message: '请填写解聘备注' };

  return await runRecordTransaction(id, async (doc, ref) => {
    if (!doc.hired) {
      return { success: false, message: '该促销员当前不在岗' };
    }

    const hireHistory = Array.isArray(doc.hireHistory) ? [...doc.hireHistory] : [];
    if (hireHistory.length > 0) {
      const last = { ...hireHistory[hireHistory.length - 1] };
      if (!last.unhireAt) {
        last.unhireAt = date;
        last.unhireBy = unhireBy;
        last.unhireByUserId = openid;
        last.comment = comment;
        hireHistory[hireHistory.length - 1] = last;
      }
    }

    const comments = Array.isArray(doc.comments) ? [...doc.comments] : [];
    comments.push({
      id: Date.now(),
      userId: openid,
      nickname: unhireBy,
      content: comment,
      time: new Date().toLocaleString('zh-CN'),
      type: 'unhire',
      createdAt: Date.now(),
    });

    await ref.update({
      data: {
        hired: false,
        hiredBy: '',
        hiredAt: '',
        hireStartDate: '',
        hireEndDate: '',
        hireHistory,
        comments,
        updatedAt: Date.now(),
      },
    });

    return { success: true };
  });
}

async function expireOne(doc, date) {
  const hireHistory = Array.isArray(doc.hireHistory) ? [...doc.hireHistory] : [];
  if (hireHistory.length > 0) {
    const last = { ...hireHistory[hireHistory.length - 1] };
    if (!last.unhireAt) {
      last.unhireAt = date;
      last.unhireBy = '系统自动';
      last.comment = last.comment || '聘用到期自动解聘';
      hireHistory[hireHistory.length - 1] = last;
    }
  }

  await db.collection(COLLECTION).doc(doc._id).update({
    data: {
      hired: false,
      hiredBy: '',
      hiredAt: '',
      hireStartDate: '',
      hireEndDate: '',
      hireHistory,
      updatedAt: Date.now(),
      autoExpiredAt: Date.now(),
    },
  });
}

async function autoExpireHired() {
  const date = todayString();
  let scanned = 0;
  let count = 0;
  let offset = 0;
  const expired = [];

  while (true) {
    const res = await db.collection(COLLECTION).where({ hired: true }).skip(offset).limit(DB_LIMIT).get();
    const rows = res.data || [];
    if (rows.length === 0) break;
    scanned += rows.length;

    for (const doc of rows) {
      if (!doc.hireEndDate || doc.hireEndDate >= date) continue;
      expired.push(doc);
    }

    if (rows.length < DB_LIMIT) break;
    offset += DB_LIMIT;
  }

  for (const doc of expired) {
    await expireOne(doc, date);
    count += 1;
  }

  return { success: true, count, scanned };
}

module.exports = {
  hirePromoter,
  unhirePromoter,
  autoExpireHired,
};
