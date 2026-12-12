/**
 * Corner-side edges from the property-boundary-edge atoms.
 *
 * WHAT WAS WRONG. The modelled envelope labels its edges with `labelEdges`,
 * which finds a corner lot only when a second NAMED street (OpenStreetMap)
 * adjoins the parcel. The card's edge list (property-boundary-edge atoms)
 * labels edges by a different rule: an unnamed gravel road is a ROW edge and
 * its role is `side_corner`. So on 48021:32342 the card said the north edge
 * was `side_corner` (corner setback 20) while the envelope labelled the same
 * edge `side` and insetted it 10 ft; the card then stated a width from that
 * polygon. The per-edge setback code (`insetFeetForLabeling`) was right: a
 * `side_corner` label already gets `side_corner_ft`. The labeling was wrong.
 *
 * THE RULE. An edge the atoms record as `side_corner` is a corner edge for the
 * envelope too. This module only PROMOTES an edge the labeler called `side` to
 * `side_corner`. It never touches front or rear, never demotes, and never
 * invents a corner: it needs an atom edge with role `side_corner` that matches
 * the ring edge by geometry. No match, or no atoms, leaves the labeling as it
 * was. Whether the promoted edge then gets a corner value or the not-specified
 * fallback is `insetFeetForLabeling`'s existing, documented decision.
 */

import type { EdgeLabelingResult } from "./edgeLabeling";
import { projectRing, type Ring } from "./geometry";

/** The slice of a boundary-edge atom this module reads. */
export type CornerAtomEdge = {
  role: string | null;
  /** `interior.edgeEndpoints`: [[x,y],[x,y]] in local metres, or anything else (ignored). */
  edgeEndpoints: unknown;
};

/** A ring edge matches an atom edge when its midpoint is this close to the atom segment. */
const MATCH_MAX_M = 10;
/** And when the two run within this many degrees of parallel. */
const MATCH_MIN_ABS_COS = Math.cos((15 * Math.PI) / 180);

type XY = { x: number; y: number };
type Seg = { a: XY; b: XY; role: string | null };

function parseSeg(edge: CornerAtomEdge): Seg | null {
  const raw = edge.edgeEndpoints;
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [p, q] = raw as unknown[];
  if (!Array.isArray(p) || !Array.isArray(q)) return null;
  const nums = [p[0], p[1], q[0], q[1]];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return {
    a: { x: p[0] as number, y: p[1] as number },
    b: { x: q[0] as number, y: q[1] as number },
    role: edge.role,
  };
}

function distToSeg(p: XY, s: Seg): number {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / len2));
  return Math.hypot(p.x - (s.a.x + t * dx), p.y - (s.a.y + t * dy));
}

/**
 * Promote `side` edges the atoms record as `side_corner`. Returns the same
 * labeling object when nothing changed, else a copy.
 */
export function promoteCornerFromBoundaryEdges(
  labeling: EdgeLabelingResult,
  cleanedRing: Ring,
  atomEdges: ReadonlyArray<CornerAtomEdge> | null | undefined,
): EdgeLabelingResult {
  if (!atomEdges || atomEdges.length === 0) return labeling;
  if (!atomEdges.some((e) => e.role === "side_corner")) return labeling;
  const segs = atomEdges.map(parseSeg).filter((s): s is Seg => s !== null);
  if (segs.length < 3 || !segs.some((s) => s.role === "side_corner")) return labeling;
  const proj = projectRing(cleanedRing);
  if (!proj || proj.points.length !== labeling.edges.length) return labeling;
  const pts = proj.points;

  // The atoms' frame and the ring's frame share a scale and axes but not an
  // origin (each is its own vertex mean, after its own cleaning). Align means.
  const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
  const ringMean: XY = { x: mean(pts.map((p) => p.x)), y: mean(pts.map((p) => p.y)) };
  const atomPts = segs.flatMap((s) => [s.a, s.b]);
  const atomMean: XY = { x: mean(atomPts.map((p) => p.x)), y: mean(atomPts.map((p) => p.y)) };
  const shift: XY = { x: ringMean.x - atomMean.x, y: ringMean.y - atomMean.y };
  const placed: Seg[] = segs.map((s) => ({
    role: s.role,
    a: { x: s.a.x + shift.x, y: s.a.y + shift.y },
    b: { x: s.b.x + shift.x, y: s.b.y + shift.y },
  }));

  let promoted = 0;
  const edges = labeling.edges.map((e, i) => {
    if (e.label !== "side") return e;
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) return e;
    const mid: XY = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // The nearest roughly-parallel atom edge decides, whatever its role: an
    // adjacent side edge must not lose to a corner edge on the far side.
    let best: { d: number; role: string | null } | null = null;
    for (const s of placed) {
      const sl = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      if (sl === 0) continue;
      const cos = Math.abs(((b.x - a.x) * (s.b.x - s.a.x) + (b.y - a.y) * (s.b.y - s.a.y)) / (len * sl));
      if (cos < MATCH_MIN_ABS_COS) continue;
      const d = distToSeg(mid, s);
      if (d <= MATCH_MAX_M && (!best || d < best.d)) best = { d, role: s.role };
    }
    if (best?.role !== "side_corner") return e;
    promoted++;
    return { ...e, label: "side_corner" as const };
  });
  if (promoted === 0) return labeling;

  const { cornerUnresolved: _dropped, ...rest } = labeling;
  return {
    ...rest,
    edges,
    cornerLot: true,
    note:
      labeling.note.replace(/\.$/, "") +
      ". Corner lot: the property-boundary-edge record marks a street-side edge; corner-side setback applied there.",
  };
}
