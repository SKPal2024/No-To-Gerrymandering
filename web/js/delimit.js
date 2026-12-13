// Two-level delimitation for West Bengal, built on the ReCom engine. Dependency-free; runs in the browser and Node.
//
//  Level 1 — Assembly Constituencies (ACs), e.g. 294 -> 441:
//    1. Seats are shared among the districts in proportion to Census population (largest remainder, ≥ 1 each).
//    2. Inside each district, ACs are drawn from whole delimitation units (Gram Panchayats, municipal wards,
//       1 km cells of towns without ward maps) with ReCom. Every AC lies wholly inside one district and is within
//       ±tol of that district's average AC population (the rule used by the 2002–08 Delimitation Commission).
//    3. Reserved ACs: SC and ST seats are shared among districts in proportion to their SC / ST population, then
//       given to the ACs with the highest SC / ST share in each district (Delimitation Act 2002, s.9(1)(c),(d)).
//  Level 2 — Lok Sabha Constituencies (PCs), e.g. 42 -> 63:
//    4. The new ACs become the nodes. Each PC is a connected set of whole ACs (s.9(1)(b)); with 441 ACs and 63
//       seats every PC holds exactly 7 ACs, like today's 294 = 42 × 7. PC population within ±tol of the state average.
//    5. Reserved PCs: ST by highest ST share, SC by highest SC share spread across the state (metrics.js).
//
// The engine never sees party, vote, candidate, religion or caste data. SC/ST counts are used only in steps 3 and 5,
// after the boundaries are fixed.
import { makeGraph, generatePlan, ENGINE_VERSION } from './recom.js';
import { allocateReservation } from './metrics.js';

export const DELIMIT_VERSION = '1.0.0';

/** Decode web/data/units_graph.json into arrays + edge objects. */
export function loadUnits(J) {
  const N = J.nodes, n = N.pop.length;
  const edges = J.edges.map(([u, v, m, x, virt]) => ({ u, v, borderKm: m / 1000, crossings: x, virtual: !!virt, barrier: !virt && x === 0 }));
  return { ...J, n, N, edges };
}

/** Largest-remainder apportionment of K seats by weights, at least `min` each. */
export function apportion(weights, K, min = 1) {
  const W = weights.reduce((a, b) => a + b, 0);
  const quota = weights.map((w) => (K * w) / W);
  const seats = quota.map((q) => Math.max(min, Math.floor(q)));
  let left = K - seats.reduce((a, b) => a + b, 0);
  const order = quota.map((q, i) => [q - Math.floor(q), i]).sort((a, b) => b[0] - a[0]);
  for (let j = 0; left > 0; j = (j + 1) % order.length) { seats[order[j][1]]++; left--; }
  // a minimum can overshoot K: take back from the seats with the smallest remainder that are above the minimum
  for (let j = order.length - 1; left < 0; j = (j - 1 + order.length) % order.length) if (seats[order[j][1]] > min) { seats[order[j][1]]--; left++; }
  return seats;
}

const sum = (a) => a.reduce((x, y) => x + y, 0);

/** Order seat ids north -> south (then west -> east) by population-weighted centroid; returns old->new id map. */
function numberSeats(groups, U, firstKey = () => 0) {
  const c = groups.map((ids) => { let w = 0, x = 0, y = 0; for (const i of ids) { const p = U.N.pop[i] + 1; w += p; x += U.N.lon[i] * p; y += U.N.lat[i] * p; } return { x: x / w, y: y / w }; });
  const order = groups.map((_, s) => s).sort((a, b) => firstKey(a) - firstKey(b) || c[b].y - c[a].y || c[a].x - c[b].x);
  const map = new Array(groups.length); order.forEach((s, i) => { map[s] = i; });
  return { map, centroid: c };
}

/**
 * Level 1: Assembly constituencies.
 * params: { K, tol, seed, stepsPerSeat, blockPenalty, barrierMode ('ignore'|'penalty'), barrierPenalty, treeMethod, relax }
 * relax: if a district has no plan within ±tol, retry with +2.5 points up to ±25% and REPORT it (never silent).
 */
