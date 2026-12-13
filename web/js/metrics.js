// Plan metrics, reservation module, historical matching and ensemble statistics. Dependency-free.

// ───────────────────────────────────────────── graph-level metrics
export function graphMetrics(graph, assign, k) {
  const pops = new Array(k).fill(0);
  for (let i = 0; i < graph.n; i++) pops[assign[i]] += graph.pop[i];
  const ideal = pops.reduce((a, b) => a + b, 0) / k;
  const devs = pops.map((p) => (p - ideal) / ideal);
  let cutEdges = 0, cutBorderKm = 0;
  for (const e of graph.edges) if (assign[e.u] !== assign[e.v]) { cutEdges++; cutBorderKm += e.borderKm || 0; }
  const byRegion = new Map();
  for (let i = 0; i < graph.n; i++) { if (!byRegion.has(graph.region[i])) byRegion.set(graph.region[i], new Set()); byRegion.get(graph.region[i]).add(assign[i]); }
  let regionSplits = 0, splitRegions = 0;
  for (const s of byRegion.values()) { regionSplits += s.size - 1; if (s.size > 1) splitRegions++; }
  const seatRegions = Array.from({ length: k }, () => new Set());
  for (let i = 0; i < graph.n; i++) seatRegions[assign[i]].add(graph.region[i]);
  return {
    pops, ideal, devs, maxDev: Math.max(...devs.map(Math.abs)),
    cutEdges, cutBorderKm, regionSplits, splitRegions,
    multiDistrictSeats: seatRegions.filter((s) => s.size > 1).length,
  };
}

// ───────────────────────────────────────────── Hungarian algorithm (maximum-weight assignment)
/** w: rows×cols matrix of non-negative weights. Returns col index per row (or -1), maximising the total. */
export function hungarianMax(w) {
  const r = w.length, c = w[0].length, n = Math.max(r, c);
  let max = 0; for (const row of w) for (const x of row) if (x > max) max = x;
  // square cost matrix for minimisation
  const a = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) =>
    i === 0 || j === 0 ? 0 : max - (i <= r && j <= c ? w[i - 1][j - 1] : 0)));
  const u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0;
    const minv = new Array(n + 1).fill(Infinity), used = new Array(n + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = Infinity, j1 = 0;
      for (let j = 1; j <= n; j++) if (!used[j]) {
        const cur = a[i0][j] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const ans = new Array(r).fill(-1);
  for (let j = 1; j <= n; j++) if (p[j] >= 1 && p[j] <= r && j <= c) ans[p[j] - 1] = j - 1;
  return ans;
}

/**
 * Match new seats to reference seats by maximum total shared POPULATION (Hungarian, globally optimal).
 * Returns the matching plus continuity measures.
 */
export function matchToReference(graph, assign, k, ref, kRef, area = null) {
  const W = Array.from({ length: k }, () => new Array(kRef).fill(0));
  const A = area ? Array.from({ length: k }, () => new Array(kRef).fill(0)) : null;
  for (let i = 0; i < graph.n; i++) { W[assign[i]][ref[i]] += graph.pop[i]; if (A) A[assign[i]][ref[i]] += area[i]; }
  const match = hungarianMax(W);
  const total = graph.pop.reduce((a, b) => a + b, 0);
  let kept = 0, keptArea = 0, acsKept = 0;
  match.forEach((r, s) => { if (r >= 0) { kept += W[s][r]; if (A) keptArea += A[s][r]; } });
  for (let i = 0; i < graph.n; i++) if (match[assign[i]] === ref[i]) acsKept++;
  return {
    match, overlap: W,
    populationRetained: kept / total,
    areaRetained: A ? keptArea / area.reduce((a, b) => a + b, 0) : null,
    acsRetained: acsKept, acsTransferred: graph.n - acsKept,
  };
}

// ───────────────────────────────────────────── reservation module
/**
 * SC/ST reserved seats for a plan, from Census SC/ST population.
 *  Number of seats (Art. 330, "as nearly as may be" proportional): nST = round(K·ST/P), nSC = round(K·SC/P).
 *  ST seats: the seats with the highest ST share (Delimitation Act 2002, s.9(1)(d): where their proportion is largest).
 *  SC seats: by SC share among the rest, but "distributed in different parts of the State" (s.9(1)(c)).
 *   Our reading: take seats in order of SC share, skipping a seat that borders an already-chosen SC seat,
 *   unless that would push us past the top 2·nSC candidates. This spread rule is an interpretation, not law text.
 * seats: [{ s, pop, sc, st }], seatAdj: array of Sets of neighbouring seat ids.
 */
export function allocateReservation(seats, seatAdj, totals) {
  const K = seats.length;
  const nST = Math.round((K * totals.st) / totals.pop), nSC = Math.round((K * totals.sc) / totals.pop);
  const res = new Map(seats.map((x) => [x.s, 'GEN']));
  [...seats].sort((a, b) => b.st / b.pop - a.st / a.pop).slice(0, nST).forEach((x) => res.set(x.s, 'ST'));
  const cand = seats.filter((x) => res.get(x.s) === 'GEN').sort((a, b) => b.sc / b.pop - a.sc / a.pop);
  const chosen = [], pool = cand.slice(0, Math.min(cand.length, 2 * nSC));
  for (const x of pool) {
    if (chosen.length === nSC) break;
    if (![...seatAdj[x.s]].some((t) => res.get(t) === 'SC')) { res.set(x.s, 'SC'); chosen.push(x); }
  }
  for (const x of cand) { if (chosen.length >= nSC) break; if (res.get(x.s) === 'GEN') { res.set(x.s, 'SC'); chosen.push(x); } }
  return { res, nSC, nST, rule: 'ST: highest ST share. SC: highest SC share, spread so SC seats do not border each other where avoidable.' };
}

// ───────────────────────────────────────────── geometry (planar, metres)
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };
const ringLen = (r) => { let L = 0; for (let i = 1; i < r.length; i++) L += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]); return L; };
const polys = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);

