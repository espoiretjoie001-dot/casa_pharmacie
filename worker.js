const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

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
  const wdName = get('weekday');
  return {
    day: map[wdName] ?? 0,
    minutes: (parseInt(get('hour'),10)||0)*60 + (parseInt(get('minute'),10)||0)
  };
}

function fmt(h, m) {
  return String(h).padStart(2,'0') + ':' + String(m||0).padStart(2,'0');
}

function extractToday(reg, fallbackOpenNow) {
  const now = getCasaNow();
  const periods = reg?.periods || [];
  let is24 = false, openNow = fallbackOpenNow === true, closeTime = '';
  const todays = [];

  if (periods.length) {
    for (const per of periods) {
      if (!per.open) continue;
      if (per.open.day === now.day) {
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
    // جلسة بدأت أمس وانتهت اليوم
    const yest = (now.day + 6) % 7;
    for (const per of periods) {
      if (per.open && per.close && per.open.day === yest && per.close.day === now.day) {
        const o = per.open.hour*60 + (per.open.minute||0);
        const c = per.close.hour*60 + (per.close.minute||0);
        if (c < o && now.minutes < c) { openNow = true; closeTime = fmt(per.close.hour, per.close.minute); }
      }
    }
  } else {
    // احتياطي: النص الفرنسي weekdayDescriptions (lundi...dimanche)
    const arr = reg?.weekdayDescriptions || [];
    const mapFr = { Mon:0, Tue:1, Wed:2, Thu:3, Fri:4, Sat:5, Sun:6 };
    const idx = mapFr[['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][now.day]];
    let raw = (arr[idx] || '').replace(/^[^:]+:\s*/, '').replace('–', '-').trim();
    if (/24/.test(raw)) { is24 = true; openNow = true; }
    const m = raw.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (m) {
      const o = +m[1]*60 + +m[2], c = +m[3]*60 + +m[4];
      if (now.minutes >= o && now.minutes <= c) {
        openNow = true;
        closeTime = fmt(+m[3], +m[4]);
      } else {
        if (fallbackOpenNow !== true) openNow = false;
      }
    }
    if (raw) todays.push(raw);
  }

  return {
    todayHours: is24 ? '24 ساعة' : todays.join(' · '),
    closeTime: is24 ? '24h' : closeTime,
    openNow,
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

async function fetchAllGoogle(apiKey) {
  const seen = new Map();
  const headers = {
    'Content-Type': 'application/json',
    'X-Goog-Api-Key': apiKey,
    'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.location,places.currentOpeningHours,places.regularOpeningHours,places.googleMapsUri'
  };

  const S = 33.48, N = 33.68, W = -7.72, E = -7.45;
  const ROWS = 4, COLS = 4;
  const RADIUS = 4200;

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const lat = S + (N - S) * (r + 0.5) / ROWS;
      const lng = W + (E - W) * (c + 0.5) / COLS;
      let pageToken = null;

      for (let page = 0; page < 3; page++) {
        const body = {
          includedTypes: ['pharmacy'],
          maxResultCount: 20,
          languageCode: 'fr',
          locationRestriction: {
            circle: { center: { latitude: lat, longitude: lng }, radius: RADIUS }
          }
        };
        if (pageToken) body.pageToken = pageToken;

        try {
          const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
            method: 'POST',
            headers,
            body: JSON.stringify(body)
          });
          if (!res.ok) {
            if (seen.size === 0) throw Error((await res.text()).slice(0, 250));
            break;
          }
          const data = await res.json();
          (data.places || []).forEach(p => seen.set(p.id, p));
          pageToken = data.nextPageToken;
          if (!pageToken) break;
          await new Promise(r => setTimeout(r, 150));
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
    const cache = caches.default;
    const cacheKey = new Request(url.origin + '/', { method: 'GET' });

    if (url.searchParams.get('refresh') !== '1') {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }

    try {
      const results = await fetchAllGoogle(apiKey);
      const body = JSON.stringify({
        count: results.length,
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
