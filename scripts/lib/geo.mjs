// Small planar geometry helpers shared by the build scripts (UTM zone 45N, metres).

/** WGS84 lon/lat -> UTM zone 45N metres (same projection as the analysis layers). */
export function utm45(lon, lat) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const lon0 = (87 * Math.PI) / 180, phi = (lat * Math.PI) / 180, lam = (lon * Math.PI) / 180;
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2), T = Math.tan(phi) ** 2, C = ep2 * Math.cos(phi) ** 2, A = Math.cos(phi) * (lam - lon0);
  const M = a * ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * phi - ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi)
    + ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) - ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const x = k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T ** 2 + 72 * C - 58 * ep2) * A ** 5) / 120) + 500000;
  const y = k0 * (M + N * Math.tan(phi) * (A ** 2 / 2 + ((5 - T + 9 * C + 4 * C ** 2) * A ** 4) / 24 + ((61 - 58 * T + T ** 2 + 600 * C - 330 * ep2) * A ** 6) / 720));
  return [x, y];
}

const polysOf = (g) => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function inGeom(x, y, geom) {
  for (const poly of polysOf(geom)) if (inRing(x, y, poly[0]) && !poly.slice(1).some((h) => inRing(x, y, h))) return true;
  return false;
}
export function bboxOf(geom) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polysOf(geom)) for (const [x, y] of poly[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
}
export const projectGeom = (geom, fn) => {
  const ring = (r) => r.map(([lon, lat]) => fn(lon, lat));
  if (geom.type === 'Polygon') return { type: 'Polygon', coordinates: geom.coordinates.map(ring) };
  if (geom.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: geom.coordinates.map((p) => p.map(ring)) };
  if (geom.type === 'Point') return { type: 'Point', coordinates: fn(...geom.coordinates) };
  throw new Error('unsupported geometry ' + geom.type);
};

/** Grid index over geometries for fast point-in-polygon lookups. */
export function polygonIndex(geoms, cell = 5000) {
  const grid = new Map(), boxes = geoms.map(bboxOf);
  boxes.forEach(([x0, y0, x1, y1], i) => {
    for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++)
      for (let gy = Math.floor(y0 / cell); gy <= Math.floor(y1 / cell); gy++) {
        const k = gx * 100000 + gy; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i);
      }
  });
  return {
    /** index of the geometry containing (x,y), or -1 */
    find(x, y) {
      for (const i of grid.get(Math.floor(x / cell) * 100000 + Math.floor(y / cell)) || []) {
        const b = boxes[i]; if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
        if (inGeom(x, y, geoms[i])) return i;
      }
      return -1;
    },
    /** nearest geometry by bounding-box distance, searching outward up to maxM metres */
    nearest(x, y, maxM = 20000) {
      let best = -1, bd = Infinity;
      for (let r = 0; r * cell <= maxM && best < 0; r++)
        for (let gx = Math.floor(x / cell) - r; gx <= Math.floor(x / cell) + r; gx++)
          for (let gy = Math.floor(y / cell) - r; gy <= Math.floor(y / cell) + r; gy++)
            for (const i of grid.get(gx * 100000 + gy) || []) {
              const b = boxes[i], dx = Math.max(b[0] - x, 0, x - b[2]), dy = Math.max(b[1] - y, 0, y - b[3]), d = Math.hypot(dx, dy);
              if (d < bd) { bd = d; best = i; }
            }
      return best;
    },
    boxes,
  };
}
