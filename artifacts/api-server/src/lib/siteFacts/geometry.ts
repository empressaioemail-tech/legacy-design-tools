/**
 * site-facts/1 geometry. Pure functions over the one-door record's parcel outline (`facts.parcelGeometry`,
 * GeoJSON, EPSG:4326) and its boundary edges (`facts.boundaryEdges`, local metres).
 *
 * LENGTH UNIT of the whole document: INTERNATIONAL FOOT (1 ft = 0.3048 m exactly), the door's own unit for
 * `lotArea` and `lotDimensions`. The LDT `draw` block uses US survey feet; the two differ by 2 parts per million.
 *
 * LOCAL FRAME (derived): equirectangular east/north about the record's own `placementPoint`,
 *   x = R * cos(lat0) * (lon - lon0)  (radians),  y = R * (lat - lat0),  R = 6378137 m,  then metres -> feet.
 * +x east, +y TRUE north, so grid-to-true-north convergence is 0 by construction. Error at parcel scale is far
 * below the outline's own "gis-approximate" quality. It is NOT a State Plane grid.
 */

export const EARTH_RADIUS_M = 6_378_137;
export const FT_PER_M = 1 / 0.3048;

export type LonLat = [number, number];
export type XY = [number, number];

export function signedAreaDeg(ring: readonly LonLat[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

function parseRing(raw: unknown): LonLat[] | null {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const out: LonLat[] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || typeof p[0] !== "number" || typeof p[1] !== "number") return null;
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    out.push([p[0], p[1]]);
  }
  const first = out[0]!;
  const last = out[out.length - 1]!;
  if (first[0] === last[0] && first[1] === last[1]) out.pop();
  return out.length >= 3 ? out : null;
}

export type OuterRing = { ring: LonLat[]; partCount: number; sourceWinding: "ccw" | "cw" };

