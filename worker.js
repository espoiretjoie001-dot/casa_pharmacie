const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

// 8 مناطق (2 صفوف × 4 أعمدة) تغطي كامل الدار البيضاء الكبرى
const S = 33.44, N = 33.72, W = -7.86, E = -7.36;
const Z_ROWS = 2, Z_COLS = 4;
const ZONES = [];
for (let r = 0; r < Z_ROWS; r++) {
  for (let c = 0; c < Z_COLS; c++) {
    ZONES.push({
      s: S + (N - S) * r / Z_ROWS,
      n: S + (N - S) * (r + 1) / Z_ROWS,
      w: W + (E - W) * c / Z_COLS,
      e: W + (E - W) * (c + 1) / Z_COLS
    });
  }
}

function getCasaNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Casablanca',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date());
  const get = t => parts.find(x => x.type === t)?.value || '';
  const map = { Sun:0, Mon:1, Tue:2, Wed:3, Thu:4, Fri:5, Sat:6 };
  return {
    day: map[get('weekday')] ?? 0,
    minutes: (parseInt(get('hour'),10)||0)*60 + (parseInt(get('minute'),10)||0)
  };
}

function fmt(h, m) {
  return String(h).padStart(2,'0') + ':' + String(m||0).padStart(2,'0');
}

function extractToday(reg, fallbackOpenNow) {
  const now = getCasaNow();
  const periods = reg?.periods || [];
  let is24 = false, openNow = fallbackOpenNow === true, closeTime = '', closedToday = false;
  const todays = [];

  if (periods.length) {
    let hasToday = false;
    for (const per of periods) {
      if (!per.open) continue;
      if (per.open.day === now.day) {
        hasToday = true;
        if (!per.close) {
          is24 = true; openNow = true;
          todays.push(fmt(per.open.hour, per.open.minute) + '–24h');
        } else {
          const o = per.open.hour*60 + (per.open.minute||0);
          const c = per.close.hour*60 + (per.close.minute||0);
          todays.push(fmt(per.open.hour, per.open.minute) + '–' + fmt(per.close.hour, per.close.minute));
          if (c > o) {
            if (now.minutes >= o && now.minutes < c) { openNow = true; closeTime = fmt(per.close.hour, per.close.minute); }
          } else {
            if (now.minutes >= o) { openNow = true; closeTime = fmt(per.close.hour, per.close.minute); }
          }
        }
      }
    }
    if (!hasToday) closedToday = true;
    const yest = (now.day + 6) % 7;
    for (const per of periods) {
      if (per.open && per.close && per.open.day === yest && per.close.day === now.day) {
        const o = per.open.hour*60 + (per.open.minute||0);
        const c = per.close.hour*60 + (per.close.minute||0);
        if (c < o && now.minutes < c) { openNow = true; closeTime = fmt(per.close.hour, per.close.minute); }
      }
    }
  } else {
    const arr = reg?.weekdayDescriptions || [];
    const mapFr = { Mon:0, Tue:1, Wed:2, Thu:3, Fri:4, Sat:5, Sun:6 };
    const idx = mapFr[['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][now.day]];
    let raw = (arr[idx] || '').replace(/^[^:]+:\s*/, '').replace('–', '-').trim();
    if (/ferm|closed|مغل|off/i.test(raw)) { closedToday = true; openNow = false; }
    else if (/24/.test(raw)) { is24 = true; openNow = true; }
    else {
      const m = raw.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
      if (m) {
        const o = +m[1]*60 + +m[2], c = +m[3]*60 + +m[4];
        if (now.minutes >= o && now.minutes <= c) { openNow = true; closeTime = fmt(+m[3], +m[4]); }
        else if (fallbackOpenNow !== true) openNow = false;
      }
    }
    if (raw && !closedToday) todays.push(raw);
  }

  return {
    todayHours: is24 ? '24 ساعة' : (closedToday ? 'مغلقة اليوم' : todays.join(' · ')),
    closeTime: is24 ? '24h' : closeTime,
    openNow: is24 ? true : (closedToday ? false : openNow),
    is24h: is24
  };
}

function mapPlace(p) {
  const th = extractToday(p.regularOpeningHours, p.currentOpeningHours?.openNow);
  return {
    id: p.id,
    name: p.displayName?.text || 'صيدلية',
    address: p.formattedAddress || '',
    phone: p.nationalPhoneNumber || p.internationalPhoneNumber || '',
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    openNow: th.openNow,
    is24h: th.is24h,
    hours: (p.regularOpeningHours?.weekdayDescriptions || []).join(' | '),
    todayHours: th.todayHours,
    closeTime: th.closeTime,
    source: 'google',
    googleMapsUri: p.googleMapsUri || `https://www.google.com/maps/search/?api=1&query=${p.location?.latitude},${p.location?.longitude}`
  };
}

async function fetchCellGoogle(apiKey, cell) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Goog-Api-Key': apiKey,
    // مهم جداً: nextPageToken في الـ FieldMask حتى يعمل الترقيم (الصفحات 2 و3)
    'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.location,places.currentOpeningHours,places.regularOpeningHours,places.googleMapsUri,nextPageToken'
  };
  const out = [];
  let pageToken = null;
  for (let page = 0; page < 3; page++) {
    const body = {
      includedTypes: ['pharmacy'],
      maxResultCount: 20,
      languageCode: 'fr',
      locationRestriction: {
        circle: { center: { latitude: cell.lat, longitude: cell.lng }, radius: cell.radius }
      }
    };
    if (pageToken) body.pageToken = pageToken;

    try {
      const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
        method: 'POST', headers, body: JSON.stringify(body)
      });
      if (!res.ok) break;
      const data = await res.json();
      (data.places || []).forEach(p => out.push(p));
      pageToken = data.nextPageToken;
      if (!pageToken) break;
      await new Promise(r => setTimeout(r, 160));
    } catch (e) {
      break;
    }
  }
  return out;
}

