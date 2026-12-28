const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

// 4 مناطق تغطي كامل الدار البيضاء الكبرى
const ZONES = [
  { s: 33.57, w: -7.73, n: 33.70, e: -7.58 }, // NW
  { s: 33.57, w: -7.58, n: 33.70, e: -7.38 }, // NE
  { s: 33.46, w: -7.73, n: 33.57, e: -7.58 }, // SW
  { s: 33.46, w: -7.58, n: 33.57, e: -7.38 }  // SE
];

function getCasaNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Casablanca',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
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

async function fetchZoneGoogle(apiKey, zone) {
  const seen = new Map();
  const headers = {
    'Content-Type': 'application/json',
    'X-Goog-Api-Key': apiKey,
    'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.location,places.currentOpeningHours,places.regularOpeningHours,places.googleMapsUri'
  };
  // 3×3 داخل كل منطقة (9 خلايا × 3 صفحات = 27 طلب كحد أقصى لكل استدعاء)
  const ROWS = 3, COLS = 3;
  const dLat = (zone.n - zone.s) / ROWS;
  const dLng = (zone.e - zone.w) / COLS;
  const radius = Math.round(Math.max(dLat, dLng) * 111000 * 0.65);

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const lat = zone.s + dLat * (r + 0.5);
      const lng = zone.w + dLng * (c + 0.5);
      let pageToken = null;
      for (let page = 0; page < 3; page++) {
        const body = {
          includedTypes: ['pharmacy'],
          maxResultCount: 20,
          languageCode: 'fr',
          locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius } }
        };
        if (pageToken) body.pageToken = pageToken;
        try {
          const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
            method: 'POST', headers, body: JSON.stringify(body)
          });
          if (!res.ok) {
            if (seen.size === 0) throw Error((await res.text()).slice(0, 250));
            break;
          }
          const data = await res.json();
          (data.places || []).forEach(p => seen.set(p.id, p));
          pageToken = data.nextPageToken;
          if (!pageToken) break;
          await new Promise(r => setTimeout(r, 140));
        } catch (e) {
          if (seen.size === 0) throw e;
          break;
        }
      }
    }
  }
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
    const zonesToFetch = zParam !== null && zParam !== '' && ZONES[Number(zParam)]
      ? [ZONES[Number(zParam)]]
      : ZONES;

    const cache = caches.default;
    const cacheKey = new Request(url.origin + '/?z=' + (zParam || 'all'), { method: 'GET' });

    if (url.searchParams.get('refresh') !== '1') {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }

    try {
      let results = [];
      const seen = new Map();
      for (const zone of zonesToFetch) {
        const list = await fetchZoneGoogle(apiKey, zone);
        list.forEach(p => seen.set(p.id, p));
      }
      results = Array.from(seen.values());
      const body = JSON.stringify({
        count: results.length,
        zone: zParam !== null && zParam !== '' ? Number(zParam) : 'all',
        updatedAt: new Date().toISOString(),
        results
      });
      const response = new Response(body, {
        headers: { ...CORS, 'Cache-Control': 'public, max-age=86400' }
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message || 'error', results: [] }), { status: 500, headers: CORS });
    }
  }
};
