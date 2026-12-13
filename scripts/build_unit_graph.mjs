// Step 4 of the delimitation pipeline: final unit layer + adjacency graph.
//
//  1. Merge empty slivers: units with no population and < 20 km² are merged into the neighbour they share the
//     longest border with (they are leftovers of overlaying different maps, river cells, etc.).
//  2. Rebuild topology; two units are neighbours if they share >= 20 m of border.
//  3. Islands: where a district's units are not all connected by land borders (e.g. Sagar Island), the cut-off
//     part is linked to the nearest unit of the same district by a "virtual" edge (ferry/bridge link).
//  4. Outputs
//     data/processed/units_analysis.topojson   UTM 45N, unsimplified (measurements, OSM crossings)
//     data/processed/units_graph_full.json     graph incl. arc ids (input to build_connectivity.mjs)
//     web/data/units.topojson                  WGS84, simplified (drawing)
//     web/data/units_graph.json                graph for the browser (written by build_unit_finish.mjs)
import mapshaper from 'mapshaper';
import fs from 'node:fs';
import * as d3 from 'd3';
import { feature, merge } from 'topojson-client';

const P = 'data/processed';
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const MIN_BORDER_M = 20, MERGE_MAX_KM2 = 20;

const lineLen = (pts) => { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; };
function adjacency(topo, geoms) {
  const owners = new Map();
  geoms.forEach((g, gi) => {
    const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
    for (const p of polys) for (const ring of p) for (const arc of ring) { const a = arc < 0 ? ~arc : arc; if (!owners.has(a)) owners.set(a, new Set()); owners.get(a).add(gi); }
  });
  const pair = new Map(), outer = new Array(geoms.length).fill(0);
  for (const [a, o] of owners) {
    const len = lineLen(topo.arcs[a]), list = [...o];
    if (list.length === 1) { outer[list[0]] += len; continue; }
    if (list.length !== 2) continue;
    const [u, v] = list[0] < list[1] ? list : [list[1], list[0]], k = u * 1e6 + v;
    if (!pair.has(k)) pair.set(k, { u, v, length: 0, arcs: [] });
    const e = pair.get(k); e.length += len; e.arcs.push(a);
  }
  return { edges: [...pair.values()], outer };
}

// ---------------------------------------------------------------- 1. merge empty slivers
const attr = read(`${P}/units_attr.json`);
await mapshaper.runCommands(`-i ${P}/units_geom.json -o format=topojson no-quantization ${P}/_units_tmp.topojson force`);
let topo = read(`${P}/_units_tmp.topojson`);
let geoms = Object.values(topo.objects)[0].geometries;
if (geoms.some((g, i) => g.properties.uid !== i)) throw new Error('uid order');
const adj0 = adjacency(topo, geoms);
const nb = Array.from({ length: geoms.length }, () => []);
for (const e of adj0.edges) { nb[e.u].push([e.v, e.length]); nb[e.v].push([e.u, e.length]); }
const parent = attr.map((_, i) => i);
const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
const empty = attr.filter((a) => a.pop < 1 && a.area_km2 < MERGE_MAX_KM2).sort((a, b) => a.area_km2 - b.area_km2);
let merged = 0;
for (let pass = 0; pass < 5; pass++) for (const a of empty) {
  if (find(a.uid) !== a.uid) continue;
  // prefer a populated neighbour; ties broken by border length
  const cands = nb[a.uid].map(([v, len]) => [find(v), len, attr[find(v)].pop > 0]).filter(([v]) => v !== a.uid).sort((x, y) => (y[2] - x[2]) || (y[1] - x[1]));
  if (!cands.length) continue;
  parent[a.uid] = cands[0][0]; merged++;
}
const root = attr.map((_, i) => find(i));
const roots = [...new Set(root)].sort((a, b) => a - b), newId = new Map(roots.map((r, i) => [r, i]));
console.log(`merged ${merged} empty slivers -> ${roots.length} units`);

// aggregate attributes per final unit
const nodes = roots.map((r) => ({ members: [] }));
attr.forEach((a, i) => nodes[newId.get(root[i])].members.push(a));
const out = nodes.map(({ members }, id) => {
  const main = members.reduce((b, m) => (m.pop > b.pop || (m.pop === b.pop && m.area_km2 > b.area_km2) ? m : b));
  const s = (k) => d3.sum(members, (m) => m[k]);
  return { id, kind: main.kind, name: main.name, district: main.district, ac2008: main.ac2008, block: main.block, gp: main.gp_code,
    pop: s('pop'), sc: s('sc'), st: s('st'), popRural: s('popRural'), popCT: s('popCT'), popTown: s('popTown'),
    popMethod: [...new Set(members.flatMap((m) => m.popMethod.split('+')))].filter((x) => x !== 'none').join('+') || 'none' };
});
// write the merge key back and dissolve
geoms.forEach((g, i) => { g.properties = { fid: newId.get(root[i]) }; });
fs.writeFileSync(`${P}/_units_tmp.topojson`, JSON.stringify(topo));
await mapshaper.runCommands(`-i ${P}/_units_tmp.topojson -dissolve fid -sort fid -rename-layers units -o format=topojson no-quantization ${P}/units_analysis.topojson force`);
fs.unlinkSync(`${P}/_units_tmp.topojson`);

