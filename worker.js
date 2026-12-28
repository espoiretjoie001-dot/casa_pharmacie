const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};
const CACHE_KEY = 'casa_pharmacies_all_v3';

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

function extractToday(reg, currentOpenNow) {
  const now = getCasaNow();
  const periods = reg?.periods || [];
  if (!periods.length) return { todayHours: '', closeTime: '', openNow: currentOpenNow === true, is24h: false };

  let is24 = false, openNow = currentOpenNow === true, closeTime = '';
  const todays = [];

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
  const yest = (now.day + 6) % 7;
  for (const per of periods) {
    if (per.open && per.close && per.open.day === yest && per.close.day === now.day) {
      const o = per.open.hour*60 + (per.open.minute||0);
      const c = per.close.hour*60 + (per.close.minute||0);
      if (c < o && now.minutes < c) { openNow = true; closeTime = fmt(per.close.hour, per.close.minute); }
    }
  }
  return {
    todayHours: is24 ? '24 ساعة' : todays.join(' · '),
    closeTime: is24 ? '24h' : closeTime,
    openNow,
    is24h: is24
  };
}

function mapPlace(p) {
  const ht = (p.regularOpeningHours?.weekdayDescriptions || []).join(' | ');
  const th = extractToday(p.regularOpeningHours, p.currentOpeningHours?.openNow);
  return {
    id: p.id,
    name: p.displayName?.text || 'صيدلية',
    address: p.formattedAddress || '',
    phone: p.nationalPhoneNumber || p.internationalPhoneNumber || '',
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    openNow: th.openNow,
    is24h: th.is24h || /24\s*h|24\/7|24\s*ساعة/i.test(ht),
    hours: ht,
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
    'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.location,places.currentOpeningHours,places.regularOpeningHours,places.googleMapsUri,nextPageToken'
  };
  const S = 33.46, N = 33.70, W = -7.82, E = -7.38;
  const ROWS = 4, COLS = 4;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const lat = S + (N - S) * (r + 0.5) / ROWS;
      const lng = W + (E - W) * (c + 0.5) / COLS;
      let pt = null;
      for (let page = 0; page < 3; page++) {
        const body = {
          includedTypes: ['pharmacy'],
          maxResultCount: 20,
          languageCode: 'fr',
          locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius: 6500 } }
        };
        if (pt) body.pageToken = pt;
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
          pt = data.nextPageToken;
          if (!pt) break;
          await new Promise(r => setTimeout(r, 180));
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
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const key = env.GOOGLE_KEY;
    if (!key) return new Response(JSON.stringify({ error: 'Missing GOOGLE_KEY', results: [] }), { status: 500, headers: CORS });
    try {
      const url = new URL(req.url);
      if (env.PHARMACY_KV && url.searchParams.get('refresh') !== '1') {
        const cached = await env.PHARMACY_KV.get(CACHE_KEY);
        if (cached) return new Response(cached, { headers: CORS });
      }
      const results = await fetchAllGoogle(key);
      const body = JSON.stringify({ count: results.length, updatedAt: new Date().toISOString(), results });
      if (env.PHARMACY_KV) await env.PHARMACY_KV.put(CACHE_KEY, body, { expirationTtl: 86400 });
      return new Response(body, { headers: CORS });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message || 'error', results: [] }), { status: 500, headers: CORS });
    }
  }
};
