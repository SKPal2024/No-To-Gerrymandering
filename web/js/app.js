/* global d3, topojson */
import { makeGraph, ENGINE_VERSION } from './recom.js';
import { graphMetrics, matchToReference, allocateReservation, compactness, percentile } from './metrics.js';

// ─────────────────────────────────────────────────────────── data
const [disp, ana, G, manifest] = await Promise.all(
  ['data/wb_ac.topojson', 'data/wb_ac_analysis.topojson', 'data/wb_graph.json', 'data/manifest.json'].map((u) => fetch(u).then((r) => r.json())));
const dispObj = disp.objects.acs, anaObj = ana.objects.acs;
const DG = dispObj.geometries.slice().sort((a, b) => a.properties.ac - b.properties.ac);
const AG = anaObj.geometries.slice().sort((a, b) => a.properties.ac - b.properties.ac);
const props = G.nodes;                                    // index i = AC number − 1
const features = DG.map((g) => topojson.feature(disp, g));
const hasCrossings = G.edges.every((e) => e.crossings);
const spec = {
  nodes: props.map((p) => ({ pop: p.pop, region: p.district })),
  edges: G.edges.map((e) => ({ u: e.u, v: e.v, borderKm: e.borderKm, barrier: hasCrossings ? e.crossings.total === 0 : false })),
};
const graph = makeGraph(spec.nodes, spec.edges);          // for metrics (all edges)
const TOTALS = props.reduce((t, p) => ({ pop: t.pop + p.pop, sc: t.sc + p.sc, st: t.st + p.st }), { pop: 0, sc: 0, st: 0 });
const area = props.map((p) => p.areaKm2);

const pcIds = [...new Set(props.map((p) => p.pc2008))].sort((a, b) => a - b);
const officialAssign = props.map((p) => pcIds.indexOf(p.pc2008));
const officialNames = pcIds.map((id) => props.find((p) => p.pc2008 === id).pcName2008);
const OFFICIAL_K = pcIds.length;

