// Delimitation lab UI: Assembly (ACs) from delimitation units, then Lok Sabha (PCs) from the new ACs.
import { compactness, hungarianMax } from './metrics.js';

const $ = (id) => document.getElementById(id);
const fmt = d3.format(','), pct = (x, d = 1) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`, share = (a, b) => (b ? ((a / b) * 100).toFixed(1) : '0.0');
const status = (msg, err = false) => { $('status').textContent = msg; $('status').className = 'status' + (err ? ' err' : ''); };

const [disp, J, old, oldGraph, manifest, report] = await Promise.all(
  ['data/units.topojson', 'data/units_graph.json', 'data/wb_ac.topojson', 'data/wb_graph.json', 'data/units_manifest.json', 'data/units_report.json']
    .map((u) => fetch(u).then((r) => (r.ok ? r.json() : null))));
const N = J.nodes, n = N.pop.length, DN = J.districts;
const geoms = new Array(n);
for (const g of disp.objects.units.geometries) geoms[g.properties.fid] = g;
const features = geoms.map((g) => topojson.feature(disp, g));
const fidOf = (g) => g.properties.fid;
const TOTAL = J.totals.pop;

// 2008 reference: unit -> 2008 AC index, -> 2008 PC index
const oldAcs = oldGraph.nodes;                                        // index = AC number - 1
const pcIds = [...new Set(oldAcs.map((a) => a.pc2008))].sort((a, b) => a - b);
const pcName08 = pcIds.map((id) => oldAcs.find((a) => a.pc2008 === id).pcName2008);
const unitAc08 = N.ac08.map((a) => (a ? a - 1 : -1));
const unitPc08 = unitAc08.map((a) => (a >= 0 ? pcIds.indexOf(oldAcs[a].pc2008) : -1));
const clean = (s) => s.replace(/\s*\((SC|ST)\)\s*$/, '');
const resOf = (s) => (/\(SC\)/.test(s) ? 'SC' : /\(ST\)/.test(s) ? 'ST' : 'GEN');

// ─────────────────────────────────────────────────────────── state & worker
const state = { gen: 0, mode: 'ac', asm: null, ls: null, acStats: null, pcStats: null, sel: null, pendingPc: false, busy: false };
const worker = new Worker(new URL('./delimit-worker.js', import.meta.url), { type: 'module' });
const ctl = () => ({
  ac: { K: +$('acK').value, tol: +$('acTol').value / 100, seed: +$('seed').value, stepsPerSeat: +$('acSteps').value, blockPenalty: +$('blk').value,
    barrierMode: $('barrierMode').value, treeMethod: $('treeMethod').value, relax: $('relax').checked },
  pc: { K: +$('pcK').value, tol: +$('pcTol').value / 100, seed: +$('seed').value, steps: +$('pcSteps').value, districtPenalty: +$('dp').value,
    barrierMode: $('barrierMode').value, treeMethod: $('treeMethod').value, exactSize: $('exact').checked },
});
function busy(on) {
  state.busy = on;
  for (const id of ['generate', 'genAc']) $(id).disabled = on;
  $('genPc').disabled = on || !state.asm;
  $('progress').hidden = !on;
}
function runAssembly(thenPc) {
  const p = ctl();
  if (!(p.ac.K >= DN.length)) { status(`Need at least ${DN.length} ACs (one per district).`, true); return; }
  state.pendingPc = thenPc; busy(true); status('Drawing Assembly constituencies…');
  worker.postMessage({ type: 'assembly', params: p.ac });
}
function runLokSabha() {
  busy(true); status('Drawing Lok Sabha constituencies…');
  worker.postMessage({ type: 'loksabha', params: ctl().pc });
}
let t0 = 0;
worker.onmessage = ({ data: m }) => {
  if (m.type === 'progress') { $('progress').firstElementChild.style.width = `${Math.round((100 * m.done) / Math.max(1, m.total))}%`; if (m.label) status(`Drawing… ${m.label}`); return; }
  if (m.type === 'error') { busy(false); status(`${m.stage === 'assembly' ? 'Assembly' : 'Lok Sabha'}: ${m.message}`, true); return; }
  if (m.type === 'assembly') {
    state.gen++; state.asm = m.asm; state.ls = null; state.pcStats = null; state.sel = null;
    state.acStats = seatStats(state.asm.acOfUnit, state.asm.acs.length, unitAc08, oldAcs.length);
    const widened = state.asm.report.filter((r) => r.relaxed);
    status(`${state.asm.acs.length} ACs drawn in ${((Date.now() - t0) / 1000).toFixed(1)} s.${widened.length ? ` Tolerance widened in ${widened.map((r) => r.district).join(', ')}.` : ''}`);
    if (state.pendingPc) { runLokSabha(); render(); return; }
    busy(false); render(); return;
  }
  if (m.type === 'loksabha') {
    state.gen++; state.ls = m.ls; state.sel = null;
    state.pcStats = seatStats(pcOfUnit(), state.ls.pcs.length, unitPc08, pcIds.length);
    busy(false);
    status(`${state.asm.acs.length} ACs and ${state.ls.pcs.length} PCs drawn in ${((Date.now() - t0) / 1000).toFixed(1)} s (seed ${state.ls.params.seed}).`);
    render();
  }
};
const pcOfUnit = () => state.asm.acOfUnit.map((a) => state.ls.pcOfAc[a]);

/** Compactness (Polsby–Popper, Reock) of each seat and its overlap with the 2008 map. */
function seatStats(seatOfUnit, k, ref, kRef) {
  const members = Array.from({ length: k }, () => []);
  seatOfUnit.forEach((s, i) => members[s].push(geoms[i]));
  const proj = (c) => c.map((r) => r.map((ring) => ring.map((p) => projection(p))));
  const comp = members.map((gs) => {
    const m = topojson.merge(disp, gs);
    return compactness({ type: 'MultiPolygon', coordinates: proj(m.coordinates) });
  });
  const W = Array.from({ length: k }, () => new Array(kRef).fill(0));
  seatOfUnit.forEach((s, i) => { if (ref[i] >= 0) W[s][ref[i]] += N.pop[i]; });
  const match = hungarianMax(W);
  let kept = 0; match.forEach((r, s) => { if (r >= 0) kept += W[s][r]; });
  const main = W.map((row) => { let b = 0; row.forEach((x, j) => { if (x > row[b]) b = j; }); const tot = row.reduce((a, c) => a + c, 0); return { ref: b, share: tot ? row[b] / tot : 0 }; });
  return { comp, match, main, retained: kept / TOTAL, members };
}

// ─────────────────────────────────────────────────────────── map
const W = 560, H = 860;
const svg = d3.select('#map').attr('viewBox', `0 0 ${W} ${H}`);
const projection = d3.geoMercator().fitExtent([[10, 10], [W - 10, H - 10]], { type: 'FeatureCollection', features });
const path = d3.geoPath(projection);
const gRoot = svg.append('g'), gUnits = gRoot.append('g'), gOld = gRoot.append('g'), gLines = gRoot.append('g'), gLabels = gRoot.append('g');
const unitPaths = gUnits.selectAll('path').data(features).join('path').attr('class', 'unit').attr('d', path);
const oldFeatures = old.objects.acs.geometries.map((g) => topojson.feature(old, g));
const oldPaths = gOld.selectAll('path').data(oldFeatures).join('path').attr('class', 'ac').attr('d', path);
gOld.attr('display', 'none');
const outline = gLines.append('path').attr('class', 'outline').attr('d', path(topojson.mesh(disp, disp.objects.units, (a, b) => a === b)));
const distLine = gLines.append('path').attr('class', 'dist-line').attr('d', path(topojson.mesh(disp, disp.objects.units, (a, b) => a !== b && N.d[fidOf(a)] !== N.d[fidOf(b)])));
const oldAcLine = gLines.append('path').attr('class', 'old-line').attr('d', path(topojson.mesh(old, old.objects.acs, (a, b) => a !== b)));
const oldPcLine = gLines.append('path').attr('class', 'old-line').attr('d', path(topojson.mesh(old, old.objects.acs, (a, b) => a !== b && a.properties.pc2008 !== b.properties.pc2008)));
const oldPcBold = gLines.append('path').attr('class', 'seat-line').attr('d', oldPcLine.attr('d'));
const seatLine = gLines.append('path').attr('class', 'seat-line');
const pickLine = gLines.append('path').attr('class', 'pick-line');
const placeDot = gLines.append('circle').attr('class', 'place-dot').attr('r', 4).attr('display', 'none');

let zoomK = 1;
const zoom = d3.zoom().scaleExtent([1, 40]).translateExtent([[0, 0], [W, H]])
  .filter((ev) => (ev.type === 'wheel' ? ev.ctrlKey : !ev.button))
  .on('zoom', (ev) => { gRoot.attr('transform', ev.transform); if (ev.transform.k !== zoomK) { zoomK = ev.transform.k; layoutLabels(); placeDot.attr('r', 4 / zoomK); } });
svg.call(zoom);
const zoomToBounds = ([[x0, y0], [x1, y1]], max = 20) => {
  const k = Math.max(1, Math.min(max, 0.8 * Math.min(W / (x1 - x0 || 1), H / (y1 - y0 || 1))));
  svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2));
};
$('zoomIn').onclick = () => svg.transition().duration(200).call(zoom.scaleBy, 1.8);
$('zoomOut').onclick = () => svg.transition().duration(200).call(zoom.scaleBy, 1 / 1.8);
$('zoomReset').onclick = () => svg.transition().duration(300).call(zoom.transform, d3.zoomIdentity);

// colours
const HUES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const FILLS = HUES.map((h) => d3.interpolateRgb(h, '#ffffff')(0.45));
const fillFor = (c) => (c < FILLS.length ? FILLS[c] : d3.interpolateRgb(HUES[c % HUES.length], '#ffffff')(0.7));
const RES_FILL = { SC: '#f2a600', ST: '#00b894', GEN: '#dcd8cf' };
const devFill = d3.scaleDiverging([-0.15, 0, 0.15], d3.interpolateRgbBasis(['#257de0', '#f1efe9', '#e0662a'])).clamp(true);
const densFill = d3.scaleSequentialLog([30, 30000], d3.interpolateYlOrRd).clamp(true);
function colourGroups(groupOfUnit, k) {
  const adj = Array.from({ length: k }, () => new Set());
  for (const [u, v] of J.edges) { const a = groupOfUnit[u], b = groupOfUnit[v]; if (a !== b) { adj[a].add(b); adj[b].add(a); } }
  const order = [...Array(k).keys()].sort((a, b) => adj[b].size - adj[a].size), col = new Array(k).fill(-1);
  for (const s of order) { const used = new Set([...adj[s]].map((t) => col[t])); let c = 0; while (used.has(c)) c++; col[s] = c; }
  return col;
}
const districtCol = colourGroups(N.d, DN.length);

/** What the current mode shows: seat of each unit, seat list, labels. */
function current() {
  if (state.mode === 'ac' && state.asm) return { kind: 'AC', seatOf: state.asm.acOfUnit, seats: state.asm.acs, stats: state.acStats };
  if (state.mode === 'pc' && state.ls) return { kind: 'PC', seatOf: pcOfUnit(), seats: state.ls.pcs, stats: state.pcStats };
  return null;
}
let seatColours = null, seatColourKey = null;
function renderMap() {
  const cur = current(), isOld = state.mode === 'old', colour = $('colour').value;
  gUnits.attr('display', isOld ? 'none' : null); gOld.attr('display', isOld ? null : 'none');
  distLine.attr('display', $('distLines').checked ? null : 'none');
  const ov = $('overlay').checked;
  oldAcLine.attr('display', ov && !isOld && state.mode === 'ac' ? null : 'none');
  oldPcLine.attr('display', ov && !isOld && state.mode === 'pc' ? null : 'none');
  oldPcBold.attr('display', isOld ? null : 'none');
  if (isOld) {
    const pcOf = oldAcs.map((a) => pcIds.indexOf(a.pc2008));
    const pcPop = new Array(pcIds.length).fill(0); oldAcs.forEach((a, i) => { pcPop[pcOf[i]] += a.pop; });
    const pcCol = (() => { const adj = Array.from({ length: pcIds.length }, () => new Set()); for (const e of oldGraph.edges) { const a = pcOf[e.u], b = pcOf[e.v]; if (a !== b) { adj[a].add(b); adj[b].add(a); } } const col = new Array(pcIds.length).fill(-1); for (let s = 0; s < pcIds.length; s++) { const used = new Set([...adj[s]].map((t) => col[t])); let c = 0; while (used.has(c)) c++; col[s] = c; } return col; })();
    const avg = TOTAL / pcIds.length;
    oldPaths.attr('fill', (f, i) => colour === 'district' ? fillFor(districtCol[N.d[N.ac08.indexOf(i + 1)]] ?? 0)
      : colour === 'dev' ? devFill(pcPop[pcOf[i]] / avg - 1) : colour === 'res' ? RES_FILL[oldAcs[i].reserved2008] : fillFor(pcCol[pcOf[i]]));
    seatLine.attr('d', null); pickLine.attr('d', null); gLabels.selectAll('text').remove();
    renderLegend(); return;
  }
  if (!cur) { unitPaths.attr('fill', (f, i) => fillFor(districtCol[N.d[i]])); seatLine.attr('d', null); gLabels.selectAll('text').remove(); renderLegend(); return; }
  const key = `${state.mode}-${state.gen}`;
  if (seatColourKey !== key) { seatColours = colourGroups(cur.seatOf, cur.seats.length); seatColourKey = key; seatLine.attr('d', path(topojson.mesh(disp, disp.objects.units, (a, b) => a !== b && cur.seatOf[fidOf(a)] !== cur.seatOf[fidOf(b)]))); drawLabels(cur); }
  unitPaths.attr('fill', (f, i) => {
    const s = cur.seats[cur.seatOf[i]];
    if (colour === 'district') return fillFor(districtCol[N.d[i]]);
    if (colour === 'dev') return devFill(s.dev);
    if (colour === 'res') return RES_FILL[s.res];
    if (colour === 'density') return N.pop[i] ? densFill(N.pop[i] / Math.max(0.01, N.area[i])) : '#eeeeee';
    return fillFor(seatColours[cur.seatOf[i]]);
  }).classed('dim', (f, i) => state.sel !== null && cur.seatOf[i] !== state.sel);
  pickLine.attr('d', state.sel === null ? null : path(topojson.merge(disp, cur.stats.members[state.sel])));
  renderLegend();
}
function drawLabels(cur) {
  // label each seat at the unit nearest to its population-weighted centre (always inside the seat)
  const pos = cur.seats.map((s) => {
    let best = -1, bd = Infinity;
    cur.seatOf.forEach((x, i) => { if (x === s.id) { const d = (N.lon[i] - s.lon) ** 2 + (N.lat[i] - s.lat) ** 2; if (d < bd) { bd = d; best = i; } } });
    return path.centroid(features[best]);
  });
  gLabels.selectAll('text').data(cur.seats).join('text').attr('class', 'seat-label').attr('transform', (s, j) => `translate(${pos[j]})`).text((s) => s.no);
  layoutLabels();
}
function layoutLabels() {
  const show = $('labels').checked && state.mode !== 'old' && (state.mode === 'pc' || zoomK >= 1.6);
  gLabels.attr('display', show ? null : 'none');
  gLabels.selectAll('text').style('font-size', (state.mode === 'pc' ? 9 : 7) / zoomK + 'px').style('stroke-width', 2.2 / zoomK + 'px');
}
function renderLegend() {
  const c = $('colour').value, lines = [];
  if (c === 'dev') lines.push(`<div><div class="ramp"></div><div class="ramp-ends"><span>−15%</span><span>average</span><span>+15%</span></div></div>`);
  else if (c === 'res') lines.push(...['SC', 'ST', 'GEN'].map((r) => `<div><i class="sw" style="background:${RES_FILL[r]}"></i>${r === 'GEN' ? 'General' : r + ' reserved'}</div>`));
  else if (c === 'density' && state.mode !== 'old') lines.push(`<div><div class="ramp" style="background:linear-gradient(90deg,${[0, .25, .5, .75, 1].map((t) => d3.interpolateYlOrRd(t)).join(',')})"></div><div class="ramp-ends"><span>30/km²</span><span>30,000/km²</span></div></div>`);
  if (state.mode === 'old') lines.push('<div><i style="border-top:2px solid #1c1b19"></i>2008 Lok Sabha seats (PCs)</div>', '<div><i style="border-top:1px solid #fff;background:#999;height:2px"></i>2008 Assembly seats (ACs)</div>');
  else {
    lines.push(`<div><i style="border-top:2px solid #1c1b19"></i>New ${state.mode === 'ac' ? 'Assembly' : 'Lok Sabha'} seats</div>`);
    if ($('overlay').checked) lines.push(`<div><i style="border-top:2px dashed var(--old-line)"></i>2008 ${state.mode === 'ac' ? 'ACs' : 'PCs'}</div>`);
  }
  if ($('distLines').checked) lines.push('<div><i style="border-top:2px solid #6a4ce2"></i>District lines</div>');
  $('legend').innerHTML = lines.join('');
}

// tooltip
const tip = $('tooltip');
const showTip = (ev, html) => { tip.innerHTML = html; tip.hidden = false; tip.style.left = Math.min(ev.clientX + 14, window.innerWidth - 280) + 'px'; tip.style.top = ev.clientY + 14 + 'px'; };
unitPaths.on('mousemove', (ev, f) => {
  const i = features.indexOf(f), a08 = unitAc08[i];
  const ac = state.asm ? state.asm.acs[state.asm.acOfUnit[i]] : null, pc = ac && state.ls ? state.ls.pcs[state.ls.pcOfAc[ac.id]] : null;
  const kind = { gp: 'Gram Panchayat', kmc_ward: 'Kolkata ward', ward: 'municipal ward', ulb_cell: 'town (1 km cell)', muni_cell: 'town (1 km cell)', hole_cell: 'area (1 km cell)', hole: 'area' }[N.kind[i]] || N.kind[i];
  showTip(ev, `<b>${N.name[i]}</b> <span class="muted">${kind}</span><br>${DN[N.d[i]]}${N.blk[i] ? ' · block ' + N.blk[i] : ''}<br>
    Census 2011 pop. <b>${fmt(N.pop[i])}</b> · SC ${share(N.sc[i], N.pop[i])}% · ST ${share(N.st[i], N.pop[i])}%<br>
    ${ac ? `<span class="muted">New AC</span> <b>${ac.no}</b>${ac.res !== 'GEN' ? ' (' + ac.res + ')' : ''} · ${fmt(ac.pop)} (${pct(ac.dev)})<br>` : ''}
    ${pc ? `<span class="muted">New PC</span> <b>${pc.no}</b>${pc.res !== 'GEN' ? ' (' + pc.res + ')' : ''} · ${fmt(pc.pop)} (${pct(pc.dev)})<br>` : ''}
    <span class="muted">2008:</span> ${a08 >= 0 ? `AC ${oldAcs[a08].ac} ${clean(oldAcs[a08].name)} · PC ${clean(pcName08[unitPc08[i]])}` : '—'}`);
}).on('mouseleave', () => (tip.hidden = true))
  .on('click', (ev, f) => { const cur = current(); if (cur) select(cur.seatOf[features.indexOf(f)], false); });
oldPaths.on('mousemove', (ev, f) => {
  const a = oldAcs[oldFeatures.indexOf(f)];
  showTip(ev, `<b>AC ${a.ac} ${a.name}</b><br>${a.district}<br>Census 2011 pop. <b>${fmt(a.pop)}</b><br><span class="muted">PC</span> ${a.pcName2008}`);
}).on('mouseleave', () => (tip.hidden = true));

function select(s, move) {
  state.sel = state.sel === s && !move ? null : s;
  renderMap(); renderTable();
  if (state.sel !== null && move) zoomToBounds(path.bounds(topojson.merge(disp, current().stats.members[s])), 14);
}

// ─────────────────────────────────────────────────────────── KPIs, tables
const kpi = (label, value, cmp = '') => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div>${cmp ? `<div class="cmp">${cmp}</div>` : ''}</div>`;
const median = (x) => d3.median(x);
function renderKpis() {
  const el = $('kpis');
  if (state.mode === 'old') {
    const pcPop = new Array(pcIds.length).fill(0); oldAcs.forEach((a) => { pcPop[pcIds.indexOf(a.pc2008)] += a.pop; });
    const acDev = d3.max(oldAcs, (a) => Math.abs(a.pop / (TOTAL / oldAcs.length) - 1)), pcDev = d3.max(pcPop, (p) => Math.abs(p / (TOTAL / pcIds.length) - 1));
    el.innerHTML = kpi('2008 ACs', oldAcs.length) + kpi('2008 PCs', pcIds.length) + kpi('Max AC deviation', pct(acDev), 'vs state average, Census 2011')
      + kpi('Max PC deviation', pct(pcDev), 'vs state average, Census 2011') + kpi('Reserved ACs', `SC ${oldAcs.filter((a) => a.reserved2008 === 'SC').length} · ST ${oldAcs.filter((a) => a.reserved2008 === 'ST').length}`);
    return;
  }
  const cur = current();
  if (!cur) { el.innerHTML = kpi('Status', state.busy ? 'drawing…' : 'not drawn yet'); return; }
  const seats = cur.seats, pp = median(cur.stats.comp.map((c) => c.polsbyPopper));
  const res = `SC ${seats.filter((s) => s.res === 'SC').length} · ST ${seats.filter((s) => s.res === 'ST').length}`;
  if (cur.kind === 'AC') {
    const blocks = new Map(); state.asm.acOfUnit.forEach((a, i) => { const b = N.blk[i]; if (!b) return; if (!blocks.has(b)) blocks.set(b, new Set()); blocks.get(b).add(a); });
    const split = [...blocks.values()].filter((s) => s.size > 1).length, widened = state.asm.report.filter((r) => r.relaxed).length;
    el.innerHTML = kpi('ACs', seats.length, `was 294`) + kpi('Max deviation', pct(d3.max(seats, (s) => Math.abs(s.dev))), 'vs district average' + (widened ? ` · <span class="worse">${widened} district(s) widened</span>` : ''))
      + kpi('Vs state average', `${pct(d3.min(seats, (s) => s.devState), 0)} … ${pct(d3.max(seats, (s) => s.devState), 0)}`, 'range, from seat shares of districts')
      + kpi('Blocks split', `${split} / ${blocks.size}`, 'CD blocks / sub-districts in >1 AC') + kpi('Reserved', res)
      + kpi('Population kept', (cur.stats.retained * 100).toFixed(0) + '%', 'with its matched 2008 AC') + kpi('Median Polsby–Popper', pp.toFixed(2));
  } else {
    const multi = seats.filter((s) => s.districts.length > 1).length;
    el.innerHTML = kpi('PCs', seats.length, 'was 42') + kpi('Max deviation', pct(d3.max(seats, (s) => Math.abs(s.dev))), 'vs state average')
      + kpi('ACs per PC', state.ls.seatSize ? `exactly ${state.ls.seatSize}` : `${d3.min(seats, (s) => s.acs.length)}–${d3.max(seats, (s) => s.acs.length)}`)
      + kpi('Cross district lines', `${multi} / ${seats.length}`) + kpi('Reserved', res)
      + kpi('Population kept', (cur.stats.retained * 100).toFixed(0) + '%', 'with its matched 2008 PC') + kpi('Median Polsby–Popper', pp.toFixed(2));
  }
}

