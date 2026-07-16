const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;
const XLSX = require('xlsx');

const SETUP_TOKEN = process.env.CHANNEL_SETUP_TOKEN || '';

const SENSITIVE_WORDS = [
  'fuck',
  'FUCK',
  '反动',
  '色情',
  '赌博',
  '毒品',
  '枪支',
  '暴力',
  '诈骗',
  '传销',
  '法轮功',
];

const publicActions = [
  'sendPhoneCode',
  'verifyPhoneCode',
  'whitelistCheck',
  'whitelistApply',
  'authCheck',
  'authInit',
  'deleteAccount',
];

const actionPermissions = {
  getRecord: ['admin', 'viewer'],
  authAddUser: ['admin'],
  authRemoveUser: ['admin'],
  authListUsers: ['admin'],
  batchDelete: ['admin'],
  adminTaskSummary: ['admin'],
  healthCertPendingList: ['admin'],
  healthCertReview: ['admin'],
  whitelistApplicationList: ['admin'],
  whitelistApplicationApprove: ['admin'],
  whitelistApplicationReject: ['admin'],
  mapConfigCheck: ['admin'],
};

module.exports = {
  cloud,
  db,
  _,
  XLSX,
  SETUP_TOKEN,
  SENSITIVE_WORDS,
  publicActions,
  actionPermissions,
};
