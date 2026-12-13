// Step 3 of the delimitation pipeline: give every unit its Census 2011 population (total, SC, ST),
// its current district, and the 2008 AC it lies in.
//
// Population sources, in order of precision:
//   a) Villages and Census Towns (CTs): exact Census 2011 PCA figures, placed by the Census village/town POINT
//      (Census_Villages layer: 40,165 of 40,203 villages and 779 of 780 CTs located).
//   b) Statutory towns (municipalities, corporations): exact Census 2011 figure for each WARD when the ward map
//      can be matched (same number of wards as in the Census); otherwise the town total is spread over the town's
//      polygon by AREA. Town polygons: 2011-era municipal polygons in the panchayat layer > WB AMRUT boundary >
//      a circle of the Census town area around the OpenStreetMap place point.
//   c) Anything that cannot be located is spread over its sub-district (logged).
// Every figure records how it was obtained (unit.popMethod), and the totals are checked against the Census.
//
// Inputs:  data/processed/units_geom.json, units_inner.json (from build_units.mjs), data/raw/boundaries/*.geojson,
//          WB_census_data/wb_census2011_pca_all_levels.csv, WB_AC_datasets/*.csv, data/processed/wb_ac_analysis.topojson,
//          data/processed/osm_places.json
// Output:  data/processed/units_attr.json, data/processed/units_pop_report.json
import fs from 'node:fs';
import * as d3 from 'd3';
import { feature } from 'topojson-client';
import { utm45, projectGeom, polygonIndex, inGeom, bboxOf } from './lib/geo.mjs';

const P = 'data/processed', R = 'data/raw/boundaries';
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const csv = (f) => d3.csvParse(fs.readFileSync(f, 'utf8'));
const toUtm = (fc) => fc.features.map((f) => ({ ...f, geometry: projectGeom(f.geometry, utm45) }));

// ---------------------------------------------------------------- units
const units = read(`${P}/units_geom.json`).features;
const inner = read(`${P}/units_inner.json`).features;
const N = units.length;
units.forEach((u, i) => { if (u.properties.uid !== i) throw new Error('uid order'); });
const U = units.map((u, i) => ({ uid: i, kind: u.properties.kind, area_km2: u.properties.area_m2 / 1e6,
  pop: 0, sc: 0, st: 0, popRural: 0, popCT: 0, popTown: 0, methods: new Set(), towns: new Map(), sdPop: new Map() }));
const uIdx = polygonIndex(units.map((u) => u.geometry), 4000);
const findUnit = (x, y, nearest = true) => { const i = uIdx.find(x, y); return i >= 0 || !nearest ? i : uIdx.nearest(x, y); };
const add = (i, pop, sc, st, field, method) => { const u = U[i]; u.pop += pop; u.sc += sc; u.st += st; u[field] += pop; u.methods.add(method); };

// ---------------------------------------------------------------- Census 2011
const pca = csv('WB_census_data/wb_census2011_pca_all_levels.csv');
const C = 'Town/Village code', POP = 'Population - Persons', SC = 'Scheduled Caste population - Persons', ST = 'Scheduled Tribe population - Persons';
const villages = new Map(pca.filter((r) => r.Level === 'VILLAGE').map((r) => [+r[C], { pop: +r[POP], sc: +r[SC], st: +r[ST], sd: r['Sub-district code'], d: r['District code'], name: r.Name }]));
const wardRows = pca.filter((r) => r.Level === 'WARD');
const towns = new Map(); // town code -> {name, d, sd, ct, pop, sc, st, wards: Map(no -> {pop,sc,st})}
for (const r of pca.filter((x) => x.Level === 'TOWN')) {
  const code = +r[C];
  if (!towns.has(code)) towns.set(code, { code, name: r.Name.trim(), d: r['District code'], sd: r['Sub-district code'], ct: /\(CT\)/.test(r.Name), pop: 0, sc: 0, st: 0, wards: new Map() });
  else if (r.Name.length < towns.get(code).name.length) towns.get(code).name = r.Name.trim();
}
for (const r of wardRows) { const t = towns.get(+r[C]); const w = { pop: +r[POP], sc: +r[SC], st: +r[ST] }; t.wards.set(+r['Ward code'], w); t.pop += w.pop; t.sc += w.sc; t.st += w.st; }
const DIST = pca.filter((r) => r.Level === 'DISTRICT' && r['Total/Rural/Urban'] === 'Total');
const stateTot = { pop: d3.sum(DIST, (r) => +r[POP]), sc: d3.sum(DIST, (r) => +r[SC]), st: d3.sum(DIST, (r) => +r[ST]) };

