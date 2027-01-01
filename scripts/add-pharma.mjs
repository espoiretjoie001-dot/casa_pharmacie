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

// 1) comment.ma list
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
    id: 'comment-' + norm(f.name), name: f.name,
    address: (f.address + ' Sidi Othmane Moulay Rachid Casablanca').trim(),
    phone: '', lat: pos.lat, lng: pos.lng,
    hours: '', is24h: false, source
  });
  known.add(norm(f.name));
  added++;
  console.log('Added:', f.name, source);
}

// 2) Saadia manual
if (!list.some(p => p.id === 'manual-saadia')) {
  list.push({
    id: 'manual-saadia', name: 'Pharmacie Saadia',
    address: '88 Av. des Forces Auxiliaires, Hay Rajaa 2, Bournazel, Casablanca',
    phone: '0522705332', lat: 33.574482, lng: -7.550414,
    hours: '', is24h: false, source: 'manual'
  });
  known.add(norm('Pharmacie Saadia'));
  added++;
  console.log('Added: Pharmacie Saadia');
}

// 3) from Google screenshots (plus codes)
const ALPH = '23456789CFGHJMPQRVWX';
function decodePlus(code, refLat = 33.5731, refLng = -7.5898) {
  code = code.toUpperCase().replace('+', '');
  const pairRes = [20, 1, 0.05, 0.0025, 0.000125];
  let lat = -90, lng = -180, res = 0;
  const full = '8C' + code;
  for (let i = 0; i < Math.min(full.length, 10); i += 2) {
    res = pairRes[i / 2];
    lat += ALPH.indexOf(full[i]) * res;
    lng += ALPH.indexOf(full[i + 1]) * res;
  }
  if (full.length > 10) {
    let rLat = 0.000125, rLng = 0.000125;
    for (let i = 10; i < full.length; i++) {
      const v = ALPH.indexOf(full[i]);
      rLat /= 5; rLng /= 4;
      lat += Math.floor(v / 4) * rLat;
      lng += (v % 4) * rLng;
    }
    res = rLat;
  }
  while (lat - refLat > 0.5) lat -= 1;
  while (refLat - lat > 0.5) lat += 1;
  while (lng - refLng > 0.5) lng -= 1;
  while (refLng - lng > 0.5) lng += 1;
  return { lat: lat + res / 2, lng: lng + res / 2 };
}

