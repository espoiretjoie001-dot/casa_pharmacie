const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

const CASA_BBOX = '33.44,-7.86,33.72,-7.36';
const CACHE_TTL = 86400; // ثانية (يوم واحد)

function fetchWithTimeout(url, options = {}, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function normName(s) {
  return String(s || '').toLowerCase()
    .replace(/pharmacie|صيدلية|para|parapharmacie/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normPhone(s) {
  return String(s || '').replace(/\D/g, '');
}

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseLatLng(p) {
  let lat = safeNum(
    p.lat ?? p.latitude ?? p.Latitude ?? p.lat_deg ??
    p.geo?.lat ?? p.geo?.latitude ??
    p.location?.latitude ?? p.location?.lat ??
    p.coordinates?.lat
  );
  let lng = safeNum(
    p.lng ?? p.lon ?? p.longitude ?? p.Longitude ?? p.lng_deg ?? p.lon_deg ??
    p.geo?.lng ?? p.geo?.lon ?? p.geo?.longitude ??
    p.location?.longitude ?? p.location?.lng ??
    p.coordinates?.lng ?? p.coordinates?.lon
  );
  if (lat == null || lng == null) {
    const c = p.geometry?.coordinates || p.coordinates;
    if (Array.isArray(c) && c.length >= 2) {
      lng = safeNum(c[0]);
      lat = safeNum(c[1]);
    }
  }
  if (lat == null || lng == null) return null;
  // حدود الدار البيضاء الكبرى
  if (lat < 33.3 || lat > 33.8 || lng < -8.0 || lng > -7.3) return null;
  return { lat, lng };
}

function normalizePlace(p, source) {
  if (!p) return null;
  const name =
    p.name || p.nom || p.title || p.label ||
    p.displayName?.text || p['name:ar'] || p['name:fr'] || '';
  const coords = parseLatLng(p);
  if (!name || !coords) return null;

  const address =
    p.address || p.adresse || p.formattedAddress || p.formatted_address ||
    p.street ||
    [p['addr:housenumber'], p['addr:street'], p['addr:city'] || p.city || p.ville || 'الدار البيضاء']
      .filter(Boolean).join(' ') ||
    'الدار البيضاء';

  const phone =
    p.phone || p.tel || p.telephone ||
    p.nationalPhoneNumber || p.internationalPhoneNumber ||
    p['contact:phone'] || p['contact:mobile'] || '';

  const hours =
    p.hours || p.opening_hours || p.openingHours ||
    p.garde || p.horaire || '';

  const is24h =
    !!p.is24h ||
    /24\s*\/\s*7|24h|24\s*ساعة|24 ساعة|24\/24/i.test(String(hours)) ||
    p.permanent === true || p.h24 === true;

  return {
    name,
    address,
    phone,
    lat: coords.lat,
    lng: coords.lng,
    is24h,
    hours,
    source
  };
}

/* ================= 1) OpenStreetMap ================= */
async function fetchOSM() {
  const query = `[out:json][timeout:25];
(
  nwr["amenity"="pharmacy"](${CASA_BBOX});
);
out center;`;

  const mirrors = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ];

  for (const mirror of mirrors) {
    try {
      const res = await fetchWithTimeout(mirror, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query)
      }, 20000);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.elements) && data.elements.length) {
          return data.elements.map(el => normalizePlace({
            name: el.tags?.name || el.tags?.['name:ar'] || el.tags?.['name:fr'],
            lat: el.lat ?? el.center?.lat,
            lng: el.lon ?? el.center?.lon,
            phone: el.tags?.phone || el.tags?.['contact:phone'] || el.tags?.['contact:mobile'],
            opening_hours: el.tags?.opening_hours,
            'addr:housenumber': el.tags?.['addr:housenumber'],
            'addr:street': el.tags?.['addr:street'],
            'addr:city': el.tags?.['addr:city']
          }, 'osm')).filter(Boolean);
        }
      }
    } catch (e) {}

    try {
      const res = await fetchWithTimeout(mirror + '?data=' + encodeURIComponent(query), {}, 20000);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.elements) && data.elements.length) {
          return data.elements.map(el => normalizePlace({
            name: el.tags?.name || el.tags?.['name:ar'] || el.tags?.['name:fr'],
            lat: el.lat ?? el.center?.lat,
            lng: el.lon ?? el.center?.lon,
            phone: el.tags?.phone || el.tags?.['contact:phone'] || el.tags?.['contact:mobile'],
            opening_hours: el.tags?.opening_hours,
            'addr:housenumber': el.tags?.['addr:housenumber'],
            'addr:street': el.tags?.['addr:street'],
            'addr:city': el.tags?.['addr:city']
          }, 'osm')).filter(Boolean);
        }
      }
    } catch (e) {}
  }
  return [];
}