// ---------------------------------------------------------------- a) villages and CTs from points
const pts = read(`${R}/wb_village_points.geojson`).features;
const placed = { villages: 0, villagePop: 0, ct: 0, ctPop: 0, outsideAnyUnit: 0, unknownCode: 0 };
const seenV = new Set(), seenT = new Set(), bigCTs = [], CT_SPREAD = 20000;
for (const f of pts) {
  const code = +f.properties.vil, [x, y] = utm45(...f.geometry.coordinates);
  const v = villages.get(code), t = towns.get(code);
  if (!v && !(t && t.ct)) { placed.unknownCode++; continue; }
  if ((v && seenV.has(code)) || (t && seenT.has(code))) continue;
  const inside = uIdx.find(x, y); const i = inside >= 0 ? inside : uIdx.nearest(x, y);
  if (inside < 0) placed.outsideAnyUnit++;
  if (v) { seenV.add(code); add(i, v.pop, v.sc, v.st, 'popRural', 'village'); U[i].sdPop.set(v.sd, (U[i].sdPop.get(v.sd) || 0) + v.pop); placed.villages++; placed.villagePop += v.pop; }
  else {
    // big Census Towns are spread over a circle of their Census area around the point; small ones stay at the point
    seenT.add(code); placed.ct++; placed.ctPop += t.pop;
    if (t.pop >= CT_SPREAD) bigCTs.push({ t, x, y });
    else { add(i, t.pop, t.sc, t.st, 'popCT', 'census_town'); U[i].towns.set(t.name, t.pop); }
    U[i].sdPop.set(t.sd, (U[i].sdPop.get(t.sd) || 0) + t.pop);
  }
}
// c) not located: give to the unit holding most population of the same sub-district
const unitOfSd = new Map();
U.forEach((u) => { for (const [sd, p] of u.sdPop) if (!unitOfSd.has(sd) || p > U[unitOfSd.get(sd)].sdPop.get(sd)) unitOfSd.set(sd, u.uid); });
const notLocated = [];
for (const [code, v] of villages) if (!seenV.has(code)) { const i = unitOfSd.get(v.sd); if (i == null) continue; add(i, v.pop, v.sc, v.st, 'popRural', 'village_by_subdistrict'); notLocated.push(`${v.name} (${v.pop})`); }
for (const t of towns.values()) if (t.ct && !seenT.has(t.code)) { const i = unitOfSd.get(t.sd); if (i == null) continue; add(i, t.pop, t.sc, t.st, 'popCT', 'ct_by_subdistrict'); U[i].towns.set(t.name, t.pop); notLocated.push(`${t.name} (${t.pop})`); }

// ---------------------------------------------------------------- b) statutory towns
const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/\b(municipal corporation|municipality|corporation|m corp|urban|ward no.*)\b/g, ' ').replace(/[^a-z]/g, '');
const ALIAS = { haora: 'howrah', hughlichinsurah: 'hooghlychinsurah', huglichinsurah: 'hooghlychinsurah', barddhaman: 'burdwan', berhampore: 'baharampur',
  puruliya: 'purulia', darjiling: 'darjeeling', medinipur: 'midnapore', kochbihar: 'coochbehar', chandannagar: 'chandananagar', maddhyamgram: 'madhyamgram',
  jiagunjazimganj: 'jiaganjazimganj', oldmaldah: 'oldmalda', bidhannagar: 'bidhannagar', northdumdum: 'northdumdum', nabadigantaindustrialtownshipauthority: 'nabadigantaindustrialtownship',
  barrackpur: 'barrackpore', suri: 'siuri', arambag: 'arambagh', mal: 'malbazaar', jaynagarmazilpur: 'jaynagarmajilpur', cooperscamp: 'coopercamptownship', tarakeswar: 'tarakeshwar', englishbazar: 'englishbazar', habra: 'habra', baranagar: 'baranagar', uttarparakotrung: 'uttarparakotrung' };
