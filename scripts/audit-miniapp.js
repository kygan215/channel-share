const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = process.cwd();
const miniprogramRoot = path.join(root, 'miniprogram');
const cloudfunctionsRoot = path.join(root, 'cloudfunctions');
const channelRoot = path.join(cloudfunctionsRoot, 'channel');
const scriptsRoot = path.join(root, 'scripts');

const args = new Set(process.argv.slice(2));
const strict = args.has('--strict');
const jsonOutput = args.has('--json');
const noFail = args.has('--no-fail');

const findings = [];
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const FAIL_SEVERITIES = strict
  ? new Set(['critical', 'high', 'medium', 'low'])
  : new Set(['critical', 'high']);

function posixPath(file) {
  return file.split(path.sep).join('/');
}

function rel(file) {
  return posixPath(path.relative(root, file));
}

function normalizePath(file) {
  return path.normalize(file);
}

function walk(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory() && ['.git', 'node_modules', 'miniprogram_npm'].includes(name)) continue;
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

function addFinding(severity, type, file, message, hint, line) {
  const item = {
    severity,
    type,
    file: file ? rel(file) : '',
    message,
  };
  if (line) item.line = line;
  if (hint) item.hint = hint;
  findings.push(item);
}

function addAtIndex(severity, type, file, text, index, message, hint) {
  addFinding(severity, type, file, message, hint, lineOf(text, index));
}

function parseJsonFile(file) {
  try {
    return JSON.parse(read(file));
  } catch (err) {
    addFinding('critical', 'json', file, err.message);
    return null;
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizePageUrl(url) {
  const clean = String(url || '').split('?')[0].replace(/^\/+/, '');
  if (!clean) return '';
  return clean.endsWith('.js') ? clean.slice(0, -3) : clean;
}

function hasFileWithExt(base, exts) {
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of exts) {
    const file = `${base}${ext}`;
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return '';
}

function resolveLocalRequire(fromFile, request) {
  const base = normalizePath(path.resolve(path.dirname(fromFile), request));
  const direct = hasFileWithExt(base, ['', '.js', '.json']);
  if (direct) return direct;
  if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
    const pkgFile = path.join(base, 'package.json');
    if (fs.existsSync(pkgFile)) {
      const pkg = parseJsonFile(pkgFile);
      if (pkg && pkg.main) {
        const mainFile = hasFileWithExt(path.join(base, pkg.main), ['', '.js', '.json']);
        if (mainFile) return mainFile;
      }
    }
    return hasFileWithExt(path.join(base, 'index'), ['.js', '.json']);
  }
  return '';
}

function checkJsSyntax() {
  const jsFiles = [
    ...walk(miniprogramRoot, f => f.endsWith('.js')),
    ...walk(cloudfunctionsRoot, f => f.endsWith('.js')),
    ...walk(scriptsRoot, f => f.endsWith('.js')),
  ];

  for (const file of jsFiles) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) {
      addFinding('critical', 'js-syntax', file, (result.stderr || result.stdout || '').trim());
    }
  }
}

function checkJson() {
  const jsonFiles = [
    ...walk(miniprogramRoot, f => f.endsWith('.json')),
    ...walk(cloudfunctionsRoot, f => f.endsWith('.json')),
    path.join(root, 'package.json'),
    path.join(root, 'project.config.json'),
  ].filter(file => fs.existsSync(file));

  for (const file of jsonFiles) parseJsonFile(file);
}

