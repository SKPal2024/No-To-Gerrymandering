// Step 2 of the delimitation pipeline: build the BUILDING-BLOCK layer (units) that new constituencies are made of.
//
// Every unit is a whole gram panchayat, a municipal ward, or a leftover piece (part of a town without ward maps,
// a river, a forest block). Layers are stacked in priority order; each layer only keeps what is not already
// covered by a layer above it:
//
//   1. Kolkata Municipal Corporation wards (ESRI LivingAtlas, with Census 2011 ward population)
//   2. Other municipal wards (WB AMRUT, 52 towns)
//   3. Municipal areas of AMRUT towns not covered by their ward map
//   4. Gram panchayats (Bhuvan/NRSC), incl. ~70 municipal polygons that the panchayat layer itself contains
//   5. Holes: land inside the state outline covered by none of the above (other towns, rivers, forests)
//
// Output: data/processed/units_geom.json (GeoJSON, UTM 45N metres) – one feature per unit, cleaned topology.
import mapshaper from 'mapshaper';
import fs from 'node:fs';

const R = 'data/raw/boundaries', P = 'data/processed';
const UTM = '+proj=utm +zone=45 +datum=WGS84 +units=m +no_defs';
fs.mkdirSync(P, { recursive: true });
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

// clean each source in metres first, so later erases work on valid geometry
const cmds = [
  `-i ${R}/wb_wards_livingatlas.geojson name=kw -filter 'town=="Kolkata"' -proj ${UTM} -clean -each 'kind="kmc_ward", ward=String(ward)'`,
  `-i ${R}/wb_wards_amrut.geojson name=aw -proj ${UTM} -clean -each 'kind="ward", ward=String(ward_no)'`,
  `-i ${R}/wb_ulb_amrut.geojson name=au -proj ${UTM} -clean -each 'kind="ulb"'`,
  `-i ${R}/wb_gp.geojson name=gp -proj ${UTM} -clean -each 'kind="gp"'`,
  `-i ${P}/wb_ac_analysis.topojson name=frame -dissolve`,
  // priority stacking: each lower layer loses whatever the mask of the layers above covers
  `-filter true target=kw + name=mask`,
  `-dissolve target=mask`,
  `-erase target=aw source=mask`,
  `-filter true target=aw + name=c`, `-merge-layers target=mask,c force name=mask`, `-dissolve target=mask`,
  `-erase target=au source=mask`,
  `-filter true target=au + name=c`, `-merge-layers target=mask,c force name=mask`, `-dissolve target=mask`,
  `-erase target=gp source=mask`,
  `-filter true target=gp + name=c`, `-merge-layers target=mask,c force name=covered_d`, `-dissolve target=covered_d`,
  // 5. holes = state outline minus everything covered
  `-erase target=frame source=covered_d + name=holes`,
  `-explode target=holes`,
  `-each target=holes 'kind="hole", a=this.area, thick=this.area/Math.max(1,this.perimeter)'`,
  // drop thin slivers where two different outlines disagree (mostly along the state border); keep real holes
  `-filter target=holes 'a > 200000 && thick > 60'`,
  // municipal areas with no ward map are cut into a 1 km grid ("grid cells" stand in for wards there):
  // AMRUT leftovers, municipal polygons inside the panchayat layer, and town-sized holes (< 60 km²)
  `-filter target=gp '/\\((m|m corp\\.?|urban)\\)|municipality/i.test(gp_name)' + name=gpm`,
  `-filter target=gp '!/\\((m|m corp\\.?|urban)\\)|municipality/i.test(gp_name)'`,
  `-filter target=holes 'a < 60e6' + name=hs`,
  `-filter target=holes 'a >= 60e6'`,
  `-merge-layers target=au,gpm,hs force name=split`,
  `-each target=split 'kind=kind=="gp"?"muni":kind, src_name=kind=="muni"?gp_name:name'`,
  `-grid target=split type=square interval=1000 name=grid +`,
  `-union target=split,grid name=split`,
  `-filter target=split 'kind != null'`,
  `-each target=split 'kind=kind+"_cell"'`,
  `-merge-layers target=kw,aw,split,gp,holes force name=units`,
  `-explode target=units`,
  `-clean target=units snap-interval=10 gap-fill-area=200000`,
  `-each target=units 'area_m2=this.area, uid=this.id'`,
  `-o target=units format=geojson ${P}/units_geom.json force`,
  `-points target=units inner + name=inner`,
  `-o target=inner format=geojson ${P}/units_inner.json force`,
].join(' ');
log('building unit geometry (several minutes)…');
await mapshaper.runCommands(cmds);
const g = JSON.parse(fs.readFileSync(`${P}/units_geom.json`, 'utf8'));
const by = {}; for (const f of g.features) by[f.properties.kind] = (by[f.properties.kind] || 0) + 1;
log(`units: ${g.features.length} ${JSON.stringify(by)}`);
