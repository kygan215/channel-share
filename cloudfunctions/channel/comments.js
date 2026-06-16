const { db, SENSITIVE_WORDS } = require('./constants');
const { getDoc } = require('./records');

const COLLECTION = 'channels';

function hasSensitiveWord(text) {
  return SENSITIVE_WORDS.some((word) => text.indexOf(word) !== -1);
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

async function toggleLike(data, openid) {
  const id = Number(data && data.id);
  if (!id) return { success: false, message: '记录ID无效' };

  return await runRecordTransaction(id, async (doc, ref) => {
    const likes = Array.isArray(doc.likes) ? [...doc.likes] : [];
    const idx = likes.indexOf(openid);
    let liked = false;
    if (idx !== -1) {
      likes.splice(idx, 1);
    } else {
      likes.push(openid);
      liked = true;
    }

    await ref.update({ data: { likes, updatedAt: Date.now() } });
    return { success: true, liked, count: likes.length };
  });
}

async function addComment(data, openid, options = {}) {
  const payload = data || {};
  const id = Number(payload.id);
  const content = String(payload.content || '').trim();
  const nickname = String(payload.nickname || '匿名用户').trim() || '匿名用户';
  const time = payload.time || new Date().toLocaleString('zh-CN');

  if (!id) return { success: false, message: '记录ID无效' };
  if (!content) return { success: false, message: '备注不能为空' };
  if (content.length > 500) return { success: false, message: '备注不能超过500字' };
  if (hasSensitiveWord(content)) return { success: false, message: '备注包含敏感词，请修改后提交' };

  return await runRecordTransaction(id, async (doc, ref) => {
    if (!options.canCommentAny && doc.creatorUserId !== openid) {
      return { success: false, message: '只能给自己添加的记录备注' };
    }

    const comments = Array.isArray(doc.comments) ? [...doc.comments] : [];
    const comment = {
      id: Date.now(),
      userId: openid,
      nickname,
      content,
      time,
      createdAt: Date.now(),
    };
    comments.push(comment);

    await ref.update({ data: { comments, updatedAt: Date.now() } });
    return { success: true, comment };
  });
}

async function deleteComment(data, openid, options = {}) {
  const payload = data || {};
  const id = Number(payload.id);
  const commentId = Number(payload.commentId);

  if (!id || !commentId) return { success: false, message: '参数无效' };

  return await runRecordTransaction(id, async (doc, ref) => {
    const comments = Array.isArray(doc.comments) ? doc.comments : [];
    const target = comments.find((comment) => Number(comment.id) === commentId);
    if (!target) return { success: false, message: '备注不存在' };
    if (!options.canDeleteAny && doc.creatorUserId !== openid) {
      return { success: false, message: '只能删除自己记录里的备注' };
    }
    if (!options.canDeleteAny && target.userId !== openid) {
      return { success: false, message: '只能删除自己的备注' };
    }

    const nextComments = comments.filter((comment) => Number(comment.id) !== commentId);
    await ref.update({ data: { comments: nextComments, updatedAt: Date.now() } });
    return { success: true };
  });
}

module.exports = {
  toggleLike,
  addComment,
  deleteComment,
};