// ─────────────────────────────────────────────────────────── helpers
const $ = (id) => document.getElementById(id);
const fmt = d3.format(',');
const pct = (x, d = 1) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`;
const HUES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const FILLS = HUES.map((h) => d3.interpolateRgb(h, '#ffffff')(0.45));
// greedy colouring rarely needs more than 6 colours on a planar map; if it ever does, extra tints are generated
const fillFor = (c) => (c < FILLS.length ? FILLS[c] : d3.interpolateRgb(HUES[c % HUES.length], '#ffffff')(0.7));

function seatAdjacency(assign, k) {
  const adj = Array.from({ length: k }, () => new Set());
  for (const e of graph.edges) if (assign[e.u] !== assign[e.v]) { adj[assign[e.u]].add(assign[e.v]); adj[assign[e.v]].add(assign[e.u]); }
  return adj;
}
function colourSeats(adj, k) {
  const order = [...Array(k).keys()].sort((a, b) => adj[b].size - adj[a].size);
  const col = new Array(k).fill(-1);
  for (const s of order) { const used = new Set([...adj[s]].map((t) => col[t])); let c = 0; while (used.has(c)) c++; col[s] = c; }
  return col;
}

/** Full statistics for a plan: population, compactness on analysis geometry, reservation, 2008 matching. */
function planStats(assign, k, isOfficial = false) {
  const m = graphMetrics(graph, assign, k);
  const mr = matchToReference(graph, assign, k, officialAssign, OFFICIAL_K, area);
  const seats = Array.from({ length: k }, (_, s) => ({ s, acs: [], pop: 0, sc: 0, st: 0, districts: new Set(), estimated: 0 }));
  for (let i = 0; i < graph.n; i++) {
    const seat = seats[assign[i]], p = props[i];
    seat.acs.push(i); seat.pop += p.pop; seat.sc += p.sc; seat.st += p.st; seat.districts.add(p.district);
    if (p.popSource !== 'exact') seat.estimated += p.pop * p.estShare;
  }
  const adj = seatAdjacency(assign, k);
  for (const seat of seats) {
    seat.dev = m.devs[seat.s];
    seat.c = compactness(topojson.merge(ana, seat.acs.map((i) => AG[i])));
    seat.dispGeom = topojson.merge(disp, seat.acs.map((i) => DG[i]));
    seat.centroid = d3.geoCentroid(seat.dispGeom);
    seat.ref = mr.match[seat.s] >= 0 ? officialNames[mr.match[seat.s]] : '(new seat)';
  }
  let resv;
  if (isOfficial) {
    resv = { res: new Map(seats.map((x) => [x.s, (officialNames[x.s].match(/\((SC|ST)\)/) || [, 'GEN'])[1]])), official: true };
  } else resv = allocateReservation(seats, adj, TOTALS);
  for (const seat of seats) seat.res = resv.res.get(seat.s);
  [...seats].sort((a, b) => b.centroid[1] - a.centroid[1] || a.centroid[0] - b.centroid[0]).forEach((x, i) => (x.num = i + 1));
  return {
    seats, m, mr, resv, adj, colours: colourSeats(adj, k),
    meanPP: d3.mean(seats, (x) => x.c.polsbyPopper), meanReock: d3.mean(seats, (x) => x.c.reock), meanHull: d3.mean(seats, (x) => x.c.convexHull),
  };
}

// ─────────────────────────────────────────────────────────── state
const state = { view: 'official', plan: null, stats: null, official: planStats(officialAssign, OFFICIAL_K, true), selected: null, selectedAc: null, ensemble: null };

// ─────────────────────────────────────────────────────────── map
const W = 560, H = 860;
const svg = d3.select('#map').attr('viewBox', `0 0 ${W} ${H}`);
const projection = d3.geoMercator().fitExtent([[10, 10], [W - 10, H - 10]], { type: 'FeatureCollection', features });
const path = d3.geoPath(projection);
const gRoot = svg.append('g'), gAc = gRoot.append('g'), gLines = gRoot.append('g'), gLabels = gRoot.append('g'), gAcLabels = gRoot.append('g');
const acPaths = gAc.selectAll('path').data(features).join('path').attr('class', 'ac').attr('d', path)
  .classed('estimated', (f, i) => props[i].popSource !== 'exact');
// hatch over ACs whose population is estimated
svg.append('defs').html('<pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" stroke="#1c1b19" stroke-opacity="0.35" stroke-width="1.2"/></pattern>');
gAc.append('g').attr('class', 'hatch-layer').selectAll('path').data(features.filter((f, i) => props[i].popSource !== 'exact')).join('path').attr('d', path).attr('fill', 'url(#hatch)');
gLines.append('path').attr('class', 'outline').attr('d', path(topojson.mesh(disp, dispObj, (a, b) => a === b)));
const seatLine = gLines.append('path').attr('class', 'seat-line');
const oldLine = gLines.append('path').attr('class', 'old-line')
  .attr('d', path(topojson.mesh(disp, dispObj, (a, b) => a !== b && a.properties.pc2008 !== b.properties.pc2008)));
const idxOf = new Map(DG.map((g, i) => [g, i]));
const districtLine = gLines.append('path').attr('class', 'seat-line').attr('display', 'none')
  .attr('d', path(topojson.mesh(disp, dispObj, (a, b) => a !== b && a.properties.district !== b.properties.district)));
const barrierSet = new Set(G.edges.filter((e) => e.crossings && e.crossings.total === 0).map((e) => `${e.u}-${e.v}`));
const barrierLine = gLines.append('path').attr('class', 'barrier-line')
  .attr('d', path(topojson.mesh(disp, dispObj, (a, b) => { if (a === b) return false; const u = idxOf.get(a), v = idxOf.get(b); return barrierSet.has(`${Math.min(u, v)}-${Math.max(u, v)}`); })));

const tip = $('tooltip');
acPaths
  .on('mousemove', (ev, f) => {
    const i = features.indexOf(f), p = props[i];
    const cur = currentStats(), seat = cur.seats[currentAssign()[i]];
    tip.innerHTML = `<b>${p.name}</b> <span class="muted">AC ${p.ac}${p.reserved2008 !== 'GEN' ? ' · ' + p.reserved2008 + ' (2008)' : ''}</span><br>
      ${p.district} · Census 2011 pop. <b>${fmt(p.pop)}</b>${p.popSource !== 'exact' ? ' <span class="muted">(' + Math.round(p.estShare * 100) + '% estimated)</span>' : ''}<br>
      SC ${(p.sc / p.pop * 100).toFixed(1)}% · ST ${(p.st / p.pop * 100).toFixed(1)}% · electors 2026: ${fmt(p.electors)}<br>
      <span class="muted">${state.view === 'official' ? 'Seat' : 'New seat'}:</span> #${seat.num} (${fmt(seat.pop)}, ${pct(seat.dev)})<br>
      <span class="muted">2008 seat:</span> ${officialNames[officialAssign[i]]}`;
    tip.hidden = false;
    tip.style.left = Math.min(ev.clientX + 14, window.innerWidth - 280) + 'px'; tip.style.top = ev.clientY + 14 + 'px';
  })
  .on('mouseleave', () => (tip.hidden = true))
  .on('click', (ev, f) => { const i = features.indexOf(f); if (state.view === 'acs') selectAc(i, false); else selectSeat(currentAssign()[i]); });

// ─────────────────────────────────────────────────────────── assembly (AC) view
const N = props.length, AC_AVG = TOTALS.pop / N;
const acDev = props.map((p) => p.pop / AC_AVG - 1);
const cleanName = (s) => s.replace(/\s*\((SC|ST)\)\s*$/, '');
const groupColours = (groups, k) => colourSeats(seatAdjacency(groups, k), k);
const acColours = groupColours(props.map((p, i) => i), N);
const districts = [...new Set(props.map((p) => p.district))];
const districtIdx = props.map((p) => districts.indexOf(p.district));
const districtColours = groupColours(districtIdx, districts.length);
const RES_FILL = { GEN: '#dcd8cf', SC: '#f6a77f', ST: '#7fc9a5' };
const popFill = d3.scaleDiverging([-0.5, 0, 0.5], d3.interpolateRgbBasis(['#257de0', '#f1efe9', '#e0662a'])).clamp(true);
function acFill(i) {
  switch ($('acColour').value) {
    case 'district': return fillFor(districtColours[districtIdx[i]]);
    case 'seatNew': { const st = state.plan ? state.stats : state.official; return fillFor(st.colours[(state.plan ? state.plan.assign : officialAssign)[i]]); }
    case 'seat2008': return fillFor(state.official.colours[officialAssign[i]]);
    case 'pop': return popFill(acDev[i]);
    case 'res': return RES_FILL[props[i].reserved2008];
    default: return fillFor(acColours[i]);
  }
}
// label anchor and on-map size of each AC, taken from its largest polygon
const acBox = features.map((f) => {
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const big = d3.greatest(polys.map((c) => ({ type: 'Polygon', coordinates: c })), (g) => path.area(g));
  const [[x0, y0], [x1, y1]] = path.bounds(big), [cx, cy] = path.centroid(big);
  return { cx, cy, w: x1 - x0, h: y1 - y0 };
});
const acLabels = gAcLabels.selectAll('text').data(props).join('text').attr('class', 'ac-label').attr('transform', (p, i) => `translate(${acBox[i].cx},${acBox[i].cy})`);
const pickLine = gLines.append('path').attr('class', 'pick-line');
let zoomK = 1;
/** Numbers appear where they fit; names replace them once zoomed in far enough. Label size stays constant on screen. */
function layoutLabels() {
  $('hatch').setAttribute('patternTransform', `rotate(45) scale(${1 / zoomK})`);
  gLabels.selectAll('text').style('font-size', 9 / zoomK + 'px').style('stroke-width', 2.5 / zoomK + 'px');
  const on = state.view === 'acs';
  gAcLabels.attr('display', on ? null : 'none');
  if (!on) return;
  acLabels.each(function (p, i) {
    const b = acBox[i], w = b.w * zoomK, h = b.h * zoomK, name = `${p.ac} ${cleanName(p.name)}`;
    const text = w > name.length * 5.6 && h > 16 ? name : w > String(p.ac).length * 4.6 + 1 && h > 8 ? p.ac : i === state.selectedAc ? p.ac : '';
    this.textContent = text;
    this.style.fontSize = 7.5 / zoomK + 'px'; this.style.strokeWidth = 2 / zoomK + 'px';
  });
}
const zoom = d3.zoom().scaleExtent([1, 24]).translateExtent([[0, 0], [W, H]])
  .filter((ev) => (ev.type === 'wheel' ? ev.ctrlKey : !ev.button)) // plain scrolling still scrolls the page
  .on('zoom', (ev) => { gRoot.attr('transform', ev.transform); if (ev.transform.k !== zoomK) { zoomK = ev.transform.k; layoutLabels(); } });
svg.call(zoom);
const zoomTo = (i) => { const b = acBox[i], k = Math.max(2, Math.min(16, 0.22 * Math.min(W / b.w, H / b.h))); svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-b.cx, -b.cy)); };
$('zoomIn').onclick = () => svg.transition().duration(200).call(zoom.scaleBy, 1.8);
$('zoomOut').onclick = () => svg.transition().duration(200).call(zoom.scaleBy, 1 / 1.8);
$('zoomReset').onclick = () => svg.transition().duration(300).call(zoom.transform, d3.zoomIdentity);

function selectAc(i, move) {
  state.selectedAc = state.selectedAc === i && !move ? null : i;
  if (state.view !== 'acs') setView('acs'); else { renderMap(); renderAcTable(); }
  if (state.selectedAc === null) return;
  if (move) zoomTo(i); else { setTab('acs'); $('acRows').querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' }); }
}

const AC_COLS = [
  ['No.', (i) => props[i].ac, ''], ['Assembly constituency', (i) => cleanName(props[i].name), ''], ['District', (i) => props[i].district, ''],
  ['Population', (i) => props[i].pop, 'num'], ['Dev.', (i) => acDev[i], 'num'], ['SC%', (i) => props[i].sc / props[i].pop, 'num'], ['ST%', (i) => props[i].st / props[i].pop, 'num'],
  ['2008 seat', (i) => officialNames[officialAssign[i]], ''], ["New", (i) => (state.plan ? state.stats.seats[state.plan.assign[i]].num : 0), 'num'],
];
const acSort = { col: 0, dir: 1 };
function renderAcTable() {
  $('acHead').innerHTML = AC_COLS.map(([t, , c], j) => `<th class="${c}" aria-sort="${acSort.col === j ? (acSort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-col="${j}">${t}${acSort.col === j ? (acSort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('');
  const q = $('acSearch').value.trim().toLowerCase(), key = AC_COLS[acSort.col][1];
  const list = d3.range(N).filter((i) => !q || String(props[i].ac) === q || `${props[i].name} ${props[i].district} ${officialNames[officialAssign[i]]}`.toLowerCase().includes(q))
    .sort((a, b) => acSort.dir * d3.ascending(key(a), key(b)) || a - b);
  $('acCount').textContent = `${list.length} of ${N} ACs. Click a row to find it on the map.`;
  $('acRows').innerHTML = list.map((i) => { const p = props[i]; return `<tr data-ac="${i}" class="${state.selectedAc === i ? 'sel' : ''}">
    <td>${p.ac}</td><td>${cleanName(p.name)}${p.reserved2008 === 'GEN' ? '' : ` <span class="tag">${p.reserved2008}</span>`}</td><td class="small">${p.district}</td><td class="num">${fmt(p.pop)}${p.popSource !== 'exact' ? `<sup title="${Math.round(p.estShare * 100)}% of this figure is estimated">e</sup>` : ''}</td>
    <td class="num">${pct(acDev[i], 0)}</td><td class="num">${(p.sc / p.pop * 100).toFixed(0)}</td><td class="num">${(p.st / p.pop * 100).toFixed(0)}</td>
    <td class="small">${cleanName(officialNames[officialAssign[i]])}</td><td class="num">${state.plan ? state.stats.seats[state.plan.assign[i]].num : '–'}</td></tr>`; }).join('');
}
$('acHead').onclick = (ev) => { const b = ev.target.closest('button'); if (!b) return; const j = +b.dataset.col; acSort.dir = acSort.col === j ? -acSort.dir : 1; acSort.col = j; renderAcTable(); };
$('acRows').onclick = (ev) => { const tr = ev.target.closest('tr'); if (tr) selectAc(+tr.dataset.ac, true); };
$('acSearch').oninput = renderAcTable;
$('acColour').onchange = () => renderMap();

