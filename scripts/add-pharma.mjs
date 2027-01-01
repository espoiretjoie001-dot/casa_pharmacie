import fs from 'node:fs';

const raw = fs.readFileSync('pharmacies.json', 'utf8');
const data = JSON.parse(raw);
const list = Array.isArray(data) ? data : (data.pharmacies || []);

const norm = (s) => (s || '')
  .toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/pharmacie|pharmacy|صيدلية/g, '')
  .replace(/[^a-z0-9\u0600-\u06ff]/g, '');

const known = new Set(list.map(p => norm(p.name)));
let added = 0;

// Moulay Rachid / Sidi Othmane area, split in tiles
const tiles = [];
for (let lat = 33.50; lat < 33.64; lat += 0.035) {
  for (let lng = -7.60; lng < -7.42; lng += 0.045) {
    tiles.push([lat, lng, lat + 0.035, lng + 0.045]);
  }
}

for (const [s, w, n, e] of tiles) {
  const q = `[out:json][timeout:60];(node["amenity"="pharmacy"](${s},${w},${n},${e});way["amenity"="pharmacy"](${s},${w},${n},${e}););out center tags;`;
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(q)
    });
    if (!res.ok) { console.log('HTTP', res.status); continue; }
    const json = await res.json();
    for (const el of json.elements || []) {
      const t = el.tags || {};
      const name = t.name || t['name:fr'] || t['name:ar'];
      const lat = el.lat ?? el.center?.lat;
      const lng = el.lon ?? el.center?.lon;
      if (!name || !lat || !lng) continue;
      const key = norm(name);
      if (!key || known.has(key)) continue;
      const near = list.some(p =>
        Math.abs((p.lat ?? p.latitude) - lat) < 0.001 &&
        Math.abs((p.lng ?? p.lon ?? p.longitude) - lng) < 0.001
      );
      if (near) continue;
      known.add(key);
      list.push({
        id: 'osm-casablanca-' + el.type + '-' + el.id,
        name,
        lat,
        lng,
        address: [t['addr:street'], t['addr:city']].filter(Boolean).join(', '),
        phone: t.phone || t['contact:phone'] || '',
        source: 'osm-casablanca'
      });
      added++;
    }
  } catch (err) {
    console.log('ERROR', err.message);
  }
  await new Promise(r => setTimeout(r, 1500));
}

if (!Array.isArray(data)) data.pharmacies = list;
fs.writeFileSync('pharmacies.json', JSON.stringify(Array.isArray(data) ? list : data, null, 2));
console.log('Added:', added, 'Total:', list.length);
