import fs from 'node:fs';

const data = JSON.parse(fs.readFileSync('pharmacies.json', 'utf8'));
const list = Array.isArray(data) ? data : (data.results || []);
let added = 0, skipped = 0;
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

async function geocode(q) {
  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1' +
    '&viewbox=-7.65,33.65,-7.42,33.48&bounded=1&q=' + encodeURIComponent(q);
  const r = await fetch(url, { headers: { 'User-Agent': 'pharmacy-app/1.0' } });
  const t = await r.text();
  await sleep(1300);
  try {
    const j = JSON.parse(t);
    return j.length ? { lat: +j[0].lat, lng: +j[0].lon } : null;
  } catch { return null; }
}

for (const f of found) {
  if (known.has(norm(f.name))) { skipped++; continue; }
  const clean = f.address.replace(/grp\.?|groupe/gi, 'groupe')
    .replace(/n°\s*\d+/gi, '').replace(/rue\s*\d+/gi, '').trim();
  const tries = [
    f.name + ' ' + f.address + ' Casablanca',
    f.address + ' Casablanca Maroc',
    clean + ' Moulay Rachid Casablanca',
    f.name + ' Moulay Rachid Casablanca'
  ];
  let pos = null;
  for (const q of tries) { pos = await geocode(q); if (pos) break; }
  if (!pos) { console.log('No coords:', f.name, '|', f.address); continue; }
  list.push({
    id: 'comment-' + norm(f.name),
    name: f.name,
    address: (f.address + ' Sidi Othmane Moulay Rachid Casablanca').trim(),
    phone: '', lat: pos.lat, lng: pos.lng,
    hours: '', is24h: false, source: 'comment.ma'
  });
  known.add(norm(f.name));
  added++;
  console.log('Added:', f.name, pos.lat, pos.lng);
}

if (!Array.isArray(data)) { data.results = list; data.count = list.length; }
fs.writeFileSync('pharmacies.json', JSON.stringify(data, null, 2));
console.log('Added:', added, 'Skipped:', skipped, 'Total:', list.length);
