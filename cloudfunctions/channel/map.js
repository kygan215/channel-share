const https = require('https');
const crypto = require('crypto');
const { db } = require('./constants');
const records = require('./records');

const COLLECTION = 'channels';
const GEOCODER_PATH = '/ws/geocoder/v1';
const GEOCODER_PATH_WITH_SLASH = `${GEOCODER_PATH}/`;
const PLACE_SEARCH_PATH = '/ws/place/v1/search';
const PLACE_SEARCH_PATH_WITH_SLASH = `${PLACE_SEARCH_PATH}/`;
const DEFAULT_BATCH_LIMIT = 1;
const MAX_BATCH_LIMIT = 5;
const REQUEST_TIMEOUT_MS = 800;
const GEOCODE_DEADLINE_MS = 2200;
const AUTO_GEOCODE_DEADLINE_MS = 1500;
const DEFAULT_CENTER = { latitude: 35.8617, longitude: 104.1954 };
const DEFAULT_RADIUS_METERS = 1000;
const MIN_RADIUS_METERS = 50;
const MAX_RADIUS_METERS = 50000;
const MAP_KEY_ENV_NAMES = ['TENCENT_MAP_KEY', 'QQ_MAP_KEY'];
const MAP_SECRET_ENV_NAMES = [
  'TENCENT_MAP_SK',
  'TENCENT_MAP_SECRET',
  'TENCENT_MAP_SECRET_KEY',
  'QQ_MAP_SK',
  'QQ_MAP_SECRET',
];
const GEO_ACCURACY = {
  exact: 800,
  road: 1500,
  community: 2500,
  town: 10000,
  district: 15000,
  city: 30000,
};

function normalizeText(value) {
  return String(value || '').trim();
}

function readEnvValue(names) {
  for (const name of names) {
    let value = normalizeText(process.env[name]);
    if (!value) continue;
    const prefixed = value.match(/^[A-Z0-9_]+\s*=\s*(.+)$/i);
    value = normalizeText(prefixed ? prefixed[1] : value);
    value = value.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '');
    return normalizeText(value);
  }
  return '';
}

function getTencentMapKey() {
  return readEnvValue(MAP_KEY_ENV_NAMES);
}

function getTencentMapSecret() {
  return readEnvValue(MAP_SECRET_ENV_NAMES);
}

function looksLikeTencentMapKey(value) {
  return /^[A-Z0-9]{5,6}(?:-[A-Z0-9]{5,6}){5}$/i.test(normalizeText(value));
}

function looksLikeSecretKey(value) {
  const text = normalizeText(value);
  return text.length >= 20 && /^[A-Za-z0-9]+$/.test(text) && text.indexOf('-') === -1;
}

function getMapConfigHint(status) {
  const mapKey = getTencentMapKey();
  const secretKey = getTencentMapSecret();
  if (!mapKey) {
    return '请在 channel 云函数环境变量中添加 TENCENT_MAP_KEY，值为腾讯地图开发密钥 Key。';
  }
  if (looksLikeSecretKey(mapKey)) {
    return 'TENCENT_MAP_KEY 看起来像 Secret key (SK)，请改填腾讯地图开发密钥 Key；SK 应填到 TENCENT_MAP_SK。';
  }
  if (!looksLikeTencentMapKey(mapKey)) {
    return 'TENCENT_MAP_KEY 格式不像腾讯地图开发密钥 Key，请确认不是 Key 名称、描述或 SK。';
  }
  if (Number(status) === 348 && !secretKey) {
    return '腾讯地图返回参数错误，请确认搜索地址/地区有效；若 Key 开启了 WebServiceAPI SN校验，还需要配置 TENCENT_MAP_SK。';
  }
  if (Number(status) === 348 && secretKey) {
    return '腾讯地图返回参数错误，请确认搜索地址有效；若仍失败，请检查 TENCENT_MAP_SK 是否有多余引号/空格并与 TENCENT_MAP_KEY 属于同一 Key。';
  }
  return '请确认腾讯地图 Key 已启用 WebServiceAPI。';
}

