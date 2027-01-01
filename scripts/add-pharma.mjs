import fs from 'node:fs';

const data = JSON.parse(fs.readFileSync('pharmacies.json', 'utf8'));
const list = Array.isArray(data) ? data : (data.results || []);
let added = 0, skipped = 0;

const norm = s => (s || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/pharmacie/g, '')
  .replace(/[^a-z0-9]/g, '');

// names already present in Casablanca area
const known = new Set(list
  .filter(p => p.lat > 33.4 && p.lat < 33.75 && p.lng > -7.8 && p.lng < -7.35)
  .map(p => norm(p.name)));

// 1) get names + addresses from comment.ma
const urls = [
  'https://comment.ma/pharmacies-casablanca/',
  'https://comment.ma/pharmacie-casablanca/',
  'https://www.comment.ma/pharmacies-casablanca/'
];
let html = '';
for (const u of urls) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    console.log(u, r.status);
    if (r.ok) { html = await r.text(); break; }
  } catch (e) { console.log(u, e.message); }
}
const text = html.replace(/<script[\s\S]*?<\/script>/g, ' ')
  .replace(/<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<[^>]+>/g, '\n')
  .replace(/&amp;/g, '&').replace(/&#039;|&apos;/g, "'")
  .split('\n').map(s => s.trim()).filter(Boolean);

const found = [];
for (let i = 0; i < text.length; i++) {
  if (/^Pharmacie\s+/i.test(text[i]) && /sidi othmane et mly rachid/i.test(text[i + 1] || '')) {
    found.push({ name: text[i], address: text[i + 2] || '' });
  }
}
console.log('Found in page:', found.length);

// 2) geocode missing ones with Nominatim
for (const f of found) {
  if (known.has(norm(f.name))) { skipped++; continue; }
  const q = encodeURIComponent(f.name + ' Casablanca Maroc');
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&viewbox=-7.65,33.65,-7.42,33.48&bounded=1&q=${q}`;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'pharmacy-app/1.0' } });
    const j = await r.json();
    if (!j.length) { console.log('No coords:', f.name); continue; }
    list.push({
      id: 'comment-' + norm(f.name),
      name: f.name,
      address: (f.address + ' Sidi Othmane Moulay Rachid Casablanca').trim(),
      phone: '',
      lat: parseFloat(j[0].lat), lng: parseFloat(j[0].lon),
      hours: '', is24h: false, source: 'comment.ma'
    });
    known.add(norm(f.name));
    added++;
    console.log('Added:', f.name);
  } catch (e) { console.log('ERROR', f.name, e.message); }
  await new Promise(r => setTimeout(r, 1100));
}

if (!Array.isArray(data)) { data.results = list; data.count = list.length; }
fs.writeFileSync('pharmacies.json', JSON.stringify(data, null, 2));
console.log('Added:', added, 'Skipped:', skipped, 'Total:', list.length);
