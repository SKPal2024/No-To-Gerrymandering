// Join Census 2011 population (and 2026 electors, informational) onto ACs, build the adjacency graph from the
// UNSIMPLIFIED analysis geometry with real shared-border lengths, audit the cleaning step, and write:
//   web/data/wb_ac.topojson           display geometry + attributes
//   web/data/wb_ac_analysis.topojson  analysis geometry (UTM 45N metres) + attributes, for browser metrics
//   web/data/wb_graph.json            nodes, edges (with border length; crossings added by build_connectivity)
//   web/data/manifest.json            sources, file hashes, counts, cleaning + census reports
import fs from 'node:fs';
import crypto from 'node:crypto';
import { feature, merge } from 'topojson-client';

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const readTopo = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// ---------- attributes
const census = new Map(fs.readFileSync('data/processed/census_ac.csv', 'utf8').trim().split('\n').slice(1).map((l) => {
  const m = l.match(/^(\d+),"(.*)",([^,]+),(\d+),(\d+),(\d+),(\d+),(\d+),(\w+),([\d.]+),(SC|ST|GEN)$/);
  if (!m) throw new Error('bad census row ' + l);
  return [+m[1], { name: m[2], district: m[3], district2011: +m[4], pop: +m[5], sc: +m[6], st: +m[7], electors: +m[8], popSource: m[9], estShare: +m[10], reserved: m[11] }];
}));

function attach(topo) {
  const geoms = topo.objects.acs.geometries.sort((a, b) => a.properties.AC_NO - b.properties.AC_NO);
  for (const g of geoms) {
    const p = g.properties, c = census.get(p.AC_NO);
    if (!c) throw new Error('No census row for AC ' + p.AC_NO);
    g.properties = { ac: p.AC_NO, name: c.name, district: c.district, district2011: c.district2011,
      pop: c.pop, sc: c.sc, st: c.st, electors: c.electors, popSource: c.popSource, estShare: c.estShare,
      reserved2008: c.reserved, pc2008: p.PC_NO, pcName2008: p.PC_NAME };
  }
  return geoms;
}

const raw = readTopo('data/processed/wb_ac_raw.topojson');
const ana = readTopo('data/processed/wb_ac_analysis.topojson');
const disp = readTopo('web/data/wb_ac.topojson');
const rawG = attach(raw), anaG = attach(ana), dispG = attach(disp);
const n = anaG.length;

// ---------- planar geometry helpers (analysis layer is in metres)
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };
const geomArea = (g) => { const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.reduce((s, p) => s + Math.abs(ringArea(p[0])) - p.slice(1).reduce((h, r) => h + Math.abs(ringArea(r)), 0), 0); };
const lineLen = (pts) => { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; };

// ---------- adjacency with shared-border length, from arcs shared by exactly two ACs
function adjacency(topo, geoms) {
  const arcOwners = new Map();
  const note = (arc, gi) => { const a = arc < 0 ? ~arc : arc; if (!arcOwners.has(a)) arcOwners.set(a, new Set()); arcOwners.get(a).add(gi); };
  geoms.forEach((g, gi) => {
    const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
    for (const p of polys) for (const ring of p) for (const arc of ring) note(arc, gi);
  });
  const arcLen = (a) => lineLen(topo.arcs[a]);
  const pair = new Map(), outer = new Array(geoms.length).fill(0);
  for (const [a, owners] of arcOwners) {
    const o = [...owners];
    if (o.length === 1) { outer[o[0]] += arcLen(a); continue; }
    if (o.length !== 2) continue;
    const key = Math.min(o[0], o[1]) * 10000 + Math.max(o[0], o[1]);
    if (!pair.has(key)) pair.set(key, { u: Math.min(...o), v: Math.max(...o), length: 0, arcs: [] });
    const e = pair.get(key); e.length += arcLen(a); e.arcs.push(a);
  }
  return { edges: [...pair.values()], outer };
}

const MIN_BORDER_M = 50; // shorter shared borders are treated as corner contact, not adjacency
const anaAdj = adjacency(ana, anaG), rawAdj = adjacency(raw, rawG);
const cornerOnly = anaAdj.edges.filter((e) => e.length < MIN_BORDER_M);
const edges = anaAdj.edges.filter((e) => e.length >= MIN_BORDER_M);

// connectivity check
const adjList = Array.from({ length: n }, () => []);
for (const e of edges) { adjList[e.u].push(e.v); adjList[e.v].push(e.u); }
const seen = new Set([0]), st = [0];
while (st.length) { const v = st.pop(); for (const w of adjList[v]) if (!seen.has(w)) { seen.add(w); st.push(w); } }
if (seen.size !== n) throw new Error(`Graph not connected: ${seen.size}/${n}`);