/* ================= 2) farmaguard-data ================= */
async function fetchFarmaguard() {
  try {
    const res = await fetchWithTimeout(
      'https://raw.githubusercontent.com/walsaidi-lab/farmaguard-data/main/pharmacies.json',
      {}, 15000
    );
    if (!res.ok) return [];
    const data = await res.json();
    const arr = Array.isArray(data) ? data : (data.pharmacies || data.results || data.items || []);
    return arr.map(p => normalizePlace({
      name: p.nom || p.name,
      address: [p.quartier, p.adresse].filter(Boolean).join(' ') || p.address,
      phone: p.tel || p.phone,
      lat: p.lat, lng: p.lng,
      hours: p.garde || p.hours
    }, 'farmaguard')).filter(Boolean);
  } catch (e) { return []; }
}

/* ================= 3) milyasse (GitHub raw) ================= */
async function fetchMilyasse() {
  const candidates = [
    'https://raw.githubusercontent.com/milyasse/pharmacies-garde-maroc/main/public/data/duty/casablanca.json',
    'https://raw.githubusercontent.com/milyasse/pharmacies-garde-maroc/main/public/data/duty/Casablanca.json',
    'https://raw.githubusercontent.com/milyasse/pharmacies-garde-maroc/main/public/data/casablanca.json',
    'https://raw.githubusercontent.com/milyasse/pharmacies-garde-maroc/main/data/casablanca.json',
    'https://raw.githubusercontent.com/milyasse/dabagarde/main/public/data/duty/casablanca.json',
    'https://raw.githubusercontent.com/milyasse/dabagarde/main/public/data/casablanca.json'
  ];

  const results = await Promise.allSettled(
    candidates.map(url => fetchWithTimeout(url, {}, 12000).then(async res => {
      if (!res.ok) return [];
      const data = await res.json();
      const arr = Array.isArray(data) ? data : (data.results || data.pharmacies || data.items || data.data || []);
      return arr.map(p => normalizePlace({
        name: p.nom || p.name || p.name_fr || p.name_ar,
        address: p.adresse || p.address,
        phone: p.tel || p.phone || p.telephone,
        lat: p.lat ?? p.latitude,
        lng: p.lng ?? p.longitude ?? p.lon,
        hours: p.garde || p.horaire || p.hours,
        is24h: p.h24 || p.is24h
      }, 'milyasse')).filter(Boolean);
    }))
  );

  const out = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) out.push(...r.value);
  }
  return out;
}

/* ================= 4) Web JSON-LD (Med.ma, Urgence, Sahha) ================= */
function collectPharmacyLd(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) { obj.forEach(o => collectPharmacyLd(o, out)); return; }

  const type = obj['@type'] || obj.type;
  const typeStr = Array.isArray(type) ? type.join(',') : String(type || '');

  if (/pharmacy|medicalbusiness|drugstore/i.test(typeStr)) {
    const geo = obj.geo || obj.location || {};
    const lat = geo.latitude ?? geo.lat;
    const lng = geo.longitude ?? geo.lng;
    const addr = obj.address;
    let addressText = '';
    if (typeof addr === 'string') addressText = addr;
    else if (addr && typeof addr === 'object') {
      addressText = [addr.streetAddress, addr.addressLocality, addr.postalCode].filter(Boolean).join(' ');
    }
    out.push({
      name: obj.name,
      address: addressText,
      phone: obj.telephone,
      lat, lng,
      hours: obj.openingHours,
      is24h: obj.openingHours && /24/.test(String(obj.openingHours))
    });
  }

  if (obj['@graph']) collectPharmacyLd(obj['@graph'], out);
  if (obj.itemListElement) collectPharmacyLd(obj.itemListElement, out);
}