function getMapConfigSummary() {
  const mapKey = getTencentMapKey();
  const secretKey = getTencentMapSecret();
  return {
    hasKey: !!mapKey,
    hasSecretKey: !!secretKey,
    keyLooksValid: looksLikeTencentMapKey(mapKey),
    keyLooksLikeSecretKey: looksLikeSecretKey(mapKey),
    expectedKeyEnv: MAP_KEY_ENV_NAMES.join(' / '),
    expectedSecretEnv: MAP_SECRET_ENV_NAMES.join(' / '),
  };
}

function md5(value) {
  return crypto.createHash('md5').update(value).digest('hex');
}

function buildTencentMapUrl(path, params, secretKey, options = {}) {
  const entries = Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== null && normalizeText(params[key]) !== '')
    .sort()
    .map((key) => [key, normalizeText(params[key])]);

  const rawQuery = entries
    .map(([key, value]) => `${key}=${options.signEncodedValues ? encodeURIComponent(value) : value}`)
    .join('&');
  const finalEntries = entries.slice();
  if (secretKey) {
    finalEntries.push(['sig', md5(`${path}?${rawQuery}${secretKey}`)]);
  }

  const encodedQuery = finalEntries
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `https://apis.map.qq.com${path}?${encodedQuery}`;
}

function buildTencentMapRequestVariants(path, pathWithSlash, params, secretKey) {
  const variants = [];
  if (secretKey) {
    variants.push(
      {
        name: 'signed-raw-noslash',
        signed: true,
        url: buildTencentMapUrl(path, params, secretKey),
      },
      {
        name: 'signed-raw-slash',
        signed: true,
        url: buildTencentMapUrl(pathWithSlash, params, secretKey),
      },
      {
        name: 'signed-encoded-noslash',
        signed: true,
        url: buildTencentMapUrl(path, params, secretKey, { signEncodedValues: true }),
      },
      {
        name: 'signed-encoded-slash',
        signed: true,
        url: buildTencentMapUrl(pathWithSlash, params, secretKey, { signEncodedValues: true }),
      },
    );
  }

  variants.push(
    {
      name: 'unsigned-noslash',
      signed: false,
      url: buildTencentMapUrl(path, params, ''),
    },
    {
      name: 'unsigned-slash',
      signed: false,
      url: buildTencentMapUrl(pathWithSlash, params, ''),
    },
  );
  return variants;
}

function buildGeocoderRequestVariants(params, secretKey) {
  return buildTencentMapRequestVariants(GEOCODER_PATH, GEOCODER_PATH_WITH_SLASH, params, secretKey);
}

function buildPlaceSearchRequestVariants(params, secretKey) {
  return buildTencentMapRequestVariants(PLACE_SEARCH_PATH, PLACE_SEARCH_PATH_WITH_SLASH, params, secretKey);
}

function toFiniteNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function normalizeRadiusMeters(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_RADIUS_METERS;
  return Math.round(clamp(num, MIN_RADIUS_METERS, MAX_RADIUS_METERS));
}

function buildAddress(record = {}) {
  return [
    record.province,
    record.city,
    record.district,
    record.street,
  ].map(normalizeText).filter(Boolean).join('');
}

function getAddressLevel(text) {
  const value = normalizeText(text);
  if (!value) return '';
  if (/社区|居委|村委|片区|工业区|开发区|园区/.test(value)) return 'community';
  if (/镇|乡|街道|苏木|农场|办事处/.test(value)) return 'town';
  if (/村/.test(value)) return 'community';
  if (/号|路|街|巷|弄|小区|商场|广场|超市|店|门店|市场|大厦|中心|楼|室/.test(value)) return 'exact';
  if (/区|县|旗|市辖区/.test(value)) return 'district';
  if (/市|州|盟|地区/.test(value)) return 'city';
  return 'district';
}

function getAccuracyRadius(level) {
  return GEO_ACCURACY[level] || GEO_ACCURACY.district;
}

