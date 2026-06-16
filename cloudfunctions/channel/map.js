const https = require('https');
const { db } = require('./constants');
const records = require('./records');

const COLLECTION = 'channels';
const DEFAULT_BATCH_LIMIT = 20;
const MAX_BATCH_LIMIT = 50;
const DEFAULT_CENTER = { latitude: 35.8617, longitude: 104.1954 };

function normalizeText(value) {
  return String(value || '').trim();
}

function toFiniteNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function maskPhone(value) {
  const phone = String(value || '').replace(/\D/g, '');
  if (phone.length !== 11) return '';
  return `${phone.slice(0, 3)}****${phone.slice(7)}`;
}

function buildAddress(record = {}) {
  return [
    record.province,
    record.city,
    record.district,
    record.street,
  ].map(normalizeText).filter(Boolean).join('');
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
  };
}

function isValidCoordinate(latitude, longitude) {
  return latitude >= -90
    && latitude <= 90
    && longitude >= -180
    && longitude <= 180
    && !(latitude === 0 && longitude === 0);
}

function hasUsableGeo(record = {}) {
  const geo = readGeo(record);
  if (!isValidCoordinate(geo.latitude, geo.longitude)) return false;
  return !geo.addressKey || geo.addressKey === buildAddressKey(record);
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
  if (record.hired) tags.push('在岗');
  if (record.quality) tags.push('优质');
  if (record.blacklisted) tags.push('风险');
  const healthCertText = getHealthCertText(record.healthCert);
  if (healthCertText) tags.push(healthCertText);

  const address = buildAddress(record);
  const name = normalizeText(record.name) || '未命名';
  const subtitle = tags.length ? tags.join(' · ') : (record.city || record.district || '促销员');

  return {
    id: index + 1,
    recordId: record.id,
    title: name,
    name,
    avatarChar: name.slice(0, 1),
    sn: record.sn || '',
    phone: maskPhone(record.phone),
    latitude: geo.latitude,
    longitude: geo.longitude,
    province: record.province || '',
    city: record.city || '',
    district: record.district || '',
    street: record.street || '',
    address,
    hired: !!record.hired,
    quality: !!record.quality,
    blacklisted: !!record.blacklisted,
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

async function getPromoterMap(data, openid) {
  const result = await records.listAllChannels(data || {}, openid);
  if (!result.success) return result;

  const items = result.data || [];
  const markers = [];
  let pending = 0;
  let failed = 0;
  let noAddress = 0;

  items.forEach((item) => {
    const address = buildAddress(item);
    const geo = readGeo(item);
    if (hasUsableGeo(item)) {
      markers.push(buildMarker(item, markers.length));
    } else if (!address) {
      noAddress += 1;
    } else if (geo.status === 'failed' && geo.addressKey === buildAddressKey(item)) {
      failed += 1;
    } else {
      pending += 1;
    }
  });

  return {
    success: true,
    total: items.length,
    geocoded: markers.length,
    pending,
    failed,
    noAddress,
    markers,
    center: getCenter(markers),
    updatedAt: Date.now(),
  };
}

function requestJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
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
    req.setTimeout(8000, () => req.destroy(new Error('地图服务请求超时')));
    req.on('error', reject);
  });
}

async function geocodeAddress(address, key, region) {
  const params = [
    `address=${encodeURIComponent(address)}`,
    `key=${encodeURIComponent(key)}`,
  ];
  if (region) params.push(`region=${encodeURIComponent(region)}`);
  const url = `https://apis.map.qq.com/ws/geocoder/v1/?${params.join('&')}`;
  const result = await requestJson(url);
  if (!result || result.status !== 0) {
    throw new Error((result && result.message) || '地址解析失败');
  }
  const location = result.result && result.result.location;
  const latitude = toFiniteNumber(location && location.lat);
  const longitude = toFiniteNumber(location && location.lng);
  if (!isValidCoordinate(latitude, longitude)) {
    throw new Error('地址解析未返回有效坐标');
  }
  return { latitude, longitude };
}

async function updateGeo(record, geo) {
  await db.collection(COLLECTION).doc(record._id).update({
    data: { geo },
  });
}

async function geocodePromoters(data, openid) {
  const mapKey = process.env.TENCENT_MAP_KEY || process.env.QQ_MAP_KEY || '';
  if (!mapKey) {
    return {
      success: false,
      code: 'missing_map_key',
      message: '未配置腾讯地图 Key，请在 channel 云函数环境变量中添加 TENCENT_MAP_KEY',
    };
  }

  const payload = data || {};
  const limit = Math.min(
    Math.max(Number(payload.limit || DEFAULT_BATCH_LIMIT) || DEFAULT_BATCH_LIMIT, 1),
    MAX_BATCH_LIMIT,
  );
  const force = !!payload.force;
  const listPayload = { ...payload };
  delete listPayload.limit;
  delete listPayload.force;

  const result = await records.listAllChannels(listPayload, openid);
  if (!result.success) return result;

  const items = result.data || [];
  const candidates = items.filter((item) => {
    if (!item || !item._id || !buildAddress(item)) return false;
    if (force) return true;
    const geo = readGeo(item);
    return !hasUsableGeo(item)
      && !(geo.status === 'failed' && geo.addressKey === buildAddressKey(item));
  });
  const batch = candidates.slice(0, limit);

  let succeeded = 0;
  let failed = 0;
  const errors = [];

  for (const item of batch) {
    const address = buildAddress(item);
    const addressKey = buildAddressKey(item);
    try {
      const location = await geocodeAddress(address, mapKey, item.city || item.province || '');
      await updateGeo(item, {
        ...location,
        address,
        addressKey,
        provider: 'tencent-map',
        status: 'success',
        geocodedAt: Date.now(),
      });
      succeeded += 1;
    } catch (err) {
      const message = (err && err.message) || '地址解析失败';
      await updateGeo(item, {
        address,
        addressKey,
        provider: 'tencent-map',
        status: 'failed',
        message,
        geocodedAt: Date.now(),
      });
      failed += 1;
      errors.push({ id: item.id, name: item.name || '', address, message });
    }
  }

  return {
    success: true,
    processed: batch.length,
    succeeded,
    failed,
    remaining: Math.max(candidates.length - batch.length, 0),
    skipped: items.length - candidates.length,
    errors: errors.slice(0, 5),
    message: `已处理 ${batch.length} 条，成功 ${succeeded} 条，失败 ${failed} 条`,
  };
}

module.exports = {
  getPromoterMap,
  geocodePromoters,
};