// ---------- cleaning audit: what snapping changed
const rawArea = rawG.map((g) => geomArea(feature(raw, g).geometry));
const anaArea = anaG.map((g) => geomArea(feature(ana, g).geometry));
const pctChange = anaArea.map((a, i) => (a - rawArea[i]) / rawArea[i]);
const keyOf = (e) => `${e.u}-${e.v}`;
const rawKeys = new Set(rawAdj.edges.filter((e) => e.length >= MIN_BORDER_M).map(keyOf));
const anaKeys = new Set(edges.map(keyOf));
const stateRaw = geomArea(merge(raw, rawG)), stateAna = geomArea(merge(ana, anaG));
const cleaning = {
  polygons: { raw: rawG.length, analysis: anaG.length },
  totalAreaKm2: { rawSumOfACs: +(rawArea.reduce((a, b) => a + b, 0) / 1e6).toFixed(1), analysisSumOfACs: +(anaArea.reduce((a, b) => a + b, 0) / 1e6).toFixed(1) },
  stateUnionAreaKm2: { raw: +(stateRaw / 1e6).toFixed(1), analysis: +(stateAna / 1e6).toFixed(1) },
  overlapKm2EstimateRaw: +((rawArea.reduce((a, b) => a + b, 0) - stateRaw) / 1e6).toFixed(2),
  perACAreaChange: { maxAbsPct: +(Math.max(...pctChange.map(Math.abs)) * 100).toFixed(3), meanAbsPct: +(pctChange.reduce((s, x) => s + Math.abs(x), 0) / n * 100).toFixed(4),
    worst: anaG[pctChange.map(Math.abs).indexOf(Math.max(...pctChange.map(Math.abs)))].properties.name },
  adjacency: { rawEdges: rawKeys.size, analysisEdges: anaKeys.size,
    addedBySnapping: [...anaKeys].filter((k) => !rawKeys.has(k)).length, removedBySnapping: [...rawKeys].filter((k) => !anaKeys.has(k)).length,
    cornerOnlyContactsDropped: cornerOnly.length },
  snapIntervalM: 50, minBorderM: MIN_BORDER_M,
};

// ---------- write outputs
const nodes = anaG.map((g, i) => ({ i, ...g.properties, areaKm2: +(anaArea[i] / 1e6).toFixed(3), outerBorderKm: +(anaAdj.outer[i] / 1000).toFixed(3) }));
const graph = {
  version: 'wb-ac2008-graph-v3',
  nodes,
  edges: edges.map((e) => ({ u: e.u, v: e.v, borderKm: +(e.length / 1000).toFixed(3), arcs: e.arcs, crossings: null })),
};
fs.writeFileSync('web/data/wb_graph.json', JSON.stringify(graph));
fs.writeFileSync('web/data/wb_ac.topojson', JSON.stringify(disp));
fs.writeFileSync('web/data/wb_ac_analysis.topojson', JSON.stringify(ana));

const totals = nodes.reduce((t, x) => ({ pop: t.pop + x.pop, sc: t.sc + x.sc, st: t.st + x.st, electors: t.electors + x.electors }), { pop: 0, sc: 0, st: 0, electors: 0 });
const manifest = {
  built: new Date().toISOString(),
  crs: { analysis: '+proj=utm +zone=45 +datum=WGS84 +units=m', display: 'WGS84 lon/lat' },
  populationField: 'pop (Census 2011 total population)',
  totals, acs: n, edges: edges.length,
  censusCoverage: { exact: nodes.filter((x) => x.popSource === 'exact').length, estimated: nodes.filter((x) => x.popSource !== 'exact').length },
  cleaning,
  sources: {
    boundaries: 'datameet/maps assembly-constituencies/India_AC (2008 delimitation)',
    census: 'Census of India 2011 village/town PCA via SHRUG v2.2 village key (CC BY-NC-SA 4.0; Asher, Lunt, Matsuura & Novosad 2021), WB_AC_datasets/wb_ac_master.csv',
    electors: 'CEO West Bengal Elector_WBLA2026.pdf (informational only)',
  },
  inputHashes: Object.fromEntries(['data/raw/ac/India_AC.shp', 'WB_AC_datasets/wb_ac_master.csv',
    'data/raw/electors/Elector_WBLA2026.pdf'].map((f) => [f, sha(f)])),
};
manifest.outputHashes = Object.fromEntries(['web/data/wb_ac.topojson', 'web/data/wb_ac_analysis.topojson', 'web/data/wb_graph.json'].map((f) => [f, sha(f)]));
fs.writeFileSync('web/data/manifest.json', JSON.stringify(manifest, null, 2));

console.log(`ACs ${n} | edges ${edges.length} | connected | pop ${totals.pop.toLocaleString()} | SC ${(totals.sc / totals.pop * 100).toFixed(2)}% ST ${(totals.st / totals.pop * 100).toFixed(2)}%`);
console.log('cleaning audit:', JSON.stringify(cleaning, null, 1));