// ---------------------------------------------------------------- 2. adjacency on the final layer
topo = read(`${P}/units_analysis.topojson`);
geoms = topo.objects.units.geometries;
if (geoms.length !== out.length || geoms.some((g, i) => g.properties.fid !== i)) throw new Error('dissolve order');
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };
const area = (g) => { const f = feature(topo, g).geometry; const ps = f.type === 'Polygon' ? [f.coordinates] : f.type === 'MultiPolygon' ? f.coordinates : []; return d3.sum(ps, (p) => Math.abs(ringArea(p[0])) - d3.sum(p.slice(1), (h) => Math.abs(ringArea(h)))); };
const adj = adjacency(topo, geoms);
let edges = adj.edges.filter((e) => e.length >= MIN_BORDER_M).map((e) => ({ u: e.u, v: e.v, borderKm: +(e.length / 1000).toFixed(3), arcs: e.arcs }));
out.forEach((n, i) => { n.areaKm2 = +(area(geoms[i]) / 1e6).toFixed(4); n.outerKm = +(adj.outer[i] / 1000).toFixed(3); });

// ---------------------------------------------------------------- 3. connect islands within each district
const centroid = out.map((n, i) => { const f = feature(topo, geoms[i]).geometry; const ps = f.type === 'Polygon' ? [f.coordinates] : f.coordinates; let sx = 0, sy = 0, c = 0; for (const p of ps) for (const [x, y] of p[0]) { sx += x; sy += y; c++; } return [sx / c, sy / c]; });
const virtual = [];
for (const dist of [...new Set(out.map((n) => n.district))]) {
  const ids = out.filter((n) => n.district === dist).map((n) => n.id), inD = new Set(ids);
  const al = new Map(ids.map((i) => [i, []]));
  for (const e of edges.concat(virtual)) if (inD.has(e.u) && inD.has(e.v)) { al.get(e.u).push(e.v); al.get(e.v).push(e.u); }
  const comp = [], seen = new Set();
  for (const s of ids) { if (seen.has(s)) continue; const c = [], st = [s]; seen.add(s); while (st.length) { const v = st.pop(); c.push(v); for (const w of al.get(v)) if (!seen.has(w)) { seen.add(w); st.push(w); } } comp.push(c); }
  comp.sort((a, b) => d3.sum(b, (i) => out[i].pop) - d3.sum(a, (i) => out[i].pop));
  const main = new Set(comp[0]);
  for (const c of comp.slice(1)) {
    let best = null;
    for (const i of c) for (const j of main) { const d = Math.hypot(centroid[i][0] - centroid[j][0], centroid[i][1] - centroid[j][1]); if (!best || d < best.d) best = { i, j, d }; }
    virtual.push({ u: Math.min(best.i, best.j), v: Math.max(best.i, best.j), borderKm: 0, arcs: [], virtual: true, gapKm: +(best.d / 1000).toFixed(1) });
    for (const i of c) main.add(i);
    console.log(`  ${dist}: linked ${c.length} cut-off unit(s) (${d3.sum(c, (i) => out[i].pop).toLocaleString('en')} people, e.g. ${out[c[0]].name}) to ${out[best.j].name}, ${(best.d / 1000).toFixed(1)} km`);
  }
}
edges = edges.concat(virtual);
fs.writeFileSync(`${P}/units_graph_full.json`, JSON.stringify({ version: 'wb-units-v1', nodes: out, edges }));
console.log(`units ${out.length} | edges ${edges.length} (${virtual.length} virtual island links) | population ${d3.sum(out, (n) => n.pop).toLocaleString('en')}`);

// ---------------------------------------------------------------- 4. display layer
await mapshaper.runCommands(`-i ${P}/units_analysis.topojson -proj init='+proj=utm +zone=45 +datum=WGS84 +units=m +no_defs' -simplify 12% keep-shapes -clean -proj wgs84 -filter-fields fid -o format=topojson quantization=1e5 web/data/units.topojson force`);
const disp = read('web/data/units.topojson');
const dg = disp.objects.units.geometries;
if (dg.length !== out.length) console.warn(`display layer has ${dg.length} of ${out.length} units`);
console.log(`web/data/units.topojson ${(fs.statSync('web/data/units.topojson').size / 1e6).toFixed(1)} MB`);
