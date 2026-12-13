// Practical connectivity of each AC border: is it crossed by a road, railway or ferry?
//
// Why: two ACs can share a border along a river, a ridge or a forest with no way across. Polygon adjacency alone
// would treat them as neighbours. Here a border counts as "connected" if at least one transport line crosses it.
//
// Source: OpenStreetMap (ODbL) via the openstreetmap.fr West Bengal extract. Lines used:
//   roads   highway = motorway | trunk | primary | secondary | tertiary (+ their _link roads)
//   rail    railway = rail
//   ferry   route = ferry
// Smaller roads (unclassified, residential, tracks) are NOT used, so "no crossing" means "no road of tertiary
// class or above, no railway, no ferry" — not "impossible to cross". The engine therefore offers this as a
// penalty or an optional hard rule, never as a silent default.
//
// Usage: node build_connectivity.mjs [topology] [graph] [manifest] [nameField]
//   defaults: the 294-AC graph (data/processed/wb_ac_analysis.topojson, web/data/wb_graph.json, web/data/manifest.json)
//   unit graph: data/processed/units_analysis.topojson data/processed/units_graph_full.json web/data/units_manifest.json
// Writes edges[].crossings into the graph and a report into the manifest.
// Edges without shared arcs ("virtual" links to islands) are left as they are.
import fs from 'node:fs';
import { createOSMStream } from 'osm-pbf-parser-node';

const PBF = 'data/raw/osm/west_bengal-latest.osm.pbf';
const [TOPO = 'data/processed/wb_ac_analysis.topojson', GRAPH = 'web/data/wb_graph.json', MANIFEST = 'web/data/manifest.json'] = process.argv.slice(2);
const BBOX = { w: 85.7, e: 89.95, s: 21.4, n: 27.3 }; // West Bengal plus a margin
const ROAD = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$/;

// ---------- UTM zone 45N forward projection (WGS84), matching the analysis layer
function utm45(lon, lat) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const lon0 = (87 * Math.PI) / 180, phi = (lat * Math.PI) / 180, lam = (lon * Math.PI) / 180;
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2), T = Math.tan(phi) ** 2, C = ep2 * Math.cos(phi) ** 2, A = Math.cos(phi) * (lam - lon0);
  const M = a * ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * phi - ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi)
    + ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) - ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const x = k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T ** 2 + 72 * C - 58 * ep2) * A ** 5) / 120) + 500000;
  const y = k0 * (M + N * Math.tan(phi) * (A ** 2 / 2 + ((5 - T + 9 * C + 4 * C ** 2) * A ** 4) / 24 + ((61 - 58 * T + T ** 2 + 600 * C - 330 * ep2) * A ** 6) / 720));
  return [x, y];
}

// ---------- pass 1: ways of interest
const t0 = Date.now();
const ways = [];
const need = new Set();
for await (const item of createOSMStream(PBF, { withInfo: false })) {
  if (item.type !== 'way') continue;
  const tg = item.tags || {};
  const kind = ROAD.test(tg.highway || '') ? 'road' : tg.railway === 'rail' ? 'rail' : tg.route === 'ferry' ? 'ferry' : null;
  if (!kind) continue;
  ways.push({ kind, refs: item.refs });
  for (const r of item.refs) need.add(r);
}
console.log(`pass 1: ${ways.length} ways, ${need.size} nodes needed (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

// ---------- pass 2: coordinates of needed nodes inside the bbox
const coord = new Map();
for await (const item of createOSMStream(PBF, { withInfo: false })) {
  if (item.type === 'way' || item.type === 'relation') break; // nodes come first in a PBF
  if (item.type !== 'node' || !need.has(item.id)) continue;
  if (item.lon < BBOX.w || item.lon > BBOX.e || item.lat < BBOX.s || item.lat > BBOX.n) continue;
  coord.set(item.id, utm45(item.lon, item.lat));
}
console.log(`pass 2: ${coord.size} node coordinates (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

// ---------- transport segments, grid-indexed
const CELL = 5000; // 5 km cells
const grid = new Map();
const segs = [];
for (const w of ways) for (let i = 1; i < w.refs.length; i++) {
  const p = coord.get(w.refs[i - 1]), q = coord.get(w.refs[i]);
  if (!p || !q) continue;
  const id = segs.length; segs.push([p, q, w.kind]);
  const x0 = Math.floor(Math.min(p[0], q[0]) / CELL), x1 = Math.floor(Math.max(p[0], q[0]) / CELL);
  const y0 = Math.floor(Math.min(p[1], q[1]) / CELL), y1 = Math.floor(Math.max(p[1], q[1]) / CELL);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x * 100000 + y; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(id); }
}
console.log(`${segs.length} transport segments indexed`);

const cross = (p1, p2, p3, p4) => {
  const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};

// ---------- test every graph edge's shared border
const topo = JSON.parse(fs.readFileSync(TOPO, 'utf8'));
const graph = JSON.parse(fs.readFileSync(GRAPH, 'utf8'));
for (const e of graph.edges) {
  if (!e.arcs || !e.arcs.length) continue;
  const hits = { road: new Set(), rail: new Set(), ferry: new Set() };
  for (const a of e.arcs) {
    const line = topo.arcs[a];
    for (let i = 1; i < line.length; i++) {
      const p = line[i - 1], q = line[i];
      const x0 = Math.floor(Math.min(p[0], q[0]) / CELL), x1 = Math.floor(Math.max(p[0], q[0]) / CELL);
      const y0 = Math.floor(Math.min(p[1], q[1]) / CELL), y1 = Math.floor(Math.max(p[1], q[1]) / CELL);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const id of grid.get(x * 100000 + y) || []) {
        const s = segs[id];
        if (cross(p, q, s[0], s[1])) hits[s[2]].add(id);
      }
    }
  }
  e.crossings = { road: hits.road.size, rail: hits.rail.size, ferry: hits.ferry.size, total: hits.road.size + hits.rail.size + hits.ferry.size };
}

const real = graph.edges.filter((x) => x.arcs && x.arcs.length);
const barrier = real.filter((x) => x.crossings.total === 0);
const report = {
  source: 'OpenStreetMap contributors (ODbL), openstreetmap.fr West Bengal extract',
  extractFile: PBF, extractBytes: fs.statSync(PBF).size,
  linesUsed: 'highway motorway..tertiary (+links), railway=rail, route=ferry',
  ways: ways.length, segments: segs.length,
  edges: graph.edges.length, virtualEdges: graph.edges.length - real.length,
  edgesWithRoad: real.filter((x) => x.crossings.road).length,
  edgesWithRailOnly: real.filter((x) => !x.crossings.road && x.crossings.rail).length,
  edgesWithFerryOnly: real.filter((x) => !x.crossings.road && !x.crossings.rail && x.crossings.ferry).length,
  edgesWithNoCrossing: barrier.length,
  noCrossingBorderKm: +barrier.reduce((s, x) => s + x.borderKm, 0).toFixed(1),
};
fs.writeFileSync(GRAPH, JSON.stringify(graph));
const mf = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : { outputHashes: {} };
mf.connectivity = report;
mf.outputHashes = mf.outputHashes || {};
mf.outputHashes[GRAPH] = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(GRAPH)).digest('hex');
fs.writeFileSync(MANIFEST, JSON.stringify(mf, null, 2));
console.log(report);
if (barrier.length < 300) console.log('borders with no crossing:', barrier.map((x) => `${graph.nodes[x.u].name} | ${graph.nodes[x.v].name} (${x.borderKm} km)`).join('; '));