function renderAcMap() {
  const mode = $('acColour').value, seatMode = mode === 'seatNew' || mode === 'seat2008', sel = state.selectedAc;
  acPaths.attr('fill', (f, i) => acFill(i)).classed('dim', false);
  pickLine.attr('d', sel === null ? null : path(features[sel]));
  const assign = mode === 'seatNew' && state.plan ? state.plan.assign : officialAssign;
  if (seatMode) seatLine.attr('d', path(topojson.mesh(disp, dispObj, (a, b) => a !== b && assign[idxOf.get(a)] !== assign[idxOf.get(b)])));
  seatLine.attr('display', seatMode ? null : 'none'); districtLine.attr('display', seatMode ? 'none' : null);
  oldLine.attr('display', 'none'); gLabels.attr('display', 'none');
  barrierLine.attr('display', $('barriers').checked ? null : 'none');
  $('mapTitle').textContent = 'Assembly constituencies · 2008 order';
  const L = [];
  if (mode === 'pop') L.push('<div>Population vs average AC</div><div class="ramp"></div><div class="ramp-ends"><span>−50%</span><span>average</span><span>+50%</span></div>');
  if (mode === 'res') for (const [r, t] of [['SC', 'SC reserved'], ['ST', 'ST reserved'], ['GEN', 'General']]) L.push(`<div><i class="sw" style="background:${RES_FILL[r]}"></i>${t}: ${props.filter((p) => p.reserved2008 === r).length}</div>`);
  if (mode === 'each') L.push('<div>Colours only separate neighbours</div>');
  L.push(`<div><i style="border-top:2px solid #1c1b19"></i>${seatMode ? (mode === 'seatNew' && state.plan ? 'Generated' : '2008') + ' seat boundary' : 'District boundary'}</div>`);
  if ($('barriers').checked) L.push('<div><i style="border-top:3px dotted #0b6fb8"></i>Border with no road/rail/ferry crossing</div>');
  L.push('<div><i class="sw hatch"></i>Population partly estimated</div>');
  $('legend').innerHTML = L.join('');
  layoutLabels();
}
function renderAcKpis() {
  const byPop = d3.sort(d3.range(N), (i) => props[i].pop), lo = byPop[0], hi = byPop[N - 1], cnt = (r) => props.filter((p) => p.reserved2008 === r).length;
  const kp = [['Assembly constituencies', N, `${districts.length} election districts`], ['Average population', fmt(Math.round(AC_AVG)), 'Census 2011'],
    ['Largest AC', fmt(props[hi].pop), cleanName(props[hi].name)], ['Smallest AC', fmt(props[lo].pop), cleanName(props[lo].name)],
    ['More than 10% off average', acDev.filter((d) => Math.abs(d) > 0.1).length, 'of 294 ACs'], ['Reserved', `${cnt('SC')} SC · ${cnt('ST')} ST`, `${cnt('GEN')} general`]];
  $('kpis').innerHTML = kp.map(([l, v, c]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="cmp">${c}</div></div>`).join('');
}

const isOfficialView = () => state.view === 'official' || !state.plan; // the AC view shows AC → generated seat
const currentAssign = () => (isOfficialView() ? officialAssign : state.plan.assign);
const currentStats = () => (isOfficialView() ? state.official : state.stats);

function changedACs() {
  const s = new Set(); if (!state.stats) return s;
  const match = state.stats.mr.match;
  for (let i = 0; i < graph.n; i++) if (match[state.plan.assign[i]] !== officialAssign[i]) s.add(i);
  return s;
}

function renderMap() {
  $('acColourWrap').hidden = state.view !== 'acs'; $('overlay').parentElement.hidden = state.view === 'acs';
  if (state.view === 'acs') return renderAcMap();
  seatLine.attr('display', null); districtLine.attr('display', 'none'); gLabels.attr('display', null); pickLine.attr('d', null);
  const assign = currentAssign(), st = currentStats();
  const changes = state.view === 'changes' ? changedACs() : null;
  acPaths
    .attr('fill', (f, i) => changes ? (changes.has(i) ? 'var(--change)' : 'var(--unchanged)') : fillFor(st.colours[assign[i]]))
    .classed('dim', (f, i) => state.selected !== null && assign[i] !== state.selected);
  seatLine.attr('d', path(topojson.mesh(disp, dispObj, (a, b) => a !== b && assign[idxOf.get(a)] !== assign[idxOf.get(b)])));
  oldLine.attr('display', $('overlay').checked && !isOfficialView() ? null : 'none');
  barrierLine.attr('display', $('barriers').checked ? null : 'none');
  gLabels.selectAll('text').data(st.seats).join('text').attr('class', 'seat-label')
    .attr('transform', (s) => `translate(${projection(s.centroid)})`).text((s) => s.num);
  const titles = { generated: 'Generated plan', official: 'Official 2008 delimitation (Census 2011 population)', changes: 'ACs that moved to a different seat' };
  $('mapTitle').textContent = (isOfficialView() ? titles.official : titles[state.view]) + (!isOfficialView() ? ` · seed ${state.plan.params.seed}` : '');
  const L = [];
  if (state.view === 'changes' && state.stats) {
    const n = changes.size, e = d3.sum([...changes], (i) => props[i].pop);
    L.push(`<div><i class="sw" style="background:var(--change)"></i>Moved: ${n} ACs · ${(e / TOTALS.pop * 100).toFixed(0)}% of population</div>`,
      `<div><i class="sw" style="background:var(--unchanged)"></i>Stays with its 2008 seat</div>`);
  }
  L.push(`<div><i style="border-top:2px solid #1c1b19"></i>${isOfficialView() ? '2008' : 'New'} seat boundary</div>`);
  if ($('overlay').checked && !isOfficialView()) L.push(`<div><i style="border-top:2px dashed #c2185b"></i>2008 seat boundary</div>`);
  if ($('barriers').checked) L.push(`<div><i style="border-top:3px dotted #0b6fb8"></i>Border with no road/rail/ferry crossing</div>`);
  L.push(`<div><i class="sw hatch"></i>Population partly estimated (see Data)</div>`);
  $('legend').innerHTML = L.join('');
  layoutLabels();
}

// ─────────────────────────────────────────────────────────── KPIs + table
function renderKpis() {
  if (state.view === 'acs') return renderAcKpis();
  const cur = currentStats(), off = state.official, isOff = isOfficialView();
  const cmp = (v, o, lowerBetter, f) => {
    if (isOff) return '<span>&nbsp;</span>';
    const better = lowerBetter ? v < o : v > o, same = Math.abs(v - o) < 1e-9;
    return `2008: ${f(o)} <span class="${same ? '' : better ? 'better' : 'worse'}">${same ? '=' : better ? '▲ better' : '▼ worse'}</span>`;
  };
  const p1 = (x) => (x * 100).toFixed(1) + '%', f3 = (x) => x.toFixed(3), km = (x) => fmt(Math.round(x)) + ' km';
  const kp = [
    ['Max population deviation', p1(cur.m.maxDev), cmp(cur.m.maxDev, off.m.maxDev, true, p1)],
    ['District splits', cur.m.regionSplits, cmp(cur.m.regionSplits, off.m.regionSplits, true, String)],
    ['Mean Polsby–Popper', f3(cur.meanPP), cmp(cur.meanPP, off.meanPP, false, f3)],
    ['Mean Reock', f3(cur.meanReock), cmp(cur.meanReock, off.meanReock, false, f3)],
    ['Seat boundary length', km(cur.m.cutBorderKm), cmp(cur.m.cutBorderKm, off.m.cutBorderKm, true, km)],
    ['Population keeping 2008 seat', isOff ? '100%' : (cur.mr.populationRetained * 100).toFixed(0) + '%', isOff ? '<span>&nbsp;</span>' : `${cur.mr.acsTransferred} ACs move · continuity, not a goal`],
  ];
  $('kpis').innerHTML = kp.map(([l, v, c]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="cmp">${c}</div></div>`).join('');
}

function renderTable() {
  const cur = currentStats(), tol = state.plan?.params.tol ?? 0.1;
  const rows = [...cur.seats].sort((a, b) => a.num - b.num);
  $('seatRows').innerHTML = rows.map((s) => `<tr data-seat="${s.s}" class="${state.selected === s.s ? 'sel' : ''}">
    <td><span class="swatch" style="background:${fillFor(cur.colours[s.s])}"></span>${s.num}</td>
    <td title="${s.acs.map((i) => props[i].name).join(', ')}">${s.ref}</td>
    <td class="num">${s.acs.length}</td>
    <td class="num">${fmt(Math.round(s.pop))}${s.estimated ? '<sup title="includes estimated AC population">e</sup>' : ''}</td>
    <td class="num" style="color:${Math.abs(s.dev) > tol + 1e-9 ? 'var(--bad)' : 'inherit'}">${pct(s.dev)}</td>
    <td class="num">${s.c.polsbyPopper.toFixed(2)}</td>
    <td class="num">${s.c.reock.toFixed(2)}</td>
    <td class="num">${(s.sc / s.pop * 100).toFixed(0)}</td>
    <td class="num">${(s.st / s.pop * 100).toFixed(0)}</td>
    <td>${s.res === 'GEN' ? '' : `<span class="tag">${s.res}</span>`}</td></tr>`).join('');
  for (const tr of $('seatRows').querySelectorAll('tr')) tr.onclick = () => selectSeat(+tr.dataset.seat);
  $('resNote').innerHTML = cur.resv.official
    ? 'Reservation shown is the official 2008 allocation (made on Census 2001).'
    : `<strong>Reservation</strong> from Census 2011 SC/ST population: ${cur.resv.nSC} SC and ${cur.resv.nST} ST of ${cur.seats.length} seats (state shares ${(TOTALS.sc / TOTALS.pop * 100).toFixed(1)}% SC, ${(TOTALS.st / TOTALS.pop * 100).toFixed(1)}% ST, rounded). ${cur.resv.rule} <sup>e</sup> = seat includes ACs with estimated population.`;
}

function selectSeat(s) { state.selected = state.selected === s ? null : s; renderMap(); renderTable(); }
function render() { renderMap(); renderKpis(); renderTable(); renderAcTable(); }

// ─────────────────────────────────────────────────────────── data report
function renderDataReport() {
  const c = manifest.cleaning, k = manifest.connectivity, est = props.filter((p) => p.popSource !== 'exact');
  $('dataReport').innerHTML = `
    <h3>Population</h3>
    <p>Census 2011 total population per AC: <strong>${fmt(manifest.totals.pop)}</strong> (SC ${(manifest.totals.sc / manifest.totals.pop * 100).toFixed(2)}%, ST ${(manifest.totals.st / manifest.totals.pop * 100).toFixed(2)}%).
    Built from Census village and town figures. In ${manifest.censusCoverage.exact} ACs at least 90% of the population comes directly from those; in ${manifest.censusCoverage.estimated} mostly urban ACs more than 10% is <strong>estimated</strong>, because a big town spans several ACs and its people are shared between them by electors.</p>
    <details><summary>Estimated ACs (${est.length})</summary><p class="note">${est.map((p) => p.name).join(', ')}</p></details>
    <h3>Geometry cleaning audit</h3>
    <table class="mini"><tr><th></th><th>Raw</th><th>Cleaned</th></tr>
      <tr><td>Polygons</td><td>${c.polygons.raw}</td><td>${c.polygons.analysis}</td></tr>
      <tr><td>Sum of AC areas</td><td>${fmt(c.totalAreaKm2.rawSumOfACs)} km²</td><td>${fmt(c.totalAreaKm2.analysisSumOfACs)} km²</td></tr>
      <tr><td>Adjacencies (≥ ${c.minBorderM} m)</td><td>${c.adjacency.rawEdges}</td><td>${c.adjacency.analysisEdges}</td></tr></table>
    <p class="note">Snapping at ${c.snapIntervalM} m (in UTM metres) changed any AC's area by at most ${c.perACAreaChange.maxAbsPct}% (${c.perACAreaChange.worst}); ${c.adjacency.addedBySnapping} adjacencies added, ${c.adjacency.removedBySnapping} removed, ${c.adjacency.cornerOnlyContactsDropped} corner-only contacts dropped. Measurements use the unsimplified UTM 45N geometry; the map draws a simplified copy.</p>
    <h3>Transport connectivity</h3>
    ${k ? `<p>${k.edgesWithRoad} of ${k.edges} AC borders are crossed by a road (tertiary or above); ${k.edgesWithRailOnly} only by rail; ${k.edgesWithFerryOnly} only by ferry; <strong>${k.edgesWithNoCrossing}</strong> by nothing (${fmt(k.noCrossingBorderKm)} km of border). Source: ${k.source}.</p>` : '<p>Not built yet — run <code>npm run build:connectivity</code>.</p>'}
    <h3>Reproducibility</h3>
    <p class="note">Engine ${ENGINE_VERSION} · graph ${G.version} · built ${manifest.built.slice(0, 10)}<br>graph sha256 <code>${manifest.outputHashes['web/data/wb_graph.json'].slice(0, 16)}…</code></p>
    <h3>Sources</h3><ul class="note">${Object.values(manifest.sources).map((s) => `<li>${s}</li>`).join('')}${k ? `<li>${k.source}</li>` : ''}</ul>`;
}

// ─────────────────────────────────────────────────────────── ensemble
function histogram(container, { title, sub, values, official, fmtX, higherIsBetter }) {
  const w = 400, h = 130, m = { t: 18, r: 10, b: 24, l: 30 };
  const lo = Math.min(d3.min(values), official), hi = Math.max(d3.max(values), official);
  const x = d3.scaleLinear().domain([lo, hi]).nice();
  const bins = d3.bin().domain(x.domain()).thresholds(x.ticks(18))(values);
  x.range([m.l, w - m.r]);
  const y = d3.scaleLinear().domain([0, d3.max(bins, (b) => b.length)]).nice().range([h - m.b, m.t]);
  const p = percentile(values, official);
  const div = d3.select(container).append('div').attr('class', 'chart');
  div.append('h4').text(title);
  div.append('p').html(`${sub} 2008 map: <strong>${fmtX(official)}</strong> — empirical percentile <strong>${(p * 100).toFixed(0)}</strong> of the sampled plans (${higherIsBetter ? 'higher' : 'lower'} is better).`);
  const s = div.append('svg').attr('viewBox', `0 0 ${w} ${h}`);
  s.append('g').attr('class', 'axis').attr('transform', `translate(0,${h - m.b})`).call(d3.axisBottom(x).ticks(6).tickFormat(fmtX).tickSizeOuter(0));
  s.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(3).tickSizeOuter(0));
  s.selectAll('rect').data(bins).join('rect').attr('class', 'bar')
    .attr('x', (b) => x(b.x0) + 1).attr('width', (b) => Math.max(1, x(b.x1) - x(b.x0) - 2))
    .attr('y', (b) => y(b.length)).attr('height', (b) => y(0) - y(b.length)).attr('rx', 2)
    .on('mousemove', (ev, b) => { tip.innerHTML = `<b>${fmtX(b.x0)} – ${fmtX(b.x1)}</b><br>${b.length} of ${values.length} sampled plans`; tip.hidden = false; tip.style.left = ev.clientX + 12 + 'px'; tip.style.top = ev.clientY + 12 + 'px'; })
    .on('mouseleave', () => (tip.hidden = true));
  const ox = x(official);
  s.append('line').attr('class', 'official').attr('x1', ox).attr('x2', ox).attr('y1', m.t - 6).attr('y2', h - m.b);
  s.append('text').attr('class', 'official-label').attr('x', ox).attr('y', m.t - 9).attr('text-anchor', ox > w - 80 ? 'end' : ox < 80 ? 'start' : 'middle').text('2008 map');
}