const sortState = { col: 0, dir: 1 };
function tableSpec() {
  const cur = current();
  if (!cur) return null;
  if (cur.kind === 'AC') {
    return { cur, cols: [
      ['No.', (s) => s.no, (s) => `<span class="swatch" style="background:${fillFor(seatColours?.[s.id] ?? 0)}"></span>${s.no}`],
      ['District', (s) => DN[s.district], (s) => DN[s.district]],
      ['Units', (s) => s.units, (s) => s.units, true],
      ['Population', (s) => s.pop, (s) => fmt(s.pop), true],
      ['Dev.', (s) => s.dev, (s) => pct(s.dev), true],
      ['SC%', (s) => s.sc / s.pop, (s) => share(s.sc, s.pop), true],
      ['ST%', (s) => s.st / s.pop, (s) => share(s.st, s.pop), true],
      ['Res.', (s) => s.res, (s) => (s.res === 'GEN' ? '' : `<span class="tag">${s.res}</span>`)],
      ['PP', (s) => cur.stats.comp[s.id].polsbyPopper, (s) => cur.stats.comp[s.id].polsbyPopper.toFixed(2), true],
      ['Mostly from 2008 AC', (s) => cur.stats.main[s.id].ref, (s) => { const m = cur.stats.main[s.id]; return `<span class="small">${oldAcs[m.ref].ac} ${clean(oldAcs[m.ref].name)} (${(m.share * 100).toFixed(0)}%)</span>`; }],
      ['PC', (s) => (state.ls ? state.ls.pcOfAc[s.id] : -1), (s) => (state.ls ? state.ls.pcs[state.ls.pcOfAc[s.id]].no : '')],
    ] };
  }
  return { cur, cols: [
    ['No.', (s) => s.no, (s) => `<span class="swatch" style="background:${fillFor(seatColours?.[s.id] ?? 0)}"></span>${s.no}`],
    ['ACs', (s) => s.acs[0], (s) => `<span class="small acl">${s.acs.join(', ')}</span>`],
    ['Districts', (s) => DN[state.asm.acs[s.acs[0] - 1].district], (s) => `<span class="small">${s.districts.map((d) => DN[d]).join(', ')}</span>`],
    ['Population', (s) => s.pop, (s) => fmt(s.pop), true],
    ['Dev.', (s) => s.dev, (s) => pct(s.dev), true],
    ['SC%', (s) => s.sc / s.pop, (s) => share(s.sc, s.pop), true],
    ['ST%', (s) => s.st / s.pop, (s) => share(s.st, s.pop), true],
    ['Res.', (s) => s.res, (s) => (s.res === 'GEN' ? '' : `<span class="tag">${s.res}</span>`)],
    ['PP', (s) => cur.stats.comp[s.id].polsbyPopper, (s) => cur.stats.comp[s.id].polsbyPopper.toFixed(2), true],
    ['Mostly from 2008 PC', (s) => cur.stats.main[s.id].ref, (s) => { const m = cur.stats.main[s.id]; return `<span class="small">${clean(pcName08[m.ref])} (${(m.share * 100).toFixed(0)}%)</span>`; }],
  ] };
}
function renderTable() {
  const spec = tableSpec();
  if (!spec) {
    if (state.mode === 'old') {
      $('seatHead').innerHTML = '<th>No.</th><th>2008 AC</th><th>District</th><th class="num">Population</th><th>PC (2008)</th>';
      const q = $('seatSearch').value.trim().toLowerCase();
      $('seatRows').innerHTML = oldAcs.filter((a) => !q || `${a.ac} ${a.name} ${a.district} ${a.pcName2008}`.toLowerCase().includes(q))
        .map((a) => `<tr><td>${a.ac}</td><td>${a.name}</td><td>${a.district}</td><td class="num">${fmt(a.pop)}</td><td class="small">${a.pcName2008}</td></tr>`).join('');
      $('seatNote').textContent = 'The 2008 delimitation, with Census 2011 population per AC.';
    } else { $('seatHead').innerHTML = ''; $('seatRows').innerHTML = ''; $('seatNote').textContent = ''; }
    return;
  }
  const { cur, cols } = spec, q = $('seatSearch').value.trim().toLowerCase();
  $('seatHead').innerHTML = cols.map(([h, , , num], j) => `<th class="${num ? 'num' : ''}"><button data-col="${j}">${h}${sortState.col === j ? (sortState.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('');
  let rows = cur.seats.slice();
  if (q) rows = rows.filter((s) => cols.map(([, , f]) => String(f(s)).replace(/<[^>]+>/g, '')).join(' ').toLowerCase().includes(q) || (s.res.toLowerCase() === q));
  const key = cols[sortState.col][1];
  rows.sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * sortState.dir; });
  $('seatRows').innerHTML = rows.map((s) => `<tr data-s="${s.id}" class="${state.sel === s.id ? 'sel' : ''}">${cols.map(([, , f, num]) => `<td class="${num ? 'num' : ''}">${f(s)}</td>`).join('')}</tr>`).join('');
  $('seatNote').innerHTML = cur.kind === 'AC'
    ? `Dev. = population vs the district's average AC. PP = Polsby–Popper compactness (1 = circle). Reservation rule: ${state.asm.reservation.rule}`
    : `Dev. = population vs the state average PC. ${state.ls.seatSize ? `Every PC has exactly ${state.ls.seatSize} new ACs.` : ''} Reservation: ${state.ls.reservation.rule}`;
}
$('seatHead').onclick = (ev) => { const b = ev.target.closest('button'); if (!b) return; const j = +b.dataset.col; sortState.dir = sortState.col === j ? -sortState.dir : 1; sortState.col = j; renderTable(); };
$('seatRows').onclick = (ev) => { const tr = ev.target.closest('tr[data-s]'); if (tr) select(+tr.dataset.s, true); };
$('seatSearch').oninput = renderTable;

function renderDistricts() {
  const el = $('districtReport');
  if (!state.asm) { el.innerHTML = '<p class="note">Generate a map to see how seats are shared among districts.</p>'; return; }
  const a = state.asm, rows = a.report.map((r, d) => {
    const acs = a.acs.filter((x) => x.district === d), devs = acs.map((x) => x.dev);
    const pcs = state.ls ? new Set(acs.map((x) => state.ls.pcOfAc[x.id])).size : '';
    const old08 = new Set(oldAcs.filter((o) => o.district === r.district || (r.district === 'KOLKATA' && /KOLKATA/.test(o.district))).map((o) => o.ac)).size;
    return `<tr><td>${r.district}</td><td class="num">${fmt(r.pop)}</td><td class="num">${old08 || ''}</td><td class="num"><b>${r.seats}</b></td><td class="num">${fmt(Math.round(r.avg))}</td>
      <td class="num nw">${(d3.min(devs) * 100).toFixed(1)} … ${pct(d3.max(devs))}</td><td class="num ${r.relaxed ? 'warn' : ''}">±${(r.tolUsed * 100).toFixed(1)}%</td>
      <td class="num">${a.reservation.perDistrict[d].sc}</td><td class="num">${a.reservation.perDistrict[d].st}</td><td class="num">${pcs}</td></tr>`;
  });
  el.innerHTML = `<p class="note">Seats are shared among districts by Census 2011 population (largest remainder). Every AC stays inside its district.
    "2008" counts ACs the master file places in that district.</p>
    <table class="mini"><thead><tr><th>District</th><th class="num">Population</th><th class="num">2008</th><th class="num">ACs</th><th class="num">Avg AC</th><th class="num">Dev. range</th><th class="num">Tol.</th><th class="num">SC</th><th class="num">ST</th><th class="num">PCs touching</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>
    <p class="note">State average AC: ${fmt(Math.round(TOTAL / a.acs.length))}. A district's average differs from it because seats are whole numbers (Kalimpong, one seat, is the extreme).</p>`;
}

function renderData() {
  const kinds = d3.rollups(N.kind.map((k, i) => [k, N.pop[i]]), (v) => [v.length, d3.sum(v, (x) => x[1])], (x) => x[0]);
  const label = { gp: 'Gram Panchayats', kmc_ward: 'Kolkata wards', ward: 'Municipal wards (AMRUT)', ulb_cell: 'Town 1 km cells (AMRUT boundary)', muni_cell: 'Town 1 km cells (municipal GP polygon)', hole_cell: 'Gap-filling 1 km cells', hole: 'Gap polygons' };
  const methods = report?.townMethods ? `<h3>How town population was placed</h3><table class="mini"><thead><tr><th>Method</th><th class="num">Towns</th><th class="num">Population</th></tr></thead><tbody>${report.townMethods.map(([m, v]) => `<tr><td>${m}${v.names ? `<br><span class="small muted">${v.names.join(", ")}</span>` : ""}</td><td class="num">${v.towns}</td><td class="num">${fmt(v.pop)}</td></tr>`).join('')}</tbody></table>` : '';
  $('dataReport').innerHTML = `<h3>Units</h3><p>${fmt(n)} units, ${fmt(J.edges.length)} neighbour links (${J.edges.filter((e) => e[4]).length} island / enclave links). Census 2011 population placed: <b>${fmt(TOTAL)}</b>${report ? ` of ${fmt(report.censusTotal)} (${share(TOTAL, report.censusTotal)}%)` : ''}.</p>
    <table class="mini"><thead><tr><th>Unit type</th><th class="num">Count</th><th class="num">Population</th></tr></thead><tbody>${kinds.map(([k, [c, p]]) => `<tr><td>${label[k] || k}</td><td class="num">${fmt(c)}</td><td class="num">${fmt(p)}</td></tr>`).join('')}</tbody></table>
    ${methods}
    <h3>Sources</h3><ul>
    <li>Population, SC, ST: Census of India 2011, Primary Census Abstract (village, town and ward level).</li>
    <li>Gram Panchayat boundaries: ISRO Bhuvan panchayat layer; village points: Census 2011 village directory; via the <a href="https://github.com/ramSeraph/indian_admin_boundaries">indian_admin_boundaries</a> collection (CC0), originally from DataMeet and government portals.</li>
    <li>Ward boundaries: AMRUT (MoHUA) municipal ward maps; Kolkata wards from the Esri India Living Atlas.</li>
    <li>2008 AC boundaries and districts: the project's WB_AC_datasets master file.</li>
    <li>Roads, railways, ferries and place names: © OpenStreetMap contributors (ODbL), openstreetmap.fr extract.</li></ul>
    ${manifest ? `<h3>Transport crossings</h3><p class="note">${fmt(manifest.edgesWithRoad)} borders crossed by a main road, ${fmt(manifest.edgesWithRailOnly)} by rail only, ${fmt(manifest.edgesWithFerryOnly)} by ferry only, ${fmt(manifest.edgesWithNoCrossing)} with none of these (local roads are not counted).</p>` : ''}`;
}

function render() { renderMap(); renderKpis(); renderTable(); renderDistricts(); $('mapTitle').textContent = { ac: 'Assembly constituencies', pc: 'Lok Sabha constituencies', old: '2008 delimitation (in force)' }[state.mode]; exportsEnabled(); }

// ─────────────────────────────────────────────────────────── controls
document.querySelectorAll('.view-switch button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.view-switch button').forEach((x) => x.setAttribute('aria-selected', x === b));
  state.mode = b.dataset.mode; state.sel = null; sortState.col = 0; sortState.dir = 1; seatColourKey = null; render(); layoutLabels();
});
document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-selected', x === b));
  document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + b.dataset.tab));
});
for (const [id, out, f] of [['acTol', 'acTolOut', (v) => `±${v}%`], ['pcTol', 'pcTolOut', (v) => `±${v}%`], ['blk', 'blkOut', (v) => (+v).toFixed(1)], ['dp', 'dpOut', (v) => (+v).toFixed(1)]])
  $(id).oninput = () => ($(out).textContent = f($(id).value));