const fromGoogle = [
  ['Pharmacie Dune', 'G9WM+FHM', 'Casablanca', true],
  ['Pharmacie Mounir', '', 'Casablanca', true],
  ['Pharmacie El Ahd El Jadid', '', '43 Bd de la Grande Ceinture, Casablanca', true],
  ['Pharmacie Houar', 'HCJX+V66', 'Casablanca', false],
  ['Pharmacie Bennour', 'HC6J+6PC', 'Rue 36, Casablanca', false],
  ['Pharmacie Al Aqsa', '', 'Rue Emile Brunet, Résidence Al Amane, Casablanca', false],
  ['Pharmacie Hay Al Houda', 'HFJF+4X7', 'Casablanca', true],
  ['Pharmacie Fouarat', 'HCHP+HRX', 'Casablanca', true],
  ['Pharmacie Hay Mubaraka', '', '6 Groupe 1 N1, Casablanca', true],
  ['Pharmacie Slaoui', '', '154 Bd du Fouarat, Casablanca', true],
  ['Pharmacie Du Rif', '', '306 Bd Mohammed VI, Casablanca', true],
  ['Pharmacie Rachid', '', 'Av. Sakia El Hamra, Casablanca', false],
  ['Pharmacie Louza', 'HC8X+3HX', 'Casablanca', false],
  ['Pharmacie El Farah', 'HC97+7RW', 'Casablanca', false],
  ['Pharmacie de la Préfecture', 'HC6M+4H3', 'Bd du Nil, Casablanca', false],
  ['Pharmacie AYOUR Sidi Moumen', '', '54 Bd Houcine Assoussi, Sidi Moumen, Casablanca', true],
  ['Pharmacie Le Théâtre', 'HC7W+87M', 'Casablanca', false],
  ['Pharmacie Aya Masjid Hay Nour', '', 'Sahraoui n73, Hay Nour, Bd Abdelkader, Sidi Othman, Casablanca', false],
  ['Pharmacie Albaida', '', '494 Bd Mekdad Lahrizi, Casablanca', false],
  ['Pharmacie Almania', 'HC8W+73Q', 'Casablanca', false],
  ['Pharmacie Bab Salmia', '', 'Résidence Bassatin Al Joulane, Bd El Joulane, Salmia 2, Casablanca', false],
  ['Pharmacie Essaha Sidi Othman', '', 'Hay Salama I, Rue 108, Sidi Othman, Casablanca', false],
  ['Pharmacie Saadallah', '', 'G2 Rue 35, Casablanca', false],
  ['Pharmacie Al Ahram', 'GCPG+PJ7', 'Casablanca', false],
  ['Pharmacie Le Grand Maghreb', 'HF83+QM6', 'Casablanca', false],
  ['Pharmacie Hay Essalama', 'HC6Q+6MM', 'Casablanca', false],
  ['Pharmacie Bensalah', '', '26 Avenue Said Abou Jemaa, Hay Moulay Rachid, Casablanca', false],
  ['Pharmacie Sanae', 'HC5H+6CC', 'Casablanca', false],
  ['Pharmacie Bensabeur', '', 'Hay Sadri, 43 Avenue Akid Allam, Casablanca', false],
  ['Pharmacie Charif Idrissi', 'G8CC+4MF', 'Casablanca', true],
  ['Pharmacie Anouarie', 'HF54+MG3', 'Casablanca', false],
  ['Pharmacie Abdo', 'HC6H+8MJ', 'Casablanca', false],
  ['Pharmacie Al Madaris', '', '10 Bd de la Liberté, Casablanca', false],
  ['Pharmacie Narjiss', 'HC5V+X6Q', 'Casablanca', false],
  ['Pharmacie Ibn Al Khatib', 'HC6M+XF5', 'Casablanca', false],
  ['Pharmacie Salim', '', 'Casablanca', false],
  ['Pharmacie Essaadi', 'HC69+FW4', 'Casablanca', false],
  ['Pharmacie Hay Moulay Rachid', 'HF65+WV9', 'Hay Moulay Rachid, Casablanca', false],
  ['Pharmacie Mahmoud', '', 'Casablanca', true],
  ['Pharmacie Bab Hraouiyine', 'HC6W+7V9', 'Bd Commandant Driss Al Harti, Casablanca', false],
  ['Pharmacie Al Firdaws Hay Mohammadi', 'HCVW+65Q', 'Hay Mohammadi, Casablanca', false],
  ['Pharmacie Al Hassania', 'HC58+XCP', 'Bd Oued Zem, Casablanca', false],
  ['Pharmacie Afaq', 'HCRM+9QQ', 'Casablanca', false],
  ['Pharmacie Riad Al Oulfa', 'H843+C4M', 'Casablanca', false],
  ['Pharmacie Al Ihssane', '', '123 Rue 12 Groupe 5 Essalama 1, Sidi Othmane, Casablanca', false],
  ['Pharmacie Ouzineb', '', 'Casablanca', false],
  ['Pharmacie Basma', 'HCCQ+H95', 'Casablanca', false],
  ['Pharmacie Calogera', 'HC57+9CM', 'Casablanca', false],
  ['Pharmacie Milan', 'HC89+M6H', 'Casablanca', false],
  ['Al Wiam Pharmacy', '', '1 Rue 18, Casablanca', false],
  ['Pharmacie Ibn Sina Hay Mohammadi', 'HCQJ+MWR', 'Hay Mohammadi, Casablanca', false],
  ['Pharmacie Azbid', '', '39 Lotissement Assia, Casablanca', true],
  ['Pharmacie Ibnou Zahr', 'HC5J+665', 'Bd du Nil, Casablanca', false],
  ['Pharmacie Al Kawtar', 'HF66+8QG', 'Casablanca', false],
  ['Pharmacie Anbar', 'HC62+MG7', 'Casablanca', false],
  ['Pharmacie Quartier des Hôpitaux', '', '279 Bd Abdelmoumen, Casablanca', false],
  ['Pharmacie Al Qahira', 'H9CV+JQJ', '65 Bd de Beni Mguild, Casablanca', false],
  ['Pharmacie Panoramique', '', '150 Bd Panoramique, Casablanca', false],
  ['Pharmacie El Mouna', 'HC77+GX8', 'Casablanca', false],
  ['Pharmacie Hay Hakam', 'HCMG+HF7', 'Hakam 1 Rue 21, 40 Bd Ibn Tachfine, Casablanca', false],
  ['Pharmacie Al Azhar', 'GCW3+7W6', 'Casablanca', false],
  ['Pharmacy Bourgogne', 'H9W6+GHC', 'Casablanca', false],
  ['Pharmacie El Hanaa', 'HC49+R6X', 'Casablanca', false],
  ['Pharmacie Ain Chok', 'HC32+2G7', 'Casablanca', false],
  ['Pharmacie Al Midiouni 1', 'GFW6+XMP', 'Casablanca', false],
  ['Pharmacie Al Barr', 'GFX5+6P6', 'Casablanca', false],
  ['Pharmacie Abou Zaid', 'HFF3+V92', 'Casablanca', false],
  ['Pharmacie Al Atria', 'HFP3+FRQ', 'Casablanca', false],
  ['Pharmacie Fethi', 'HFG6+J3M', 'Casablanca', false]
];

for (const [name, code, address, is24h] of fromGoogle) {
  if (known.has(norm(name))) { skipped++; continue; }
  let pos = code ? decodePlus(code) : await photon(name + ' ' + address);
  await sleep(200);
  if (!pos || pos.lat < 33.45 || pos.lat > 33.7 || pos.lng < -7.75 || pos.lng > -7.35) {
    console.log('No coords:', name); continue;
  }
  list.push({
    id: 'google-' + norm(name), name, address, phone: '',
    lat: pos.lat, lng: pos.lng, hours: is24h ? '24/24' : '',
    is24h, source: 'google-screenshot'
  });
  known.add(norm(name));
  added++;
  console.log('Added:', name, pos.lat.toFixed(5), pos.lng.toFixed(5));
}

if (!Array.isArray(data)) { data.results = list; data.count = list.length; }
fs.writeFileSync('pharmacies.json', JSON.stringify(data, null, 2));
console.log('Added:', added, 'Approx:', approx, 'Skipped:', skipped, 'Total:', list.length);