function renderEnsemble() {
  const E = state.ensemble; if (!E) return;
  const { run, diagnostics: D, accounting: A, params: p, cfg } = E, off = state.official.m;
  const draws = run.chains.flatMap((c) => c.draws.map((d) => ({ ...d, chain: c.chain, seed: c.seed })));
  $('ensIntro').innerHTML = `<strong>${draws.length}</strong> sampled plans from ${A.chainsCompleted} chains · ${p.k} seats · ±${(p.tol * 100).toFixed(0)}% · ${p.treeMethod} trees · ${p.chainMode} · no-crossing borders: ${p.barrierMode || "ignore"} · burn-in ${cfg.burnIn} · every ${cfg.thin} steps.
    Percentiles describe this sample, not all possible valid plans; an outlier is a warning sign, not proof.${p.k !== OFFICIAL_K ? ` <strong>Note:</strong> comparing ${p.k}-seat samples with the 42-seat 2008 map is not like-for-like.` : ''}`;
  $('ensAccounting').innerHTML = `<table class="mini"><tr><th>Chains attempted</th><th>Completed</th><th>Init failures</th><th>Steps run</th><th>Steps with no balanced cut</th></tr>
    <tr><td>${A.chainsAttempted}</td><td>${A.chainsCompleted}</td><td>${A.initFailures + A.otherFailures}</td><td>${fmt(A.stepsRun)}</td><td>${fmt(A.stepsRejected)} (${(A.stepsRejected / Math.max(1, A.stepsRun) * 100).toFixed(1)}%)</td></tr></table>`;
  const box = $('ensCharts'); box.innerHTML = '';
  if (!draws.length) { box.innerHTML = '<p class="note">No chain produced a valid plan — loosen the tolerance.</p>'; return; }
  const v = (k) => draws.map((d) => d.m[k]);
  histogram(box, { title: 'District splits', sub: 'Extra seats each district is spread over.', values: v('regionSplits'), official: off.regionSplits, fmtX: d3.format('d') });
  histogram(box, { title: 'Seat boundary length', sub: 'Total length of AC borders that are seat borders.', values: v('cutBorderKm'), official: off.cutBorderKm, fmtX: (x) => fmt(Math.round(x)) });
  histogram(box, { title: 'Cut edges', sub: 'AC adjacencies split between seats (depends on AC sizes, not pure compactness).', values: v('cutEdges'), official: off.cutEdges, fmtX: d3.format('d') });
  histogram(box, { title: 'Max population deviation', sub: 'Census 2011 population.', values: v('maxDev'), official: off.maxDev, fmtX: d3.format('.0%') });
  const names = { regionSplits: 'District splits', cutEdges: 'Cut edges', cutBorderKm: 'Boundary length', maxDev: 'Max deviation', multiDistrictSeats: 'Multi-district seats', populationRetained: 'Population retained' };
  $('ensDiag').innerHTML = `<h4>Sampling diagnostics</h4><table class="mini"><tr><th>Metric</th><th>Mean</th><th>ESS</th><th>R̂</th><th>Lag-1 autocorr.</th></tr>` +
    Object.entries(D).map(([k, d]) => `<tr><td>${names[k]}</td><td>${k === 'maxDev' || k === 'populationRetained' ? (d.mean * 100).toFixed(1) + '%' : d.mean.toFixed(1)}</td><td>${d.ess.toFixed(0)} / ${draws.length}</td><td class="${d.rhat > 1.1 ? 'warn' : ''}">${d.rhat == null ? '—' : d.rhat.toFixed(2)}</td><td>${d.lag1.toFixed(2)}</td></tr>`).join('') +
    `</table><p class="note">ESS = effective number of independent samples. R̂ compares chains: values above ~1.1 mean the chains disagree, so run longer or thin more. High lag-1 autocorrelation means consecutive samples are near-copies.</p>`;
  const pick = $('ensPick');
  pick.innerHTML = draws.map((d, i) => `<option value="${i}">Chain ${d.chain + 1} (seed ${d.seed}) · ${d.m.regionSplits} splits · ${fmt(Math.round(d.m.cutBorderKm))} km · max dev ${(d.m.maxDev * 100).toFixed(1)}%</option>`).join('');
  $('ensPickWrap').hidden = false;
  pick.onchange = () => { const d = draws[+pick.value]; setPlan({ assign: d.assign, params: { ...p, seed: d.seed, sampledFromChain: d.chain }, stats: null, engineVersion: ENGINE_VERSION }); setView('generated'); };
}

