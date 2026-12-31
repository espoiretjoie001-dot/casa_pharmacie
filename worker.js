const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

const CASA_BBOX = '33.44,-7.86,33.72,-7.36';
const CACHE_TTL = 86400;
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36' };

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

/* ===== الاستخراج من pharmap على دفعات ===== */
async function extractBatch(start, count) {
  const res = await fetchWithTimeout('https://pharmap.ma/annuaire/casablanca', { headers: UA }, 15000);
  const html = await res.text();
  const links = [...new Set([...html.matchAll(/href="(\/pharmacie\/[^"]+)"/g)].map(m => m[1]))];
  const slice = links.slice(start, start + count);

  const out = [];
  for (const link of slice) {
    try {
      const r = await fetchWithTimeout('https://pharmap.ma' + link, { headers: UA }, 12000);
      const page = await r.text();

      let name = '', address = '', phone = '', lat = null, lng = null;
      const ld = page.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
      if (ld) {
        try {
          const obj = JSON.parse(ld[1]);
          const items = Array.isArray(obj) ? obj : (obj['@graph'] || [obj]);
          for (const it of items) {
            if (/pharmacy/i.test(String(it['@type'] || ''))) {
              name = it.name || name;
              phone = it.telephone || phone;
              if (typeof it.address === 'string') address = it.address;
              else if (it.address) address = [it.address.streetAddress, it.address.addressLocality].filter(Boolean).join(' ');
              lat = Number(it.geo?.latitude) || lat;
              lng = Number(it.geo?.longitude) || lng;
            }
          }
        } catch (e) {}
      }
      if (!phone) phone = (page.match(/href="tel:([^"]+)"/) || [])[1] || '';
      if (!lat) {
        const g = page.match(/(?:query=|ll=|destination=)(-?\d+\.\d+)[,%2C]+(-?\d+\.\d+)/);
        if (g) { lat = Number(g[1]); lng = Number(g[2]); }
      }
      if (!name) name = ((page.match(/<h1[^>]*>([^<]+)<\/h1>/) || [])[1] || '').trim();

      out.push({ name, address, phone, lat, lng, source: 'pharmap', url: 'https://pharmap.ma' + link });
    } catch (e) {}
  }
  return { total: links.length, start, count: out.length, results: out };
}

/* ===== OpenStreetMap ===== */
async function fetchOSM() {
  const query = `[out:json][timeout:25];(nwr["amenity"="pharmacy"](${CASA_BBOX}););out center;`;
  const mirrors = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
  ];
  for (const mirror of mirrors) {
    try {
      const res = await fetchWithTimeout(mirror, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query)
      }, 20000);
      if (!res.ok) continue;
      const data = await res.json();
      if (!Array.isArray(data.elements) || !data.elements.length) continue;
      return data.elements.map(el => {
        const t = el.tags || {};
        const lat = el.lat ?? el.center?.lat;
        const lng = el.lon ?? el.center?.lon;
        const name = t.name || t['name:ar'] || t['name:fr'] || '';
        if (!name || !lat || !lng) return null;
        const hours = t.opening_hours || '';
        return {
          name,
          address: [t['addr:housenumber'], t['addr:street'], t['addr:city'] || 'الدار البيضاء'].filter(Boolean).join(' '),
          phone: t.phone || t['contact:phone'] || t['contact:mobile'] || '',
          lat, lng, hours,
          is24h: /24\s*\/\s*7|24h/i.test(hours),
          source: 'osm'
        };
      }).filter(Boolean);
    } catch (e) {}
  }
  return [];
}

function dedupe(list) {
  const result = [];
  for (const p of list) {
    let merged = false;
    for (const ex of result) {
      const near = Math.abs(ex.lat - p.lat) < 0.00055 && Math.abs(ex.lng - p.lng) < 0.00055;
      const n1 = normName(ex.name), n2 = normName(p.name);
      if (near && (!n1 || !n2 || n1.includes(n2) || n2.includes(n1))) {
        if (!ex.phone && p.phone) ex.phone = p.phone;
        if (!ex.hours && p.hours) ex.hours = p.hours;
        if (p.is24h) ex.is24h = true;
        merged = true;
        break;
      }
    }
    if (!merged) result.push({ ...p });
  }
  return result;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);

    if (url.pathname === '/collect') {
      const page = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <body style="font-family:sans-serif;text-align:center;padding:40px 20px">
      <h2>جمع صيدليات الدار البيضاء</h2><p id="s">جارٍ البدء…</p>
      <script>
      (async () => {
        const s = document.getElementById('s');
        let all = [], start = 0, total = 0;
        while (true) {
          s.textContent = 'جارٍ جلب الدفعة من ' + start + '…';
          const r = await fetch('/extract?start=' + start);
          const d = await r.json();
          total = d.total;
          all = all.concat(d.results);
          s.textContent = 'تم جمع ' + all.length + ' / ' + total;
          start += 40;
          if (start >= total) break;
        }
        const blob = new Blob([JSON.stringify({ count: all.length, results: all }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'pharmacies.json';
        a.click();
        s.textContent = 'انتهى: ' + all.length + ' صيدلية. نزل ملف pharmacies.json';
      })().catch(e => document.getElementById('s').textContent = 'خطأ: ' + e.message);
      <\/script></body>`;
      return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/extract') {
      const start = Number(url.searchParams.get('start') || 0);
      try {
        const data = await extractBatch(start, 40);
        return new Response(JSON.stringify(data, null, 2), { headers: CORS });
      } catch (e) {
        return new Response(JSON.stringify({ error: e.message, results: [] }), { status: 500, headers: CORS });
      }
    }

    const forceRefresh = url.searchParams.get('refresh') === '1';
    const cache = caches.default;
    const cacheKey = new Request(url.origin + '/all-v3', { method: 'GET' });

    if (!forceRefresh) {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }

    try {
      const osm = await fetchOSM();
      const deduped = dedupe(osm);
      const body = JSON.stringify({
        count: deduped.length,
        sources: { osm: osm.length },
        updatedAt: new Date().toISOString(),
        results: deduped.map(p => ({
          id: p.name + '|' + p.lat.toFixed(4) + '|' + p.lng.toFixed(4),
          name: p.name, address: p.address, phone: p.phone,
          lat: p.lat, lng: p.lng, is24h: !!p.is24h,
          hours: p.hours || '', source: p.source,
          googleMapsUri: `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`
        }))
      });
      const response = new Response(body, {
        headers: { ...CORS, 'Cache-Control': `public, max-age=${CACHE_TTL}` }
      });
      if (deduped.length) ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message || 'error', results: [] }), {
        status: 500, headers: CORS
      });
    }
  }
};
