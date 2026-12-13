// ReCom (ReCombination) redistricting engine v2 — dependency-free, runs in browser and Node.
//
// Inputs are deliberately NON-POLITICAL: adjacency graph, Census population, district labels,
// and (optionally) whether each shared border is crossed by a road, railway or ferry.
// No party, candidate, election-result, religion or caste data is read anywhere in this file.
//
// Reference: DeFord, Duchin & Solomon (2021), "Recombination: A family of Markov chains for redistricting".
//
// What this engine guarantees (and what it does not):
//  ✔ every seat is a connected set of whole units (ACs), by construction (tree cuts)
//  ✔ in "strict" mode every accepted plan has every seat within the population tolerance
//  ✔ a run is fully determined by (data, parameters, seed, engine version)
//  ✘ it does NOT sample all valid plans uniformly: random-MST ReCom favours plans with many spanning trees
//    (i.e. compact plans). Wilson's algorithm gives uniform spanning trees, which changes the proposal,
//    but the chain's stationary distribution is still not uniform over plans.

export const ENGINE_VERSION = '2.1.0';

/** Seeded PRNG (mulberry32). Same seed => same sequence => same map. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build the engine graph.
 * nodes: [{ pop, region, group?, cnt? }], edges: [{ u, v, borderKm, barrier }]
 *   group: optional sub-region (e.g. CD block) — crossing it costs opts.groupBoundaryPenalty.
 *   cnt:   optional size weight (default 1). With opts.seatSize every seat must hold exactly seatSize of it
 *          (used for "exactly 7 Assembly seats per Lok Sabha seat").
 * barrierMode: 'ignore' | 'penalty' | 'remove'
 *   'remove' drops edges flagged as barriers (no road/rail/ferry crossing). Throws if that disconnects the graph.
 */
export function makeGraph(nodes, edges, { barrierMode = 'ignore' } = {}) {
  const kept = barrierMode === 'remove' ? edges.filter((e) => !e.barrier) : edges;
  const n = nodes.length;
  const adj = Array.from({ length: n }, () => []);       // neighbour node ids
  const adjE = Array.from({ length: n }, () => []);      // matching edge ids
  kept.forEach((e, id) => { adj[e.u].push(e.v); adjE[e.u].push(id); adj[e.v].push(e.u); adjE[e.v].push(id); });
  const g = { n, adj, adjE, edges: kept, pop: nodes.map((x) => x.pop), region: nodes.map((x) => x.region),
    group: nodes.map((x) => x.group ?? null), cnt: nodes.map((x) => x.cnt ?? 1), barrierMode };
  const comp = components(g, [...Array(n).keys()]);
  if (comp.length > 1) {
    const err = new Error(`With barrier mode "${barrierMode}" the map splits into ${comp.length} disconnected pieces (sizes ${comp.map((c) => c.length).join(', ')}).`);
    err.components = comp; throw err;
  }
  return g;
}

function components(graph, nodes) {
  const inSet = new Set(nodes), seen = new Set(), out = [];
  for (const s of nodes) {
    if (seen.has(s)) continue;
    const c = [], st = [s]; seen.add(s);
    while (st.length) { const v = st.pop(); c.push(v); for (const w of graph.adj[v]) if (inSet.has(w) && !seen.has(w)) { seen.add(w); st.push(w); } }
    out.push(c);
  }
  return out;
}

/** Penalty added to an edge: crossing a district line, and (in 'penalty' mode) a border with no transport link. */
function edgePenalty(graph, id, opts) {
  const e = graph.edges[id];
  let p = 0;
  if (graph.region[e.u] !== graph.region[e.v]) p += opts.districtBoundaryPenalty || 0;
  if (opts.groupBoundaryPenalty && graph.group[e.u] !== graph.group[e.v]) p += opts.groupBoundaryPenalty;
  if (graph.barrierMode === 'penalty' && e.barrier) p += opts.barrierPenalty || 0;
  return p;
}

/**
 * Random spanning tree of the sub-graph induced by `nodes`. Returns Map node -> [tree neighbours], or null.
 *
 * 'kruskal' (default): random-weight minimum spanning tree, weight = U(0,1) + penalty. NOT uniform.
 *   Any penalty >= 1 puts the edge after every unpenalised edge, so it is used only when needed to connect
 *   the region. That is a preference, never a guarantee that seats stay inside districts.
 * 'wilson': Wilson's algorithm (loop-erased random walks). With no penalties this samples spanning trees
 *   exactly uniformly. With penalties each edge has conductance exp(-2·penalty), and a tree's probability is
 *   proportional to the product of its edges' conductances.
 */
function randomSpanningTree(graph, nodes, random, opts) {
  return (opts.treeMethod === 'wilson' ? wilsonTree : kruskalTree)(graph, nodes, random, opts);
}