const key = (s) => { const n = norm(s); return ALIAS[n] || n; };
const gpMuni = toUtm(read(`${R}/wb_gp.geojson`)).filter((f) => /\((m|m corp\.?|urban)\)|municipality/i.test(f.properties.gp_name));
const amrutUlb = toUtm(read(`${R}/wb_ulb_amrut.geojson`));
const amrutWards = toUtm(read(`${R}/wb_wards_amrut.geojson`));
const kmcWards = toUtm(read(`${R}/wb_wards_livingatlas.geojson`)).filter((f) => f.properties.town === 'Kolkata');
const osm = fs.existsSync(`${P}/osm_places.json`) ? read(`${P}/osm_places.json`) : [];
const placeTable = csv('WB_AC_datasets/wb_villages_towns_to_ac.csv').filter((r) => r.type === 'town');
const townArea = new Map(placeTable.map((r) => [+r.census2011_code, +r.area_km2_census]));
const townAcs = new Map(placeTable.map((r) => [+r.census2011_code, r.all_acs.split(';').map((s) => +s.slice(-3))]));
const acGeo = (() => { const t = read(`${P}/wb_ac_analysis.topojson`); return feature(t, t.objects.acs).features.sort((a, b) => a.properties.AC_NO - b.properties.AC_NO); })();
const acIdx = polygonIndex(acGeo.map((f) => f.geometry), 5000);

const planarArea = (g) => { let a = 0; for (const poly of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) poly.forEach((ring, k) => { let s = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]); a += (k ? -1 : 1) * Math.abs(s / 2); }); return a; };
/** Spread (pop, sc, st) over the units covering the given geometries, in proportion to covered area (grid sampling). */
function spreadByArea(geoms, w, method, label, field = method.startsWith('census_town') ? 'popCT' : 'popTown') {
  const area = d3.sum(geoms, planarArea), step = Math.min(200, Math.max(15, Math.sqrt(area / 800)));
  const hits = new Map(); let n = 0;
  for (const g of geoms) {
    const [x0, y0, x1, y1] = bboxOf(g);
    for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) {
      if (!inGeom(x, y, g)) continue;
      const i = uIdx.find(x, y); if (i < 0) continue;
      hits.set(i, (hits.get(i) || 0) + 1); n++;
    }
  }
  if (!n) { const [x0, y0, x1, y1] = bboxOf(geoms[0]); const i = uIdx.nearest((x0 + x1) / 2, (y0 + y1) / 2); hits.set(i, 1); n = 1; }
  for (const [i, c] of hits) { const s = c / n; add(i, w.pop * s, w.sc * s, w.st * s, field, method); U[i].towns.set(label, (U[i].towns.get(label) || 0) + w.pop * s); }
  return hits.size;
}
const circle = (x, y, r) => ({ type: 'Polygon', coordinates: [d3.range(0, 2 * Math.PI, Math.PI / 24).map((a) => [x + r * Math.cos(a), y + r * Math.sin(a)]).concat([[x + r, y]])] });