// ─────────────────────────────────────────────────────────── worker plumbing
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
worker.onerror = (e) => { busy(false); setStatus('Engine failed to load: ' + (e.message || 'see console'), true); };
function busy(on, msg = '') { for (const id of ['generate', 'ensemble']) $(id).disabled = on; $('progress').hidden = !on; $('progress').firstElementChild.style.width = '0'; setStatus(msg); }
function setStatus(msg, err = false) { $('status').textContent = msg; $('status').classList.toggle('err', err); }
let t0 = 0, running = null, firstRun = true;
worker.onmessage = (e) => {
  const d = e.data;
  if (d.type === 'progress') { $('progress').firstElementChild.style.width = (d.done / d.total) * 100 + '%'; if (running === 'ensemble') setStatus(`Ensemble: ${Math.round(d.done / d.total * 100)}%…`); return; }
  running = null;
  if (d.type === 'plan') {
    const s = d.plan.stats;
    busy(false, `Done in ${((performance.now() - t0) / 1000).toFixed(1)}s · ${s.accepted} recombinations accepted, ${s.rejectedNoBalancedCut} steps found no balanced cut`);
    setPlan(d.plan); if (!(firstRun && state.view === 'acs')) setView('generated'); firstRun = false;
  } else if (d.type === 'ensemble') {
    busy(false, `Ensemble done in ${((performance.now() - t0) / 1000).toFixed(0)}s`);
    state.ensemble = { ...d, params: lastEnsemble.params, cfg: lastEnsemble.cfg };
    renderEnsemble(); setTab('ens');
  } else if (d.type === 'error') { busy(false); setStatus(d.message + (d.kind === 'init' ? ' Try another seed or a larger tolerance.' : ''), true); }
};

