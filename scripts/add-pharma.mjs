import fs from 'node:fs';

const data = JSON.parse(fs.readFileSync('pharmacies.json', 'utf8'));
const list = Array.isArray(data) ? data : (data.results || []);
let added = 0, skipped = 0, approx = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const norm = s => (s || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/pharmacie/g, '')
  .replace(/[^a-z0-9]/g, '');

const known = new Set(list
  .filter(p => p.lat > 33.4 && p.lat < 33.75 && p.lng > -7.8 && p.lng < -7.35)
  .map(p => norm(p.name)));

const r0 = await fetch('https://comment.ma/pharmacie-de-garde-casablanca',
  { headers: { 'User-Agent': 'Mozilla/5.0' } });
console.log('Page', r0.status);
const html = await r0.text();
const text = html.replace(/<script[\s\S]*?<\/script>/g, ' ')
  .replace(/<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<[^>]+>/g, '\n')
  .replace(/&amp;/g, '&').replace(/&#039;|&apos;/g, "'")
  .split('\n').map(s => s.trim()).filter(Boolean);

const found = [];
for (let i = 0; i < text.length; i++) {
  if (/^Pharmacie\s+/i.test(text[i]) && /sidi othmane/i.test(text[i + 1] || '')) {
    found.push({ name: text[i], address: text[i + 2] || '' });
  }
}
console.log('Found in page:', found.length);

async function photon(q) {
  const url = 'https://photon.komoot.io/api/?limit=1&lat=33.57&lon=-7.55' +
    '&bbox=-7.65,33.48,-7.42,33.65&q=' + encodeURIComponent(q);
  try {
    const r = await fetch(url);
    const j = await r.json();
    const c = j.features?.[0]?.geometry?.coordinates;
    return c ? { lat: c[1], lng: c[0] } : null;
  } catch { return null; }
}

// approximate centers per neighbourhood
const anchors = [
  [/bournazel|sadri|raja/i, 33.5745, -7.5504],
  [/massira/i, 33.5650, -7.5450],
  [/rahma/i, 33.5710, -7.5580],
  [/al ?fadl|ennour|essahraoui/i, 33.5600, -7.5350],
  [/sidi othmane/i, 33.5800, -7.5620],
  [/baraka/i, 33.5780, -7.5400],
  [/.*/, 33.5720, -7.5520]
];
let n = 0;
function approxPos(address) {
  const a = anchors.find(([re]) => re.test(address));
  n++;
  const angle = n * 2.4, dist = 0.0012 * Math.ceil(n / 6);
  return { lat: a[1] + Math.cos(angle) * dist, lng: a[2] + Math.sin(angle) * dist };
}

for (const f of found) {
  if (known.has(norm(f.name))) { skipped++; continue; }
  let pos = await photon(f.name + ' Casablanca') ||
            await photon(f.address + ' Casablanca');
  await sleep(300);
  let source = 'comment.ma';
  if (!pos) { pos = approxPos(f.address); source = 'comment.ma-approx'; approx++; }
  list.push({
    id: 'comment-' + norm(f.name),
    name: f.name,
    address: (f.address + ' Sidi Othmane Moulay Rachid Casablanca').trim(),
    phone: '', lat: pos.lat, lng: pos.lng,
    hours: '', is24h: false, source
  });
  known.add(norm(f.name));
  added++;
  console.log('Added:', f.name, source);
}

if (!Array.isArray(data)) { data.results = list; data.count = list.length; }
fs.writeFileSync('pharmacies.json', JSON.stringify(data, null, 2));
console.log('Added:', added, 'Approx:', approx, 'Skipped:', skipped, 'Total:', list.length);