for (const { t: ct, x, y } of bigCTs) spreadByArea([circle(x, y, Math.sqrt(((townArea.get(ct.code) || 3) * 1e6) / Math.PI))], ct, 'census_town_circle', ct.name.replace(/\s*\(CT\)/, ''));
const townReport = [];
for (const t of towns.values()) {
  if (t.ct) continue;
  const k = key(t.name), d = t.d;
  const label = t.name.replace(/\s*\((M|M Corp\.?|M \+ OG|NA|NA \+ OG|CB|ITS|Part)\)/g, '').trim();
  let how = null, nUnits = 0;
  // 1. ward-level: Kolkata (LivingAtlas) or AMRUT wards when the ward count matches the Census
  let wardPolys = null;
  if (t.code === 801742) wardPolys = kmcWards.map((f) => [+f.properties.ward, f.geometry]);
  else {
    const ulb = amrutUlb.find((f) => key(f.properties.name) === k || (k.length > 5 && key(f.properties.name).startsWith(k)));
    if (ulb) { const ws = amrutWards.filter((f) => f.properties.ulb_code === ulb.properties.ulb_code); if (ws.length === t.wards.size && ws.every((f) => t.wards.has(+f.properties.ward_no))) wardPolys = ws.map((f) => [+f.properties.ward_no, f.geometry]); }
  }
  if (wardPolys) {
    for (const [no, g] of wardPolys) { const w = t.wards.get(no); if (w) nUnits += spreadByArea([g], w, 'census_ward', label); }
    const missing = [...t.wards.keys()].filter((no) => !wardPolys.some(([n]) => n === no));
    if (missing.length) throw new Error(`${t.name}: wards without polygon ${missing}`);
    how = 'census wards';
  }
  // 2. town polygon: 2011-era municipal polygon in the panchayat layer, else AMRUT boundary
  if (!how) {
    let geoms = gpMuni.filter((f) => key(f.properties.gp_name) === k && String(f.properties.district_code) === d).map((f) => f.geometry);
    if (!geoms.length) geoms = gpMuni.filter((f) => key(f.properties.gp_name) === k).map((f) => f.geometry);
    if (geoms.length) how = 'municipal polygon (panchayat layer), by area';
    else { geoms = amrutUlb.filter((f) => key(f.properties.name) === k || (k.length > 5 && key(f.properties.name).startsWith(k))).map((f) => f.geometry); if (geoms.length) how = 'AMRUT municipal boundary, by area'; }
    if (geoms.length) nUnits = spreadByArea(geoms, t, 'town_area', label);
  }
  // 3. OpenStreetMap place point inside the town's 2008 ACs, with a circle of the Census town area
  if (!how) {
    const acs = new Set(townAcs.get(t.code) || []);
    const same = (a) => { const b = key(a); return b === k || (k.length >= 5 && b.length >= 5 && (b.startsWith(k) || k.startsWith(b))); };
    const cands = osm.filter((o) => same(o.name) || o.alt.split(';').some(same)).map((o) => ({ o, xy: utm45(o.lon, o.lat) }))
      .map((c) => ({ ...c, ac: acIdx.find(...c.xy) + 1 })).sort((a, b) => (acs.has(b.ac) - acs.has(a.ac)) || ['city', 'town', 'suburb'].indexOf(b.o.place) - ['city', 'town', 'suburb'].indexOf(a.o.place));
    // inside one of the town's 2008 ACs; otherwise the nearest candidate within 25 km of its main AC
    const acPt = acs.size ? (() => { const [x0, y0, x1, y1] = bboxOf(acGeo[[...acs][0] - 1].geometry); return [(x0 + x1) / 2, (y0 + y1) / 2]; })() : null;
    const near = acPt ? cands.map((x) => ({ ...x, dist: Math.hypot(x.xy[0] - acPt[0], x.xy[1] - acPt[1]) })).filter((x) => x.dist < 25000).sort((a, b) => a.dist - b.dist)[0] : null;
    const c = cands.find((x) => acs.has(x.ac)) || near || (acs.size ? null : cands[0]);
    if (c) { const r = Math.sqrt(((townArea.get(t.code) || 5) * 1e6) / Math.PI); nUnits = spreadByArea([circle(...c.xy, r)], t, 'town_osm_circle', label); how = `OSM point (${c.o.place}) + circle of Census area`; }
  }
  // 4. last resort: the town's main 2008 AC, by area of its unit pieces
  if (!how) {
    const ac = (townAcs.get(t.code) || [])[0];
    if (!ac) throw new Error('cannot place ' + t.name);
    nUnits = spreadByArea([acGeo[ac - 1].geometry], t, 'town_ac_fallback', label); how = `spread over 2008 AC ${ac} (not located)`;
  }
  townReport.push({ town: t.name, code: t.code, pop: t.pop, wards: t.wards.size, method: how, units: nUnits });
}

