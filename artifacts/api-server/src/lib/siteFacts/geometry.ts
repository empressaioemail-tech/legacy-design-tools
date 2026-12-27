/**
 * site-facts/1 geometry. Pure functions over the one-door record's parcel outline (`facts.parcelGeometry`,
 * GeoJSON, EPSG:4326) and its boundary edges (`facts.boundaryEdges`, local metres).
 *
 * LENGTH UNIT of the whole document: INTERNATIONAL FOOT (1 ft = 0.3048 m exactly), the door's own unit for
 * `lotArea` and `lotDimensions`. The LDT `draw` block uses US survey feet; the two differ by 2 parts per million.
 *
 * LOCAL FRAME (derived): east/north about the record's own `placementPoint` on the WGS84 ELLIPSOID,
 *   x = N(lat0) * cos(lat0) * (lon - lon0)  (radians),  y = M(lat0) * (lat - lat0),  then metres -> feet,
 * with M = a(1-e2)/(1-e2 sin2 lat0)^1.5 (north-south radius of curvature) and N = a/sqrt(1-e2 sin2 lat0) (prime vertical),
 * both at the REFERENCE latitude. +x east, +y TRUE north, so grid-to-true-north convergence is 0 by construction.
 * (The sphere R = 6378137 m overstated north-south lengths by about 0.4 percent at 30 N.) It is NOT a State Plane grid.
 */

export const WGS84_A_M = 6_378_137;
export const WGS84_E2 = 0.006_694_379_990_141_316;
/** Kept for callers that named the old sphere; the frame no longer uses it. */
export const EARTH_RADIUS_M = WGS84_A_M;
export const LOCAL_FRAME_METHOD =
  "WGS84 ellipsoid local frame about the reference point: x = N*cos(lat0)*dLon and y = M*dLat with the radii of curvature M and N at the reference latitude, +y true north, metres to international feet";

/** WGS84 radii of curvature at a latitude: M (meridian, north-south) and N (prime vertical), metres. */
export function wgs84Radii(latDeg: number): { m: number; n: number } {
  const s = Math.sin((latDeg * Math.PI) / 180);
  const w = 1 - WGS84_E2 * s * s;
  return { m: (WGS84_A_M * (1 - WGS84_E2)) / Math.pow(w, 1.5), n: WGS84_A_M / Math.sqrt(w) };
}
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

/** Metres east/north of `origin` on the WGS84 ellipsoid (radii of curvature at the origin's latitude). */
export function projectM(p: LonLat, origin: LonLat): XY {
  const { m, n } = wgs84Radii(origin[1]);
  const lat0 = (origin[1] * Math.PI) / 180;
  const x = n * Math.cos(lat0) * (((p[0] - origin[0]) * Math.PI) / 180);
  const y = m * (((p[1] - origin[1]) * Math.PI) / 180);
  return [x, y];
}

/** East/north feet about `origin`, NOT rounded: lengths, areas and dimensions are computed from these. */
export function toLocalFtExact(ring: readonly LonLat[], origin: LonLat): XY[] {
  return ring.map((p) => {
    const [x, y] = projectM(p, origin);
    return [x * FT_PER_M, y * FT_PER_M] as XY;
  });
}

/** The served vertices: the exact feet rounded to 0.01 ft. */
export function toLocalFt(ring: readonly LonLat[], origin: LonLat): XY[] {
  return toLocalFtExact(ring, origin).map(([x, y]) => [r2(x), r2(y)] as XY);
}

/** Length of the segment from ring point k to k+1 (the last closes to 0), feet. */
export function segLengthFt(local: readonly XY[], k: number): number {
  const a = local[k]!;
  const b = local[(k + 1) % local.length]!;
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function convexHull(points: readonly XY[]): XY[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: XY[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * The smallest-area rectangle (any rotation) holding the polygon: one side lies along a convex-hull edge. Sides in feet, with
 * `rectangularity` = polygon area over rectangle area (1 for a rectangle).
 */
export function minAreaRectangle(local: readonly XY[]): { shortSideFt: number; longSideFt: number; rectangularity: number } | null {
  const hull = convexHull(local);
  if (hull.length < 3) return null;
  let best: { w: number; h: number } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of hull) {
      const x = (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
      const y = -(p[0] - a[0]) * uy + (p[1] - a[1]) * ux;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const w = maxX - minX;
    const h = maxY - minY;
    if (!best || w * h < best.w * best.h) best = { w, h };
  }
  if (!best || !(best.w > 0) || !(best.h > 0)) return null;
  const area = ringAreaSqFt(local);
  return { shortSideFt: Math.min(best.w, best.h), longSideFt: Math.max(best.w, best.h), rectangularity: area / (best.w * best.h) };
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
