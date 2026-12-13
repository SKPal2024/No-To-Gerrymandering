// Named places (city/town/suburb/village…) from the OpenStreetMap West Bengal extract, used only to LOCATE
// Census towns that have no boundary polygon. Output: data/processed/osm_places.json  [{name, alt, place, lon, lat}]
import fs from 'node:fs';
import { createOSMStream } from 'osm-pbf-parser-node';
const PBF = 'data/raw/osm/west_bengal-latest.osm.pbf';
const KEEP = /^(city|town|suburb|village|hamlet|neighbourhood|quarter|locality)$/;
const out = [];
for await (const item of createOSMStream(PBF, { withInfo: false })) {
  if (item.type === 'way' || item.type === 'relation') break; // nodes come first
  const t = item.tags;
  if (item.type !== 'node' || !t || !KEEP.test(t.place || '') || !(t.name || t['name:en'])) continue;
  out.push({ name: t['name:en'] || t.name, alt: [t.name, t.alt_name, t.old_name, t.official_name].filter(Boolean).join(';'), place: t.place, lon: item.lon, lat: item.lat });
}
fs.mkdirSync('data/processed', { recursive: true });
fs.writeFileSync('data/processed/osm_places.json', JSON.stringify(out));
console.log(`osm_places.json: ${out.length} named places`);
