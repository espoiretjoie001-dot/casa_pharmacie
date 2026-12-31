const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

const BBOX = '33.44,-7.86,33.72,-7.36'; // الدار البيضاء الكبرى
const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];

async function fetchOSM() {
  const query = `[out:json][timeout:25];
(
  nwr["amenity"="pharmacy"](${BBOX});
);
out center;`;

  for (const mirror of MIRRORS) {
    try {
      const res = await fetch(mirror, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query)
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data.elements) && data.elements.length) return data.elements;
    } catch (e) {}
  }
  return [];
}

async function fetchFarmaguard() {
  try {
    const res = await fetch('https://raw.githubusercontent.com/walsaidi-lab/farmaguard-data/main/pharmacies.json');
    if (!res.ok) return [];
    const data = await res.json();
    const arr = data.pharmacies || [];
    return arr.filter(p => p.ville && /casablanca/i.test(p.ville));
  } catch (e) { return []; }
}

function normName(s) {
  return String(s || '').toLowerCase()
    .replace(/pharmacie|صيدلية|para|parapharmacie/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function mapOSM(el) {
  const t = el.tags || {};
  const lat = el.lat ?? el.center?.lat;
  const lng = el.lon ?? el.center?.lon;
  if (!lat || !lng) return null;
  return {
    id: 'osm-' + el.type + '-' + el.id,
    name: t.name || t['name:ar'] || t['name:fr'] || 'صيدلية',
    address: [t['addr:housenumber'], t['addr:street'], t['addr:city'] || 'الدار البيضاء']
      .filter(Boolean).join(' ') || 'الدار البيضاء',
    phone: t.phone || t['contact:phone'] || t['contact:mobile'] || '',
    lat, lng,
    is24h: /24\/7|24h/i.test(t.opening_hours || ''),
    hours: t.opening_hours || '',
    source: 'osm',
    googleMapsUri: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
  };
}

function mapFarm(p) {
  return {
    id: 'fg-' + normName(p.nom) + '-' + p.lat,
    name: p.nom || 'صيدلية',
    address: [p.quartier, p.adresse].filter(Boolean).join(' ') || 'الدار البيضاء',
    phone: p.tel || '',
    lat: Number(p.lat), lng: Number(p.lng),
    is24h: /24|nuit/i.test(p.garde || ''),
    hours: p.garde || '',
    source: 'farmaguard',
    googleMapsUri: ''
  };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    try {
      const [osmEls, farmList] = await Promise.all([fetchOSM(), fetchFarmaguard()]);
      const seen = new Map();

      osmEls.map(mapOSM).filter(Boolean).forEach(p => seen.set(p.id, p));
      farmList.map(mapFarm).forEach(p => {
        if (!seen.has(p.id)) seen.set(p.id, p);
      });

      const results = Array.from(seen.values());
      return new Response(JSON.stringify({
        count: results.length,
        updatedAt: new Date().toISOString(),
        results
      }), { headers: CORS });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message, results: [] }), { status: 500, headers: CORS });
    }
  }
};