function kruskalTree(graph, nodes, random, opts) {
  const inSet = new Set(nodes);
  const cand = [];
  for (const u of nodes) {
    const nb = graph.adj[u], ids = graph.adjE[u];
    for (let k = 0; k < nb.length; k++) if (u < nb[k] && inSet.has(nb[k])) cand.push([random() + edgePenalty(graph, ids[k], opts), u, nb[k]]);
  }
  cand.sort((a, b) => a[0] - b[0]);
  const parent = new Map(nodes.map((x) => [x, x]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const tree = new Map(nodes.map((x) => [x, []]));
  let added = 0;
  for (const [, u, v] of cand) {
    const ru = find(u), rv = find(v);
    if (ru === rv) continue;
    parent.set(ru, rv); tree.get(u).push(v); tree.get(v).push(u);
    if (++added === nodes.length - 1) break;
  }
  return added === nodes.length - 1 || nodes.length === 1 ? tree : null;
}

function wilsonTree(graph, nodes, random, opts) {
  const inSet = new Set(nodes);
  const nbrs = new Map();
  for (const u of nodes) {
    const list = [], w = [];
    graph.adj[u].forEach((v, k) => { if (inSet.has(v)) { list.push(v); w.push(Math.exp(-2 * edgePenalty(graph, graph.adjE[u][k], opts))); } });
    if (!list.length && nodes.length > 1) return null;
    const tot = w.reduce((a, b) => a + b, 0);
    let s = 0;
    nbrs.set(u, { list, cum: w.map((x) => (s += x) / tot) });
  }
  const step = (u) => { const { list, cum } = nbrs.get(u); const r = random(); let k = 0; while (k < cum.length - 1 && cum[k] < r) k++; return list[k]; };
  const inTree = new Set([nodes[Math.floor(random() * nodes.length)]]);
  const next = new Map();
  const tree = new Map(nodes.map((x) => [x, []]));
  for (const start of nodes) {
    let u = start, guard = 0;
    while (!inTree.has(u)) { const v = step(u); next.set(u, v); u = v; if (++guard > 5e6) return null; }
    u = start;
    while (!inTree.has(u)) { const v = next.get(u); tree.get(u).push(v); tree.get(v).push(u); inTree.add(u); u = v; }
  }
  return tree;
}

/**
 * Every tree edge whose removal leaves the cut-off side within [lo,hi] and the rest within [restLo,restHi].
 * With cnt (size weights), the cut-off side must also hold exactly cSide and the rest exactly cRest.
 */
function balancedCuts(tree, root, pop, lo, hi, restLo, restHi, cnt = null, cSide = 0, cRest = 0) {
  const order = [], parentOf = new Map([[root, -1]]), stack = [root];
  while (stack.length) { const v = stack.pop(); order.push(v); for (const w of tree.get(v)) if (!parentOf.has(w)) { parentOf.set(w, v); stack.push(w); } }
  let total = 0, totalC = 0; for (const v of order) { total += pop[v]; if (cnt) totalC += cnt[v]; }
  const sub = new Map(), subC = new Map(), cuts = [];
  for (let i = order.length - 1; i >= 0; i--) {
    const v = order[i]; let s = pop[v], c = cnt ? cnt[v] : 0;
    for (const w of tree.get(v)) if (parentOf.get(w) === v) { s += sub.get(w); if (cnt) c += subC.get(w); }
    sub.set(v, s); if (cnt) subC.set(v, c);
    if (v === root || s < lo || s > hi || total - s < restLo || total - s > restHi) continue;
    if (cnt && (c !== cSide || totalC - c !== cRest)) continue;
    cuts.push(v);
  }
  return cuts.map((v) => () => {
    const out = [], st = [v];
    while (st.length) { const x = st.pop(); out.push(x); for (const w of tree.get(x)) if (parentOf.get(w) === x) st.push(w); }
    return out;
  });
}

/**
 * Initial plan by recursive tree BISECTION with backtracking.
 * A region holding K seats is split into ⌊K/2⌋ and ⌈K/2⌉ seats. Halves that still hold several seats are held
 * to a tighter band (±tol·slack per seat) so deeper splits keep room; single seats get the full ±tol.
 * Returns { assign, stats } or throws an Error with kind 'init'.
 */
export function initialPlan(graph, k, tol, random, opts = {}) {
  const ideal = graph.pop.reduce((a, b) => a + b, 0) / k, lo = ideal * (1 - tol), hi = ideal * (1 + tol);
  const assign = new Array(graph.n).fill(-1);
  let slack = 0.5, budget = 0, nextSeat = 0, treesDrawn = 0, backtracks = 0;
  const band = (kk) => (kk === 1 ? [lo, hi] : [kk * ideal * (1 - tol * slack), kk * ideal * (1 + tol * slack)]);
  const treeOpts = { treeMethod: opts.treeMethod }; // the start ignores penalties; the chain applies them
  const size = opts.seatSize || 0, cnt = size ? graph.cnt : null;
  if (size && graph.cnt.reduce((a, b) => a + b, 0) !== k * size) {
    const err = new Error(`${k} seats × ${size} units each needs ${k * size} units, the map has ${graph.cnt.reduce((a, b) => a + b, 0)}.`); err.kind = 'init'; throw err;
  }

  function split(nodes, K) {
    if (K === 1) { const s = nextSeat++; for (const v of nodes) assign[v] = s; return true; }
    const k1 = Math.floor(K / 2), k2 = K - k1;
    for (let t = 0; t < 40 && budget > 0; t++) {
      budget--; treesDrawn++;
      const tree = randomSpanningTree(graph, nodes, random, treeOpts);
      if (!tree) return false;
      const cuts = balancedCuts(tree, nodes[Math.floor(random() * nodes.length)], graph.pop, ...band(k1), ...band(k2), cnt, k1 * size, k2 * size);
      for (let c = 0; c < Math.min(3, cuts.length); c++) {
        const j = c + Math.floor(random() * (cuts.length - c));
        [cuts[c], cuts[j]] = [cuts[j], cuts[c]];
        const a = cuts[c](), aSet = new Set(a), b = nodes.filter((v) => !aSet.has(v));
        const saved = nextSeat;
        if (split(a, k1) && split(b, k2)) return true;
        nextSeat = saved; backtracks++;
      }
    }
    return false;
  }
  // Phase 1: many short attempts with tight intermediate bands. Phase 2: a few deep searches with full bands.
  const schedule = [...Array(12)].map((_, i) => ({ budget: 3000, slack: i % 2 ? 1 : 0.5 }))
    .concat([...Array(3)].map(() => ({ budget: 150000, slack: 1 })));
  let attempts = 0;
  for (const ph of schedule) {
    attempts++; nextSeat = 0; budget = ph.budget; slack = ph.slack;
    if (split([...Array(graph.n).keys()], k)) return { assign: assign.slice(), stats: { attempts, treesDrawn, backtracks } };
  }
  const err = new Error(`No initial plan within ±${(tol * 100).toFixed(1)}% for this seed (${attempts} attempts, ${treesDrawn} trees).`);
  err.kind = 'init'; err.stats = { attempts, treesDrawn, backtracks };
  throw err;
}

/**
 * Run a ReCom chain from `assign`.
 *
 * Proposal: pick a cut edge (an AC adjacency whose two ACs are in different seats), merge those two seats,
 * draw a random spanning tree of the merged region, and cut one tree edge so both halves are balanced.
 *  cutEdgeSelection 'uniform' (default): every AC-level cut edge equally likely, so a pair of seats is chosen
 *    in proportion to the NUMBER of AC adjacencies they share, not to the border's length.
 *  cutEdgeSelection 'length': probability proportional to shared border length (km). Experimental.
 *
 * Population rule:
 *  chainMode 'strict' (default): both new seats must be within ±tol, so every plan in the chain is.
 *  chainMode 'pairwise': both new seats within ±max(tol, worst |deviation| of the two old seats). This bounds
 *    the pair's WORST deviation only; one seat may get worse (+2%/+8% can become +7%/−8%). Only useful when
 *    the chain starts from a plan looser than ±tol.
 * A step that finds no balanced cut in 10 trees leaves the plan unchanged (counted as rejected).
 */
export function recom(graph, assign, k, opts, steps, random, onProgress) {
  const tol = opts.tol, mode = opts.chainMode || 'strict', bySel = opts.cutEdgeSelection || 'uniform', size = opts.seatSize || 0;
  assign = assign.slice();
  const pops = new Array(k).fill(0);
  for (let i = 0; i < graph.n; i++) pops[assign[i]] += graph.pop[i];
  const ideal = pops.reduce((a, b) => a + b, 0) / k;
  let accepted = 0, rejected = 0;
  for (let s = 0; s < steps; s++) {
    if (onProgress && s % 50 === 0) onProgress(s, steps);
    const cut = [], w = [];
    let wsum = 0;
    for (let id = 0; id < graph.edges.length; id++) {
      const e = graph.edges[id];
      if (assign[e.u] !== assign[e.v]) { cut.push(id); if (bySel === 'length') { wsum += e.borderKm; w.push(wsum); } }
    }
    let pick;
    if (bySel === 'length') { const r = random() * wsum; let lo = 0, hi = w.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (w[m] < r) lo = m + 1; else hi = m; } pick = cut[lo]; }
    else pick = cut[Math.floor(random() * cut.length)];
    const a = assign[graph.edges[pick].u], b = assign[graph.edges[pick].v];
    const allowed = mode === 'pairwise' ? Math.max(tol, Math.abs(pops[a] - ideal) / ideal, Math.abs(pops[b] - ideal) / ideal) : tol;
    const lo = ideal * (1 - allowed), hi = ideal * (1 + allowed);
    const merged = [];
    for (let i = 0; i < graph.n; i++) if (assign[i] === a || assign[i] === b) merged.push(i);
    let done = false;
    for (let t = 0; t < 10 && !done; t++) {
      const tree = randomSpanningTree(graph, merged, random, opts);
      if (!tree) break;
      const cuts = balancedCuts(tree, merged[Math.floor(random() * merged.length)], graph.pop, lo, hi, lo, hi, size ? graph.cnt : null, size, size);
      if (!cuts.length) continue;
      const side = new Set(cuts[Math.floor(random() * cuts.length)]());
      pops[a] = 0; pops[b] = 0;
      for (const v of merged) { assign[v] = side.has(v) ? a : b; pops[assign[v]] += graph.pop[v]; }
      accepted++; done = true;
    }
    if (!done) rejected++;
  }
  return { assign, stats: { steps, accepted, rejectedNoBalancedCut: rejected } };
}

export const maxDeviation = (graph, assign, k) => {
  const p = new Array(k).fill(0);
  for (let i = 0; i < graph.n; i++) p[assign[i]] += graph.pop[i];
  const ideal = p.reduce((x, y) => x + y, 0) / k;
  return Math.max(...p.map((x) => Math.abs(x - ideal) / ideal));
};

/**
 * One full reproducible plan.
 * params: { k, tol, steps, seed, districtBoundaryPenalty, groupBoundaryPenalty, barrierPenalty, treeMethod, chainMode,
 *           cutEdgeSelection, initTol, seatSize }
 */
export function generatePlan(graph, params, onProgress) {
  const random = rng(params.seed);
  const initTol = params.chainMode === 'pairwise' ? Math.max(params.tol, params.initTol ?? params.tol) : params.tol;
  const init = initialPlan(graph, params.k, initTol, random, params);
  let { assign, stats } = recom(graph, init.assign, params.k, params, params.steps, random, onProgress);
  let extraSteps = 0;
  while (maxDeviation(graph, assign, params.k) > params.tol + 1e-9) { // only reachable in pairwise mode
    if (extraSteps >= 50000) { const e = new Error(`Chain did not reach ±${(params.tol * 100).toFixed(1)}%`); e.kind = 'tighten'; throw e; }
    const r = recom(graph, assign, params.k, params, 500, random);
    assign = r.assign; stats.accepted += r.stats.accepted; stats.rejectedNoBalancedCut += r.stats.rejectedNoBalancedCut; extraSteps += 500;
  }
  return { assign, stats: { ...stats, extraSteps, init: init.stats }, params: { ...params }, engineVersion: ENGINE_VERSION };
}

/**
 * Multi-chain run for ensemble analysis.
 * For each chain c: seed_c = seed + 7919·c, own initial plan, `burnIn` steps discarded, then one sample every
 * `thin` steps until `samples` are collected. measure(assign) -> { metric: number } is called per sample.
 * Failures are counted, never silently dropped.
 */
export function runChains(graph, params, { chains, burnIn, thin, samples, measure, onProgress }) {
  const out = { chains: [], failures: { init: 0, other: 0 }, attemptedChains: chains };
  let done = 0; const total = chains * (burnIn + thin * samples);
  for (let c = 0; c < chains; c++) {
    const seed = params.seed + 7919 * c, random = rng(seed);
    let init;
    try { init = initialPlan(graph, params.k, params.tol, random, params); }
    catch (e) { if (e.kind === 'init') out.failures.init++; else out.failures.other++; done += burnIn + thin * samples; onProgress?.(done, total); continue; }
    let assign = init.assign, acc = 0, rej = 0;
    const burn = recom(graph, assign, params.k, params, burnIn, random);
    assign = burn.assign; acc += burn.stats.accepted; rej += burn.stats.rejectedNoBalancedCut; done += burnIn; onProgress?.(done, total);
    const draws = [];
    for (let s = 0; s < samples; s++) {
      const r = recom(graph, assign, params.k, params, thin, random);
      assign = r.assign; acc += r.stats.accepted; rej += r.stats.rejectedNoBalancedCut; done += thin;
      draws.push({ assign: assign.slice(), m: measure(assign) });
      onProgress?.(done, total);
    }
    out.chains.push({ chain: c, seed, draws, accepted: acc, rejectedNoBalancedCut: rej, initStats: init.stats });
  }
  return out;
}
