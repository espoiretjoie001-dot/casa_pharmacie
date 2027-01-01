import fs from 'node:fs';

const data = JSON.parse(fs.readFileSync('pharmacies.json', 'utf8'));
const list = Array.isArray(data) ? data : (data.results || []);
let added = 0, skipped = 0, approx = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const norm = s => (s || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/pharmacie|pharmacy/g, '')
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

// 1) comment.ma : Sidi Othmane / Moulay Rachid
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
}

// 2) Plus Code decoder (short code + Casablanca reference)
const ALPH = '23456789CFGHJMPQRVWX';
function decodePlus(code, refLat = 33.5731, refLng = -7.5898) {
  code = code.toUpperCase().replace('+', '');
  const pairRes = [20, 1, 0.05, 0.0025, 0.000125];
  let rLat = refLat + 90, rLng = refLng + 180, prefix = '';
  for (let i = 0; i < 2; i++) {
    const res = pairRes[i];
    prefix += ALPH[Math.floor(rLat / res)] + ALPH[Math.floor(rLng / res)];
    rLat %= res; rLng %= res;
  }
  const full = prefix + code;
  let lat = -90, lng = -180, res = 0;
  for (let i = 0; i < Math.min(full.length, 10); i += 2) {
    res = pairRes[i / 2];
    lat += ALPH.indexOf(full[i]) * res;
    lng += ALPH.indexOf(full[i + 1]) * res;
  }
  if (full.length > 10) {
    let gLat = 0.000125, gLng = 0.000125;
    for (let i = 10; i < full.length; i++) {
      const v = ALPH.indexOf(full[i]);
      gLat /= 5; gLng /= 4;
      lat += Math.floor(v / 4) * gLat;
      lng += (v % 4) * gLng;
    }
    res = gLat;
  }
  while (lat - refLat > 0.5) lat -= 1;
  while (refLat - lat > 0.5) lat += 1;
  while (lng - refLng > 0.5) lng -= 1;
  while (refLng - lng > 0.5) lng += 1;
  return { lat: lat + res / 2, lng: lng + res / 2 };
}

