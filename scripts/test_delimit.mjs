// Checks for the two-level delimitation (Assembly 441 -> Lok Sabha 63) on the unit graph.
// Usage: node scripts/test_delimit.mjs [seed] [acSeats] [pcSeats]
import fs from 'node:fs';
import { loadUnits, generateAssembly, generateLokSabha, acGraph, apportion } from '../web/js/delimit.js';

const U = loadUnits(JSON.parse(fs.readFileSync('web/data/units_graph.json', 'utf8')));
const seed = +(process.argv[2] || 1), KA = +(process.argv[3] || 441), KP = +(process.argv[4] || 63);
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) fail++; };

check(JSON.stringify(apportion([10, 10, 1], 5, 1)) === '[2,2,1]', 'apportion keeps the minimum of 1 seat');
check(apportion([5, 3, 2], 10, 0).join() === '5,3,2', 'apportion exact quotas');

let t = Date.now();
const asm = generateAssembly(U, { K: KA, seed });
console.log(`assembly: ${asm.acs.length} ACs in ${Date.now() - t} ms`);
check(asm.acs.length === KA, `${KA} ACs`);
check(asm.acOfUnit.every((a) => a >= 0 && a < KA), 'every unit assigned');
// one district per AC
const acD = new Map(); let mixed = 0;
for (let i = 0; i < U.n; i++) { const a = asm.acOfUnit[i]; if (!acD.has(a)) acD.set(a, U.N.d[i]); else if (acD.get(a) !== U.N.d[i]) mixed++; }
check(mixed === 0, 'every AC inside one district');
// contiguity: each AC connected using unit edges inside it
const adj = Array.from({ length: U.n }, () => []);
for (const e of U.edges) { adj[e.u].push(e.v); adj[e.v].push(e.u); }
let disc = 0;
for (let a = 0; a < KA; a++) {
  const ids = []; for (let i = 0; i < U.n; i++) if (asm.acOfUnit[i] === a) ids.push(i);
  const seen = new Set([ids[0]]), st = [ids[0]];
  while (st.length) { const v = st.pop(); for (const w of adj[v]) if (asm.acOfUnit[w] === a && !seen.has(w)) { seen.add(w); st.push(w); } }
  if (seen.size !== ids.length) disc++;
}
check(disc === 0, 'every AC contiguous (land borders or island links)');
const relaxed = asm.report.filter((r) => r.relaxed);
const worst = Math.max(...asm.report.filter((r) => r.seats > 1).map((r) => Math.max(...asm.acs.filter((a) => a.district === asm.report.indexOf(r)).map((a) => Math.abs(a.dev)))));
check(worst <= Math.max(0.10, ...relaxed.map((r) => r.tolUsed)) + 1e-9, `AC population within district tolerance (worst ${(worst * 100).toFixed(1)}%)`);
console.log('  relaxed districts:', relaxed.map((r) => `${r.district} ±${(r.tolUsed * 100).toFixed(1)}%`).join(', ') || 'none');
console.log('  vs state average: max', (Math.max(...asm.acs.map((a) => Math.abs(a.devState))) * 100).toFixed(1) + '%');
const nSC = asm.acs.filter((a) => a.res === 'SC').length, nST = asm.acs.filter((a) => a.res === 'ST').length;
check(nSC === asm.reservation.nSC && nST === asm.reservation.nST, `reserved ACs SC ${nSC}/${asm.reservation.nSC}, ST ${nST}/${asm.reservation.nST}`);

t = Date.now();
const ls = generateLokSabha(U, asm, { K: KP, seed });
console.log(`lok sabha: ${ls.pcs.length} PCs in ${Date.now() - t} ms (accepted ${ls.stats.accepted}, rejected ${ls.stats.rejectedNoBalancedCut})`);
check(ls.pcs.length === KP, `${KP} PCs`);
if (ls.seatSize) check(ls.pcs.every((p) => p.acs.length === ls.seatSize), `every PC has exactly ${ls.seatSize} ACs`);
check(Math.max(...ls.pcs.map((p) => Math.abs(p.dev))) <= 0.10 + 1e-9, `PC population within ±10% (worst ${(Math.max(...ls.pcs.map((p) => Math.abs(p.dev))) * 100).toFixed(1)}%)`);
const AG = acGraph(U, asm), aadj = Array.from({ length: KA }, () => []);
for (const e of AG.edges) { aadj[e.u].push(e.v); aadj[e.v].push(e.u); }
let pdisc = 0;
for (let p = 0; p < KP; p++) {
  const ids = [...Array(KA).keys()].filter((a) => ls.pcOfAc[a] === p), seen = new Set([ids[0]]), st = [ids[0]];
  while (st.length) { const v = st.pop(); for (const w of aadj[v]) if (ls.pcOfAc[w] === p && !seen.has(w)) { seen.add(w); st.push(w); } }
  if (seen.size !== ids.length) pdisc++;
}
check(pdisc === 0, 'every PC contiguous');
console.log(`  PCs spanning >1 district: ${ls.pcs.filter((p) => p.districts.length > 1).length}; reserved SC ${ls.pcs.filter((p) => p.res === 'SC').length}, ST ${ls.pcs.filter((p) => p.res === 'ST').length}`);
console.log(fail ? `${fail} check(s) failed` : 'all checks passed');
process.exit(fail ? 1 : 0);