const exactNote = () => { const a = +$('acK').value, p = +$('pcK').value; $('exactNote').textContent = a % p === 0 ? `(${a / p} each)` : `(${a} ÷ ${p} is not whole: sizes will vary)`; };
$('acK').oninput = exactNote; $('pcK').oninput = exactNote; exactNote();
for (const id of ['colour', 'overlay', 'distLines']) $(id).onchange = renderMap;
$('labels').onchange = layoutLabels;
$('dice').onclick = () => { $('seed').value = Math.floor(Math.random() * 1e6); };
$('generate').onclick = () => { t0 = Date.now(); runAssembly(true); };
$('genAc').onclick = () => { t0 = Date.now(); runAssembly(false); };
$('genPc').onclick = () => { t0 = Date.now(); runLokSabha(); };

// find a place
$('placeSearch').oninput = () => {
  const q = $('placeSearch').value.trim().toLowerCase();
  if (q.length < 2) { $('placeHits').innerHTML = ''; return; }
  const hits = [];
  for (let i = 0; i < n && hits.length < 12; i++) if (N.name[i].toLowerCase().includes(q)) hits.push(i);
  $('placeHits').innerHTML = hits.map((i) => `<li><button class="ghost" data-u="${i}">${N.name[i]} <span class="muted">· ${DN[N.d[i]]}</span></button></li>`).join('') || '<li class="note">No match</li>';
};
$('placeHits').onclick = (ev) => {
  const b = ev.target.closest('button[data-u]'); if (!b) return;
  const i = +b.dataset.u, [x, y] = path.centroid(features[i]);
  placeDot.attr('cx', x).attr('cy', y).attr('display', null);
  const cur = current(); if (cur) { state.sel = cur.seatOf[i]; renderMap(); renderTable(); }
  zoomToBounds(path.bounds(features[i]), 6);
};

