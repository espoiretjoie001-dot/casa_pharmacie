const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};
const CASA_BBOX = '33.44,-7.86,33.72,-7.36';
const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36' };
const RANK = { pharmap: 3, syndicat: 2, osm: 1 };

function fetchWithTimeout(url, options = {}, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}
function normName(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/pharmacie|صيدلية|para|parapharmacie/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
function skeleton(s) {
  return normName(s)
    .replace(/\b(el|al|il|le|la|les|de|du|des|ben|ibn)\b/g, ' ')
    .replace(/\b(el|al)(?=[a-z]{3,})/g, '')
    .replace(/\b[a-z]\b/g, ' ')
    .replace(/ph/g, 'f').replace(/ch/g, 'sh').replace(/kh/g, 'x')
    .replace(/gh/g, 'g').replace(/ou/g, 'w').replace(/y/g, 'i')
    .replace(/[aeiou]/g, '')
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, '');
}
function distMeters(a, b) {
  if (!a.lat || !b.lat) return Infinity;
  const dLat = (a.lat - b.lat) * 111320;
  const dLng = (a.lng - b.lng) * 111320 * Math.cos(a.lat * Math.PI / 180);
  return Math.hypot(dLat, dLng);
}

async function extractBatch(start, count) {
  const res = await fetchWithTimeout('https://pharmap.ma/annuaire/casablanca', { headers: UA }, 15000);
  const html = await res.text();
  const links = [...new Set([...html.matchAll(/href="(\/pharmacie\/[^"]+)"/g)].map(m => m[1]))];
  const out = [];
  for (const link of links.slice(start, start + count)) {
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

function findArrays(obj, depth = 0) {
  if (depth > 4 || !obj || typeof obj !== 'object') return [];
  if (Array.isArray(obj)) return obj.length && typeof obj[0] === 'object' ? [obj] : [];
  let out = [];
  for (const v of Object.values(obj)) out = out.concat(findArrays(v, depth + 1));
  return out;
}

async function fetchSyndicat() {
  const debug = [];
  const url = 'https://www.mapsyndicat.com/pharmacies/data/casablanca.json';
  const res = await fetchWithTimeout(url, { headers: UA }, 20000);
  const text = await res.text();
  debug.push({ url, status: res.status, len: text.length });
  let results = [];
  try {
    const data = JSON.parse(text);
    const arrays = findArrays(data).sort((a, b) => b.length - a.length);
    const arr = arrays[0] || [];
    results = arr.map(p => ({
      name: p.name || p.nom || p.title || '',
      address: p.address || p.adresse || p.location || '',
      phone: p.phone || p.tel || p.telephone || p.contact || '',
      lat: Number(p.lat ?? p.latitude ?? p.coords?.lat) || null,
      lng: Number(p.lng ?? p.longitude ?? p.lon ?? p.coords?.lng) || null,
      hours: '', is24h: false, source: 'syndicat'
    })).filter(p => p.name);
  } catch (e) {
    debug.push({ parseError: e.message });
  }
  return { results, debug };
}

function dedupe(list) {
  const result = [];
  for (const p of list) {
    let merged = false;
    const pPhone = String(p.phone || '').replace(/\D/g, '').slice(-9);
    const pSkel = skeleton(p.name);
    for (const ex of result) {
      const exPhone = String(ex.phone || '').replace(/\D/g, '').slice(-9);
      const samePhone = pPhone && exPhone && pPhone === exPhone;
      const exSkel = skeleton(ex.name);
      const sameSkel = pSkel && exSkel && pSkel === exSkel;
      const dist = distMeters(ex, p);
      const skelClose = pSkel && exSkel && (pSkel.includes(exSkel) || exSkel.includes(pSkel));
      if (samePhone || sameSkel || dist < 30 || (dist < 70 && skelClose)) {
        if ((RANK[p.source] || 0) > (RANK[ex.source] || 0)) {
          ex.name = p.name;
          if (p.phone) ex.phone = p.phone;
          if (p.address) ex.address = p.address;
          ex.source = p.source;
        }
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

async function geocodeQuery(q) {
  try {
    const target = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&bounded=1&viewbox=-7.86,33.72,-7.36,33.44&q=' + encodeURIComponent(q);
    const res = await fetchWithTimeout(target, {
      headers: { 'User-Agent': 'CasaPharmacies/1.0 (contact: espoiretjoie007@gmail.com)', 'Accept': 'application/json' }
    }, 15000);
    const data = await res.json();
    if (Array.isArray(data) && data[0]) return { lat: Number(data[0].lat), lng: Number(data[0].lon), via: 'nominatim' };
  } catch (e) {}
  try {
    const target = 'https://photon.komoot.io/api/?limit=1&bbox=-7.86,33.44,-7.36,33.72&q=' + encodeURIComponent(q);
    const res = await fetchWithTimeout(target, { headers: UA }, 15000);
    const data = await res.json();
    const f = data.features && data.features[0];
    if (f) return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], via: 'photon' };
  } catch (e) {}
  return null;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);

    if (url.pathname === '/geocode') {
      const q = url.searchParams.get('q') || '';
      const hit = await geocodeQuery(q);
      return new Response(JSON.stringify({ hit }), { headers: CORS });
    }

    if (url.pathname === '/collect') {
      const page = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <body style="font-family:sans-serif;text-align:center;padding:40px 20px">
      <h2>جمع صيدليات الدار البيضاء</h2><p id="s">جارٍ البدء…</p>
      <script>
      const RANK = { pharmap: 3, syndicat: 2, osm: 1 };
      const norm = s => String(s||'').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').replace(/pharmacie|صيدلية|para|parapharmacie/g,'').replace(/[^\\p{L}\\p{N}]+/gu,' ').trim();
      const skel = s => norm(s).replace(/\\b(el|al|il|le|la|les|de|du|des|ben|ibn)\\b/g,' ').replace(/\\b(el|al)(?=[a-z]{3,})/g,'').replace(/\\b[a-z]\\b/g,' ').replace(/ph/g,'f').replace(/ch/g,'sh').replace(/kh/g,'x').replace(/gh/g,'g').replace(/ou/g,'w').replace(/y/g,'i').replace(/[aeiou]/g,'').replace(/(.)\\1+/g,'$1').replace(/\\s+/g,'');
      const distM = (a,b) => {
        if(!a.lat||!b.lat) return Infinity;
        const dLat=(a.lat-b.lat)*111320;
        const dLng=(a.lng-b.lng)*111320*Math.cos(a.lat*Math.PI/180);
        return Math.hypot(dLat,dLng);
      };
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const cleanAddr = s => String(s||'')
        .replace(/\\b(lot|lotissement|n°|no|num|bis|ter|immeuble|imm|residence|res)\\b\\.?/gi,' ')
        .replace(/\\b\\d+\\b/g,' ')
        .replace(/[,;]+/g,',')
        .replace(/\\s+/g,' ').trim();
      function dedupe(list){
        const result=[];
        for(const p of list){
          let merged=false;
          const pPhone=String(p.phone||'').replace(/\\D/g,'').slice(-9);
          const pSkel=skel(p.name);
          for(const ex of result){
            const exPhone=String(ex.phone||'').replace(/\\D/g,'').slice(-9);
            const samePhone=pPhone&&exPhone&&pPhone===exPhone;
            const exSkel=skel(ex.name);
            const sameSkel=pSkel&&exSkel&&pSkel===exSkel;
            const dist=distM(ex,p);
            const skelClose=pSkel&&exSkel&&(pSkel.includes(exSkel)||exSkel.includes(pSkel));
            if(samePhone||sameSkel||dist<30||(dist<70&&skelClose)){
              if((RANK[p.source]||0)>(RANK[ex.source]||0)){
                ex.name=p.name;
                if(p.phone)ex.phone=p.phone;
                if(p.address)ex.address=p.address;
                ex.source=p.source;
              }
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
      async function geocodeOne(p){
        const addr = cleanAddr(p.address);
        const queries = [
          p.name + ', ' + p.address + ', Casablanca',
          p.name + ', ' + addr + ', Casablanca',
          addr + ', Casablanca',
          p.name + ', Casablanca'
        ];
        for(const q of queries){
          try{
            const d = await (await fetch('/geocode?q=' + encodeURIComponent(q))).json();
            await sleep(1100);
            if(d.hit && d.hit.lat > 33.44 && d.hit.lat < 33.72 && d.hit.lng > -7.86 && d.hit.lng < -7.36){
              p.lat = d.hit.lat;
              p.lng = d.hit.lng;
              p.geocoded = d.hit.via || true;
              return true;
            }
          }catch(e){ await sleep(1100); }
        }
        return false;
      }
      (async () => {
        const s = document.getElementById('s');
        let all = [], start = 0, total = 0;
        while (true) {
          s.textContent = 'pharmap: جلب الدفعة من ' + start + '…';
          const d = await (await fetch('/extract?start=' + start)).json();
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
        let merged = dedupe(all.concat(osmData.results || [], synData.results || []));
        const noGeo = merged.filter(p => !p.lat || !p.lng);
        let fixed = 0;
        for(let i = 0; i < noGeo.length; i++){
          s.textContent = 'إحداثيات بالعنوان: ' + (i + 1) + ' / ' + noGeo.length + ' (تلقاو ' + fixed + ')';
          if(await geocodeOne(noGeo[i])) fixed++;
        }
        merged = dedupe(merged);
        const withGeo = merged.filter(p => p.lat && p.lng).length;
        const blob = new Blob([JSON.stringify({ count: merged.length, results: merged }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'pharmacies.json';
        a.click();
        s.textContent = 'انتهى: pharmap ' + all.length + ' + OSM ' + (osmData.results||[]).length + ' + Syndicat ' + (synData.results||[]).length + ' = بعد الدمج ' + merged.length + ' (منهم ' + withGeo + ' بالإحداثيات، تلقاو بالعنوان ' + fixed + ')';
      })().catch(e => document.getElementById('s').textContent = 'خطأ: ' + e.message);
      <\/script></body>`;
      return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/extract') {
      const start = Number(url.searchParams.get('start') || 0);
      try {
        return new Response(JSON.stringify(await extractBatch(start, 40), null, 2), { headers: CORS });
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
      return new Response(JSON.stringify({ count: results.length, debug, results: full ? results : results.slice(0, 3) }, null, 2), { headers: CORS });
    }

    const osm = await fetchOSM();
    const deduped = dedupe(osm);
    return new Response(JSON.stringify({
      count: deduped.length,
      updatedAt: new Date().toISOString(),
      results: deduped.map(p => ({
        id: p.name + '|' + p.lat.toFixed(4) + '|' + p.lng.toFixed(4),
        name: p.name, address: p.address, phone: p.phone,
        lat: p.lat, lng: p.lng, is24h: !!p.is24h,
        hours: p.hours || '', source: p.source,
        googleMapsUri: 'https://www.google.com/maps/search/?api=1&query=' + p.lat + ',' + p.lng
      }))
    }), { headers: CORS });
  }
};
