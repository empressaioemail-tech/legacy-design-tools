/**
 * ArcGIS polygon (`geometry.rings`, Esri JSON) -> GeoJSON Polygon / MultiPolygon, with holes kept.
 *
 * WHY THIS EXISTS (2026-12-13). The ETJ fetch asked publishers for `f=geojson` and trusted the server's
 * conversion. ArcGIS Online's geojson output emits a multi-part polygon's holes as SEPARATE OUTER SHELLS:
 * Montgomery County's Conroe ring is 110 Esri rings (84 outer, 26 holes) but came back as 110 one-ring
 * polygons. The live register audit found the same loss on Austin, San Antonio, Elgin, Liberty Hill, Hutto,
 * Kyle, Cibolo, Buda, Belton, Killeen and six Montgomery County cities. A hole carried as a shell either
 * makes the ring invalid ("Nested shells", refused by the P-359 derivation) or, worse, claims the hole's
 * area as ETJ.
 *
 * Esri's rule (Geometry objects, ArcGIS REST API): exterior rings are clockwise, holes counter-clockwise,
 * in the output spatial reference's x/y. Each hole is assigned to the smallest exterior ring that contains
 * it (its first vertex, then its second, in case the first sits on the shell). A hole no exterior contains
 * is not dropped: it is kept as an exterior of its own, so nothing the publisher drew disappears.
 * Output follows RFC 7946 winding (exterior counter-clockwise, holes clockwise).
 */

export type Ring = number[][];
export type GeoJsonPolygonal =
  | { type: "Polygon"; coordinates: Ring[] }
  | { type: "MultiPolygon"; coordinates: Ring[][] };

/** Shoelace signed area in x/y: negative is clockwise (y up). */
export function signedArea(ring: Ring): number {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    s += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!;
  }
  return s / 2;
}

/** Ray-cast point in ring (boundary points may go either way; the caller tries two vertices). */
export function pointInRing(pt: number[], ring: Ring): boolean {
  const [x, y] = pt as [number, number];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function closed(ring: Ring): Ring {
  if (ring.length === 0) return ring;
  const a = ring[0]!;
  const b = ring[ring.length - 1]!;
  return a[0] === b[0] && a[1] === b[1] ? ring : [...ring, a];
}

const ccw = (r: Ring): Ring => (signedArea(r) > 0 ? r : [...r].reverse());
const cw = (r: Ring): Ring => (signedArea(r) < 0 ? r : [...r].reverse());

/** Esri `rings` -> GeoJSON with holes assigned by containment; null when there is no usable ring. */
export function esriRingsToPolygonal(rings: unknown): GeoJsonPolygonal | null {
  if (!Array.isArray(rings)) return null;
  const usable = rings
    .filter((r): r is Ring => Array.isArray(r) && r.length >= 3)
    .map(closed)
    .filter((r) => r.length >= 4 && signedArea(r) !== 0);
  if (usable.length === 0) return null;
  const outers = usable.filter((r) => signedArea(r) < 0).map((r) => ({ ring: r, area: Math.abs(signedArea(r)), holes: [] as Ring[] }));
  const holes = usable.filter((r) => signedArea(r) > 0);
  for (const h of holes) {
    const probes = [h[0]!, h[1]!];
    const host = outers
      .filter((o) => probes.some((p) => pointInRing(p, o.ring)))
      .sort((a, b) => a.area - b.area)[0];
    if (host) host.holes.push(h);
    else outers.push({ ring: [...h].reverse(), area: Math.abs(signedArea(h)), holes: [] });
  }
  const polys = outers.map((o) => [ccw(o.ring), ...o.holes.map(cw)]);
  return polys.length === 1
    ? { type: "Polygon", coordinates: polys[0]! }
    : { type: "MultiPolygon", coordinates: polys };
}