// ---------------------------------------------------------------- district, 2008 AC, block, name
const master = new Map(csv('WB_AC_datasets/wb_ac_master.csv').map((r) => [+r.ac_no, r]));
const distName = (ac) => master.get(ac).district_2026.replace(/^KOLKATA (NORTH|SOUTH)$/, 'KOLKATA');
units.forEach((u, i) => {
  const [x, y] = inner[i].geometry.coordinates;
  let ac = acIdx.find(x, y); if (ac < 0) ac = acIdx.nearest(x, y);
  const a = U[i]; a.ac2008 = ac + 1; a.district = distName(ac + 1);
  const p = u.properties;
  a.name = a.kind === 'gp' ? p.gp_name : a.kind === 'kmc_ward' ? `Kolkata ward ${p.ward}` : a.kind === 'ward' ? `${p.name || 'Municipal'} ward ${p.ward}` : a.kind === 'ulb' ? p.name : '';
  const topTown = [...a.towns].sort((x, y) => y[1] - x[1])[0];
  if (!a.name) a.name = topTown ? `${topTown[0]} (area)` : 'Unpopulated area';
  a.block = [...a.sdPop].sort((x, y) => y[1] - x[1])[0]?.[0] || (topTown ? 'town:' + topTown[0] : '');
  a.gp_code = p.gp_code || null;
});

// ---------------------------------------------------------------- checks + output
const tot = { pop: d3.sum(U, (u) => u.pop), sc: d3.sum(U, (u) => u.sc), st: d3.sum(U, (u) => u.st) };
const byDistrict = d3.rollups(U, (v) => Math.round(d3.sum(v, (u) => u.pop)), (u) => u.district).sort();
const report = {
  units: N, kinds: Object.fromEntries(d3.rollups(U, (v) => v.length, (u) => u.kind)),
  census: stateTot, assigned: Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, Math.round(v)])),
  missingPop: stateTot.pop - Math.round(tot.pop),
  villagesAndCTs: { ...placed, notLocatedSpreadBySubdistrict: notLocated },
  statutoryTowns: d3.rollups(townReport, (v) => ({ towns: v.length, pop: d3.sum(v, (x) => x.pop) }), (x) => x.method.replace(/\(.*\)/, '').replace(/ \d+.*/, '').trim()),
  towns: townReport, byDistrict,
  zeroPopUnits: U.filter((u) => u.pop < 1).length,
};
fs.writeFileSync(`${P}/units_pop_report.json`, JSON.stringify(report, null, 1));
fs.writeFileSync(`${P}/units_attr.json`, JSON.stringify(U.map((u) => ({
  uid: u.uid, kind: u.kind, name: u.name, district: u.district, ac2008: u.ac2008, block: u.block, gp_code: u.gp_code, area_km2: +u.area_km2.toFixed(4),
  pop: Math.round(u.pop), sc: Math.round(u.sc), st: Math.round(u.st), popRural: Math.round(u.popRural), popCT: Math.round(u.popCT), popTown: Math.round(u.popTown),
  popMethod: [...u.methods].join('+') || 'none', towns: [...u.towns.keys()].slice(0, 4),
}))));
console.log(`units ${N} | population assigned ${Math.round(tot.pop).toLocaleString('en')} of ${stateTot.pop.toLocaleString('en')} (missing ${report.missingPop}) | SC ${Math.round(tot.sc)} / ${stateTot.sc} | ST ${Math.round(tot.st)} / ${stateTot.st}`);
console.log('villages/CTs:', JSON.stringify({ ...placed, notLocated: notLocated.length }));
console.log('statutory towns by method:', JSON.stringify(report.statutoryTowns));
console.log('zero-population units:', report.zeroPopUnits, '| districts:', byDistrict.length);