async function fetchZoneGoogle(apiKey, zone) {
  const dLat = (zone.n - zone.s) / 3;
  const dLng = (zone.e - zone.w) / 3;
  const radius = Math.round(Math.max(dLat, dLng) * 111000 * 0.62);
  const cells = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      cells.push({
        lat: zone.s + dLat * (r + 0.5),
        lng: zone.w + dLng * (c + 0.5),
        radius
      });
    }
  }

  // جلب الخلايا التسع بالتوازي لتسريع التنفيذ (9 × 3 صفحات = 27 طلباً، تحت حد Cloudflare 50)
  const results = await Promise.all(cells.map(cell => fetchCellGoogle(apiKey, cell)));
  const seen = new Map();
  results.flat().forEach(p => seen.set(p.id, p));
  return Array.from(seen.values()).map(mapPlace).filter(p => p.name && p.lat && p.lng);
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const apiKey = env.GOOGLE_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: 'Missing GOOGLE_KEY', results: [] }), { status: 500, headers: CORS });
    }

    const url = new URL(request.url);
    const zParam = url.searchParams.get('z');
    const force = url.searchParams.get('refresh') === '1';
    const zoneIdx = Number(zParam);

    if (!Number.isInteger(zoneIdx) || zoneIdx < 0 || zoneIdx >= ZONES.length) {
      return new Response(JSON.stringify({ error: 'Invalid or missing z (0..7)', zones: ZONES.length, results: [] }), { status: 400, headers: CORS });
    }

    const cache = caches.default;
    const cacheKey = new Request(`${url.origin}/?z=${zoneIdx}`, { method: 'GET' });

    if (!force) {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }

    try {
      const results = await fetchZoneGoogle(apiKey, ZONES[zoneIdx]);
      const body = JSON.stringify({
        zone: zoneIdx,
        count: results.length,
        updatedAt: new Date().toISOString(),
        results
      });
      const response = new Response(body, {
        headers: { ...CORS, 'Cache-Control': 'public, max-age=259200' } // 3 أيام
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message || 'error', results: [] }), { status: 500, headers: CORS });
    }
  }
};