function buildGeoCandidate(address, level, label) {
  return {
    address: normalizeText(address),
    level,
    label,
    accuracyRadius: getAccuracyRadius(level),
    approximate: level !== 'exact',
  };
}

function buildAddressCandidates(record = {}) {
  const province = normalizeText(record.province);
  const city = normalizeText(record.city);
  const district = normalizeText(record.district);
  const street = normalizeText(record.street);
  const candidates = [];

  if (street) {
    candidates.push(buildGeoCandidate(
      [province, city, district, street].filter(Boolean).join(''),
      getAddressLevel(street),
      '录入地址',
    ));
  }

  if (district) {
    candidates.push(buildGeoCandidate(
      [province, city, district].filter(Boolean).join(''),
      getAddressLevel(district),
      '区/镇中心',
    ));
  }

  if (city) {
    candidates.push(buildGeoCandidate(
      [province, city].filter(Boolean).join(''),
      'city',
      '城市中心',
    ));
    candidates.push(buildGeoCandidate(
      [province, city, '人民政府'].filter(Boolean).join(''),
      'city',
      '城市政府',
    ));
  }

  const saved = new Set();
  return candidates.filter((candidate) => {
    if (!candidate.address || saved.has(candidate.address)) return false;
    saved.add(candidate.address);
    return true;
  });
}

function buildAddressKey(record = {}) {
  return [
    record.province,
    record.city,
    record.district,
    record.street,
  ].map(normalizeText).join('|');
}

function readGeo(record = {}) {
  const geo = record.geo || record.location || {};
  return {
    latitude: toFiniteNumber(geo.latitude || geo.lat || record.latitude),
    longitude: toFiniteNumber(geo.longitude || geo.lng || record.longitude),
    addressKey: normalizeText(geo.addressKey),
    status: normalizeText(geo.status),
    level: normalizeText(geo.level || geo.accuracyLevel),
    resolvedAddress: normalizeText(geo.resolvedAddress || geo.address),
    approximate: !!geo.approximate,
    accuracyRadius: Math.max(Number(geo.accuracyRadius || geo.accuracyRadiusMeters || 0) || 0, 0),
  };
}

function isValidCoordinate(latitude, longitude) {
  return latitude >= -90
    && latitude <= 90
    && longitude >= -180
    && longitude <= 180
    && !(latitude === 0 && longitude === 0);
}

