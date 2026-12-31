import { readFile, rename, writeFile } from 'node:fs/promises';

const endpoint='https://overpass-api.de/api/interpreter';
const bounds=[12.79,77.39,13.19,77.83];
const query=`[out:json][timeout:30];nwr["amenity"="charging_station"](${bounds.join(',')});out center;`;
const input=process.argv[2];
const output='data/bengaluru-directory.json';
let document;
if (input) {
  document=JSON.parse(await readFile(input,'utf8'));
} else {
  const response=await fetch(endpoint,{method:'POST',body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(42000)});
  if (!response.ok) throw new Error(`Overpass returned HTTP ${response.status}.`);
  document=await response.json();
}
if (document.remark || !Array.isArray(document.elements) || !document.osm3s?.timestamp_osm_base) {
  throw new Error(document.remark || 'The OpenStreetMap response is incomplete.');
}
const records=new Map();
for (const element of document.elements) {
  const {tags={},type,id}=element;
  const {lat,lon}=element.center ?? element;
  if (tags.amenity!=='charging_station' || !['node','way','relation'].includes(type) ||
      !Number.isSafeInteger(id) || !Number.isFinite(lat) || !Number.isFinite(lon) ||
      lat<bounds[0] || lat>bounds[2] || lon<bounds[1] || lon>bounds[3]) continue;
  const key=`${type}/${id}`;
  records.set(key,{id:key,lat,lon,name:tags.name ?? null,operator:tags.operator ?? null,
    address:tags['addr:full'] ?? ([tags['addr:housenumber'],tags['addr:street'],tags['addr:suburb'],tags['addr:postcode']].filter(Boolean).join(', ')||null),
    access:tags.access ?? null,hours:tags.opening_hours ?? null,capacity:tags.capacity ?? null,
    sockets:Object.fromEntries(Object.entries(tags).filter(([tag])=>tag.startsWith('socket:'))),
    source:`https://www.openstreetmap.org/${key}`});
}
if (!records.size) throw new Error('No charging locations were found. The existing snapshot was preserved.');
const stations=[...records.values()];
await writeFile(output+'.tmp',JSON.stringify({source:'OpenStreetMap',license:'ODbL 1.0',bounds,
  timestamp:document.osm3s.timestamp_osm_base,stations},null,2));
await rename(output+'.tmp',output);
console.log(JSON.stringify({stations:stations.length,buildings:0,missing:Object.fromEntries(
  ['name','operator','address','access','hours','capacity'].map(field=>[field,stations.filter(s=>!s[field]).length]))}));
