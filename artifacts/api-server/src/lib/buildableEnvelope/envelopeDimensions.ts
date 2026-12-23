/**
 * ENVELOPE DIMENSIONS (site-to-house contract section 3, Smart Site lane A; Nick 12-11 ruling 6).
 *
 * The ONE place the buildable envelope's width and depth in feet are computed. A plan store asks "what box can I
 * put on this lot?"; this answers from the SAME modelled envelope polygon the draw block already serves, in the
 * frame the front edge defines:
 *
 *   x runs along the front edge, from the front-left corner to the front-right corner, as seen from the street;
 *   y runs from the front edge into the lot.
 *
 * `maxWidthFt` / `maxDepthFt` are the sides of the largest-area axis-aligned rectangle that lies wholly inside the
 * envelope in that frame. They are MODELLED, not surveyed: the front edge is the engine's own edge labelling
 * (`edgeLabeling.ts`), and the polygon is the setback inset of the parcel ring.
 *
 * Fail closed. No figure when:
 *   - the front edge was not read from a street centreline (signal `shape` or `point`): a geocoded point or the lot
 *     shape only guesses the frontage, and a swapped width and depth would put a plan on the lot the wrong way round.
 *     Only the `road` signal states a front edge firmly enough to size a plan against.
 *   - no edge is labelled front, or either ring is unusable.
 * 12-23 ruling: the envelope exists from a ruled setback table, OR, with no setbacks on record, as the whole lot
 * (`envelopeBasis: whole_lot_no_setbacks_on_record`, the parcel outline passed as `envelopeRing`).
 *
 * Area stays withheld everywhere (DERIVED_FIGURES_POLICY denies `buildable_area`); this module returns no area.
 */
import { metersToFeet, projectRing, type Ring } from "./geometry";
import type { EdgeLabelingResult } from "./edgeLabeling";

export const ENVELOPE_DIMENSIONS_BASIS = "modelled from setbacks" as const;
/** Nick 12-23: with no setbacks on record the envelope is the whole lot. Never default setbacks. */
export const ENVELOPE_DIMENSIONS_BASIS_WHOLE_LOT = "whole lot, no setbacks on record" as const;
/** `envelopeBasis` values: how the envelope was made. */
export const ENVELOPE_BASIS_SETBACKS = "setbacks" as const;
export const ENVELOPE_BASIS_WHOLE_LOT = "whole_lot_no_setbacks_on_record" as const;
export type EnvelopeBasis = typeof ENVELOPE_BASIS_SETBACKS | typeof ENVELOPE_BASIS_WHOLE_LOT;
/** The printed label wherever the whole-lot envelope is shown (owner spec 12-23). */
export const ENVELOPE_LABEL_WHOLE_LOT = "Whole lot: no setbacks on record" as const;
/** The plain sentence the card and the full read say when the envelope is the whole lot. */
export const WHOLE_LOT_NO_SETBACKS_SENTENCE =
  "No setbacks are on record for this parcel; the envelope is the whole lot.";

export interface EnvelopeDimensions {
  maxWidthFt: number;
  maxDepthFt: number;
  /** Bearing of the front edge from front-left to front-right as seen from the street, degrees clockwise from north. */
  frontEdgeBearingDeg: number;
  /** The direction the front facade faces (toward the street), degrees clockwise from north. */
  frontFacingBearingDeg: number;
  /** The envelope in the front-aligned frame, feet, origin at the envelope's front-left extreme, open ring, counter-clockwise. */
  polygonFt: [number, number][];
  /** The inscribed rectangle the width and depth describe, in the SAME frame as polygonFt: place plans inside this, not the bounding box. */
  fitRectFt: { x0: number; y0: number; x1: number; y1: number };
  basis: typeof ENVELOPE_DIMENSIONS_BASIS | typeof ENVELOPE_DIMENSIONS_BASIS_WHOLE_LOT;
  /** `setbacks` when computed from setbacks; `whole_lot_no_setbacks_on_record` when the envelope is the parcel outline. */
  envelopeBasis: EnvelopeBasis;
  /** Whole-lot basis only: the printed label. */
  label?: typeof ENVELOPE_LABEL_WHOLE_LOT;
  status: "modelled";
}

type P = [number, number];