async function fetchJsonLdFromUrl(url) {
  try {
    const res = await fetchWithTimeout(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36' }
    }, 12000);
    if (!res.ok) return [];
    const html = await res.text();
    const matches = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    const places = [];
    for (const m of matches) {
      try {
        const obj = JSON.parse(m[1]);
        collectPharmacyLd(obj, places);
      } catch (e) {}
    }
    return places.map(p => normalizePlace(p, 'web')).filter(Boolean);
  } catch (e) { return []; }
}

async function fetchWebSources() {
  const urls = [
    'https://med.ma/fr/pharmacies-garde-casablanca',
    'https://urgencemedicale.ma/pharmacie-de-garde-casablanca/',
    'https://sahha.ma/pharmacie-de-garde-casablanca'
  ];
  const settled = await Promise.allSettled(urls.map(u => fetchJsonLdFromUrl(u)));
  const out = [];
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value?.length) out.push(...r.value);
  }
  return out;
}

/* ================= 5) حذف التكرار ================= */
function dedupe(list) {
  const result = [];
  for (const p of list) {
    let merged = false;
    const pPhone = normPhone(p.phone);
    for (const ex of result) {
      const dLat = Math.abs(ex.lat - p.lat);
      const dLng = Math.abs(ex.lng - p.lng);
      const exPhone = normPhone(ex.phone);

      const samePhone = pPhone && exPhone && pPhone === exPhone;
      const near = dLat < 0.00055 && dLng < 0.00055;
      const veryNear = dLat < 0.00022 && dLng < 0.00022;
      const n1 = normName(ex.name), n2 = normName(p.name);
      const nameMatch = !n1 || !n2 || n1.includes(n2) || n2.includes(n1);

      if (samePhone || (near && (nameMatch || veryNear))) {
        if (!ex.phone && p.phone) ex.phone = p.phone;
        if (!ex.hours && p.hours) ex.hours = p.hours;
        if (p.is24h) ex.is24h = true;
        if (!ex.address && p.address) ex.address = p.address;
        if (!ex.sources.includes(p.source)) ex.sources.push(p.source);
        merged = true;
        break;
      }
    }
    if (!merged) result.push({ ...p, sources: [p.source] });
  }
  return result;
}

/* ================= Worker Entry ================= */
export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    const url = new URL(request.url);
    const forceRefresh = url.searchParams.get('refresh') === '1';
    const cache = caches.default;
    const cacheKey = new Request(url.origin + '/all-v2', { method: 'GET' });

    if (!forceRefresh) {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }

    try {
      const [osm, farm, mil, web] = await Promise.allSettled([
        fetchOSM(),
        fetchFarmaguard(),
        fetchMilyasse(),
        fetchWebSources()
      ]);

      const lists = [
        osm.status === 'fulfilled' ? osm.value : [],
        farm.status === 'fulfilled' ? farm.value : [],
        mil.status === 'fulfilled' ? mil.value : [],
        web.status === 'fulfilled' ? web.value : []
      ];
      const counts = lists.map(l => l.length);
      const all = lists.flat();
      const deduped = dedupe(all);
      deduped.sort((a, b) => (Number(b.is24h) - Number(a.is24h)) || a.name.localeCompare(b.name, 'ar'));

      const body = JSON.stringify({
        count: deduped.length,
        sources: { osm: counts[0], farmaguard: counts[1], milyasse: counts[2], web: counts[3] },
        updatedAt: new Date().toISOString(),
        results: deduped.map(p => ({
          id: p.name + '|' + p.lat.toFixed(4) + '|' + p.lng.toFixed(4),
          name: p.name,
          address: p.address,
          phone: p.phone,
          lat: p.lat,
          lng: p.lng,
          is24h: !!p.is24h,
          hours: p.hours || '',
          source: p.sources.join(','),
          googleMapsUri: `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`
        }))
      });

      const response = new Response(body, {
        headers: { ...CORS, 'Cache-Control': `public, max-age=${CACHE_TTL}` }
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message || 'error', results: [] }), {
        status: 500, headers: CORS
      });
    }
  }
};
