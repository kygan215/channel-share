const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = process.cwd();
const miniprogramRoot = path.join(root, 'miniprogram');
const cloudfunctionsRoot = path.join(root, 'cloudfunctions');
const scriptsRoot = path.join(root, 'scripts');

const args = new Set(process.argv.slice(2));
const strict = args.has('--strict');
const jsonOutput = args.has('--json');
const noFail = args.has('--no-fail');
const skipEmbeddedAudits = args.has('--skip-embedded-audits');

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const FAIL_SEVERITIES = strict
  ? new Set(['critical', 'high', 'medium', 'low'])
  : new Set(['critical', 'high']);

const findings = [];

function posixPath(file) {
  return file.split(path.sep).join('/');
}

function rel(file) {
  return file ? posixPath(path.relative(root, file)) : '';
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

function addFinding(severity, type, file, message, hint, line) {
  findings.push({
    severity,
    type,
    file: file ? rel(file) : '',
    message,
    ...(line ? { line } : {}),
    ...(hint ? { hint } : {}),
  });
}

function addAtIndex(severity, type, file, text, index, message, hint) {
  addFinding(severity, type, file, message, hint, lineOf(text, index));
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

function runNodeScript(script, scriptArgs = []) {
  const result = spawnSync(process.execPath, [script, ...scriptArgs], {
    cwd: root,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function checkEmbeddedAudits() {
  if (skipEmbeddedAudits) return;

  const miniappAudit = path.join(scriptsRoot, 'audit-miniapp.js');
  if (fs.existsSync(miniappAudit)) {
    const result = runNodeScript(miniappAudit, ['--json', '--no-fail']);
    if (result.status !== 0) {
      addFinding('critical', 'embedded-audit', miniappAudit, 'audit-miniapp.js did not complete successfully', result.stderr.trim() || result.stdout.trim());
    } else {
      try {
        const parsed = JSON.parse(result.stdout);
        for (const item of asArray(parsed.findings)) {
          findings.push({
            ...item,
            type: `miniapp:${item.type}`,
          });
        }
      } catch (err) {
        addFinding('critical', 'embedded-audit-json', miniappAudit, `could not parse audit-miniapp.js JSON output: ${err.message}`);
      }
    }
  } else {
    addFinding('medium', 'missing-audit', miniappAudit, 'audit-miniapp.js was not found');
  }

  const approvalAudit = path.join(scriptsRoot, 'audit-wechat-approval-mode.js');
  if (fs.existsSync(approvalAudit)) {
    const result = runNodeScript(approvalAudit);
    if (result.status !== 0) {
      addFinding(
        'high',
        'approval-mode',
        approvalAudit,
        'wechat approval-mode audit failed',
        (result.stdout + result.stderr).trim(),
      );
    }
  } else {
    addFinding('low', 'missing-approval-audit', approvalAudit, 'approval-mode audit script was not found');
  }
}

function checkProjectConfig() {
  const projectFile = path.join(root, 'project.config.json');
  if (!fs.existsSync(projectFile)) {
    addFinding('critical', 'project-config', projectFile, 'project.config.json is missing');
    return;
  }

  const project = parseJsonFile(projectFile);
  if (!project) return;

  if (project.compileType !== 'miniprogram') {
    addFinding('high', 'compile-type', projectFile, `compileType should be "miniprogram", got "${project.compileType || '(empty)'}"`);
  }

  if (!project.appid || project.appid === 'touristappid') {
    addFinding('critical', 'appid', projectFile, 'project appid is missing or still touristappid');
  }

  const miniRoot = path.join(root, project.miniprogramRoot || '');
  if (!project.miniprogramRoot || !fs.existsSync(miniRoot)) {
    addFinding('critical', 'miniprogram-root', projectFile, `miniprogramRoot does not exist: ${project.miniprogramRoot || '(empty)'}`);
  }

  const cloudRoot = path.join(root, project.cloudfunctionRoot || '');
  if (!project.cloudfunctionRoot || !fs.existsSync(cloudRoot)) {
    addFinding('high', 'cloud-root', projectFile, `cloudfunctionRoot does not exist: ${project.cloudfunctionRoot || '(empty)'}`);
  }

  const setting = project.setting || {};
  if (setting.urlCheck !== true) {
    addFinding('high', 'url-check', projectFile, 'setting.urlCheck should be true before upload/review');
  }
  if (setting.checkSiteMap !== true) {
    addFinding('medium', 'sitemap-check', projectFile, 'setting.checkSiteMap should be true before upload/review');
  }
  if (setting.minified !== true) {
    addFinding('medium', 'minify-js', projectFile, 'setting.minified is not enabled');
  }
  if (setting.minifyWXSS !== true) {
    addFinding('low', 'minify-wxss', projectFile, 'setting.minifyWXSS is not enabled');
  }
  if (setting.minifyWXML !== true) {
    addFinding('low', 'minify-wxml', projectFile, 'setting.minifyWXML is not enabled');
  }
  if (setting.uploadWithSourceMap === true) {
    addFinding('info', 'source-map', projectFile, 'uploadWithSourceMap is enabled; decide whether production source maps are intended');
  }
}

function checkAppManifest() {
  const appFile = path.join(miniprogramRoot, 'app.json');
  if (!fs.existsSync(appFile)) {
    addFinding('critical', 'app-json', appFile, 'miniprogram/app.json is missing');
    return;
  }

  const app = parseJsonFile(appFile);
  if (!app) return;

  const pages = new Set(asArray(app.pages));
  if (!app.window || !app.window.navigationBarTitleText) {
    addFinding('low', 'navigation-title', appFile, 'window.navigationBarTitleText is empty');
  }

  for (const requiredPage of ['pages/privacy/privacy', 'pages/agreement/agreement']) {
    if (!pages.has(requiredPage)) {
      addFinding('high', 'compliance-page', appFile, `${requiredPage} is not listed in app.json pages`);
      continue;
    }
    const wxml = path.join(miniprogramRoot, `${requiredPage}.wxml`);
    if (!fs.existsSync(wxml) || read(wxml).trim().length < 80) {
      addFinding('medium', 'compliance-page-content', wxml, `${requiredPage}.wxml appears missing or too short`);
    }
  }

  if (!app.sitemapLocation) {
    addFinding('medium', 'sitemap', appFile, 'sitemapLocation is missing');
  } else {
    const sitemapFile = path.join(miniprogramRoot, app.sitemapLocation);
    const sitemap = fs.existsSync(sitemapFile) ? parseJsonFile(sitemapFile) : null;
    if (!fs.existsSync(sitemapFile)) {
      addFinding('medium', 'sitemap', appFile, `sitemapLocation does not exist: ${app.sitemapLocation}`);
    } else if (sitemap && asArray(sitemap.rules).length === 0) {
      addFinding('low', 'sitemap-rules', sitemapFile, 'sitemap.json has no rules');
    }
  }
}

function checkPackageSize() {
  if (!fs.existsSync(miniprogramRoot)) return;

  const files = walk(miniprogramRoot);
  const totalBytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  const app = parseJsonFile(path.join(miniprogramRoot, 'app.json'));
  const hasSubpackages = !!(app && (asArray(app.subPackages).length || asArray(app.subpackages).length));
  const sizeMb = totalBytes / 1024 / 1024;
  const rounded = sizeMb.toFixed(2);

  if (!hasSubpackages && totalBytes > 2 * 1024 * 1024) {
    addFinding('high', 'main-package-size', miniprogramRoot, `main package is about ${rounded} MB without subpackages`, 'Keep the main package under the WeChat upload/review limit.');
  } else if (!hasSubpackages && totalBytes > 1.8 * 1024 * 1024) {
    addFinding('medium', 'main-package-size', miniprogramRoot, `main package is close to 2 MB: ${rounded} MB`);
  } else {
    addFinding('info', 'main-package-size', miniprogramRoot, `estimated miniprogram source size: ${rounded} MB`);
  }
}

function checkPrivacySensitiveApis() {
  const appFile = path.join(miniprogramRoot, 'app.json');
  const app = fs.existsSync(appFile) ? parseJsonFile(appFile) : null;
  const requiredPrivateInfos = new Set(asArray(app && app.requiredPrivateInfos));
  const jsFiles = walk(miniprogramRoot, file => file.endsWith('.js'));
  const wxmlFiles = walk(miniprogramRoot, file => file.endsWith('.wxml'));
  const allMiniFiles = [...jsFiles, ...wxmlFiles];

  const privateInfoApiMap = [
    { re: /\bwx\.getLocation\s*\(/g, required: 'getLocation' },
    { re: /\bwx\.chooseLocation\s*\(/g, required: 'chooseLocation' },
    { re: /\bwx\.startLocationUpdate(?:Background)?\s*\(/g, required: 'startLocationUpdate' },
    { re: /\bwx\.chooseAddress\s*\(/g, required: 'chooseAddress' },
    { re: /\bwx\.getWeRunData\s*\(/g, required: 'getWeRunData' },
  ];

  for (const file of jsFiles) {
    const text = read(file);
    for (const item of privateInfoApiMap) {
      item.re.lastIndex = 0;
      let match;
      while ((match = item.re.exec(text))) {
        if (!requiredPrivateInfos.has(item.required)) {
          addAtIndex(
            'high',
            'required-private-info',
            file,
            text,
            match.index,
            `${item.required} is used but not declared in app.json requiredPrivateInfos`,
          );
        }
      }
    }
  }

  const usesUserProfile = allMiniFiles.some(file => /\bwx\.getUserProfile\s*\(|open-type\s*=\s*["']getUserInfo["']/.test(read(file)));
  const handlesPrivacyAuthorization = jsFiles.some(file => /\bwx\.onNeedPrivacyAuthorization\s*\(/.test(read(file)));
  if (usesUserProfile && !handlesPrivacyAuthorization) {
    addFinding('medium', 'privacy-authorization', miniprogramRoot, 'user profile APIs are used but wx.onNeedPrivacyAuthorization was not found');
  }

  const usesPhone = allMiniFiles.some(file => /open-type\s*=\s*["']getPhoneNumber["']|\bgetPhoneNumber\b/.test(read(file)));
  if (usesPhone) {
    const hasPrivacyPage = fs.existsSync(path.join(miniprogramRoot, 'pages', 'privacy', 'privacy.wxml'));
    if (!hasPrivacyPage) {
      addFinding('high', 'phone-privacy', miniprogramRoot, 'phone number collection is used but privacy page is missing');
    }
  }
}

function checkCloudFunctions() {
  if (!fs.existsSync(cloudfunctionsRoot)) {
    addFinding('high', 'cloud-functions', cloudfunctionsRoot, 'cloudfunctions directory is missing');
    return;
  }

  for (const name of fs.readdirSync(cloudfunctionsRoot)) {
    const dir = path.join(cloudfunctionsRoot, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const indexFile = path.join(dir, 'index.js');
    if (!fs.existsSync(indexFile)) continue;

    const pkgFile = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgFile)) {
      addFinding('high', 'cloud-package', dir, 'cloud function has index.js but no package.json');
      continue;
    }

    const pkg = parseJsonFile(pkgFile);
    if (!pkg) continue;

    if (pkg.main && pkg.main !== 'index.js') {
      addFinding('medium', 'cloud-main', pkgFile, `package main is "${pkg.main}", expected "index.js"`);
    }

    const indexText = read(indexFile);
    const deps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };

    if (/require\s*\(\s*['"]wx-server-sdk['"]\s*\)/.test(indexText) && !deps['wx-server-sdk']) {
      addFinding('high', 'cloud-sdk', pkgFile, 'cloud function requires wx-server-sdk but package.json does not declare it');
    }

    for (const [dep, version] of Object.entries(deps)) {
      if (!version || version === '*' || version === 'latest') {
        addFinding('medium', 'dependency-version', pkgFile, `${dep} uses an unsafe version range "${version || '(empty)'}"`);
      } else if (/^[~^]/.test(version)) {
        addFinding('low', 'dependency-version-range', pkgFile, `${dep} uses a floating version range "${version}"`);
      }
    }

    if (Object.keys(deps).length && !fs.existsSync(path.join(dir, 'package-lock.json'))) {
      addFinding('low', 'cloud-lockfile', dir, 'cloud function dependencies have no package-lock.json');
    }
  }
}

function checkCloudEnvironment() {
  const appJs = path.join(miniprogramRoot, 'app.js');
  if (!fs.existsSync(appJs)) {
    addFinding('critical', 'app-js', appJs, 'miniprogram/app.js is missing');
    return;
  }

  const text = read(appJs);
  const initMatch = text.match(/wx\.cloud\.init\s*\(\s*\{([\s\S]*?)\}\s*\)/);
  if (!initMatch) {
    addFinding('high', 'cloud-init', appJs, 'wx.cloud.init({ ... }) was not found');
    return;
  }

  const envMatch = initMatch[1].match(/\benv\s*:\s*(['"`])([^'"`]+)\1/);
  if (!envMatch || !envMatch[2].trim()) {
    addFinding('high', 'cloud-env', appJs, 'wx.cloud.init env is missing or dynamic; confirm the production cloud environment before upload');
  } else if (/\b(?:dev|test|local|staging)\b/i.test(envMatch[2])) {
    addFinding('medium', 'cloud-env-name', appJs, `cloud env "${envMatch[2]}" looks non-production`);
  }
}

function checkReleaseOnlyArtifacts() {
  const suspectFiles = walk(root, file => /\.(js|json|wxml|wxss|md|txt)$/i.test(file))
    .filter(file => path.resolve(file) !== path.resolve(__filename))
    .filter(file => !file.includes(`${path.sep}.git${path.sep}`))
    .filter(file => !file.includes(`${path.sep}node_modules${path.sep}`));

  for (const file of suspectFiles) {
    const text = read(file);
    const patterns = [
      { re: /\bTODO\s*:\s*上线|\bFIXME\b|\bmock\s*=\s*true/gi, severity: 'low', type: 'todo-release', message: 'release-looking TODO/FIXME/mock marker found' },
      { re: /\bonly\s+for\s+test\b|\btest\s+only\b/gi, severity: 'low', type: 'test-only', message: 'test-only marker found' },
    ];
    for (const item of patterns) {
      item.re.lastIndex = 0;
      let match;
      while ((match = item.re.exec(text))) {
        addAtIndex(item.severity, item.type, file, text, match.index, item.message);
      }
    }
  }
}

function renderTextReport() {
  const counts = Object.fromEntries(SEVERITY_ORDER.map(level => [level, 0]));
  for (const item of findings) counts[item.severity] = (counts[item.severity] || 0) + 1;

  const total = findings.length;
  console.log('Miniapp release readiness report');
  console.log(`Findings: ${total} | critical ${counts.critical} | high ${counts.high} | medium ${counts.medium} | low ${counts.low} | info ${counts.info}`);
  console.log(strict ? 'Mode: strict (medium/low fail)' : 'Mode: default (critical/high fail)');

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

  if (!findings.some(item => FAIL_SEVERITIES.has(item.severity))) {
    console.log('');
    console.log('release check passed');
  }
}

function main() {
  checkEmbeddedAudits();
  checkProjectConfig();
  checkAppManifest();
  checkPackageSize();
  checkPrivacySensitiveApis();
  checkCloudFunctions();
  checkCloudEnvironment();
  checkReleaseOnlyArtifacts();

  if (jsonOutput) {
    console.log(JSON.stringify({ findings }, null, 2));
  } else {
    renderTextReport();
  }

  const shouldFail = findings.some(item => FAIL_SEVERITIES.has(item.severity));
  if (shouldFail && !noFail) process.exit(1);
}

main();