// 3) All pharmacies from your Google screenshots
// [name, plusCode, address, is24h, phone]
const fromGoogle = [
  ['Pharmacie Saadia', 'HCVP+284', '88 Av. des Forces Auxiliaires, Hay Rajaa 2, Bournazel, Casablanca', false, '0522705332'],
  ['Pharmacie Dune', 'G9WM+FHM', 'Casablanca', true, ''],
  ['Pharmacie Mounir', '', 'Casablanca', true, ''],
  ['Pharmacie El Ahd El Jadid', '', '43 Bd de la Grande Ceinture, Casablanca', true, ''],
  ['Pharmacie Houar', 'HCJX+V66', 'Casablanca', false, ''],
  ['Pharmacie Bennour', 'HC6J+6PC', 'Rue 36, Casablanca', false, ''],
  ['Pharmacie Al Aqsa', '', 'Rue Emile Brunet, Résidence Al Amane, Casablanca', false, ''],
  ['Pharmacie Hay Al Houda', 'HFJF+4X7', 'Casablanca', true, ''],
  ['Pharmacie Fouarat', 'HCHP+HRX', 'Casablanca', true, ''],
  ['Pharmacie Hay Mubaraka', '', '6 Groupe 1 N1, Casablanca', true, ''],
  ['Pharmacie Slaoui', '', '154 Bd du Fouarat, Casablanca', true, ''],
  ['Pharmacie Du Rif', '', '306 Bd Mohammed VI, Casablanca', true, ''],
  ['Pharmacie Rachid', '', 'Av. Sakia El Hamra, Casablanca', false, ''],
  ['Pharmacie Louza', 'HC8X+3HX', 'Casablanca', false, ''],
  ['Pharmacie El Farah', 'HC97+7RW', 'Casablanca', false, ''],
  ['Pharmacie de la Préfecture', 'HC6M+4H3', 'Bd du Nil, Casablanca', false, ''],
  ['Pharmacie AYOUR Sidi Moumen', '', '54 Bd Houcine Assoussi, Sidi Moumen, Casablanca', true, ''],
  ['Pharmacie Le Théâtre', 'HC7W+87M', 'Casablanca', false, ''],
  ['Pharmacie Aya Masjid Hay Nour', '', 'Hay Nour, Bd Abdelkader Essahraoui, Sidi Othman, Casablanca', false, ''],
  ['Pharmacie Albaida', '', '494 Bd Mekdad Lahrizi, Casablanca', false, ''],
  ['Pharmacie Almania', 'HC8W+73Q', 'Hay Sadri, Bournazel, Casablanca', false, ''],
  ['Pharmacie Bab Salmia', '', 'Bd El Joulane, Salmia 2, Casablanca', false, ''],
  ['Pharmacie Essaha Sidi Othman', '', 'Hay Salama I, Rue 108, Sidi Othman, Casablanca', false, ''],
  ['Pharmacie Saadallah', '', 'G2 Rue 35, Casablanca', false, ''],
  ['Pharmacie Al Ahram', 'GCPG+PJ7', 'Casablanca', false, ''],
  ['Pharmacie Le Grand Maghreb', 'HF83+QM6', 'Casablanca', false, ''],
  ['Pharmacie Hay Essalama', 'HC6Q+6MM', 'Casablanca', false, ''],
  ['Pharmacie Bensalah', '', '26 Avenue Said Abou Jemaa, Hay Moulay Rachid, Casablanca', false, ''],
  ['Pharmacie Sanae', 'HC5H+6CC', 'Casablanca', false, ''],
  ['Pharmacie Bensabeur', '', 'Hay Sadri, 43 Avenue Akid Allam, Casablanca', false, ''],
  ['Pharmacie Charif Idrissi', 'G8CC+4MF', 'Casablanca', true, ''],
  ['Pharmacie Anouarie', 'HF54+MG3', 'Casablanca', false, ''],
  ['Pharmacie Abdo', 'HC6H+8MJ', 'Casablanca', false, ''],
  ['Pharmacie Al Madaris', '', '10 Bd de la Liberté, Casablanca', false, ''],
  ['Pharmacie Narjiss', 'HC5V+X6Q', 'Casablanca', false, ''],
  ['Pharmacie Ibn Al Khatib', 'HC6M+XF5', 'Casablanca', false, ''],
  ['Pharmacie Salim', '', 'Casablanca', false, ''],
  ['Pharmacie Essaadi', 'HC69+FW4', 'Casablanca', false, ''],
  ['Pharmacie Hay Moulay Rachid', 'HF65+WV9', 'Hay Moulay Rachid, Casablanca', false, ''],
  ['Pharmacie Mahmoud', '', 'Casablanca', true, ''],
  ['Pharmacie Bab Hraouiyine', 'HC6W+7V9', 'Bd Commandant Driss Al Harti, Casablanca', false, ''],
  ['Pharmacie Al Firdaws Hay Mohammadi', 'HCVW+65Q', 'Hay Mohammadi, Casablanca', false, ''],
  ['Pharmacie Al Hassania', 'HC58+XCP', 'Bd Oued Zem, Casablanca', false, ''],
  ['Pharmacie Afaq', 'HCRM+9QQ', 'Casablanca', false, ''],
  ['Pharmacie Riad Al Oulfa', 'H843+C4M', 'Casablanca', false, ''],
  ['Pharmacie Al Ihssane', '', '123 Rue 12 Groupe 5 Essalama 1, Sidi Othmane, Casablanca', false, ''],
  ['Pharmacie Ouzineb', '', 'Casablanca', false, ''],
  ['Pharmacie Basma', 'HCCQ+H95', '35 Bd Akid El Allam, Bournazel, Casablanca', false, '0522705816'],
  ['Pharmacie Calogera', 'HC57+9CM', 'Casablanca', false, ''],
  ['Pharmacie Milan', 'HC89+M6H', 'Casablanca', false, ''],
  ['Al Wiam Pharmacy', '', '1 Rue 18, Casablanca', false, ''],
  ['Pharmacie Ibn Sina Hay Mohammadi', 'HCQJ+MWR', 'Hay Mohammadi, Casablanca', false, ''],
  ['Pharmacie Azbid', '', '39 Lotissement Assia, Casablanca', true, ''],
  ['Pharmacie Ibnou Zahr', 'HC5J+665', 'Bd du Nil, Casablanca', false, ''],
  ['Pharmacie Al Kawtar', 'HF66+8QG', 'Av. Abdelkader Essahraoui, Hay Moulay Rachid, Casablanca', false, '0520302304'],
  ['Pharmacie Anbar', 'HC62+MG7', 'Casablanca', false, ''],
  ['Pharmacie Quartier des Hôpitaux', '', '279 Bd Abdelmoumen, Casablanca', false, ''],
  ['Pharmacie Al Qahira', 'H9CV+JQJ', '65 Bd de Beni Mguild, Casablanca', false, ''],
  ['Pharmacie Panoramique', '', '150 Bd Panoramique, Casablanca', false, ''],
  ['Pharmacie El Mouna', 'HC77+GX8', 'Casablanca', false, ''],
  ['Pharmacie Hay Hakam', 'HCMG+HF7', '40 Bd Ibn Tachfine, Casablanca', false, ''],
  ['Pharmacie Al Azhar', 'GCW3+7W6', 'Casablanca', false, ''],
  ['Pharmacy Bourgogne', 'H9W6+GHC', 'Casablanca', false, ''],
  ['Pharmacie El Hanaa', 'HC49+R6X', 'Casablanca', false, ''],
  ['Pharmacie Ain Chok', 'HC32+2G7', 'Casablanca', false, ''],
  ['Pharmacie Al Midiouni 1', 'GFW6+XMP', 'Casablanca', false, ''],
  ['Pharmacie Al Barr', 'GFX5+6P6', 'Casablanca', false, ''],
  ['Pharmacie Abou Zaid', 'HFF3+V92', 'Hay Massira II, Rue 36, Bournazel, Casablanca', false, '0522702284'],
  ['Pharmacie Al Atria', 'HFP3+FRQ', 'Casablanca', false, ''],
  ['Pharmacie Fethi', 'HFG6+J3M', 'Casablanca', false, ''],
  ['Pharmacie Hay Rmila', 'HFXW+49Q', 'Casablanca', false, ''],
  ['Pharmacie Vidal', 'HFGH+2V3', 'Casablanca', false, ''],
  ['Pharmacie Dadi', '', 'Casablanca', false, ''],
  ['Pharmacie Chadili', 'HC8P+8M4', 'Casablanca', false, ''],
  ['Pharmacie Sabile', 'HC9Q+3J4', '76 Av. des Forces Auxiliaires, Hay Moulay Rachid, Casablanca', false, '0522373133'],
  ['Pharmacie Nour El Houda', 'HF94+WMM', 'Casablanca', false, ''],
  ['Pharmacie Essakane El Aniqe', 'HC4P+8P9', 'Casablanca', false, ''],
  ['Pharmacie Al Manar', '', 'Casablanca', true, ''],
  ['Pharmacie Al Madina Al Jadida', '', 'Lotiss. Al Madina Al Jadida, Casablanca', false, ''],
  ['Pharmacie Al Anouar', '', 'Casablanca', false, ''],
  ['Pharmacie Al Amane', 'HC7H+9Q8', 'Casablanca', false, ''],
  ['Pharmacie Anouar Sidi Othmane', 'HC4V+2F4', 'Sidi Othmane, Casablanca', false, ''],
  ['Pharmacie Doyour El Karam', 'HF92+J6V', 'Casablanca', false, ''],
  ['Pharmacie El Amira', 'HC68+6P9', 'Casablanca', false, ''],
  ['Pharmacie Al Majd', 'HC7V+4J9', 'Casablanca', false, ''],
  ['Pharmacie Al Maha', 'HC4M+8HM', 'Casablanca', false, ''],
  ['Pharmacie Abou Al Hassan', 'HC8M+QXR', 'Casablanca', false, ''],
  ['Pharmacie Ennakhil', 'HF2F+8X3', 'Casablanca', false, ''],
  ['Pharmacie El Kheir', 'HC9H+2G4', 'Casablanca', false, ''],
  ['Pharmacie Al Fadl', 'HC9V+9R7', 'Casablanca', false, ''],
  ['Pharmacie Bounani', 'HC9V+Q97', 'Casablanca', false, ''],
  ['Pharmacie El Atiq', 'HFG3+J96', 'Casablanca', false, ''],
  ['Pharmacie El Khalil', 'HC8W+9C4', 'Casablanca', false, ''],
  ['Pharmacie Al Amal', 'HC3R+97W', 'Casablanca', false, ''],
  ['Pharmacie Ranya', 'HC3R+W3H', 'Casablanca', false, ''],
  ['Pharmacie Al Moustakbal', 'HFG8+V93', 'Casablanca', false, ''],
  ['Pharmacie Hay El Qods', 'HCQ7+4P4', 'Casablanca', false, ''],
  ['Pharmacie Lina', 'HC4Q+QXR', 'Casablanca', false, ''],
  ['Pharmacie Achams', 'HC7J+9PJ', 'Casablanca', false, ''],
  ['Pharmacie Basmala', 'HC6W+W98', 'Casablanca', false, ''],
  ['Pharmacie Fath Allah', 'HC9P+HQF', 'Casablanca', false, ''],
  ['Pharmacie Dar Essalam', 'HC6G+8P4', 'Casablanca', false, ''],
  ['Pharmacie Souna', 'HC6H+5WX', 'Casablanca', false, ''],
  ['Pharmacie Al Bouchra', 'HC8J+9F4', 'Casablanca', false, ''],
  ['Pharmacie Ibnou Tofail', 'HCG3+6X4', 'Casablanca', false, ''],
  ['Pharmacie Al Fath', 'HFG4+9J8', 'Casablanca', false, ''],
  ['Pharmacie My Driss El Harti', 'HF77+6H6', 'Bd Driss El Harti, Casablanca', false, ''],
  ['Pharmacie Azahir', 'HF9C+2M3', 'Casablanca', false, ''],
  ['Pharmacie Yasmine', 'HC7M+3G8', 'Casablanca', false, ''],
  ['Pharmacie Al Yasmine', 'HC84+HJX', 'Casablanca', false, ''],
  ['Pharmacie Al Manba', 'HC4Q+6QV', 'Casablanca', false, ''],
  ['Pharmacie Al Ikhlass', 'HC6X+Q8G', 'Casablanca', false, ''],
  ['Pharmacie Abou Bakr Essedik', 'HCG4+XW4', 'Casablanca', false, ''],
  ['Pharmacie Othman Ibn Affane', 'HC6J+2J3', 'Casablanca', false, ''],
  ['Pharmacie Al Huda', 'HC8Q+X8R', 'Casablanca', false, ''],
  ['Pharmacie Al Yaqine', 'HCHW+94J', 'Casablanca', false, ''],
  ['Pharmacie Al Wifaq', 'HC5Q+FM4', 'Casablanca', false, ''],
  ['Pharmacie Al Bassatine', 'HC5R+2R8', 'Casablanca', false, ''],
  ['Pharmacie Al Faraj', 'HC8X+4J3', 'Casablanca', false, ''],
  ['Pharmacie Doukkala', 'HFG4+J53', '33 Av. Abdelkader Essahraoui, Massira 1, Hay Moulay Rachid, Casablanca', false, '0522709111'],
  ['Pharmacie Al Baraka', 'HC8R+V7P', 'Casablanca', false, ''],
  ['Pharmacie Al Houda', 'HC7P+9P2', 'Casablanca', false, ''],
  ['Pharmacie Chifa', 'HC9Q+8R8', 'Casablanca', false, ''],
  ['Pharmacie Al Akhawayne', 'HC6P+5M6', 'Casablanca', false, ''],
  ['Pharmacie Massira 3', 'HC8V+6X2', 'Massira 3, Casablanca', false, ''],
  ['Pharmacie Al Maali', 'HC4X+2G4', 'Hay Moulay Rachid, Grp 6, Casablanca', false, ''],
  ['Pharmacie Hay El Baraka', 'HC7P+4H4', 'Hay El Baraka, Casablanca', false, ''],
  ['Pharmacie Al Wiam 2', 'HC9R+C3P', 'Casablanca', false, ''],
  ['Pharmacie Assidk', 'HFG4+4MH', 'Hay Moulay Rachid, Grp 5, Rue 15, Casablanca', false, '0522709277'],
  ['Pharmacie Al Houda Salama', 'HC5R+3XJ', 'Hay Salama, Casablanca', false, ''],
  ['Pharmacie Al Khadra', 'HC5M+8M9', 'Casablanca', false, ''],
  ['Pharmacie Ibn Rochd', 'HC8V+2W8', 'Casablanca', false, ''],
  ['Pharmacie Al Izdihar', 'HC4P+2F3', 'Casablanca', false, ''],
  ['Pharmacie Asafa', 'HC6Q+QJ4', 'Casablanca', false, ''],
  ['Pharmacie Al Jamila', 'HC4M+J43', 'Casablanca', false, ''],
  ['Pharmacie Al Inara', 'HC5R+XR7', 'Casablanca', false, ''],
  ['Pharmacie Al Karama', 'HC6P+8X5', 'Casablanca', false, ''],
  ['Pharmacie Al Khayria', 'HC4P+J92', 'Av. El Maati Ben Ziad, Hay Sadri, Casablanca', false, ''],
  ['Pharmacie Al Moukawama', 'HC7W+2P8', 'Casablanca', false, ''],
  ['Pharmacie Al Mousawate', 'HC6Q+2Q9', 'Casablanca', false, ''],
  ['Pharmacie Al Najah', 'HC5Q+9M7', 'Casablanca', false, ''],
  ['Pharmacie Al Oumma', 'HC4Q+5F6', 'Casablanca', false, ''],
  ['Pharmacie Al Qods', 'HC6Q+3W2', 'Casablanca', false, ''],
  ['Pharmacie Al Wahda', 'HC7Q+7X4', 'Casablanca', false, ''],
  ['Pharmacie Al Walaa', 'HC5P+8Q3', 'Casablanca', false, ''],
  ['Pharmacie Al Jawda', '', 'Hay Raja 1, Rue 6, Bournazel, Sidi Othmane, Casablanca', false, '0522727055'],
  ['Pharmacie Ahlan', '', 'Cité Sidi Othmane II, Rue 6, Casablanca', false, ''],
  ['Pharmacie Albouchra', '', 'Hay Massira II, Rue 44, Casablanca', false, ''],
  ['Pharmacie Alhousna', '', 'Hay Al Baraka, Rue 13, Casablanca', false, ''],
  ['Pharmacie Arrahma', '', 'Hay Rahma, Rue 23, Casablanca', false, '0522700195'],
  ['Pharmacie Assabr', '', 'Hay Moulay Rachid, Grp 6, Rue 38, Casablanca', false, ''],
  ['Pharmacie Assala', '', 'Hay Moulay Rachid, Grp 4, Rue B, Casablanca', false, ''],
  ['Pharmacie Moussaoui', '', 'Hay Rahma, Kiss. Errahma 1, Casablanca', false, '0522700168'],
  ['Pharmacie Lamrissi', '', '45 Av. Khalifa Ben Ismail, Grp 3, Hay Moulay Rachid, Casablanca', false, '0522727370'],
  ['Pharmacie Zaitoun', '', '16 Av. Jaudar Mohamed Ben Abdellah, Hay Moulay Rachid, Casablanca', false, '0520727270'],
  ['Pharmacie Taif', '', 'Hay Massira III, Rue 5, Casablanca', false, '0522719723'],
  ['Pharmacie Otmani', '', 'Hay Massira, Rue 20, Hay Moulay Rachid, Casablanca', false, '0522703473'],
  ['Pharmacie Moulay Rachid', '', 'Hay Moulay Rachid, Groupe 1, Bd Driss El Harti, Casablanca', false, '0522724139'],
  ['Pharmacie du 10 Mars', '', '851 Av. Cdt Driss Lharti, Hay Moulay Rachid, Casablanca', false, '0522577168']
];
fromGoogle.push(
  ['Pharmacie Racha', 'HFQF+PGX', 'Casablanca', false, ''],
  ['Pharmacie Attawfik', '', 'El Oulfa, Casablanca', false, ''],
  ['Azhar Essalam Pharmacy', 'G8Q5+X7G', 'Casablanca', false, ''],
  ['Pharmacie Haffarin', '', 'Rue de Smyrne, Casablanca', false, ''],
  ['Pharmacie Malika', '', 'Bd Modibo Keita, Casablanca', false, ''],
  ['Pharmacie 15 Ramadan', 'H9PR+QPQ', 'Casablanca', false, ''],
  ['Pharmacie Afriquia', 'HC35+V5C', 'Casablanca', false, ''],
  ['Pharmacie Anoual', '', 'Rue Abou Maachar, Casablanca', false, ''],
  ['Pharmacie Watlo', '', 'Av. Day Ouled Sidi Baba, Casablanca', false, ''],
  ['Pharmacie Charles Nicolle', '', '19 Place Louis Pasteur, Casablanca', false, ''],
  ['Pharmacie Al Masjid Al Maarif', '', '76 Rue de l\'Atlas, Maarif, Casablanca', false, ''],
  ['Pharmacie Al Oum', '', 'Bd Anoual, Casablanca', false, ''],
  ['Pharmacie Al Fida', 'H99V+3P2', 'Bd El Fida, Casablanca', false, ''],
  ['Pharmacie Sefrioui', '', 'Casablanca', false, ''],
  ['Pharmacie Derb Bouchentouf', 'H9CV+32W', '223 Rue 40, Derb Bouchentouf, Casablanca', false, ''],
  ['Pharmacie El Talbi', '', '432 Bd Commandant Driss Al Harti, Casablanca', false, ''],
  ['Pharmacie Des Anges', '', 'Quartier Oulad Taleb, Rue 10, Ain Chock, Casablanca', false, ''],
  ['Sheikh Khalifa Pharmacy', '', 'El Oulfa, Casablanca', false, ''],
  ['Pharmacie Moulay Ismail', '', '286 Bd Moulay Ismail, Casablanca', false, ''],
  ['Pharmacie Al Ikram', '', 'Tit Mellil, Casablanca', false, ''],
  ['Pharmacie Al Jawhara', 'H98C+HHP', 'Casablanca', false, ''],
  ['Pharmacie Taiba', '', 'Mosquée Taiba, Casablanca', false, ''],
  ['Pharmacie Dar Essalam Oulfa', '', 'El Oulfa, Casablanca', false, ''],
  ['Pharmacie Derb El Kheir', '', 'Rue 23, Ain Chock, Casablanca', false, ''],
  ['Pharmacie Casa Hills', 'JG68+2FW', 'Casablanca', false, ''],
  ['Pharmacie de la Croix d\'Or', '', '139 Rue Abou Ishak El Marouni, Maarif, Casablanca', false, ''],
  ['Pharmacie Meryem', '', '19 Bd Ibnou Sina, Quartier des Stades, Casablanca', false, ''],
  ['Pharmacie Moulay Driss', '', 'Casablanca', false, ''],
  ['Pharmacie Al Mamounia Belvédère', '', '20 Place Sidi Mohamed, Belvédère, Casablanca', false, ''],
  ['Pharmacie Moumen', 'H97V+75P', 'Casablanca', false, ''],
  ['Pharmacie Attalak', '', 'Bd Bir Anzarane, Derb Gallef, Casablanca', false, ''],
  ['Pharmacie Qamar Bernoussi', '', 'Casablanca', false, ''],
  ['Pharmacie des Stades', '', 'Casablanca', false, ''],
  ['Pharmacie Hachad', 'H98W+MW3', 'Casablanca', false, ''],
  ['Pharmacie Sara', '', 'Addoha, Rés. Al Kawtar, Casablanca', false, ''],
  ['Pharmacie Achcharaf', '', 'Coopérative Achcharaf, Hay Inara, Casablanca', false, ''],
  ['Pharmacy Conseil', '', '637 Bd Mohammed V, Casablanca', false, ''],
  ['Pharmacie Attaysir', 'H9FC+3CG', 'Casablanca', false, ''],
  ['Pharmacie Fadl Allah', '', 'Casablanca', false, ''],
  ['Pharmacie Assem', 'JF27+22M', 'Casablanca', false, ''],
  ['Pharmacie Riad Bouskoura', '', 'Rés. Jazirat Bouskoura, Bouskoura', false, ''],
  ['Pharmacie Achraf', '', 'Résidence Annajd, Bd Anoual, Casablanca', false, ''],
  ['Pharmacie Arrimale Eddahabia', 'JF87+W7X', 'Casablanca', false, ''],
  ['Pharmacie Saad', 'H956+MJC', 'Casablanca', false, ''],
  ['Pharmacie Riad El Ali', '', '188 Av. 2 Mars, Casablanca', false, ''],
  ['Pharmacie Abi Regrag', '', 'El Oulfa, Casablanca', false, ''],
  ['Pharmacie Zeroual Ziyani', '', 'Bab Anassi 2, Sidi Moumen, Casablanca', false, ''],
  ['Pharmacie Al Moultaqa', '', 'Casablanca', false, ''],
  ['Pharmacie Douma', 'HFH7+CF8', 'Casablanca', false, ''],
  ['Pharmacie Abdessamad', 'JG36+H32', 'Casablanca', false, ''],
  ['Pharmacie Al Hizam Al Akhdar', '', 'Résidence Safaa, Rue 1, Casablanca', false, ''],
  ['Pharmacie Hay Kenza', 'G8QC+PJC', 'Casablanca', false, ''],
  ['Pharmacie Zamzam', 'G994+P3P', 'Casablanca', false, ''],
  ['Louvre Pharmacy', 'H9J9+XMP', 'Casablanca', false, ''],
  ['Pharmacie Tariq', 'JF5M+6VP', 'Casablanca', false, ''],
  ['Pharmacie El Houda Derb Soltane', 'H9CR+438', 'Derb Soltane, Casablanca', false, ''],
  ['Pharmacie Madinat Arrahma', '', 'Arrahma, Casablanca', false, ''],
  ['Pharmacie La Résidence', '', '149 Bd de la Résistance, Bd Lahcen Ou Ider, Casablanca', false, ''],
  ['Pharmacie Fatima Zahra', '', 'Casablanca', false, ''],
  ['Pharmacie Arrahmane Sidi Moumen', '', 'Rue 22, Bd Lhoussine Assoussi, Sidi Moumen, Casablanca', false, ''],
  ['Pharmacie Al Abtal', '', '140 Rue Brahim Nakhai, Casablanca', false, ''],
  ['Pharmacie Al Moustachfa', '', '22 Bd Mohammed Zerktouni, Casablanca', false, ''],
  ['Pharmacie Danton', '', '47 Bd Bir Anzarane, Casablanca', false, ''],
  ['Pharmacie Moulay Cherif', '', 'Casablanca', false, ''],
  ['Pharmacie Wouroud Essaada', '', 'Casablanca', false, ''],
  ['Pharmacie Younes', 'JF28+JR3', 'Casablanca', false, ''],
  ['Pharmacie Beyrouth', '', '99 Bis Rue Laayoune, Casablanca', false, ''],
  ['Pharmacie Abou Chouaib Doukali', 'HC74+6FF', '834 Bd Aba Chouaib Doukali, Casablanca', false, ''],
  ['Pharmacie Alexandrie', '', 'Bd d\'Alexandrie, Casablanca', false, ''],
  ['Pharmacie Oum Al Kora', '', 'Casablanca', false, '']
);
for (const [name, code, address, is24h, phone] of fromGoogle) {
  if (known.has(norm(name))) { skipped++; continue; }
  let pos = code ? decodePlus(code) : await photon(name + ' ' + address);
  await sleep(200);
  if (!pos || pos.lat < 33.45 || pos.lat > 33.7 || pos.lng < -7.75 || pos.lng > -7.35) {
    console.log('No coords:', name, code); continue;
  }
  list.push({
    id: 'google-' + norm(name), name, address, phone: phone || '',
    lat: pos.lat, lng: pos.lng, hours: is24h ? '24/24' : '',
    is24h, source: 'google-screenshot'
  });
  known.add(norm(name));
  added++;
  console.log('Added:', name, pos.lat.toFixed(5), pos.lng.toFixed(5));
}
// Fix Pharmacie Otmani location
for (const p of list) {
  if (/otmani|عثماني/i.test(p.name)) {
    p.lat = 33.5759093;
    p.lng = -7.5439151;
    p.address = '114 Rue 20, Hay El Massira 2, Bournazel, Casablanca';
    p.phone = '0522703473';
    p.source = 'manual-fix';
    console.log('Fixed:', p.name, p.lat, p.lng);
  }
}
if (!Array.isArray(data)) { data.results = list; data.count = list.length; }
fs.writeFileSync('pharmacies.json', JSON.stringify(data, null, 2));
console.log('Added:', added, 'Approx:', approx, 'Skipped:', skipped, 'Total:', list.length);
