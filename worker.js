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

function stripTags(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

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
      out.push({ name, address, phone, lat, lng, hours: '', is24h: false, source: 'pharmap' });
    } catch (e) {}
  }
  return { total: links.length, start, count: out.length, results: out };
}

async function fetchOSM() {
  const query = `[out:json][timeout:25];(nwr["amenity"="pharmacy"](${CASA_BBOX}););out center;`;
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
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'CasaPharmacies/1.0 (contact: espoiretjoie007@gmail.com)',
          'Accept': 'application/json'
        },
        body: 'data=' + encodeURIComponent(query)
      }, 25000);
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

function parseSyndicatPage(html) {
  const blocks = html.split(/<h3[^>]*>/i).slice(1);
  const out = [];
  for (const block of blocks) {
    const name = stripTags((block.match(/^([\s\S]*?)<\/h3>/i) || [])[1] || '');
    if (!name || name.length > 80) continue;
    const rest = stripTags(block.replace(/^[\s\S]*?<\/h3>/i, ''));
    const phoneMatch = rest.match(/\+212[\s\d]{8,14}/);
    const phone = phoneMatch ? phoneMatch[0].replace(/\s+/g, '') : '';
    let address = rest.replace(/\+212[\s\d]{8,14}/, '').trim();
    if (address.length > 160) address = address.slice(0, 160);
    if (!phone && !/casablanca|الدار البيضاء/i.test(address)) continue;
    out.push({ name, address, phone, lat: null, lng: null, hours: '', is24h: false, source: 'syndicat' });
  }
  return out;
}

function normalizeApiItems(data) {
  const arr = Array.isArray(data) ? data : (data.results || data.pharmacies || data.items || data.data || []);
  if (!Array.isArray(arr)) return [];
  return arr.map(p => ({
    name: p.name || p.nom || '',
    address: p.address || p.adresse || '',
    phone: p.phone || p.tel || p.telephone || '',
    lat: Number(p.lat ?? p.latitude) || null,
    lng: Number(p.lng ?? p.longitude ?? p.lon) || null,
    hours: '', is24h: false, source: 'syndicat'
  })).filter(p => p.name);
}

async function fetchSyndicat() {
  const base = 'https://www.mapsyndicat.com/pharmacies/casablanca';
  const debug = [];
  const all = [];
  const seen = new Set();
  const addItems = items => {
    let added = 0;
    for (const it of items) {
      const key = normName(it.name) + '|' + String(it.phone).replace(/\D/g, '').slice(-9);
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(it);
      added++;
    }
    return added;
  };

  const firstRes = await fetchWithTimeout(base, { headers: UA }, 20000);
  const firstHtml = await firstRes.text();
  const firstItems = parseSyndicatPage(firstHtml);
  addItems(firstItems);
  debug.push({ page: 1, found: firstItems.length });

  const apiCandidates = [
    'https://www.mapsyndicat.com/api/pharmacies',
    'https://www.mapsyndicat.com/api/pharmacies?city=Casablanca',
    'https://www.mapsyndicat.com/api/pharmacies?ville=casablanca',
    'https://www.mapsyndicat.com/api/pharmacies?city=casablanca&limit=50&offset=50',
    'https://www.mapsyndicat.com/api/pharmacies?city=Casablanca&limit=50&offset=50',
    'https://www.mapsyndicat.com/api/pharmacies?offset=50&limit=50',
    'https://www.mapsyndicat.com/api/pharmacies?page=2&limit=50',
    'https://www.mapsyndicat.com/api/pharmacies?skip=50&take=50',
    'https://www.mapsyndicat.com/api/pharmacies?cursor=50',
    'https://www.mapsyndicat.com/api/pharmacies?city=casablanca&skip=50'
  ];
  for (const u of apiCandidates) {
    try {
      const res = await fetchWithTimeout(u, { headers: { ...UA, 'Accept': 'application/json', 'Referer': base } }, 15000);
      const text = await res.text();
      let items = [];
      try { items = normalizeApiItems(JSON.parse(text)); } catch (e) { items = parseSyndicatPage(text); }
      debug.push({ api: u, status: res.status, len: text.length, found: items.length, first: items[0]?.name, head: text.slice(0, 160) });
      if (items.length) addItems(items);
    } catch (e) {
      debug.push({ api: u, error: e.message });
    }
  }

  return { results: all, debug };
}

