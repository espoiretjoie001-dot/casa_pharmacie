const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

const CACHE_KEY = 'casa_pharmacies_all_v4';

function mapPlace(p) {
  return {
    id: p.id,
    name: p.displayName?.text || 'صيدلية',
    address: p.formattedAddress || '',
    phone: p.nationalPhoneNumber || p.internationalPhoneNumber || '',
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    openNow: p.currentOpeningHours?.openNow === true,
    is24h: false,
    hours: (p.regularOpeningHours?.weekdayDescriptions || []).join(' | '),
    todayHours: '',
    closeTime: '',
    source: 'google',
    googleMapsUri: p.googleMapsUri || ''
  };
}

async function fetchAllGoogle(apiKey) {
  const seen = new Map();
  const headers = {
    'Content-Type': 'application/json',
    'X-Goog-Api-Key': apiKey,
    // الحقول المسموحة فقط في Nearby Search (New) بدون nextPageToken أو حقول غير مدعومة
    'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.location,places.currentOpeningHours,places.regularOpeningHours,places.googleMapsUri'
  };

  // شبكة 3×3 لتغطية الدار البيضاء (9 دوائر، كل دائرة 3 صفحات كحد أقصى)
  const S = 33.48, N = 33.68, W = -7.72, E = -7.45;
  const ROWS = 3, COLS = 3;

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const lat = S + (N - S) * (r + 0.5) / ROWS;
      const lng = W + (E - W) * (c + 0.5) / COLS;
      let pageToken = null;

      for (let page = 0; page < 2; page++) {
        const body = {
          includedTypes: ['pharmacy'],
          maxResultCount: 20,
          languageCode: 'fr',
          locationRestriction: {
            circle: { center: { latitude: lat, longitude: lng }, radius: 3600 }
          }
        };
        if (pageToken) body.pageToken = pageToken;

        const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
          method: 'POST',
          headers,
          body: JSON.stringify(body)
        });

        if (!res.ok) {
          const errText = await res.text();
          // في أول طلب إذا فشل نطبع الخطأ الكامل
          if (seen.size === 0) {
            throw new Error(`Google API ${res.status}: ${errText}`);
          }
          break;
        }

        const data = await res.json();
        (data.places || []).forEach(p => seen.set(p.id, p));
        pageToken = data.nextPageToken;
        if (!pageToken) break;
        await new Promise(r => setTimeout(r, 200));
      }
    }
  }

  return Array.from(seen.values()).map(mapPlace).filter(p => p.name && p.lat && p.lng);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const apiKey = env.GOOGLE_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: 'Missing GOOGLE_KEY', results: [] }), {
        status: 500, headers: CORS
      });
    }

    try {
      const results = await fetchAllGoogle(apiKey);
      return new Response(JSON.stringify({
        count: results.length,
        updatedAt: new Date().toISOString(),
        results
      }), { headers: CORS });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message, results: [] }), {
        status: 500, headers: CORS
      });
    }
  }
};