function getDistanceMeters(from, to) {
  const lat1 = Number(from && from.latitude);
  const lng1 = Number(from && from.longitude);
  const lat2 = Number(to && to.latitude);
  const lng2 = Number(to && to.longitude);
  if (!isValidCoordinate(lat1, lng1) || !isValidCoordinate(lat2, lng2)) return 0;

  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatDistance(meters) {
  const value = Number(meters || 0);
  if (value <= 0) return '';
  if (value < 1000) return `${Math.round(value)}米`;
  return `${(Math.round(value / 10) / 100).toFixed(2).replace(/\.?0+$/, '')}公里`;
}

function formatAccuracy(radius) {
  const value = Number(radius || 0);
  if (value <= 0) return '';
  if (value < 1000) return `约${Math.round(value)}米`;
  return `约${Math.round(value / 1000)}公里`;
}

function hasUsableGeo(record = {}) {
  const geo = readGeo(record);
  if (!isValidCoordinate(geo.latitude, geo.longitude)) return false;
  return !geo.addressKey || geo.addressKey === buildAddressKey(record);
}

function needsApproximateGeoUpgrade(record = {}) {
  const geo = readGeo(record);
  if (!isValidCoordinate(geo.latitude, geo.longitude)) return false;
  if (geo.approximate || geo.accuracyRadius > 0) return false;
  const street = normalizeText(record.street);
  const district = normalizeText(record.district);
  const level = street ? getAddressLevel(street) : getAddressLevel(district || record.city);
  return level && level !== 'exact';
}

function hasWhitelistFilter(data = {}) {
  const tag = normalizeText(data.selectedTag || data.tag || data.status);
  return tag === 'whitelist' || data.whitelist === true || data.whitelisted === true;
}

async function getWhitelistPhoneSet() {
  const phoneSet = new Set();
  try {
    const countResult = await db.collection('whitelist').count();
    const total = countResult.total || 0;
    for (let offset = 0; offset < total; offset += 100) {
      const res = await db.collection('whitelist')
        .field({ phone: true })
        .skip(offset)
        .limit(100)
        .get();
      (res.data || []).forEach((item) => {
        const phone = String(item.phone || '').replace(/\D/g, '');
        if (phone) phoneSet.add(phone);
      });
      if ((res.data || []).length < 100) break;
    }
  } catch (err) {
    console.warn('fetch whitelist phones failed:', err.message);
  }
  return phoneSet;
}

function isWhitelistedRecord(record = {}, whitelistPhones) {
  if (
    record.whitelisted === true
    || record.whiteListed === true
    || record.whiteList === true
    || record.whitelist === true
    || record.allowlisted === true
    || record.inWhitelist === true
  ) {
    return true;
  }

  const internalTag = normalizeText(record.internalTag || record.tag || record.remark);
  if (/白名单|授权名单|whitelist|allowlist/i.test(internalTag)) return true;

  const phone = String(record.phone || '').replace(/\D/g, '');
  return !!(phone && whitelistPhones && whitelistPhones.has(phone));
}

function getHealthCertText(healthCert) {
  const status = healthCert && healthCert.status;
  if (status === 'approved') return '健康证已认证';
  if (status === 'pending') return '健康证待审核';
  if (status === 'rejected') return '健康证未通过';
  return '';
}

function buildMarker(record, index) {
  const geo = readGeo(record);
  const tags = [];
  const whitelisted = !!(
    record.whitelisted
    || record.whiteListed
    || record.whiteList
    || record.whitelist
    || record.allowlisted
    || record.inWhitelist
  );
  if (record.hired) tags.push('在岗');
  if (whitelisted) tags.push('白名单');
  if (record.quality) tags.push('优质');
  if (record.blacklisted) tags.push('风险');
  const healthCertText = getHealthCertText(record.healthCert);
  if (healthCertText) tags.push(healthCertText);

  const address = buildAddress(record);
  const name = normalizeText(record.name) || '未命名';
  const approximate = !!geo.approximate;
  const accuracyText = approximate ? formatAccuracy(geo.accuracyRadius) : '';
  if (approximate) tags.push('粗略定位');
  const subtitle = tags.length ? tags.join(' · ') : (record.city || record.district || '促销员');

  return {
    id: index + 1,
    recordId: record.id,
    title: name,
    name,
    avatarChar: name.slice(0, 1),
    sn: record.sn || '',
    phone: normalizeText(record.phone),
    wechat: normalizeText(record.wechat),
    latitude: geo.latitude,
    longitude: geo.longitude,
    province: record.province || '',
    city: record.city || '',
    district: record.district || '',
    street: record.street || '',
    address,
    resolvedAddress: geo.resolvedAddress || address,
    approximate,
    accuracyLevel: geo.level || '',
    accuracyRadius: geo.accuracyRadius || 0,
    accuracyText,
    hired: !!record.hired,
    quality: !!record.quality,
    blacklisted: !!record.blacklisted,
    whitelisted,
    tags,
    callout: {
      content: `${name}\n${subtitle}`,
      color: '#1f2937',
      fontSize: 12,
      borderRadius: 6,
      bgColor: '#ffffff',
      padding: 8,
      display: 'BYCLICK',
    },
  };
}

function reindexMarkers(markers) {
  return markers.map((marker, index) => ({
    ...marker,
    id: index + 1,
  }));
}

function getCenter(markers) {
  if (!markers.length) return DEFAULT_CENTER;
  const total = markers.reduce((acc, marker) => ({
    latitude: acc.latitude + marker.latitude,
    longitude: acc.longitude + marker.longitude,
  }), { latitude: 0, longitude: 0 });
  return {
    latitude: total.latitude / markers.length,
    longitude: total.longitude / markers.length,
  };
}

function inferSearchRegion(payload = {}, items = []) {
  const direct = normalizeText(payload.searchRegion || payload.city || payload.selectedCity || payload.province || payload.selectedProvince);
  if (direct) return direct;

  const counts = new Map();
  items.forEach((item) => {
    const city = normalizeText(item.city);
    const province = normalizeText(item.province);
    const region = city || province;
    if (!region) return;
    counts.set(region, (counts.get(region) || 0) + 1);
  });

  let best = '';
  let bestCount = 0;
  counts.forEach((count, region) => {
    if (count > bestCount) {
      best = region;
      bestCount = count;
    }
  });
  return best;
}

async function getPromoterMap(data, openid) {
  const payload = data || {};
  const result = await records.listAllChannels(payload, openid);
  if (!result.success) return result;

  let items = result.data || [];
  if (hasWhitelistFilter(payload)) {
    const whitelistPhones = await getWhitelistPhoneSet();
    items = items
      .filter((item) => isWhitelistedRecord(item, whitelistPhones))
      .map((item) => ({ ...item, whitelisted: true }));
  }

  const searchAddress = normalizeText(payload.searchAddress || payload.storeAddress || payload.address);
  const centerLatitude = toFiniteNumber(payload.centerLatitude || payload.searchLatitude || payload.latitude);
  const centerLongitude = toFiniteNumber(payload.centerLongitude || payload.searchLongitude || payload.longitude);
  let searchCenter = null;
  let radiusMeters = 0;

  if (isValidCoordinate(centerLatitude, centerLongitude)) {
    searchCenter = {
      latitude: centerLatitude,
      longitude: centerLongitude,
      address: searchAddress,
    };
  } else if (searchAddress) {
    const mapKey = getTencentMapKey();
    if (!mapKey) {
      return {
        success: false,
        code: 'missing_map_key',
        message: '未配置腾讯地图 Key，无法搜索门店地址',
      };
    }
    const location = await geocodeAddress(searchAddress, mapKey, inferSearchRegion(payload, items));
    searchCenter = {
      ...location,
      address: searchAddress,
    };
  }

  if (searchCenter) {
    radiusMeters = normalizeRadiusMeters(payload.radiusMeters || payload.radius || payload.distanceMeters);
  }

  let markers = [];
  let pending = 0;
  let failed = 0;
  let noAddress = 0;

  items.forEach((item) => {
    const address = buildAddress(item);
    const geo = readGeo(item);
    if (hasUsableGeo(item)) {
      const marker = buildMarker(item, markers.length);
      if (searchCenter) {
        const distanceMeters = getDistanceMeters(
          { latitude: marker.latitude, longitude: marker.longitude },
          searchCenter,
        );
        if (distanceMeters <= radiusMeters) {
          markers.push({
            ...marker,
            distanceMeters,
            distanceText: formatDistance(distanceMeters),
          });
        }
      } else {
        markers.push(marker);
      }
    } else if (!address) {
      noAddress += 1;
    } else if (geo.status === 'failed' && geo.addressKey === buildAddressKey(item)) {
      failed += 1;
    } else {
      pending += 1;
    }
  });

  if (searchCenter) {
    markers.sort((a, b) => (
      (a.distanceMeters || 0) - (b.distanceMeters || 0)
    ));
    markers = reindexMarkers(markers);
  }

  return {
    success: true,
    total: items.length,
    geocoded: markers.length,
    pending,
    failed,
    noAddress,
    markers,
    center: searchCenter || getCenter(markers),
    searchCenter,
    radiusMeters,
    updatedAt: Date.now(),
  };
}

function requestJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'x-legacy-url-decode': 'no',
      },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1024 * 128) {
          req.destroy(new Error('地图服务响应过大'));
        }
      });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`地图服务HTTP错误：${res.statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(new Error('地图服务响应解析失败'));
        }
      });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('地图服务请求超时')));
    req.on('error', reject);
  });
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function requestFirstSuccessfulLocation(variants, readLocation) {
  let firstFailure = null;
  for (const variant of variants) {
    const result = await requestJson(variant.url);
    const location = readLocation(result);
    if (location) return { result, location, variant: variant.name };
    if (!firstFailure) firstFailure = result;
  }
  return { result: firstFailure, location: null, variant: '' };
}

function readGeocoderLocation(result) {
  if (!result || Number(result.status) !== 0) return null;
  const location = result.result && result.result.location;
  const latitude = toFiniteNumber(location && location.lat);
  const longitude = toFiniteNumber(location && location.lng);
  if (!isValidCoordinate(latitude, longitude)) return null;
  return { latitude, longitude };
}

function readPlaceSearchLocation(result) {
  if (!result || Number(result.status) !== 0) return null;
  const rows = (result.data || result.result || []);
  const first = Array.isArray(rows) ? rows[0] : null;
  const location = first && first.location;
  const latitude = toFiniteNumber(location && location.lat);
  const longitude = toFiniteNumber(location && location.lng);
  if (!isValidCoordinate(latitude, longitude)) return null;
  return {
    latitude,
    longitude,
    resolvedAddress: first.address || first.title || '',
  };
}

async function searchPlaceAddress(keyword, key, region) {
  const regionName = normalizeText(region);
  if (!regionName) return { location: null, result: null, variant: '' };
  const params = {
    keyword,
    boundary: `region(${regionName},1)`,
    page_size: 1,
    page_index: 1,
    key,
  };
  const secretKey = getTencentMapSecret();
  const search = await requestFirstSuccessfulLocation(
    buildPlaceSearchRequestVariants(params, secretKey),
    readPlaceSearchLocation,
  );
  return search;
}

async function geocodeAddress(address, key, region) {
  const params = { address, key };
  const secretKey = getTencentMapSecret();
  const geocoder = await requestFirstSuccessfulLocation(
    buildGeocoderRequestVariants(params, secretKey),
    readGeocoderLocation,
  );

  if (geocoder.location) return geocoder.location;

  const placeSearch = await searchPlaceAddress(address, key, region);
  if (placeSearch.location) return placeSearch.location;

  const result = placeSearch.result || geocoder.result;
  if (result && Number(result.status) === 0) {
    throw new Error('地址解析未返回有效坐标');
  }
  if (!result || result.status !== 0) {
    const status = result && result.status !== undefined ? `错误码${result.status}` : '未知错误';
    const message = (result && result.message) || '地址解析失败';
    const hint = result && Number(result.status) === 348
      ? `。${getMapConfigHint(result.status)}`
      : '';
    throw new Error(`${status}：${message}${hint}`);
  }
  throw new Error('地址解析失败');
}

function buildCandidateCacheKey(candidate) {
  if (!candidate) return '';
  return [candidate.level, candidate.address].map(normalizeText).join('|');
}

async function geocodeRecord(record, mapKey, cache) {
  const candidates = buildAddressCandidates(record);
  let lastMessage = '地址解析失败';

  for (const candidate of candidates) {
    const cacheKey = buildCandidateCacheKey(candidate);
    if (cache && cacheKey && cache.has(cacheKey)) {
      const cached = cache.get(cacheKey);
      if (cached.success) return { ...cached.location, ...candidate };
      lastMessage = cached.message || lastMessage;
      continue;
    }

    try {
      const location = await geocodeAddress(candidate.address, mapKey, record.city || record.province || '');
      const resolved = {
        ...location,
        resolvedAddress: candidate.address,
        level: candidate.level,
        approximate: candidate.approximate,
        accuracyRadius: candidate.accuracyRadius,
      };
      if (cache && cacheKey) cache.set(cacheKey, { success: true, location: resolved });
      return resolved;
    } catch (err) {
      lastMessage = (err && err.message) || lastMessage;
      if (cache && cacheKey) cache.set(cacheKey, { success: false, message: lastMessage });
    }
  }

  throw new Error(lastMessage);
}

async function updateGeo(record, geo) {
  await db.collection(COLLECTION).doc(record._id).update({
    data: { geo },
  });
}

async function geocodeOneRecord(record, options = {}) {
  if (!record || !record._id || !buildAddress(record)) {
    return { success: false, skipped: true, message: '记录缺少地址' };
  }

  const mapKey = getTencentMapKey();
  if (!mapKey) {
    return {
      success: false,
      code: 'missing_map_key',
      message: '未配置腾讯地图 Key，请在 channel 云函数环境变量中添加 TENCENT_MAP_KEY',
    };
  }

  const address = buildAddress(record);
  const addressKey = buildAddressKey(record);
  try {
    const location = await geocodeRecord(record, mapKey, options.cache || new Map());
    await updateGeo(record, {
      latitude: location.latitude,
      longitude: location.longitude,
      address,
      resolvedAddress: location.resolvedAddress,
      addressKey,
      provider: 'tencent-map',
      status: 'success',
      level: location.level,
      approximate: !!location.approximate,
      accuracyRadius: location.accuracyRadius || 0,
      geocodedAt: Date.now(),
      auto: !!options.auto,
    });
    return { success: true, location };
  } catch (err) {
    const message = (err && err.message) || '地址解析失败';
    await updateGeo(record, {
      address,
      addressKey,
      provider: 'tencent-map',
      status: 'failed',
      message,
      geocodedAt: Date.now(),
      auto: !!options.auto,
    });
    return { success: false, message };
  }
}

function shouldContinue(startTime, deadlineMs) {
  if (!deadlineMs) return true;
  return Date.now() - startTime < deadlineMs;
}

async function geocodePromoters(data, openid) {
  const mapKey = getTencentMapKey();
  if (!mapKey) {
    return {
      success: false,
      code: 'missing_map_key',
      message: '未配置腾讯地图 Key，请在 channel 云函数环境变量中添加 TENCENT_MAP_KEY',
    };
  }

  const payload = data || {};
  const startTime = Date.now();
  const deadlineMs = Math.max(Number(payload.deadlineMs || GEOCODE_DEADLINE_MS) || GEOCODE_DEADLINE_MS, 500);
  const limit = Math.min(
    Math.max(Number(payload.limit || DEFAULT_BATCH_LIMIT) || DEFAULT_BATCH_LIMIT, 1),
    MAX_BATCH_LIMIT,
  );
  const force = !!payload.force;
  const retryFailed = !!payload.retryFailed;
  const listPayload = { ...payload };
  delete listPayload.limit;
  delete listPayload.force;
  delete listPayload.retryFailed;

  const result = await records.listAllChannels(listPayload, openid);
  if (!result.success) return result;

  const items = result.data || [];
  const candidates = items.filter((item) => {
    if (!item || !item._id || !buildAddress(item)) return false;
    if (force) return true;
    const geo = readGeo(item);
    if (needsApproximateGeoUpgrade(item)) return true;
    if (hasUsableGeo(item)) return false;
    if (geo.status === 'failed' && geo.addressKey === buildAddressKey(item) && !retryFailed) return false;
    return true;
  }).sort((a, b) => {
    const ag = readGeo(a);
    const bg = readGeo(b);
    const af = ag.status === 'failed' && ag.addressKey === buildAddressKey(a);
    const bf = bg.status === 'failed' && bg.addressKey === buildAddressKey(b);
    if (af === bf) return 0;
    return af ? 1 : -1;
  });
  const batch = candidates.slice(0, limit);

  let succeeded = 0;
  let failed = 0;
  const errors = [];
  const geocodeCache = new Map();

  for (const item of batch) {
    if (!shouldContinue(startTime, deadlineMs)) break;
    const result = await geocodeOneRecord(item, { cache: geocodeCache });
    if (result.success) {
      succeeded += 1;
    } else {
      failed += 1;
      errors.push({
        id: item.id,
        name: item.name || '',
        address: buildAddress(item),
        message: result.message || '地址解析失败',
      });
    }
    await wait(120);
  }
  const processed = succeeded + failed;

  return {
    success: true,
    processed,
    succeeded,
    failed,
    remaining: Math.max(candidates.length - processed, 0),
    skipped: items.length - candidates.length,
    errors: errors.slice(0, 5),
    message: `已处理 ${processed} 条，成功 ${succeeded} 条，失败 ${failed} 条`,
  };
}

async function checkMapConfig(data = {}) {
  const mapKey = getTencentMapKey();
  const secretKey = getTencentMapSecret();
  const config = getMapConfigSummary();
  if (!mapKey) {
    return {
      success: false,
      code: 'missing_map_key',
      config,
      message: getMapConfigHint(),
    };
  }

  const address = normalizeText(data.address) || '北京市';
  const region = normalizeText(data.region);
  const params = { address, key: mapKey };

  try {
    const checks = [];
    let passedVariant = '';
    let passedResult = null;
    for (const variant of buildGeocoderRequestVariants(params, secretKey)) {
      const result = await requestJson(variant.url);
      const success = !!(result && Number(result.status) === 0);
      checks.push({
        name: variant.name,
        signed: variant.signed,
        success,
        code: result && result.status,
        message: (result && result.message) || '',
      });
      if (success) {
        passedVariant = variant.name;
        passedResult = result;
        break;
      }
    }
    if (!passedResult && region) {
      const placeParams = {
        keyword: address,
        boundary: `region(${region},1)`,
        page_size: 1,
        page_index: 1,
        key: mapKey,
      };
      for (const variant of buildPlaceSearchRequestVariants(placeParams, secretKey)) {
        const result = await requestJson(variant.url);
        const success = !!readPlaceSearchLocation(result);
        checks.push({
          name: `place:${variant.name}`,
          signed: variant.signed,
          success,
          code: result && result.status,
          message: (result && result.message) || '',
        });
        if (success) {
          passedVariant = `place:${variant.name}`;
          passedResult = result;
          break;
        }
      }
    }
    const failedResult = checks[0] || {};
    return {
      success: !!passedResult,
      code: passedResult ? passedResult.status : failedResult.code,
      message: passedResult ? passedResult.message : (failedResult.message || ''),
      config,
      passedVariant,
      checks,
      hint: !passedResult
        ? getMapConfigHint(failedResult.code)
        : '',
    };
  } catch (err) {
    return {
      success: false,
      code: 'request_failed',
      config,
      message: (err && err.message) || '地图服务请求失败',
    };
  }
}

async function geocodeRecordById(id, options = {}) {
  const recordId = Number(id);
  if (!recordId) return { success: false, message: '记录ID无效' };
  const res = await db.collection(COLLECTION).where({ id: recordId }).limit(1).get();
  const record = (res.data || [])[0];
  if (!record) return { success: false, message: '记录不存在' };
  return await geocodeOneRecord(record, {
    auto: !!options.auto,
    cache: options.cache,
  });
}

async function autoGeocodeRecord(id) {
  const result = await Promise.race([
    geocodeRecordById(id, { auto: true }),
    wait(AUTO_GEOCODE_DEADLINE_MS).then(() => ({
      success: false,
      timeout: true,
      message: '自动补坐标超时，稍后由定时任务重试',
    })),
  ]);
  if (!result || !result.timeout) return result;

  try {
    await db.collection(COLLECTION).where({ id: Number(id) }).update({
      data: {
        'geo.status': 'pending',
        'geo.message': result.message,
        'geo.geocodedAt': Date.now(),
      },
    });
  } catch (err) {
    console.warn('mark auto geocode pending failed:', err.message);
  }
  return result;
}

module.exports = {
  getPromoterMap,
  geocodePromoters,
  geocodeRecordById,
  autoGeocodeRecord,
  checkMapConfig,
};
