import fs from 'node:fs';

const URLS = [
  'https://garde24.ma/ar/pharmacie-de-garde/casablanca',
  'https://garde24.ma/pharmacie-de-garde/casablanca',
  'https://gardemaroc.com/casablanca',
  'https://gardemaroc.com/pharmacie-de-garde/casablanca'
];

const norm = s => String(s || '').toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/pharmacie|para|parapharmacie|صيدلية/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const found = new Map();
function add(g) {
  if (!g.name) return;
  const key = norm(g.name);
  if (!key || key.length < 2) return;
  const ex = found.get(key);
  if (ex) {
    ex.address ||= g.address || '';
    ex.phone ||= g.phone || '';
    ex.lat ??= g.lat ?? null;
    ex.lng ??= g.lng ?? null;
    ex.gardeUntil ||= g.gardeUntil || '';
  } else found.set(key, { address: '', phone: '', lat: null, lng: null, gardeUntil: '', ...g });
}

function extractUntil(line) {
  const t = line.trim();
  if (/24\s*\/\s*24|24\s*ساعة|24h/i.test(t)) return '24/24';
  const m = t.match(/(?:حتى|إلى غاية|jusqu.à|until)[^\d]*(\d{1,2})[:h](\d{2})/i);
  if (m) {
    const time = m[1].padStart(2, '0') + ':' + m[2];
    if (time === '09:00') return 'حتى 09:00 غداً';
    if (time === '00:00') return 'حتى منتصف الليل';
    return 'حتى ' + time;
  }
  if (/منتصف الليل|minuit|midnight/i.test(t)) return 'حتى منتصف الليل';
  return '';
}

function parseHtml(html) {
  const before = found.size;
  function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (o.name && /pharmacie|صيدلية/i.test(o.name)) {
      const addr = typeof o.address === 'string' ? o.address
        : [o.address?.streetAddress, o.address?.addressLocality].filter(Boolean).join(', ');
      add({ name: o.name, address: addr || '', phone: o.telephone || '',
        lat: Number(o.geo?.latitude) || null, lng: Number(o.geo?.longitude) || null,
        gardeUntil: extractUntil(JSON.stringify(o.openingHours || '')) });
    }
    Object.values(o).forEach(walk);
  }
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1])); } catch {}
  }
  for (const m of html.matchAll(/"name"\s*:\s*"((?:Pharmacie|صيدلية)[^"]{2,60})"/gi)) {
    add({ name: m[1].replace(/\\u[\dA-Fa-f]{4}/g, c => String.fromCharCode(parseInt(c.slice(2), 16))) });
  }
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'");
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  let current = null;
  for (const t of lines) {
    if (/^(Pharmacie|صيدلية)\s+\S/.test(t) && t.length < 60 && !/garde|حراسة|الدار البيضاء$/.test(t)) {
      current = t;
      add({ name: t });
    } else if (current) {
      const until = extractUntil(t);
      if (until) add({ name: current, gardeUntil: until });
    }
  }
  return found.size - before;
}

for (const url of URLS) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13)' } });
    const html = await res.text();
    const added = res.ok ? parseHtml(html) : 0;
    console.log(url, res.status, html.length, 'bytes, new:', added, 'total:', found.size);
  } catch (e) { console.log(url, 'ERROR', e.message); }
}
if (!found.size) { console.error('Nothing found'); process.exit(1); }

const local = JSON.parse(fs.readFileSync('pharmacies.json', 'utf8')).results || [];
const byNorm = new Map(local.map(p => [norm(p.name), p]));
const results = [];
for (const g of found.values()) {
  const key = norm(g.name);
  let match = byNorm.get(key);
  if (!match) for (const [k, p] of byNorm) {
    if (k && key && (k.includes(key) || key.includes(k))) { match = p; break; }
  }
  results.push({
    name: match?.name || g.name,
    address: match?.address || g.address || '',
    phone: match?.phone || g.phone || '',
    lat: match?.lat ?? g.lat,
    lng: match?.lng ?? g.lng,
    gardeUntil: g.gardeUntil || (match?.is24h ? '24/24' : ''),
    matched: !!match,
    garde: true
  });
}

const out = { updated: new Date().toISOString(), count: results.length, results };
fs.writeFileSync('garde.json', JSON.stringify(out, null, 1));
console.log('Saved garde.json:', results.length, 'with until:', results.filter(r => r.gardeUntil).length);
console.log(results.map(r => r.name + ' [' + (r.gardeUntil || '?') + ']').join(' | '));
