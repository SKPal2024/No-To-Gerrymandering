// West Bengal AC boundaries (datameet India_AC, 2008 delimitation) -> three TopoJSON layers:
//
//   data/processed/wb_ac_raw.topojson       projected (UTM 45N, metres), untouched geometry   (audit baseline)
//   data/processed/wb_ac_analysis.topojson  projected, topology cleaned, NOT simplified        (all measurements)
//   web/data/wb_ac.topojson                 WGS84, simplified copy of the analysis layer       (drawing only)
//
// Snapping is done in metres after projection (snap-interval=50 m), not in degrees.
import mapshaper from 'mapshaper';
import fs from 'node:fs';

fs.mkdirSync('data/processed', { recursive: true });
const SRC = `-i data/raw/ac/India_AC.shp -filter 'ST_NAME=="WEST BENGAL"' -filter-fields DIST_NAME,AC_NO,AC_NAME,PC_NO,PC_NAME -rename-layers acs`;
const UTM = '-proj +proj=utm +zone=45 +datum=WGS84 +units=m +no_defs';

// 1. raw (projected only)
await mapshaper.runCommands(`${SRC} ${UTM} -o format=topojson no-quantization data/processed/wb_ac_raw.topojson force`);
// 2. analysis: close gaps / remove overlaps by snapping vertices within 50 m, then rebuild topology
const CLEAN = '-clean snap-interval=50';
await mapshaper.runCommands(`${SRC} ${UTM} ${CLEAN} -o format=topojson no-quantization data/processed/wb_ac_analysis.topojson force`);
// 3. display: simplify a COPY of the analysis layer, back to lon/lat for the browser
//    (same source + same cleaning as the analysis layer, so the topology matches before simplifying)
await mapshaper.runCommands(
  `${SRC} ${UTM} ${CLEAN} -simplify 45% keep-shapes -clean -proj wgs84 ` +
  `-o format=topojson quantization=1e5 web/data/wb_ac.topojson force`);
console.log('wrote raw, analysis and display layers');