/** The largest part's outer ring, open (closing vertex dropped) and re-wound counter-clockwise. */
export function outerRingOf(geometry: unknown): OuterRing | null {
  if (!geometry || typeof geometry !== "object") return null;
  const g = geometry as { type?: unknown; coordinates?: unknown };
  const polys: unknown[] =
    g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" && Array.isArray(g.coordinates) ? g.coordinates : [];
  let best: { ring: LonLat[]; area: number } | null = null;
  for (const poly of polys) {
    if (!Array.isArray(poly) || poly.length === 0) return null;
    const ring = parseRing(poly[0]);
    if (!ring) return null;
    const area = Math.abs(signedAreaDeg(ring));
    if (!best || area > best.area) best = { ring, area };
  }
  if (!best) return null;
  const ccw = signedAreaDeg(best.ring) > 0;
  return { ring: ccw ? best.ring : [...best.ring].reverse(), partCount: polys.length, sourceWinding: ccw ? "ccw" : "cw" };
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Metres east/north of `origin` (equirectangular). */
export function projectM(p: LonLat, origin: LonLat): XY {
  const lat0 = (origin[1] * Math.PI) / 180;
  const x = EARTH_RADIUS_M * Math.cos(lat0) * (((p[0] - origin[0]) * Math.PI) / 180);
  const y = EARTH_RADIUS_M * (((p[1] - origin[1]) * Math.PI) / 180);
  return [x, y];
}

export function toLocalFt(ring: readonly LonLat[], origin: LonLat): XY[] {
  return ring.map((p) => {
    const [x, y] = projectM(p, origin);
    return [r2(x * FT_PER_M), r2(y * FT_PER_M)] as XY;
  });
}

export function ringAreaSqFt(localFt: readonly XY[]): number {
  let s = 0;
  for (let i = 0; i < localFt.length; i++) {
    const a = localFt[i]!;
    const b = localFt[(i + 1) % localFt.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

// ---------------------------------------------------------------------------
// Edges -> ring segments
// ---------------------------------------------------------------------------

export type EdgeEndpoints = { edgeIndex: number; start: XY; end: XY };

export type EdgeSegs = { edgeIndex: number; segs: number[]; startVertex: number; endVertex: number } | { edgeIndex: number; segs: null; reason: string };

/** Match tolerance between an edge endpoint and a ring vertex, metres. */
export const EDGE_MATCH_TOLERANCE_M = 2;

/**
 * Lay the edge atoms (local metres, origin = the atom ring's own frame) onto the parcel ring and name, for each
 * edge, the ring segments it covers. Segment i runs from ring vertex i to vertex i+1 (the ring is open, so the
 * last segment closes to vertex 0). One edge chorded into many ring segments lists all of them. Returns null
 * for every edge when the two outlines cannot be registered within tolerance: never a guess.
 */
export function matchEdgesToRing(ring: readonly LonLat[], origin: LonLat, edges: readonly EdgeEndpoints[]): EdgeSegs[] {
  const sorted = [...edges].sort((a, b) => a.edgeIndex - b.edgeIndex);
  const fail = (reason: string): EdgeSegs[] => sorted.map((e) => ({ edgeIndex: e.edgeIndex, segs: null, reason }));
  if (sorted.length === 0) return [];
  const ringM = ring.map((p) => projectM(p, origin));
  // Edge atoms run counter-clockwise or clockwise; the ring was re-wound CCW. Read the atom winding from its own vertices.
  const atomRing = sorted.map((e) => e.start);
  let area = 0;
  for (let i = 0; i < atomRing.length; i++) {
    const a = atomRing[i]!;
    const b = atomRing[(i + 1) % atomRing.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  const atomCw = area < 0;
  const nearest = (x: number, y: number): { idx: number; d: number } => {
    let idx = -1;
    let d = Infinity;
    for (let i = 0; i < ringM.length; i++) {
      const dd = Math.hypot(ringM[i]![0] - x, ringM[i]![1] - y);
      if (dd < d) {
        d = dd;
        idx = i;
      }
    }
    return { idx, d };
  };
  // Registration: translate the atom frame onto the ring frame. Try each ring vertex as the partner of the first
  // atom vertex; keep the shift with the smallest mean nearest-vertex distance.
  let best: { t: XY; cost: number } | null = null;
  for (const rv of ringM) {
    const t: XY = [rv[0] - atomRing[0]![0], rv[1] - atomRing[0]![1]];
    let cost = 0;
    for (const v of atomRing) cost += nearest(v[0] + t[0], v[1] + t[1]).d;
    cost /= atomRing.length;
    if (!best || cost < best.cost) best = { t, cost };
  }
  if (!best || best.cost > EDGE_MATCH_TOLERANCE_M) {
    return fail("The edge outline could not be laid onto the parcel outline within tolerance, so no edge is tied to a ring segment.");
  }
  const t = best.t;
  const n = ringM.length;
  const out: EdgeSegs[] = [];
  for (const e of sorted) {
    const a = nearest(e.start[0] + t[0], e.start[1] + t[1]);
    const b = nearest(e.end[0] + t[0], e.end[1] + t[1]);
    if (a.d > EDGE_MATCH_TOLERANCE_M || b.d > EDGE_MATCH_TOLERANCE_M || a.idx === b.idx) {
      out.push({ edgeIndex: e.edgeIndex, segs: null, reason: "The edge end points do not land on distinct parcel outline vertices within tolerance." });
      continue;
    }
    // The ring runs CCW. A CW atom edge runs the other way round, so walk from its end to its start.
    const from = atomCw ? b.idx : a.idx;
    const to = atomCw ? a.idx : b.idx;
    const segs: number[] = [];
    for (let i = from; i !== to; i = (i + 1) % n) {
      segs.push(i);
      if (segs.length > n) break;
    }
    out.push({ edgeIndex: e.edgeIndex, segs, startVertex: from, endVertex: to });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Front frame
// ---------------------------------------------------------------------------

export type FrontFrameDimensions = {
  widthAlongFrontFt: number;
  depthFromFrontFt: number;
  frontEdgeBearingDeg: number;
  fillRatio: number;
  polygonFt: XY[];
};

/**
 * Express `polygonLocalFt` (east/north, ft) in the front frame: +x along the front line from `frontFrom` to
 * `frontTo` (the ring runs CCW, so the lot interior is on the left of that direction and +y points into the lot),
 * origin at the front line's start. Width = extent along x; depth = extent along y. These are the BOUNDING EXTENTS of
 * the polygon in that frame, not an inscribed rectangle: for an odd shape they overstate what fits, and
 * `fillRatio` (polygon area / (width * depth)) says by how much. Nothing is added or removed for eaves or projections.
 */
export function frontFrame(polygonLocalFt: readonly XY[], frontFrom: XY, frontTo: XY): FrontFrameDimensions | null {
  const dx = frontTo[0] - frontFrom[0];
  const dy = frontTo[1] - frontFrom[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  const ux = dx / len;
  const uy = dy / len;
  const pts: XY[] = polygonLocalFt.map(([x, y]) => {
    const rx = x - frontFrom[0];
    const ry = y - frontFrom[1];
    return [r2(rx * ux + ry * uy), r2(-rx * uy + ry * ux)] as XY;
  });
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const width = Math.max(...xs) - Math.min(...xs);
  const depth = Math.max(...ys) - Math.min(...ys);
  if (!(width > 0) || !(depth > 0)) return null;
  const bearing = ((Math.atan2(ux, uy) * 180) / Math.PI + 360) % 360;
  return {
    widthAlongFrontFt: r2(width),
    depthFromFrontFt: r2(depth),
    frontEdgeBearingDeg: Math.round(bearing * 10) / 10,
    fillRatio: Math.round((ringAreaSqFt(pts) / (width * depth)) * 1000) / 1000,
    polygonFt: pts,
  };
}