// ─────────────────────────────────────────────────────────── share & export
const KEYS = { acK: 'acK', acTol: 'acTol', blk: 'blk', pcK: 'pcK', pcTol: 'pcTol', dp: 'dp', seed: 'seed', acSteps: 'acSteps', pcSteps: 'pcSteps', barrierMode: 'bm', treeMethod: 'tree' };
const CHECKS = { exact: 'exact', relax: 'relax' };
$('share').onclick = async () => {
  const h = new URLSearchParams();
  for (const [id, k] of Object.entries(KEYS)) h.set(k, $(id).value);
  for (const [id, k] of Object.entries(CHECKS)) h.set(k, $(id).checked ? 1 : 0);
  h.set('mode', state.mode);
  const url = `${location.origin}${location.pathname}#${h}`;
  history.replaceState(null, '', url);
  try { await navigator.clipboard.writeText(url); status('Link copied: anyone opening it gets the same map.'); } catch { status('Link is in the address bar.'); }
};
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  for (const [id, k] of Object.entries(KEYS)) if (h.has(k)) $(id).value = h.get(k);
  for (const [id, k] of Object.entries(CHECKS)) if (h.has(k)) $(id).checked = h.get(k) === '1';
  for (const id of ['acTol', 'pcTol', 'blk', 'dp']) $(id).oninput();
  exactNote();
  if (h.has('mode')) document.querySelector(`.view-switch button[data-mode="${h.get('mode')}"]`)?.click();
}
function exportsEnabled() { for (const id of ['exAcGeo', 'exAcCsv', 'exUnitCsv', 'exMeta']) $(id).disabled = !state.asm; for (const id of ['exPcGeo', 'exPcCsv']) $(id).disabled = !state.ls; }
const download = (name, text, type = 'application/json') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
const csv = (rows) => rows.map((r) => r.map((x) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : x)).join(',')).join('\n');
const tag = () => `wb_seed${state.asm.params.seed}_ac${state.asm.acs.length}${state.ls ? '_pc' + state.ls.pcs.length : ''}`;
function geojson(members, propsOf) {
  return JSON.stringify({ type: 'FeatureCollection', features: members.map((gs, s) => ({ type: 'Feature', properties: propsOf(s), geometry: topojson.merge(disp, gs) })) });
}
$('exAcGeo').onclick = () => download(`${tag()}_acs.geojson`, geojson(state.acStats.members, (s) => { const a = state.asm.acs[s]; return { ac_no: a.no, district: DN[a.district], reserved: a.res, pop2011: a.pop, sc: a.sc, st: a.st, dev_district: +a.dev.toFixed(4), pc_no: state.ls ? state.ls.pcs[state.ls.pcOfAc[s]].no : null }; }));
$('exPcGeo').onclick = () => download(`${tag()}_pcs.geojson`, geojson(state.pcStats.members, (s) => { const p = state.ls.pcs[s]; return { pc_no: p.no, reserved: p.res, acs: p.acs.join(' '), pop2011: p.pop, sc: p.sc, st: p.st, dev: +p.dev.toFixed(4) }; }));
$('exAcCsv').onclick = () => download(`${tag()}_acs.csv`, csv([['ac_no', 'district', 'reserved', 'units', 'pop2011', 'sc', 'st', 'dev_vs_district_avg', 'dev_vs_state_avg', 'area_km2', 'polsby_popper', 'main_2008_ac', 'main_2008_share', 'pc_no'],
  ...state.asm.acs.map((a) => [a.no, DN[a.district], a.res, a.units, a.pop, a.sc, a.st, a.dev.toFixed(4), a.devState.toFixed(4), a.area.toFixed(1), state.acStats.comp[a.id].polsbyPopper.toFixed(3),
    oldAcs[state.acStats.main[a.id].ref].ac + ' ' + oldAcs[state.acStats.main[a.id].ref].name, state.acStats.main[a.id].share.toFixed(3), state.ls ? state.ls.pcs[state.ls.pcOfAc[a.id]].no : ''])]), 'text/csv');
