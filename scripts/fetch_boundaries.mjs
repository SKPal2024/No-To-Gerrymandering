// Step 1 of the delimitation pipeline: collect West Bengal boundary data as GeoJSON.
//
// Source: ramSeraph/indian_admin_boundaries (GitHub releases, GeoParquet). Licence: CC0 1.0, attribute DataMeet and
// the original government sources (Bhuvan/NRSC, Census of India, SBM Urban, WB AMRUT nagargispariseva, ESRI LivingAtlas).
//
// Large all-India files are read remotely with HTTP range requests (only the West Bengal part is downloaded);
// small files are downloaded whole into data/raw/boundaries/. Output: data/raw/boundaries/wb_*.geojson
//
// Pure JavaScript (hyparquet) — no Python/GDAL needed.
import fs from 'node:fs';
import { asyncBufferFromUrl, asyncBufferFromFile, cachedAsyncBuffer, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const OUT = 'data/raw/boundaries';
const REL = 'https://github.com/ramSeraph/indian_admin_boundaries/releases/download/';
fs.mkdirSync(OUT, { recursive: true });

async function open(name) {
  const local = `${OUT}/${name.split('/')[1]}`;
  if (fs.existsSync(local)) return asyncBufferFromFile(local);
  const head = await fetch(REL + name, { method: 'HEAD', redirect: 'follow' });
  if (!head.ok) throw new Error(`${name}: HTTP ${head.status}`);
  return cachedAsyncBuffer(await asyncBufferFromUrl({ url: head.url, byteLength: +head.headers.get('content-length') }));
}
const plain = (v) => (typeof v === 'bigint' ? Number(v) : v);

/** Read rows where keep(row) is true. Only the row range spanning West Bengal is decoded, in chunks, to bound memory. */
async function extract(name, filterCols, keep, out, propsOf) {
  const file = await open(name);
  const ids = filterCols.length ? await parquetReadObjects({ file, compressors, columns: filterCols }) : null;
  const md = await parquetMetadataAsync(file);
  const n = Number(md.num_rows);
  let first = 0, last = n - 1;
  if (ids) { first = ids.findIndex(keep); last = ids.length - 1 - [...ids].reverse().findIndex(keep); }
  const features = [];
  if (first >= 0) for (let a = first; a <= last; a += 2000) {
    const rows = await parquetReadObjects({ file, compressors, rowStart: a, rowEnd: Math.min(last + 1, a + 2000) });
    for (const r of rows) if (keep(r) && r.geometry) features.push({ type: 'Feature', properties: propsOf(r), geometry: r.geometry });
  }
  fs.writeFileSync(`${OUT}/${out}`, JSON.stringify({ type: 'FeatureCollection', features }, (k, v) => plain(v)));
  console.log(`${out}: ${features.length} features from ${name}`);
}

const t0 = Date.now();
// Gram panchayat polygons (Bhuvan / NRSC, LGD codes)
await extract('panchayats/bhuvan_panchayats.parquet', ['s_name'], (r) => /west bengal/i.test(r.s_name), 'wb_gp.geojson',
  (r) => ({ gp_code: r.gp_code, gp_name: r.gp_name, block: r.b_name, block_code: r.b_code, district: r.d_name, district_code: r.d_code }));
// Census 2011 village points (location, population, gram panchayat)
await extract('census-2011/Census_Villages.parquet', ['stcode11'], (r) => r.stcode11 === '19', 'wb_village_points.geojson',
  (r) => ({ vil: r.vilcode11, name: r.vilname, d11: r.dtcode11, sd11: r.sdtcode11, pop: r.t_pop2011, gp_code: r.GP_CODE ? String(r.GP_CODE) : '', gp_name: r.GP_NAME }));
// Municipal (ULB) boundaries: WB AMRUT (SBM_ULBs has no West Bengal data)
await extract('urban/WB_AMRUT_ULBs.parquet', ['Name'], () => true, 'wb_ulb_amrut.geojson',
  (r) => ({ name: (r.Name || '').trim(), ulb_code: r.ULB_Code, dist_code: r.Dist_Code }));
// Ward boundaries: Kolkata (with Census 2011 ward population) from ESRI LivingAtlas, other WB towns from AMRUT
await extract('urban/LivingAtlas_Wards.parquet', ['State', 'state_1'], (r) => /bengal/i.test(r.State || r.state_1 || ''), 'wb_wards_livingatlas.geojson',
  (r) => ({ town: r.TownName || r.townname_1 || r.town_name, town_code11: r.TownCensusCode2011 || r.towncensuscode2011_1 || r.town_census_code_2011,
    ward: r.SourceWardCode || r.sourcewardcode_1 || r.ward_code || r.wardcode, pop11: r.totalpop11 ?? r.total_population_in_2011 ?? r.totalpop ?? r.poptotal ?? r.population ?? null,
    sc11: r.sctotal11 ?? r.scpop11 ?? r.sctotal ?? r.popsc ?? null, st11: r.sttotal11 ?? r.stpop11 ?? r.sttotal ?? r.popst ?? null }));
await extract('urban/WB_AMRUT_Wards.parquet', ['Name'], () => true, 'wb_wards_amrut.geojson',
  (r) => ({ name: (r.Name || '').trim(), ulb_code: r.ULB_Code, ward_no: r.Ward_No, mun_id: r.MUN_ID }));
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