function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Smallest enclosing circle (Welzl, iterative). Deterministic for a given point order. */
function minCircle(pts) {
  const circ2 = (a, b) => ({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, r: Math.hypot(a[0] - b[0], a[1] - b[1]) / 2 });
  const circ3 = (a, b, c) => {
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-12) return null;
    const ux = ((a[0] ** 2 + a[1] ** 2) * (b[1] - c[1]) + (b[0] ** 2 + b[1] ** 2) * (c[1] - a[1]) + (c[0] ** 2 + c[1] ** 2) * (a[1] - b[1])) / d;
    const uy = ((a[0] ** 2 + a[1] ** 2) * (c[0] - b[0]) + (b[0] ** 2 + b[1] ** 2) * (a[0] - c[0]) + (c[0] ** 2 + c[1] ** 2) * (b[0] - a[0])) / d;
    return { x: ux, y: uy, r: Math.hypot(a[0] - ux, a[1] - uy) };
  };
  const inside = (c, p) => c && Math.hypot(p[0] - c.x, p[1] - c.y) <= c.r * (1 + 1e-9);
  let c = null;
  for (let i = 0; i < pts.length; i++) if (!inside(c, pts[i])) {
    c = { x: pts[i][0], y: pts[i][1], r: 0 };
    for (let j = 0; j < i; j++) if (!inside(c, pts[j])) {
      c = circ2(pts[i], pts[j]);
      for (let m = 0; m < j; m++) if (!inside(c, pts[m])) c = circ3(pts[i], pts[j], pts[m]) || c;
    }
  }
  return c;
}

/**
 * Compactness of one seat from its planar (projected, metres) geometry.
 * Polsby–Popper 4πA/P² · Reock A/area(min enclosing circle) · convex-hull ratio A/area(hull). All in (0,1].
 */
export function compactness(geom) {
  let A = 0, P = 0; const pts = [];
  for (const p of polys(geom)) {
    A += Math.abs(ringArea(p[0])) - p.slice(1).reduce((s, r) => s + Math.abs(ringArea(r)), 0);
    for (const r of p) { P += ringLen(r); for (const q of r) pts.push(q); }
  }
  const hull = convexHull(pts);
  const hullA = Math.abs(ringArea(hull.concat([hull[0]])));
  const mec = minCircle(hull);
  return {
    areaKm2: A / 1e6, perimeterKm: P / 1000,
    polsbyPopper: (4 * Math.PI * A) / (P * P),
    reock: mec ? A / (Math.PI * mec.r * mec.r) : null,
    convexHull: hullA ? A / hullA : null,
  };
}

// ───────────────────────────────────────────── ensemble statistics
export const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
export const variance = (x) => { const m = mean(x); return x.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, x.length - 1); };

/** Autocorrelation at lag `lag`. */
export function autocorr(x, lag) {
  const n = x.length, m = mean(x); let num = 0, den = 0;
  for (let i = 0; i < n; i++) den += (x[i] - m) ** 2;
  for (let i = 0; i + lag < n; i++) num += (x[i] - m) * (x[i + lag] - m);
  return den ? num / den : 0;
}

/** Effective sample size of one chain (Geyer's initial positive sequence). */
export function ess(x) {
  const n = x.length;
  if (n < 4 || variance(x) === 0) return n;
  let s = 0;
  for (let t = 1; t + 1 < n; t += 2) { const pair = autocorr(x, t) + autocorr(x, t + 1); if (pair <= 0) break; s += pair; }
  return Math.min(n, n / (1 + 2 * s));
}

/** Gelman–Rubin potential scale reduction R̂ across chains (values near 1.0 suggest the chains agree). */
export function rhat(chains) {
  const m = chains.length, n = Math.min(...chains.map((c) => c.length));
  if (m < 2 || n < 2) return null;
  const cs = chains.map((c) => c.slice(0, n));
  const means = cs.map(mean), grand = mean(means);
  const B = (n / (m - 1)) * means.reduce((s, x) => s + (x - grand) ** 2, 0);
  const W = mean(cs.map(variance));
  if (W === 0) return B === 0 ? 1 : Infinity;
  return Math.sqrt(((n - 1) / n * W + B / n) / W);
}

/** Empirical percentile of `value` within the sample: share below it, ties counted as half. */
export function percentile(sample, value) {
  let below = 0, ties = 0;
  for (const s of sample) { if (s < value) below++; else if (s === value) ties++; }
  return (below + ties / 2) / sample.length;
}
