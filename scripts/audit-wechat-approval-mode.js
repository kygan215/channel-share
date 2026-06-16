const fs = require('fs');
const path = require('path');

const root = process.cwd();
const pagesRoot = path.join(root, 'miniprogram', 'pages');
const settingsJs = path.join(pagesRoot, 'settings', 'settings.js');
const settingsWxml = path.join(pagesRoot, 'settings', 'settings.wxml');
const indexJs = path.join(pagesRoot, 'index', 'index.js');
const indexWxml = path.join(pagesRoot, 'index', 'index.wxml');

const findings = [];

function posix(file) {
  return file.split(path.sep).join('/');
}

function rel(file) {
  return posix(path.relative(root, file));
}

function walk(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) walk(file, predicate, out);
    else if (!predicate || predicate(file)) out.push(file);
  }
  return out;
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

function add(file, text, index, message) {
  findings.push({
    file: rel(file),
    line: lineOf(text, index),
    message,
  });
}

function assertNoPageSmsEntry() {
  const forbidden = [
    { re: /手机号验证码登录/g, message: 'page still shows phone-code login copy' },
    { re: /短信验证码/g, message: 'page still shows SMS-code copy' },
    { re: /发送验证码/g, message: 'page still shows send-code copy' },
    { re: /\bsendSmsCode\b/g, message: 'page still binds sendSmsCode' },
    { re: /\bverifyPhoneCodeLogin\b/g, message: 'page still binds verifyPhoneCodeLogin' },
    { re: /\bsmsCode\b/g, message: 'page still references smsCode state' },
    { re: /\bsmsButtonText\b/g, message: 'page still references smsButtonText state' },
    { re: /\bsendPhoneCode\b/g, message: 'page still imports/calls sendPhoneCode' },
    { re: /\bverifyPhoneCode\b/g, message: 'page still imports/calls verifyPhoneCode' },
  ];

  for (const file of walk(pagesRoot, f => /\.(js|wxml)$/.test(f))) {
    const text = read(file);
    for (const rule of forbidden) {
      rule.re.lastIndex = 0;
      let match;
      while ((match = rule.re.exec(text))) {
        add(file, text, match.index, rule.message);
      }
    }
  }
}

function assertRequiredCopy() {
  const checks = [
    {
      file: settingsWxml,
      snippets: ['微信快捷登录', '管理员审批', '申请加入授权名单'],
    },
    {
      file: indexWxml,
      snippets: ['请先登录并申请授权', '登录 / 申请授权'],
    },
    {
      file: settingsJs,
      snippets: ["loginMethod: 'wechat'", "loginMethod: 'wechat'"],
    },
    {
      file: indexJs,
      snippets: ['请先登录并提交授权申请'],
    },
  ];

  for (const check of checks) {
    const text = read(check.file);
    for (const snippet of check.snippets) {
      if (!text.includes(snippet)) {
        findings.push({
          file: rel(check.file),
          line: 1,
          message: `missing required approval-mode snippet: ${snippet}`,
        });
      }
    }
  }
}

function main() {
  assertNoPageSmsEntry();
  assertRequiredCopy();

  if (findings.length) {
    console.log('Wechat approval mode audit failed');
    for (const item of findings) {
      console.log(`- ${item.file}:${item.line}: ${item.message}`);
    }
    process.exit(1);
  }

  console.log('wechat approval mode audit ok');
}

main();