export function generateAssembly(U, params, onProgress) {
  const P = { K: 441, tol: 0.10, seed: 1, stepsPerSeat: 30, blockPenalty: 1, barrierMode: 'ignore', barrierPenalty: 0.5, treeMethod: 'kruskal', relax: true, ...params };
  const D = U.districts.length;
  const members = Array.from({ length: D }, () => []);
  for (let i = 0; i < U.n; i++) members[U.N.d[i]].push(i);
  const dPop = members.map((ids) => sum(ids.map((i) => U.N.pop[i])));
  const dSeats = apportion(dPop, P.K, 1);
  const acOfUnit = new Int32Array(U.n).fill(-1);
  const groups = [], groupDistrict = [], report = [];
  const totalSteps = P.stepsPerSeat * P.K; let doneSteps = 0;

  for (let d = 0; d < D; d++) {
    const ids = members[d], k = dSeats[d], local = new Map(ids.map((g, l) => [g, l]));
    const t0 = Date.now();
    const rep = { district: U.districts[d], pop: dPop[d], seats: k, avg: dPop[d] / k, units: ids.length, tolUsed: P.tol, relaxed: false, stats: null };
    let assign;
    if (k === 1) assign = new Array(ids.length).fill(0);
    else {
      const nodes = ids.map((g) => ({ pop: U.N.pop[g], region: 0, group: U.N.blk[g] }));
      const edges = U.edges.filter((e) => local.has(e.u) && local.has(e.v)).map((e) => ({ ...e, u: local.get(e.u), v: local.get(e.v) }));
      const graph = makeGraph(nodes, edges, { barrierMode: P.barrierMode });
      for (let tol = P.tol; ; tol = Math.round((tol + 0.025) * 1000) / 1000) {
        try {
          const plan = generatePlan(graph, { k, tol, steps: P.stepsPerSeat * k, seed: P.seed + 1009 * d, groupBoundaryPenalty: P.blockPenalty,
            barrierPenalty: P.barrierPenalty, treeMethod: P.treeMethod, chainMode: 'strict', districtBoundaryPenalty: 0 },
          (s) => onProgress?.(doneSteps + s, totalSteps, U.districts[d]));
          assign = plan.assign; rep.tolUsed = tol; rep.relaxed = tol > P.tol; rep.stats = plan.stats;
          break;
        } catch (e) {
          if (e.kind !== 'init' || !P.relax || tol >= 0.25) { e.message = `${U.districts[d]}: ${e.message}`; throw e; }
        }
      }
    }
    doneSteps += P.stepsPerSeat * k; onProgress?.(doneSteps, totalSteps, U.districts[d]);
    const base = groups.length;
    for (let s = 0; s < k; s++) { groups.push([]); groupDistrict.push(d); }
    ids.forEach((g, l) => groups[base + assign[l]].push(g));
    rep.ms = Date.now() - t0;
    report.push(rep);
  }
  // number ACs district by district (districts already ordered north -> south), north -> south inside each
  const { map, centroid } = numberSeats(groups, U, (s) => groupDistrict[s]);
  const acs = new Array(groups.length);
  groups.forEach((ids, s) => {
    const id = map[s];
    for (const i of ids) acOfUnit[i] = id;
    const pop = sum(ids.map((i) => U.N.pop[i])), d = groupDistrict[s];
    acs[id] = { id, no: id + 1, district: d, units: ids.length, pop, sc: sum(ids.map((i) => U.N.sc[i])), st: sum(ids.map((i) => U.N.st[i])),
      area: sum(ids.map((i) => U.N.area[i])), dev: pop / (dPop[d] / dSeats[d]) - 1, devState: pop / (sum(dPop) / P.K) - 1,
      lon: centroid[s].x, lat: centroid[s].y, res: 'GEN' };
  });
  const reservation = reserveAssembly(acs, U, dSeats);
  return { acOfUnit, acs, districtSeats: dSeats, districtPop: dPop, report, reservation, params: P, engineVersion: ENGINE_VERSION, delimitVersion: DELIMIT_VERSION };
}

/**
 * Reserved ACs. Totals: nSC = round(K·SC/P), nST = round(K·ST/P) (Art. 332, "as nearly as may be").
 * Shared among districts by largest remainder of their SC / ST population, then inside each district
 * ST to the highest-ST-share ACs, SC to the highest-SC-share ACs among the rest.
 */
function reserveAssembly(acs, U, dSeats) {
  const K = acs.length, D = dSeats.length, T = U.totals;
  const nST = Math.round((K * T.st) / T.pop), nSC = Math.round((K * T.sc) / T.pop);
  const byD = Array.from({ length: D }, () => []);
  for (const a of acs) byD[a.district].push(a);
  const dST = apportion(byD.map((l) => sum(l.map((a) => a.st))), nST, 0).map((x, d) => Math.min(x, dSeats[d]));
  const dSC = apportion(byD.map((l) => sum(l.map((a) => a.sc))), nSC, 0).map((x, d) => Math.min(x, dSeats[d] - dST[d]));
  for (let d = 0; d < D; d++) {
    [...byD[d]].sort((a, b) => b.st / b.pop - a.st / a.pop).slice(0, dST[d]).forEach((a) => { a.res = 'ST'; });
    byD[d].filter((a) => a.res === 'GEN').sort((a, b) => b.sc / b.pop - a.sc / a.pop).slice(0, dSC[d]).forEach((a) => { a.res = 'SC'; });
  }
  return { nSC, nST, perDistrict: U.districts.map((name, d) => ({ name, seats: dSeats[d], sc: dSC[d], st: dST[d] })),
    rule: 'Totals in proportion to Census 2011 SC/ST population; shared among districts by SC/ST population (largest remainder); within a district, the ACs with the highest ST share are ST seats, then the highest SC share are SC seats.' };
}

