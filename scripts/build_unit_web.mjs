// Step 6 of the delimitation pipeline: compact unit graph for the browser -> web/data/units_graph.json
// Columns (one entry per unit, index = unit id = geometry index in web/data/units.topojson):
//   name, kind, d (district index), blk (CD block / sub-district code), ac08 (2008 AC no.), pop, sc, st, area (km²),
//   lon, lat (centroid, for numbering seats north→south)
// edges: [u, v, borderMetres, crossings (road+rail+ferry, -1 = not measured), virtual (0/1)]
import fs from 'node:fs';
import * as d3 from 'd3';
import { feature } from 'topojson-client';

const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const G = read('data/processed/units_graph_full.json');
const disp = read('web/data/units.topojson');
const old = read('web/data/wb_graph.json');
if (!G.edges.some((e) => e.crossings)) console.warn('! run build_connectivity.mjs on the unit graph first (no crossings found)');

const geoms = disp.objects.units.geometries;
if (geoms.length !== G.nodes.length) throw new Error(`display layer ${geoms.length} != graph ${G.nodes.length}`);
const cen = geoms.map((g) => d3.geoCentroid(feature(disp, g)));

// districts ordered north -> south (population-weighted latitude), like official numbering
const dNames = [...new Set(G.nodes.map((n) => n.district))];
const lat = new Map(dNames.map((d) => [d, [0, 0]]));
G.nodes.forEach((n, i) => { const a = lat.get(n.district); a[0] += cen[i][1] * (n.pop + 1); a[1] += n.pop + 1; });
dNames.sort((a, b) => lat.get(b)[0] / lat.get(b)[1] - lat.get(a)[0] / lat.get(a)[1]);
const dIdx = new Map(dNames.map((d, i) => [d, i]));

const col = (f) => G.nodes.map(f);
const out = {
  version: 'wb-units-v1',
  note: 'Delimitation units: Gram Panchayats, municipal wards and 1 km cells of towns without ward maps. Census 2011 population.',
  districts: dNames,
  totals: { units: G.nodes.length, pop: d3.sum(G.nodes, (n) => n.pop), sc: d3.sum(G.nodes, (n) => n.sc), st: d3.sum(G.nodes, (n) => n.st) },
  nodes: {
    name: col((n) => n.name), kind: col((n) => n.kind), d: col((n) => dIdx.get(n.district)), blk: col((n) => n.block ?? ''),
    ac08: col((n) => n.ac2008), pop: col((n) => n.pop), sc: col((n) => n.sc), st: col((n) => n.st), area: col((n) => +n.areaKm2.toFixed(2)),
    lon: cen.map((c) => +c[0].toFixed(4)), lat: cen.map((c) => +c[1].toFixed(4)),
  },
  edges: G.edges.map((e) => [e.u, e.v, Math.round(e.borderKm * 1000), e.crossings ? e.crossings.total : -1, e.virtual ? 1 : 0]),
  // reference: the 2008 delimitation (for comparison only)
  ref2008: old.nodes.map((n) => ({ ac: n.ac, name: n.name, district: n.district, reserved: n.reserved2008, pc: n.pc2008, pcName: n.pcName2008 })),
};
fs.writeFileSync('web/data/units_graph.json', JSON.stringify(out));
console.log(`web/data/units_graph.json: ${out.totals.units} units, ${out.edges.length} edges, ${dNames.length} districts, ${(fs.statSync('web/data/units_graph.json').size / 1e6).toFixed(1)} MB`);
console.log('district order:', dNames.join(' > '));

// data-quality summary for the Data tab
const R = read('data/processed/units_pop_report.json');
const byMethod = new Map();
const methodOf = (s) => s.replace(/OSM point \(\w+\)/, "OSM place point").replace(/spread over 2008 AC \d+ \(not located\)/, "not located: spread over its 2008 AC");
for (const t of R.towns) { const key = methodOf(t.method), m = byMethod.get(key) || { towns: 0, pop: 0, names: [] }; m.towns++; m.pop += t.pop; m.names.push(t.town); byMethod.set(key, m); }
const webReport = {
  censusTotal: R.census.pop, censusSC: R.census.sc, censusST: R.census.st, assigned: R.assigned, missingPop: R.missingPop,
  villages: { located: R.villagesAndCTs.villages, ct: R.villagesAndCTs.ct },
  townMethods: [...byMethod].sort((a, b) => b[1].pop - a[1].pop).map(([m, v]) => [m, { towns: v.towns, pop: v.pop, ...(v.towns <= 6 ? { names: v.names } : {}) }]),
};
fs.writeFileSync('web/data/units_report.json', JSON.stringify(webReport));
console.log('web/data/units_report.json:', webReport.townMethods.map(([m, v]) => `${m}: ${v.towns}`).join(' | '));