$('exPcCsv').onclick = () => download(`${tag()}_pcs.csv`, csv([['pc_no', 'reserved', 'acs', 'districts', 'pop2011', 'sc', 'st', 'dev_vs_state_avg', 'area_km2', 'polsby_popper', 'main_2008_pc', 'main_2008_share'],
  ...state.ls.pcs.map((p) => [p.no, p.res, p.acs.join(' '), p.districts.map((d) => DN[d]).join('; '), p.pop, p.sc, p.st, p.dev.toFixed(4), p.area.toFixed(1), state.pcStats.comp[p.id].polsbyPopper.toFixed(3), pcName08[state.pcStats.main[p.id].ref], state.pcStats.main[p.id].share.toFixed(3)])]), 'text/csv');
$('exUnitCsv').onclick = () => download(`${tag()}_units.csv`, csv([['unit_id', 'name', 'type', 'district', 'block', 'pop2011', 'sc', 'st', 'ac_no', 'pc_no', 'ac2008'],
  ...N.name.map((nm, i) => [i, nm, N.kind[i], DN[N.d[i]], N.blk[i], N.pop[i], N.sc[i], N.st[i], state.asm.acs[state.asm.acOfUnit[i]].no, state.ls ? state.ls.pcs[state.ls.pcOfAc[state.asm.acOfUnit[i]]].no : '', N.ac08[i] ?? ''])]), 'text/csv');
$('exMeta').onclick = () => download(`${tag()}_run.json`, JSON.stringify({
  generatedAt: new Date().toISOString(), data: { units: J.version, totals: J.totals }, engine: state.asm.engineVersion, delimit: state.asm.delimitVersion,
  assembly: { params: state.asm.params, districtReport: state.asm.report.map(({ stats, ...r }) => r), reservation: state.asm.reservation, populationKeptWith2008: state.acStats.retained },
  lokSabha: state.ls ? { params: state.ls.params, seatSize: state.ls.seatSize, stats: state.ls.stats, reservation: state.ls.reservation, populationKeptWith2008: state.pcStats.retained } : null,
}, null, 2));

// ─────────────────────────────────────────────────────────── start
renderData(); readHash(); render();
status('Drawing the default map…'); t0 = Date.now(); runAssembly(true);