/** AC adjacency graph from the unit graph and a unit -> AC assignment. */
export function acGraph(U, asm) {
  const K = asm.acs.length, pair = new Map();
  for (const e of U.edges) {
    const a = asm.acOfUnit[e.u], b = asm.acOfUnit[e.v];
    if (a === b) continue;
    const [u, v] = a < b ? [a, b] : [b, a], key = u * 4096 + v;
    if (!pair.has(key)) pair.set(key, { u, v, borderKm: 0, crossings: 0, virtual: true });
    const p = pair.get(key); p.borderKm += e.borderKm; p.crossings += Math.max(0, e.crossings); if (!e.virtual) p.virtual = false;
  }
  const edges = [...pair.values()].map((p) => ({ ...p, barrier: !p.virtual && p.crossings === 0 }));
  const nodes = asm.acs.map((a) => ({ pop: a.pop, region: a.district, cnt: 1 }));
  return { nodes, edges, K };
}

/**
 * Level 2: Lok Sabha constituencies from the generated ACs.
 * params: { K, tol, seed, steps, districtPenalty, barrierMode, barrierPenalty, treeMethod, exactSize }
 * exactSize (default true): when ACs divide evenly by K, every PC gets exactly ACs/K ACs.
 */
export function generateLokSabha(U, asm, params, onProgress) {
  const P = { K: 63, tol: 0.10, seed: 1, steps: 2000, districtPenalty: 0.5, barrierMode: 'ignore', barrierPenalty: 0.5, treeMethod: 'kruskal', exactSize: true, ...params };
  const AG = acGraph(U, asm), nAc = AG.nodes.length;
  const seatSize = P.exactSize && nAc % P.K === 0 ? nAc / P.K : 0;
  const graph = makeGraph(AG.nodes, AG.edges, { barrierMode: P.barrierMode });
  const plan = generatePlan(graph, { k: P.K, tol: P.tol, steps: P.steps, seed: P.seed, seatSize, districtBoundaryPenalty: P.districtPenalty,
    barrierPenalty: P.barrierPenalty, treeMethod: P.treeMethod, chainMode: 'strict' }, onProgress);
  // number PCs north -> south
  const groups = Array.from({ length: P.K }, () => []);
  plan.assign.forEach((s, a) => groups[s].push(a));
  const unitGroups = groups.map((acIds) => { const set = new Set(acIds); const out = []; for (let i = 0; i < U.n; i++) if (set.has(asm.acOfUnit[i])) out.push(i); return out; });
  const { map, centroid } = numberSeats(unitGroups, U);
  const pcOfAc = new Int32Array(nAc);
  const pcs = new Array(P.K);
  const total = sum(asm.acs.map((a) => a.pop));
  groups.forEach((acIds, s) => {
    const id = map[s];
    for (const a of acIds) pcOfAc[a] = id;
    const pop = sum(acIds.map((a) => asm.acs[a].pop));
    const dists = [...new Set(acIds.map((a) => asm.acs[a].district))];
    pcs[id] = { id, no: id + 1, acs: acIds.map((a) => asm.acs[a].no).sort((x, y) => x - y), pop, sc: sum(acIds.map((a) => asm.acs[a].sc)), st: sum(acIds.map((a) => asm.acs[a].st)),
      area: sum(acIds.map((a) => asm.acs[a].area)), dev: pop / (total / P.K) - 1, districts: dists, lon: centroid[s].x, lat: centroid[s].y, res: 'GEN' };
  });
  const seatAdj = Array.from({ length: P.K }, () => new Set());
  for (const e of AG.edges) { const a = pcOfAc[e.u], b = pcOfAc[e.v]; if (a !== b) { seatAdj[a].add(b); seatAdj[b].add(a); } }
  const r = allocateReservation(pcs.map((p) => ({ s: p.id, pop: p.pop, sc: p.sc, st: p.st })), seatAdj, { pop: total, sc: sum(pcs.map((p) => p.sc)), st: sum(pcs.map((p) => p.st)) });
  for (const p of pcs) p.res = r.res.get(p.id);
  return { pcOfAc, pcs, seatSize, stats: plan.stats, reservation: { nSC: r.nSC, nST: r.nST, rule: r.rule }, params: P, engineVersion: ENGINE_VERSION, delimitVersion: DELIMIT_VERSION };
}

/** Largest overlap with a reference map (by population), via a greedy-free Hungarian match done by the caller. */
export function overlapMatrix(U, seatOfUnit, k, refOfUnit, kRef) {
  const W = Array.from({ length: k }, () => new Float64Array(kRef));
  for (let i = 0; i < U.n; i++) if (refOfUnit[i] >= 0) W[seatOfUnit[i]][refOfUnit[i]] += U.N.pop[i];
  return W.map((r) => Array.from(r));
}
