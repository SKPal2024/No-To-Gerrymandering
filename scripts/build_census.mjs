// Census 2011 population, SC and ST for each of West Bengal's 294 Assembly Constituencies (2008 boundaries).
//
// Source: WB_AC_datasets/wb_ac_master.csv – Census 2011 village/town PCA assigned to ACs with SHRUG's village key.
// Big towns that span several ACs (Kolkata, Howrah, Asansol, Siliguri…) are located by polygon and shared between
// the ACs they fall in by electors. `pop11_share_estimated` says how much of an AC's figure came from that step.
//
// This replaced an earlier version that gave the whole Census "Kolkata district" (= the municipal corporation,
// 4,496,694 people) to the 11 Kolkata ACs. The corporation also covers Jadavpur, Behala, Kasba, Tollyganj and others,
// so Kolkata was counted about 2x and its southern neighbours about 0.5x. The sanity check below guards against that.
//
// Only population, reservation and elector-count columns are read. The party and turnout columns are never used.
import fs from 'node:fs';
import * as d3 from 'd3';

const EST_FLAG = 0.1; // an AC is flagged "estimated" when more than this share of its population was estimated
// Reserved in the 2008 order but missing the "(SC)" suffix in the boundary file's names (official total: 68 SC, 16 ST)
const RESERVED_FIX = { 98: 'SC', 266: 'SC' };
const DIST2011 = {
  COOCHBEHAR: 329, ALIPURDUAR: 328, JALPAIGURI: 328, KALIMPONG: 327, DARJEELING: 327,
  'UTTAR DINAJPUR': 330, 'DAKSHIN DINAJPUR': 331, MALDA: 332, MURSHIDABAD: 333, BIRBHUM: 334,
  'PURBA BARDHAMAN': 335, 'PASCHIM BARDHAMAN': 335, NADIA: 336, 'NORTH 24 PARGANAS': 337, HOOGHLY: 338,
  BANKURA: 339, PURULIA: 340, HOWRAH: 341, 'KOLKATA NORTH': 342, 'KOLKATA SOUTH': 342,
  'SOUTH 24 PARGANAS': 343, 'PASCHIM MEDINIPUR': 344, JHARGRAM: 344, 'PURBO MEDINIPUR': 345,
};

const master = new Map(d3.csvParse(fs.readFileSync('WB_AC_datasets/wb_ac_master.csv', 'utf8')).map((r) => [+r.ac_no, r]));
const electors = fs.readFileSync('data/processed/electors_2026.csv', 'utf8').trim().split('\n').slice(1).map((l) => {
  const m = l.match(/^(\d+),([^,]+),"(.*)",(\d+)$/);
  return { ac: +m[1], district: m[2], name: m[3], electors: +m[4] };
});

const out = electors.map((e) => {
  const r = master.get(e.ac), d = DIST2011[e.district];
  if (!r || !d) throw new Error(`No data for AC ${e.ac} (${e.district})`);
  const share = +r.pop11_share_estimated;
  const o = { ...e, district2011: d, pop: Math.round(+r.pop2011), sc: Math.round(+r.sc2011), st: Math.round(+r.st2011),
    estShare: share, source: share > EST_FLAG ? 'estimated' : 'exact', reserved: RESERVED_FIX[e.ac] || r.reserved };
  if (!(o.pop > 0) || !(o.sc >= 0) || !(o.st >= 0) || !(share >= 0)) throw new Error('Bad population row for AC ' + e.ac);
  const ratio = o.pop / +r.electors_2011; // independent check: people per registered elector
  if (ratio < 0.7 || ratio > 2.6) throw new Error(`AC ${e.ac} ${e.name}: ${ratio.toFixed(2)} people per 2011 elector is implausible`);
  return o;
});

const count = (f) => out.filter(f).length, sum = (k) => d3.sum(out, (o) => o[k]);
if (out.length !== 294 || count((o) => o.reserved === 'SC') !== 68 || count((o) => o.reserved === 'ST') !== 16) throw new Error('Expected 294 ACs with 68 SC and 16 ST');
console.log(`ACs 294 | >10% estimated: ${count((o) => o.source !== 'exact')} | population ${sum('pop').toLocaleString('en')} (Census state total 91,276,115) | SC ${(sum('sc') / sum('pop') * 100).toFixed(2)}% ST ${(sum('st') / sum('pop') * 100).toFixed(2)}%`);
fs.writeFileSync('data/processed/census_ac.csv',
  'ac_no,ac_name,district,district2011,population,sc,st,electors,source,est_share,reserved\n' +
  out.map((o) => [o.ac, `"${o.name}"`, o.district, o.district2011, o.pop, o.sc, o.st, o.electors, o.source, o.estShare, o.reserved].join(',')).join('\n') + '\n');
console.log('wrote data/processed/census_ac.csv');
