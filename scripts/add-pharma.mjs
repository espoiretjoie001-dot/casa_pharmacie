import fs from 'node:fs';
const file='pharmacies.json';
const data=JSON.parse(fs.readFileSync(file,'utf8'));
const list=Array.isArray(data)?data:[STRIPPED]
const norm=s=>String(s||'').toLowerCase().replace(/pharmacie|صيدلية/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const known=new Set(list.map(p=>norm(p.name)));
let added=0;
// Casablanca + Mohammedia + Bouskoura + Dar Bouazza + Nouaceur + Mediouna + Tit Mellil
for(let lat0=33.32;lat0<33.75;lat0+=0.09){
  for(let lng0=-7.88;lng0<-7.28;lng0+=0.11){
    const bbox=`${lat0.toFixed(3)},${lng0.toFixed(3)},${(lat0+0.09).toFixed(3)},${(lng0+0.11).toFixed(3)}`;
    const query=`[out:json][timeout:60];(node["amenity"="pharmacy"](${bbox});way["amenity"="pharmacy"](${bbox}););out center tags;`;
    try{
      const res=await fetch('https://overpass-api.de/api/interpreter',{method:'POST',body:'data='+encodeURIComponent(query)});
      if(!res.ok){console.log(bbox,'HTTP',res.status);continue;}
      const osm=await res.json();
      let tileAdded=0;
      for(const e of osm.elements||[]){
        const t=e.tags||{};
        const name=t.name||t['name:fr']||'';
        const lat=e.lat??e.center?.lat, lng=e.lon??e.center?.lon;
        if(!name||!lat||!lng||known.has(norm(name)))continue;
        const address=[t['addr:housenumber'],t['addr:street'],t['addr:suburb'],t['addr:city']||'Casablanca'].filter(Boolean).join(' ');
        list.push({name,address,phone:t.phone||t['contact:phone']||'',lat,lng,is24h:/24\/7/.test(t.opening_hours||''),hours:t.opening_hours||'',source:'osm-casablanca'});
        known.add(norm(name));added++;tileAdded++;
      }
      console.log(bbox,'added',tileAdded);
    }catch(e){console.log(bbox,'ERROR',e.message);}
    await new Promise(r=>setTimeout(r,1500));
  }
}
const out=Array.isArray(data)?list:{...data,results:list};
fs.writeFileSync(file,JSON.stringify(out,null,2));
console.log('Added:',added,'Total:',list.length);