function params() {
  return {
    k: +$('k').value, tol: +$('tol').value / 100, steps: +$('steps').value, seed: +$('seed').value,
    districtBoundaryPenalty: +$('pref').value, barrierMode: hasCrossings ? $('barrierMode').value : 'ignore', barrierPenalty: +$('barPen').value,
    treeMethod: $('treeMethod').value, chainMode: $('chainMode').value, cutEdgeSelection: $('cutSel').value,
  };
}
function generate() {
  const p = params(); t0 = performance.now(); running = 'plan';
  busy(true, 'Drawing…');
  worker.postMessage({ type: 'plan', spec, params: p });
  history.replaceState(null, '', '#' + new URLSearchParams(Object.entries(p)).toString());
}
let lastEnsemble = null;
function runEnsemble() {
  const p = params(); t0 = performance.now(); running = 'ensemble';
  const cfg = { chains: +$('ensChains').value, samples: +$('ensSamples').value, burnIn: +$('ensBurn').value, thin: +$('ensThin').value };
  lastEnsemble = { params: p, cfg };
  busy(true, 'Starting ensemble…');
  worker.postMessage({ type: 'ensemble', spec, params: p, ref: officialAssign, kRef: OFFICIAL_K, ensemble: cfg });
}
function setPlan(plan) { state.plan = plan; state.selected = null; state.stats = planStats(plan.assign, plan.params.k); render(); }

