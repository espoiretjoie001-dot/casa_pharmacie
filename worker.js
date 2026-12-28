const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

const CACHE_KEY = 'casa_pharmacies_all_v1';

// شبكة 4×4 تغطي الدار البيضاء الكبرى (16 خلية × 3 صفحات كحد أقصى)
// ملاحظة: خطة Cloudflare المجانية تحد بـ 50 subrequest لكل تشغيل، وهذا التصميم يبقى ضمنه
const GRID = [];
const S = 33.47, N = 33.69, W = -7.73, E = -7.44;
const ROWS = 4, COLS = 4;
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const lat = S + (N - S) * (r + 0.5) / ROWS;
    const lng = W + (E - W) * (c + 0.5) / COLS;
    GRID.push([lat, lng]);
  }
}

function mapPlace(p) {
  const hoursText = (p.regularOpeningHours?.weekdayDescriptions || []).join(' | ');
  const is24h =
    /24\s*h|24\/7|24\s*ساعة|24 ساعة|24h\/24/i.test(hoursText) ||
    (p.regularOpeningHours?.periods || []).some(per => per.open && !per.close);
  return {
    id: p.id,
    name: p.displayName?.text || 'صيدلية',
    address: p.formattedAddress || '',
    phone: p.nationalPhoneNumber || p.internationalPhoneNumber || '',
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    openNow: p.currentOpeningHours?.openNow === true,
    is24h,
    hours: hoursText,
    source: 'google',
    googleMapsUri:
      p.googleMapsUri ||
      `https://www.google.com/maps/search/?api=1&query=${p.location?.latitude},${p.location?.longitude}`
  };
}

async function fetchAllGoogle(apiKey) {
  const seen = new Map();
  const headers = {
    'Content-Type': 'application/json',
    'X-Goog-Api-Key': apiKey,
    'X-Goog-FieldMask':
      'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.location,places.currentOpeningHours,places.regularOpeningHours,places.googleMapsUri,nextPageToken'
  };

  for (const [lat, lng] of GRID) {
    let pageToken = null;
    for (let page = 0; page < 3; page++) {
      const body = {
        includedTypes: ['pharmacy'],
        maxResultCount: 20,
        languageCode: 'ar',
        locationRestriction: {
          circle: { center: { latitude: lat, longitude: lng }, radius: 3600 }
        }
      };
      if (pageToken) body.pageToken = pageToken;

      try {
        const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
          method: 'POST',
          headers,
          body: JSON.stringify(body)
        });
        if (!res.ok) break;
        const data = await res.json();
        (data.places || []).forEach(p => seen.set(p.id, p));
        pageToken = data.nextPageToken;
        if (!pageToken) break;
      } catch (e) {
        break;
      }
    }
    // تأخير صغير لتجنب حدود المعدل
    await new Promise(r => setTimeout(r, 80));
  }

  return Array.from(seen.values())
    .map(mapPlace)
    .filter(p => p.name && p.lat && p.lng);
}

async function buildAndStore(env) {
  const apiKey = env.GOOGLE_KEY;
  if (!apiKey) throw new Error('Missing GOOGLE_KEY secret');
  const results = await fetchAllGoogle(apiKey);
  const body = JSON.stringify({
    count: results.length,
    updatedAt: new Date().toISOString(),
    results
  });
  if (env.PHARMACY_KV) {
    await env.PHARMACY_KV.put(CACHE_KEY, body, { expirationTtl: 86400 });
  }
  return body;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }

    try {
      if (env.PHARMACY_KV) {
        const cached = await env.PHARMACY_KV.get(CACHE_KEY);
        if (cached) {
          return new Response(cached, { headers: CORS });
        }
      }

      const body = await buildAndStore(env);
      return new Response(body, { headers: CORS });
    } catch (e) {
      return new Response(
        JSON.stringify({ error: e.message || 'Worker error', results: [] }),
        { status: 500, headers: CORS }
      );
    }
  },

  // تحديث تلقائي يومياً عند الساعة 04:00 UTC (اختياري)
  async scheduled(event, env, ctx) {
    try {
      await buildAndStore(env);
    } catch (e) {}
  }
};
