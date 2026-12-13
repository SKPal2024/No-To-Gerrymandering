// Engine checks on Census 2011 population: valid plans, tree methods, barrier modes, 2008 comparison, Hungarian sanity.
// Usage: node scripts/test_engine.mjs [K]
import fs from 'node:fs';
import { makeGraph, generatePlan } from '../web/js/recom.js';
import { graphMetrics, hungarianMax, matchToReference } from '../web/js/metrics.js';
const G = JSON.parse(fs.readFileSync('web/data/wb_graph.json', 'utf8'));
const nodes = G.nodes.map((x) => ({ pop: x.pop, region: x.district }));
const edges = G.edges.map((e) => ({ ...e, barrier: e.crossings ? e.crossings.total === 0 : false }));
const graphs = { ignore: makeGraph(nodes, edges), penalty: makeGraph(nodes, edges, { barrierMode: 'penalty' }), remove: makeGraph(nodes, edges, { barrierMode: 'remove' }) };
const graph = graphs.ignore;
const pcIds = [...new Set(G.nodes.map((x) => x.pc2008))].sort((a, b) => a - b);
const ref = G.nodes.map((x) => pcIds.indexOf(x.pc2008));
// a seat "uses" a barrier border if both sides of an uncrossable border are in the same seat
const barrierInside = (assign) => edges.filter((e) => e.barrier && assign[e.u] === assign[e.v]).length;
const nBarrier = edges.filter((e) => e.barrier).length;
console.log(`graph: ${G.nodes.length} ACs, ${edges.length} borders, ${nBarrier} with no road/rail/ferry crossing`);
const h = hungarianMax([[100, 99], [98, 1]]); console.log('hungarian', h, 'total', [[100, 99], [98, 1]][0][h[0]] + [[100, 99], [98, 1]][1][h[1]], '(greedy would give 101)');
const show = (label, m, x = '') => console.log(label.padEnd(34), 'maxDev', (m.maxDev * 100).toFixed(1) + '%', 'cutEdges', m.cutEdges, 'cutKm', m.cutBorderKm.toFixed(0), 'splits', m.regionSplits, x);
show('OFFICIAL 2008 (Census 2011)', graphMetrics(graph, ref, 42), `barrierInside ${barrierInside(ref)}`);
const K = +(process.argv[2] || 42);
const runs = [
  [0.10, 'kruskal', 'ignore'], [0.10, 'wilson', 'ignore'], [0.10, 'kruskal', 'penalty'], [0.10, 'kruskal', 'remove'],
  [0.07, 'kruskal', 'ignore'], [0.05, 'kruskal', 'ignore'],
];
for (const [tol, tree, bm] of runs) for (const seed of [1, 2]) {
  const t = Date.now(), label = `k${K} ±${Math.round(tol * 100)}% ${tree} ${bm} s${seed}`;
  try {
    const p = generatePlan(graphs[bm], { k: K, tol, steps: 1000, seed, districtBoundaryPenalty: 0.5, barrierPenalty: 1, treeMethod: tree, chainMode: 'strict' });
    const m = graphMetrics(graph, p.assign, K), mr = matchToReference(graph, p.assign, K, ref, 42);
    show(label, m, `barrierInside ${barrierInside(p.assign)} popRetained ${(mr.populationRetained * 100).toFixed(0)}% acc ${p.stats.accepted} ${Date.now() - t}ms`);
  } catch (e) { console.log(label.padEnd(34), 'FAIL', e.message, Date.now() - t, 'ms'); }
}