const GRID = 96;
const EPS = 1e-6;
/** Hostile-input bounds: a ring past this many vertices, or a search past this wall clock, yields NO figure. */
export const MAX_RING_VERTICES = 2000;
export const SEARCH_BUDGET_MS = 400;

function insidePolygon(poly: readonly P[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Liang-Barsky: does the segment touch the closed box? */
function segmentTouchesBox(a: P, b: P, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const checks: Array<[number, number]> = [
    [-dx, a[0] - x0],
    [dx, x1 - a[0]],
    [-dy, a[1] - y0],
    [dy, y1 - a[1]],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

/** The rectangle lies wholly inside the polygon (touching its boundary is inside). */
function rectInside(poly: readonly P[], x0: number, y0: number, x1: number, y1: number): boolean {
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return false;
  if (!insidePolygon(poly, (x0 + x1) / 2, (y0 + y1) / 2)) return false;
  for (let i = 0; i < poly.length; i++) {
    if (segmentTouchesBox(poly[i]!, poly[(i + 1) % poly.length]!, x0 + EPS, y0 + EPS, x1 - EPS, y1 - EPS)) return false;
  }
  return true;
}

/** Largest-area axis-aligned rectangle wholly inside `poly`: a coarse grid search, then exact side expansion. */
export function largestInscribedRect(
  poly: readonly P[],
  budgetMs: number = SEARCH_BUDGET_MS,
): { x0: number; y0: number; x1: number; y1: number } | null {
  if (poly.length > MAX_RING_VERTICES) return null;
  const deadline = Date.now() + budgetMs;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!(maxX - minX > 0) || !(maxY - minY > 0)) return null;
  const cw = (maxX - minX) / GRID;
  const ch = (maxY - minY) / GRID;
  const ok: boolean[][] = [];
  for (let r = 0; r < GRID; r++) {
    if (Date.now() > deadline) return null;
    const row: boolean[] = [];
    for (let c = 0; c < GRID; c++) row.push(rectInside(poly, minX + c * cw, minY + r * ch, minX + (c + 1) * cw, minY + (r + 1) * ch));
    ok.push(row);
  }
  const heights = new Array<number>(GRID).fill(0);
  let best = { area: 0, r0: 0, r1: 0, c0: 0, c1: 0 };
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) heights[c] = ok[r]![c] ? heights[c]! + 1 : 0;
    for (let c0 = 0; c0 < GRID; c0++) {
      let h = Infinity;
      for (let c1 = c0; c1 < GRID; c1++) {
        h = Math.min(h, heights[c1]!);
        if (h === 0) break;
        const area = h * (c1 - c0 + 1);
        if (area > best.area) best = { area, r0: r - h + 1, r1: r, c0, c1 };
      }
    }
  }
  if (best.area === 0) return null;
  let rect = { x0: minX + best.c0 * cw, y0: minY + best.r0 * ch, x1: minX + (best.c1 + 1) * cw, y1: minY + (best.r1 + 1) * ch };
  const grow = (side: "x0" | "x1" | "y0" | "y1") => {
    const dir = side === "x0" || side === "y0" ? -1 : 1;
    const limit = side === "x0" ? minX : side === "x1" ? maxX : side === "y0" ? minY : maxY;
    const room = Math.abs(limit - rect[side]);
    const tryAt = (d: number) => ({ ...rect, [side]: rect[side] + dir * d });
    const fits = (d: number) => {
      const t = tryAt(d);
      return rectInside(poly, t.x0, t.y0, t.x1, t.y1);
    };
    if (room <= 0) return;
    if (fits(room)) {
      rect = tryAt(room);
      return;
    }
    let lo = 0;
    let hi = room;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    rect = tryAt(lo);
  };
  for (let pass = 0; pass < 3; pass++) {
    for (const s of ["x1", "y1", "x0", "y0"] as const) {
      if (Date.now() > deadline) return null;
      grow(s);
    }
  }
  return rect;
}

const ceilTenth = (v: number) => Math.ceil(v * 10 - 1e-3) / 10;
const floorTenth = (v: number) => Math.floor(v * 10 + 1e-3) / 10;
const roundTenth = (v: number) => Math.round(v * 10) / 10;

export function computeEnvelopeDimensions(args: {
  /** The cleaned parcel ring the edge labelling indexes into. */
  cleanedRing: Ring;
  /** The envelope polygon, lng/lat. */
  envelopeRing: Ring;
  labeling: Pick<EdgeLabelingResult, "edges" | "signal">;
  /** Default `setbacks`. `whole_lot_no_setbacks_on_record` when `envelopeRing` is the parcel outline itself. */
  envelopeBasis?: EnvelopeBasis;
}): EnvelopeDimensions | null {
  const { cleanedRing, envelopeRing, labeling } = args;
  const envelopeBasis: EnvelopeBasis = args.envelopeBasis ?? ENVELOPE_BASIS_SETBACKS;
  if (labeling.signal !== "road") return null;
  if (cleanedRing.length > MAX_RING_VERTICES || envelopeRing.length > MAX_RING_VERTICES) return null;
  const proj = projectRing(cleanedRing);
  if (!proj) return null;
  const n = proj.points.length;
  let front: { len: number; dx: number; dy: number } | null = null;
  for (const e of labeling.edges) {
    if (e.label !== "front" || e.index < 0 || e.index >= n) continue;
    const a = proj.points[e.index]!;
    const b = proj.points[(e.index + 1) % n]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > 0 && (!front || len > front.len)) front = { len, dx: b.x - a.x, dy: b.y - a.y };
  }
  if (!front) return null;
  // Ring points are counter-clockwise, so the interior is on the LEFT of travel: travel runs front-left to
  // front-right for a person in the street facing the lot, and `inward` is travel rotated a quarter turn left.
  const ux = front.dx / front.len;
  const uy = front.dy / front.len;
  const vx = -uy;
  const vy = ux;
  const bearing = ((Math.atan2(ux, uy) * 180) / Math.PI + 360) % 360;

  // Envelope into the same metres frame (same origin and scale as the parcel ring), then into front-aligned feet.
  const open = envelopeRing.length > 1 &&
    envelopeRing[0]![0] === envelopeRing[envelopeRing.length - 1]![0] &&
    envelopeRing[0]![1] === envelopeRing[envelopeRing.length - 1]![1]
    ? envelopeRing.slice(0, -1)
    : envelopeRing;
  if (open.length < 3 || open.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return null;
  let pts: P[] = open.map(([lng, lat]) => {
    const mx = (lng - proj.originLng) * proj.mPerDegLng;
    const my = (lat - proj.originLat) * proj.mPerDegLat;
    return [metersToFeet(mx * ux + my * uy), metersToFeet(mx * vx + my * vy)];
  });
  let minX = Infinity;
  let minY = Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  }
  pts = pts.map(([x, y]) => [x - minX, y - minY]);
  // Counter-clockwise in the (right-handed) front frame, starting at the front-left extreme.
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 === 0) return null;
  if (area2 < 0) pts.reverse();
  let start = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    const s = pts[start]!;
    if (p[1] < s[1] - 1e-9 || (Math.abs(p[1] - s[1]) <= 1e-9 && p[0] < s[0])) start = i;
  }
  pts = [...pts.slice(start), ...pts.slice(0, start)];

  const rect = largestInscribedRect(pts);
  if (!rect) return null;
  // The reported rectangle is rounded INWARD (lower edge up, size down) so it still lies inside the polygon.
  const fx0 = ceilTenth(rect.x0);
  const fy0 = ceilTenth(rect.y0);
  const width = floorTenth(rect.x1 - fx0);
  const depth = floorTenth(rect.y1 - fy0);
  if (!(width > 0) || !(depth > 0)) return null;
  return {
    maxWidthFt: width,
    maxDepthFt: depth,
    frontEdgeBearingDeg: roundTenth(bearing),
    frontFacingBearingDeg: roundTenth((bearing + 90) % 360),
    polygonFt: pts.map(([x, y]) => [roundTenth(x), roundTenth(y)] as P),
    fitRectFt: { x0: fx0, y0: fy0, x1: roundTenth(fx0 + width), y1: roundTenth(fy0 + depth) },
    basis: envelopeBasis === ENVELOPE_BASIS_WHOLE_LOT ? ENVELOPE_DIMENSIONS_BASIS_WHOLE_LOT : ENVELOPE_DIMENSIONS_BASIS,
    envelopeBasis,
    ...(envelopeBasis === ENVELOPE_BASIS_WHOLE_LOT ? { label: ENVELOPE_LABEL_WHOLE_LOT } : {}),
    status: "modelled",
  };
}