// ─────────────────────────────────────────────────────────── export
function download(name, text, type) { const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type })), download: name }); a.click(); URL.revokeObjectURL(a.href); }
function runMetadata() {
  const p = state.plan?.params;
  return {
    tool: 'No To Gerrymandering (research simulation)', engineVersion: ENGINE_VERSION, algorithm: 'recom', created: new Date().toISOString(),
    plan: p ? { ...p } : { source: 'official 2008 delimitation' }, planStats: state.plan?.stats ?? null,
    data: { graphVersion: G.version, populationField: manifest.populationField, demographicYear: 2011, crsAnalysis: manifest.crs.analysis,
      graphSha256: manifest.outputHashes['web/data/wb_graph.json'], inputHashes: manifest.inputHashes, built: manifest.built },
    tieBreaking: 'Kruskal sorts by U(0,1)+penalty from the seeded PRNG; Wilson uses seeded random walks; cut choice uniform over balanced cuts',
  };
}
const tag = () => { const p = state.plan?.params; return p && !isOfficialView() ? `wb_k${p.k}_tol${Math.round(p.tol * 100)}_${p.treeMethod}_${p.chainMode}_seed${p.seed}` : 'wb_official2008'; };
$('exportGeo').onclick = () => {
  const st = currentStats();
  const fc = { type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'EPSG:32645' } }, metadata: runMetadata(),
    features: st.seats.map((s) => ({ type: 'Feature', geometry: topojson.merge(ana, s.acs.map((i) => AG[i])),
      properties: { seat: s.num, closest_2008: s.ref, population_2011: Math.round(s.pop), deviation: +s.dev.toFixed(4), sc_share: +(s.sc / s.pop).toFixed(4), st_share: +(s.st / s.pop).toFixed(4),
        reservation: s.res, polsby_popper: +s.c.polsbyPopper.toFixed(4), reock: +s.c.reock.toFixed(4), convex_hull: +s.c.convexHull.toFixed(4), area_km2: +s.c.areaKm2.toFixed(1), perimeter_km: +s.c.perimeterKm.toFixed(1),
        acs: s.acs.map((i) => props[i].ac) } })) };
  download(tag() + '.geojson', JSON.stringify(fc), 'application/geo+json');
};
$('exportCsv').onclick = () => {
  const st = currentStats(), assign = currentAssign();
  const rows = props.map((p, i) => [p.ac, `"${p.name}"`, p.district, p.pop, p.popSource, p.sc, p.st, p.electors, st.seats[assign[i]].num, st.seats[assign[i]].res, `"${officialNames[officialAssign[i]]}"`].join(','));
  download(tag() + '.csv', 'ac_no,ac_name,district,population_2011,population_source,sc,st,electors_2026,seat,seat_reservation,seat_2008\n' + rows.join('\n') + '\n', 'text/csv');
};
$('exportMeta').onclick = () => download(tag() + '_metadata.json', JSON.stringify(runMetadata(), null, 2), 'application/json');
$('share').onclick = async () => { const url = location.href.split('#')[0] + '#' + new URLSearchParams(Object.entries(params())).toString(); try { await navigator.clipboard.writeText(url); setStatus('Link copied — it regenerates this exact map (same data and engine version).'); } catch { setStatus(url); } };