function getPageObjectMethods(jsText) {
  const pageMatch = jsText.match(/Page\s*\(\s*\{([\s\S]*)\}\s*\)\s*;?\s*$/);
  const body = pageMatch ? pageMatch[1] : jsText;
  const methods = new Set();
  const patterns = [
    /(?:^|[\n\r]\s*)(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g,
    /(?:^|[\n\r]\s*)([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?function\s*\(/g,
    /(?:^|[\n\r]\s*)([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?\([^)]*\)\s*=>/g,
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(body))) methods.add(match[1]);
  }
  return methods;
}

function checkWxmlBindings() {
  const eventRe = /\b(?:bind|catch)(?::)?[A-Za-z][\w-]*\s*=\s*"([^"]*)"/g;
  for (const wxml of walk(path.join(miniprogramRoot, 'pages'), f => f.endsWith('.wxml'))) {
    const js = wxml.replace(/\.wxml$/, '.js');
    if (!fs.existsSync(js)) {
      addFinding('critical', 'page-js', wxml, 'missing sibling .js');
      continue;
    }
    const methods = getPageObjectMethods(read(js));
    const text = read(wxml);
    let match;
    while ((match = eventRe.exec(text))) {
      const handler = match[1].trim();
      if (!handler || handler === 'true' || handler === 'false') continue;
      if (handler.includes('{{') || handler.includes('.') || handler.includes('(')) continue;
      if (!/^[A-Za-z_$][\w$]*$/.test(handler)) continue;
      if (!methods.has(handler)) {
        addAtIndex(
          'critical',
          'wxml-binding',
          wxml,
          text,
          match.index,
          `handler "${handler}" is not defined in ${path.basename(js)}`,
        );
      }
    }
  }
}

function checkAppPaths() {
  const appFile = path.join(miniprogramRoot, 'app.json');
  const app = parseJsonFile(appFile);
  if (!app) return;

  const pages = new Set(asArray(app.pages));
  if (pages.size === 0) {
    addFinding('critical', 'app-pages', appFile, 'app.json has no pages configured');
  }

  for (const page of pages) {
    for (const ext of ['js', 'json', 'wxml', 'wxss']) {
      const file = path.join(miniprogramRoot, `${page}.${ext}`);
      if (!fs.existsSync(file)) {
        addFinding('critical', 'app-page', appFile, `${page}.${ext} does not exist`);
      }
    }
  }

  const pageDirs = walk(path.join(miniprogramRoot, 'pages'), f => f.endsWith('.js'))
    .map(file => posixPath(path.relative(miniprogramRoot, file)).replace(/\.js$/, ''));
  for (const page of pageDirs) {
    if (!pages.has(page)) {
      addFinding('low', 'orphan-page', path.join(miniprogramRoot, `${page}.js`), 'page exists but is not listed in app.json pages');
    }
  }

  for (const item of asArray(app.tabBar && app.tabBar.list)) {
    if (!pages.has(item.pagePath)) {
      addFinding('critical', 'tabbar', appFile, `tab page ${item.pagePath} is not listed in pages`);
    }
    for (const key of ['iconPath', 'selectedIconPath']) {
      const icon = path.join(miniprogramRoot, item[key] || '');
      if (!item[key] || !fs.existsSync(icon)) {
        addFinding('critical', 'tabbar-icon', appFile, `${key} missing: ${item[key] || '(empty)'}`);
      }
    }
  }

  if (app.sitemapLocation) {
    const sitemap = path.join(miniprogramRoot, app.sitemapLocation);
    if (!fs.existsSync(sitemap)) addFinding('medium', 'sitemap', appFile, `sitemapLocation does not exist: ${app.sitemapLocation}`);
  }

  const privateInfos = asArray(app.requiredPrivateInfos);
  if (privateInfos.some(item => item === 'getLocation' || item === 'chooseLocation')) {
    const locationDesc = app.permission
      && app.permission['scope.userLocation']
      && app.permission['scope.userLocation'].desc;
    if (!locationDesc) {
      addFinding('medium', 'privacy-permission', appFile, 'location private info is required but scope.userLocation.desc is missing');
    }
  }

  const appJs = path.join(miniprogramRoot, 'app.js');
  if (fs.existsSync(appJs)) {
    const text = read(appJs);
    if (!/wx\.cloud\.init\s*\(/.test(text)) {
      addFinding('high', 'cloud-init', appJs, 'wx.cloud.init() was not found; cloud functions may fail in the mini program');
    }
  }
}

function checkNavigation() {
  const appFile = path.join(miniprogramRoot, 'app.json');
  const app = parseJsonFile(appFile);
  if (!app) return;
  const pages = new Set(asArray(app.pages));
  const navRe = /wx\.(?:navigateTo|redirectTo|switchTab|reLaunch)\s*\(\s*\{[\s\S]*?url\s*:\s*([`'"])(.*?)\1/g;

  for (const js of walk(path.join(miniprogramRoot, 'pages'), f => f.endsWith('.js'))) {
    const text = read(js);
    let match;
    while ((match = navRe.exec(text))) {
      const rawUrl = match[2];
      if (rawUrl.includes('${')) continue;
      const page = normalizePageUrl(rawUrl);
      if (page && !pages.has(page)) {
        addAtIndex('critical', 'navigation', js, text, match.index, `${rawUrl} is not in app.json pages`);
      }
    }
  }
}

function extractStringArray(text, name) {
  const re = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*;`);
  const match = text.match(re);
  if (!match) return new Set();
  return new Set([...match[1].matchAll(/['"]([A-Za-z0-9_]+)['"]/g)].map(m => m[1]));
}

function extractActionPermissionKeys(text) {
  const match = text.match(/const\s+actionPermissions\s*=\s*\{([\s\S]*?)\}\s*;/);
  if (!match) return new Set();
  return new Set([...match[1].matchAll(/(?:^|[\s,])([A-Za-z0-9_]+)\s*:/g)].map(m => m[1]));
}

function collectCloudActions() {
  const actions = new Set();
  const indexFile = path.join(channelRoot, 'index.js');
  if (!fs.existsSync(indexFile)) return actions;
  const text = read(indexFile);
  for (const match of text.matchAll(/case\s+['"]([A-Za-z0-9_]+)['"]/g)) actions.add(match[1]);
  for (const match of text.matchAll(/action\s*={2,3}\s*['"]([A-Za-z0-9_]+)['"]/g)) actions.add(match[1]);
  for (const action of extractStringArray(text, 'memberActions')) actions.add(action);
  return actions;
}

function collectFrontendActions() {
  const actions = [];
  const actionRe = /action\s*:\s*['"]([A-Za-z0-9_]+)['"]/g;
  for (const js of walk(miniprogramRoot, f => f.endsWith('.js'))) {
    const text = read(js);
    let match;
    while ((match = actionRe.exec(text))) {
      actions.push({ action: match[1], file: js, line: lineOf(text, match.index) });
    }
  }
  return actions;
}

function checkCloudActions() {
  const routed = collectCloudActions();
  const frontendActions = collectFrontendActions();
  for (const item of frontendActions) {
    if (!routed.has(item.action)) {
      addFinding(
        'critical',
        'cloud-action',
        item.file,
        `action "${item.action}" has no route in cloudfunctions/channel/index.js`,
        undefined,
        item.line,
      );
    }
  }

  const constantsFile = path.join(channelRoot, 'constants.js');
  if (!fs.existsSync(constantsFile)) return;
  const constantsText = read(constantsFile);
  const publicActions = extractStringArray(constantsText, 'publicActions');
  const permissionKeys = extractActionPermissionKeys(constantsText);

  for (const action of permissionKeys) {
    if (!routed.has(action)) {
      addFinding('medium', 'permission-route', constantsFile, `actionPermissions contains "${action}" but index.js does not route it`);
    }
  }

  const allowedPublic = new Set([
    'sendPhoneCode',
    'verifyPhoneCode',
    'whitelistCheck',
    'whitelistApply',
    'authCheck',
    'authInit',
    'deleteAccount',
  ]);
  for (const action of publicActions) {
    if (!routed.has(action)) {
      addFinding('medium', 'public-route', constantsFile, `public action "${action}" is not routed in index.js`);
    }
    if (!allowedPublic.has(action)) {
      addFinding('high', 'public-action', constantsFile, `sensitive-looking action "${action}" is public`);
    }
  }

}

function parseLocalRequires(file) {
  const text = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const requires = [];
  const re = /require\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;
  let match;
  while ((match = re.exec(text))) {
    requires.push({ request: match[2], line: lineOf(text, match.index), index: match.index });
  }
  return requires;
}

function checkLocalRequires() {
  const jsFiles = [
    ...walk(miniprogramRoot, f => f.endsWith('.js')),
    ...walk(cloudfunctionsRoot, f => f.endsWith('.js')),
    ...walk(scriptsRoot, f => f.endsWith('.js')),
  ];
  for (const file of jsFiles) {
    for (const item of parseLocalRequires(file)) {
      if (!resolveLocalRequire(file, item.request)) {
        addFinding('critical', 'require', file, `local require cannot be resolved: ${item.request}`, undefined, item.line);
      }
    }
  }
}

function collectCloudFunctionNames() {
  const names = new Set();
  if (!fs.existsSync(cloudfunctionsRoot)) return names;
  for (const name of fs.readdirSync(cloudfunctionsRoot)) {
    const dir = path.join(cloudfunctionsRoot, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    if (fs.existsSync(path.join(dir, 'index.js'))) names.add(name);
  }
  return names;
}

function checkCloudFunctionCalls() {
  const known = collectCloudFunctionNames();
  const callRe = /wx\.cloud\.callFunction\s*\(\s*\{[\s\S]*?name\s*:\s*(['"])([^'"]+)\1/g;
  for (const js of walk(miniprogramRoot, f => f.endsWith('.js'))) {
    const text = read(js);
    let match;
    while ((match = callRe.exec(text))) {
      const name = match[2];
      if (!known.has(name)) {
        addAtIndex('critical', 'cloud-function', js, text, match.index, `cloud function "${name}" does not exist under cloudfunctions/`);
      }
    }
  }
}

function parseExports(file) {
  const text = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const match = text.match(/module\.exports\s*=\s*\{([\s\S]*?)\}\s*;?/);
  if (!match) return new Set();
  const exports = new Set();
  for (const item of match[1].split(',')) {
    const key = item.trim().match(/^([A-Za-z_$][\w$]*)\s*(?::|$)/);
    if (key) exports.add(key[1]);
  }
  return exports;
}

function checkChannelModuleCalls() {
  const indexFile = path.join(channelRoot, 'index.js');
  if (!fs.existsSync(indexFile)) return;

  const text = read(indexFile);
  const imports = new Map();
  for (const match of text.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*['"]\.\/([^'"]+)['"]\s*\)/g)) {
    const variable = match[1];
    const file = resolveLocalRequire(indexFile, `./${match[2]}`);
    if (file) imports.set(variable, file);
  }

  const exportCache = new Map();
  for (const match of text.matchAll(/\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/g)) {
    const variable = match[1];
    const method = match[2];
    if (!imports.has(variable)) continue;
    const file = imports.get(variable);
    if (!exportCache.has(file)) exportCache.set(file, parseExports(file));
    if (!exportCache.get(file).has(method)) {
      addAtIndex(
        'critical',
        'module-export',
        indexFile,
        text,
        match.index,
        `${variable}.${method}() is called but ${rel(file)} does not export "${method}"`,
      );
    }
  }
}

function checkMojibake() {
  const mojibakeRe = /\uFFFD|閿熸枻鎷|茂驴陆/;
  const files = [
    ...walk(miniprogramRoot, f => /\.(js|json|wxml|wxss)$/.test(f)),
    ...walk(cloudfunctionsRoot, f => /\.(js|json)$/.test(f)),
    ...walk(scriptsRoot, f => /\.(js|json)$/.test(f)),
  ];
  for (const file of files) {
    if (path.resolve(file).toLowerCase() === path.resolve(__filename).toLowerCase()) continue;
    const text = read(file);
    if (mojibakeRe.test(text)) {
      addFinding('medium', 'mojibake', file, 'possible mojibake text detected');
    }
  }
}

function checkWxmlLocalImages() {
  const imageRe = /\b(?:src|icon|image)\s*=\s*"([^"]+)"/g;
  for (const wxml of walk(path.join(miniprogramRoot, 'pages'), f => f.endsWith('.wxml'))) {
    const text = read(wxml);
    let match;
    while ((match = imageRe.exec(text))) {
      const src = match[1].trim();
      if (!src || src.includes('{{') || /^(?:https?:|cloud:|data:)/.test(src)) continue;
      const file = src.startsWith('/')
        ? path.join(miniprogramRoot, src.replace(/^\/+/, ''))
        : path.resolve(path.dirname(wxml), src);
      if (!fs.existsSync(file)) {
        addAtIndex('medium', 'asset', wxml, text, match.index, `local asset does not exist: ${src}`);
      }
    }
  }
}

function checkDependencyVersions() {
  const packageFiles = [
    path.join(root, 'package.json'),
    ...walk(cloudfunctionsRoot, f => path.basename(f) === 'package.json'),
  ].filter(file => fs.existsSync(file));

  for (const file of packageFiles) {
    const pkg = parseJsonFile(file);
    if (!pkg) continue;
    const deps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };
    for (const [name, version] of Object.entries(deps)) {
      if (version === 'latest' || version === '*' || version === '') {
        addFinding(
          'medium',
          'dependency-version',
          file,
          `${name} uses an unpinned version "${version || '(empty)'}"`,
          'Pin cloud-function dependencies so production deploys are reproducible.',
        );
      }
    }
  }
}

function checkSecurityPatterns() {
  const textFiles = [
    ...walk(miniprogramRoot, f => /\.(js|json|wxml|wxss)$/.test(f)),
    ...walk(cloudfunctionsRoot, f => /\.(js|json)$/.test(f)),
    ...walk(scriptsRoot, f => /\.(js|json)$/.test(f)),
  ];

  const secretPatterns = [
    { re: /-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----/g, message: 'private key material is committed' },
    { re: /\bAKIA[0-9A-Z]{16}\b/g, message: 'AWS access key pattern found' },
    { re: /\bsk-[A-Za-z0-9_-]{20,}\b/g, message: 'OpenAI-style API key pattern found' },
    { re: /\b(?:api[_-]?key|app[_-]?secret|password)\b\s*[:=]\s*['"][^'"]{12,}['"]/gi, message: 'hard-coded credential-looking literal found' },
  ];

  for (const file of textFiles) {
    const text = read(file);
    for (const { re, message } of secretPatterns) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(text))) {
        addAtIndex('high', 'secret-scan', file, text, match.index, message, 'Move secrets to cloud-function environment variables.');
      }
    }

    const debugSwitches = [
      /TEMP_ENABLE_SMS_DEBUG_CODE\s*=\s*true/g,
      /DEBUG\s*=\s*true/g,
    ];
    for (const re of debugSwitches) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(text))) {
        addAtIndex(
          'high',
          'debug-mode',
          file,
          text,
          match.index,
          'debug mode is enabled in source',
          'Disable this before production, especially if it exposes SMS codes or auth state.',
        );
      }
    }
  }

  const whitelistFile = path.join(channelRoot, 'whitelist.js');
  if (fs.existsSync(whitelistFile)) {
    const text = read(whitelistFile);
    if (/return\s+process\.env\.(?:PHONE_CODE_SECRET|SMS_CODE_SECRET)[\s\S]{0,200}\|\|\s*['"][^'"]+['"]/.test(text)) {
      addFinding(
        'medium',
        'default-secret',
        whitelistFile,
        'SMS code hashing falls back to a hard-coded default secret',
        'Require PHONE_CODE_SECRET/SMS_CODE_SECRET in production instead of using a shared fallback.',
      );
    }
    if (/debugCode\s*:/.test(text)) {
      addFinding(
        'low',
        'debug-code-return',
        whitelistFile,
        'sendPhoneCode can return debugCode when debug SMS mode is enabled',
        'This is acceptable for local testing only; keep the high-severity debug-mode check clean before release.',
      );
    }
  }
}

function checkDataSafety() {
  const batchFile = path.join(channelRoot, 'batch.js');
  if (fs.existsSync(batchFile)) {
    const text = read(batchFile);
    if (/const\s+records\s*=\s*data\.records\s*\|\|\s*\[\]/.test(text) && !/MAX_(?:IMPORT_|BATCH_)?ROWS|records\.length\s*>\s*\d{3,}/.test(text)) {
      addFinding(
        'medium',
        'batch-limit',
        batchFile,
        'batchAdd accepts data.records without an explicit maximum row limit',
        'Add a row cap to reduce accidental huge imports or abuse.',
      );
    }
    if (/async\s+function\s+migrateFlatten[\s\S]*?\.remove\s*\(/.test(text)) {
      addFinding(
        'medium',
        'bulk-migration',
        batchFile,
        'migrateFlatten deletes and rewrites channel records',
        'Keep this admin-only and take a backup before running it in production.',
      );
    }
  }

  const xlsxFile = path.join(channelRoot, 'xlsx.js');
  if (fs.existsSync(xlsxFile)) {
    const text = read(xlsxFile);
    if (/Buffer\.from\(data\.base64,\s*['"]base64['"]\)/.test(text) && !/MAX_(?:FILE|XLSX|IMPORT)_SIZE|buffer\.length\s*>/.test(text)) {
      addFinding(
        'medium',
        'file-size-limit',
        xlsxFile,
        'parseXLSX decodes base64 without a server-side file size limit',
        'Reject oversized files before parsing to avoid memory pressure.',
      );
    }
    if (/sheet_to_json/.test(text) && !/MAX_(?:IMPORT_)?ROWS|rows\.length\s*>/.test(text)) {
      addFinding(
        'medium',
        'xlsx-row-limit',
        xlsxFile,
        'parseXLSX has no explicit maximum row limit',
        'Reject overly large spreadsheets before batch import.',
      );
    }
  }

  const recordsFile = path.join(channelRoot, 'records.js');
  if (fs.existsSync(recordsFile)) {
    const text = read(recordsFile);
    const addRecordMatch = text.match(/async\s+function\s+addRecord\s*\([\s\S]*?\n\}/);
    if (addRecordMatch && !/payload\.name|payload\.phone/.test(addRecordMatch[0].replace(/const\s+phone[\s\S]*/, ''))) {
      addFinding(
        'low',
        'record-validation',
        recordsFile,
        'addRecord appears to allow records without required name/phone checks',
        'Confirm whether empty promoter records are intentional.',
      );
    }
  }
}

function checkDangerousDbOperations() {
  for (const file of walk(cloudfunctionsRoot, f => f.endsWith('.js'))) {
    const text = read(file);
    const collectionRemoveRe = /db\.collection\s*\([^)]*\)\s*(?:\.where\s*\([^)]*\)\s*)?\.remove\s*\(/g;
    let match;
    while ((match = collectionRemoveRe.exec(text))) {
      addAtIndex(
        'high',
        'bulk-remove',
        file,
        text,
        match.index,
        'collection-level remove detected',
        'Prefer doc(_id).remove() with explicit authorization checks.',
      );
    }
  }
}

function renderTextReport() {
  const counts = Object.fromEntries(SEVERITY_ORDER.map(level => [level, 0]));
  for (const item of findings) counts[item.severity] = (counts[item.severity] || 0) + 1;

  const total = findings.length;
  console.log('Miniapp audit report');
  console.log(`Findings: ${total} | critical ${counts.critical} | high ${counts.high} | medium ${counts.medium} | low ${counts.low} | info ${counts.info}`);
  console.log(strict ? 'Mode: strict (medium/low fail)' : 'Mode: default (critical/high fail)');

  if (total === 0) {
    console.log('miniapp audit ok');
    return;
  }

  const sorted = [...findings].sort((a, b) => {
    const severityDelta = SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);
    if (severityDelta) return severityDelta;
    return `${a.file}:${a.line || 0}:${a.type}`.localeCompare(`${b.file}:${b.line || 0}:${b.type}`);
  });

  for (const severity of SEVERITY_ORDER) {
    const group = sorted.filter(item => item.severity === severity);
    if (group.length === 0) continue;
    console.log('');
    console.log(severity.toUpperCase());
    for (const item of group) {
      const where = item.file ? `${item.file}${item.line ? `:${item.line}` : ''}` : '(project)';
      console.log(`- [${item.type}] ${where}: ${item.message}`);
      if (item.hint) console.log(`  hint: ${item.hint}`);
    }
  }
}

function main() {
  checkJsSyntax();
  checkJson();
  checkAppPaths();
  checkNavigation();
  checkWxmlBindings();
  checkLocalRequires();
  checkCloudFunctionCalls();
  checkChannelModuleCalls();
  checkCloudActions();
  checkWxmlLocalImages();
  checkMojibake();
  checkDependencyVersions();
  checkSecurityPatterns();
  checkDataSafety();
  checkDangerousDbOperations();

  if (jsonOutput) {
    console.log(JSON.stringify({ findings }, null, 2));
  } else {
    renderTextReport();
  }

  const shouldFail = findings.some(item => FAIL_SEVERITIES.has(item.severity));
  if (shouldFail && !noFail) process.exit(1);
}

main();
