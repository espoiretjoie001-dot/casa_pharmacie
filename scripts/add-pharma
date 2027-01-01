import fs from 'node:fs';
const file='pharmacies.json';
const data=JSON.parse(fs.readFileSync(file,'utf8'));
const list=Array.isArray(data)?data:(data.results||[]);
const norm=s=>String(s||'').toLowerCase().replace(/pharmacie|صيدلية/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const known=new Set(list.map(p=>norm(p.name)));
const query=`[out:json][timeout:60];(node["amenity"="pharmacy"](33.535,-7.585,33.595,-7.495);way["amenity"="pharmacy"](33.535,-7.585,33.595,-7.495););out center tags;`;
const res=await fetch('https://overpass-api.de/api/interpreter',{method:'POST',body:'data='+encodeURIComponent(query)});
if(!res.ok)throw new Error('Overpass HTTP '+res.status);
const osm=await res.json();
let added=0;
for(const e of osm.elements||[]){
  const t=e.tags||{};
  const name=t.name||t['name:fr']||'';
  const lat=e.lat??e.center?.lat, lng=e.lon??e.center?.lon;
  if(!name||!lat||!lng||known.has(norm(name)))continue;
  const address=[t['addr:housenumber'],t['addr:street'],t['addr:suburb']||'Hay Moulay Rachid','Casablanca'].filter(Boolean).join(' ');
  list.push({name,address,phone:t.phone||t['contact:phone']||'',lat,lng,is24h:/24\/7/.test(t.opening_hours||''),hours:t.opening_hours||'',source:'osm-moulay-rachid'});
  known.add(norm(name));added++;
}
const out=Array.isArray(data)?list:{...data,results:list};
fs.writeFileSync(file,JSON.stringify(out,null,2));
console.log('Added:',added,'Total:',list.length);