// ─────────────────────────────────────────────────────────── UI wiring
function setView(v) { if (v !== 'official' && !state.plan) v = 'official'; state.view = v; for (const b of document.querySelectorAll('.view-switch button')) b.setAttribute('aria-selected', b.dataset.view === v); render(); }
function setTab(t) { for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', b.dataset.tab === t); for (const id of ['seats', 'acs', 'ens', 'data', 'about']) $('tab-' + id).hidden = id !== t; }
for (const b of document.querySelectorAll('.view-switch button')) b.onclick = () => { setView(b.dataset.view); if (b.dataset.view === 'acs') setTab('acs'); else if (!$('tab-acs').hidden) setTab('seats'); };
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => setTab(b.dataset.tab);
$('tol').oninput = () => ($('tolOut').textContent = `±${$('tol').value}%`);
$('pref').oninput = () => ($('prefOut').textContent = (+$('pref').value).toFixed(1));
$('barPen').oninput = () => ($('barOut').textContent = (+$('barPen').value).toFixed(1));
$('dice').onclick = () => ($('seed').value = Math.floor(Math.random() * 1e6));
$('overlay').onchange = renderMap; $('barriers').onchange = renderMap;
$('generate').onclick = generate; $('ensemble').onclick = runEnsemble;
if (!hasCrossings) { $('barrierMode').value = 'ignore'; $('barrierMode').disabled = true; $('barriers').disabled = true; }

// restore settings from a shared link
const h = new URLSearchParams(location.hash.slice(1));
if (h.has('seed')) {
  const set = (id, key, f = (x) => x) => { if (h.has(key)) $(id).value = f(h.get(key)); };
  set('k', 'k'); set('tol', 'tol', (x) => Math.round(+x * 100)); set('pref', 'districtBoundaryPenalty'); set('steps', 'steps'); set('seed', 'seed');
  set('barrierMode', 'barrierMode'); set('barPen', 'barrierPenalty'); set('treeMethod', 'treeMethod'); set('chainMode', 'chainMode'); set('cutSel', 'cutEdgeSelection');
  $('tol').oninput(); $('pref').oninput(); $('barPen').oninput();
}
renderDataReport();
render();
generate();