function dedupe(list) {
  const result = [];
  for (const p of list) {
    let merged = false;
    const pPhone = String(p.phone || '').replace(/\D/g, '').slice(-9);
    for (const ex of result) {
      const exPhone = String(ex.phone || '').replace(/\D/g, '').slice(-9);
      const samePhone = pPhone && exPhone && pPhone === exPhone;
      const n1 = normName(ex.name), n2 = normName(p.name);
      const sameName = n1 && n2 && n1 === n2;
      const near = ex.lat && p.lat && Math.abs(ex.lat - p.lat) < 0.00055 && Math.abs(ex.lng - p.lng) < 0.00055;
      if (samePhone || sameName || (near && (!n1 || !n2 || n1.includes(n2) || n2.includes(n1)))) {
        if (!ex.phone && p.phone) ex.phone = p.phone;
        if (!ex.address && p.address) ex.address = p.address;
        if (!ex.lat && p.lat) { ex.lat = p.lat; ex.lng = p.lng; }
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
      const norm = s => String(s||'').toLowerCase().replace(/pharmacie|صيدلية|para|parapharmacie/g,'').replace(/[^\\p{L}\\p{N}]+/gu,' ').trim();
      function dedupe(list){
        const result=[];
        for(const p of list){
          let merged=false;
          const pPhone=String(p.phone||'').replace(/\\D/g,'').slice(-9);
          for(const ex of result){
            const exPhone=String(ex.phone||'').replace(/\\D/g,'').slice(-9);
            const samePhone=pPhone&&exPhone&&pPhone===exPhone;
            const n1=norm(ex.name),n2=norm(p.name);
            const sameName=n1&&n2&&n1===n2;
            const near=ex.lat&&p.lat&&Math.abs(ex.lat-p.lat)<0.00055&&Math.abs(ex.lng-p.lng)<0.00055;
            if(samePhone||sameName||(near&&(!n1||!n2||n1.includes(n2)||n2.includes(n1)))){
              if(!ex.phone&&p.phone)ex.phone=p.phone;
              if(!ex.address&&p.address)ex.address=p.address;
              if(!ex.lat&&p.lat){ex.lat=p.lat;ex.lng=p.lng;}
              if(!ex.hours&&p.hours)ex.hours=p.hours;
              if(p.is24h)ex.is24h=true;
              merged=true;break;
            }
          }
          if(!merged)result.push({...p});
        }
        return result;
      }
      (async () => {
        const s = document.getElementById('s');
        let all = [], start = 0, total = 0;
        while (true) {
          s.textContent = 'pharmap: جلب الدفعة من ' + start + '…';
          const r = await fetch('/extract?start=' + start);
          const d = await r.json();
          total = d.total;
          all = all.concat(d.results);
          s.textContent = 'pharmap: ' + all.length + ' / ' + total;
          start += 40;
          if (start >= total) break;
        }
        s.textContent = 'جارٍ جلب OpenStreetMap…';
        const osmData = await (await fetch('/osm')).json();
        s.textContent = 'جارٍ جلب MapSyndicat…';
        const synData = await (await fetch('/syndicat?full=1')).json();
        const merged = dedupe(all.concat(osmData.results || [], synData.results || []));
        const withGeo = merged.filter(p => p.lat && p.lng).length;
        const blob = new Blob([JSON.stringify({ count: merged.length, results: merged }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'pharmacies.json';
        a.click();
        s.textContent = 'انتهى: pharmap ' + all.length + ' + OSM ' + (osmData.results||[]).length + ' + Syndicat ' + (synData.results||[]).length + ' = بعد الدمج ' + merged.length + ' (منهم ' + withGeo + ' بالإحداثيات)';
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

    if (url.pathname === '/osm') {
      const osm = await fetchOSM();
      return new Response(JSON.stringify({ count: osm.length, results: osm }), { headers: CORS });
    }

    if (url.pathname === '/syndicat') {
      const { results, debug } = await fetchSyndicat();
      const full = url.searchParams.get('full') === '1';
      return new Response(JSON.stringify({ count: results.length, debug, results: full ? results : results.slice(0, 5) }, null, 2), { headers: CORS });
    }

    const forceRefresh = url.searchParams.get('refresh') === '1';
    const cache = caches.default;
    const cacheKey = new Request(url.origin + '/all-v4', { method: 'GET' });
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
          googleMapsUri: 'https://www.google.com/maps/search/?api=1&query=' + p.lat + ',' + p.lng
        }))
      });
      const response = new Response(body, {
        headers: { ...CORS, 'Cache-Control': 'public, max-age=' + CACHE_TTL }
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
