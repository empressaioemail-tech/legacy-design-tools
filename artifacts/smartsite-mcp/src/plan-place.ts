/**
 * Where a plan goes on a lot, and whether it fits there (Nick 12-29). One pure module, used by the server (place_my_plan) and
 * by the card (the same checks re-run live while the footprint is dragged or turned).
 *
 * Frame: feet, x east, y north, about the parcel anchor (the card's draw frame). A plan's own frame has its front facing south.
 *
 * What the fit means: every part (walls, porches, patios) lies inside the buildable area (the setback envelope, or the whole lot
 * when no setbacks are on record) and stays clear of every existing building by BUILDING_CLEARANCE_FT. No easement geometry is on
 * the record. No I/O.
 */

export type Pt = [number, number];
export type Part = { name: string; ringFt: Pt[] };
export type Building = { id: string; ringFt: Pt[] };

export type FitBasis = "setbacks" | "whole_lot_no_setbacks_on_record" | "lot_lines";

export type PlanSite = {
  lot: Pt[];
  /** What the plan must sit inside. */
  area: Pt[];
  basis: FitBasis;
  /** Why only the lot lines were used (basis lot_lines): setbacks exist but could not be drawn, or nothing could be read. */
  lotLinesWhy: "not_drawn" | "not_read" | null;
  buildings: Building[];
  buildingsKnown: boolean;
  /** Street front edges of the lot, from the property record. Empty when none is on record. */
  fronts: Array<[Pt, Pt]>;
  /** A parcel-wide flood statement, when the record shows hazard. */
  flood: string | null;
};

export const BUILDING_CLEARANCE_FT = 5;
export const PLAN_FIT_NOT_ALLOWED = "Fits is not the same as allowed. Check with the city or county before you build.";
export const SAVE_TO_KEEP = "Save this property to keep the plan here.";
const EDGE_TOLERANCE_FT = 0.1;

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

/** -180 < deg <= 180, one decimal. */
export function normalizeDeg(deg: number): number {
  let d = deg % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return round(d, 1);
}

const rotate = ([x, y]: Pt, deg: number): Pt => {
  const a = (deg * Math.PI) / 180;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
};

/** The outline turned by rotationDeg (counter-clockwise) and moved to centerFt. */
export function placeRing(planRingFt: Pt[], centerFt: { x: number; y: number }, rotationDeg: number): Pt[] {
  return planRingFt.map((p) => {
    const [x, y] = rotate(p, rotationDeg);
    return [round(centerFt.x + x, 2), round(centerFt.y + y, 2)] as Pt;
  });
}

export const placeParts = (parts: Part[], center: { x: number; y: number }, turnDeg: number): Part[] =>
  parts.map((p) => ({ name: p.name, ringFt: placeRing(p.ringFt, center, turnDeg) }));

export function bounds(pts: Pt[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

const edges = (ring: Pt[]) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const);

function distanceToEdge(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

const onBoundary = (p: Pt, ring: Pt[]) => edges(ring).some(([a, b]) => distanceToEdge(p, a, b) <= EDGE_TOLERANCE_FT);

export function inside(p: Pt, ring: Pt[]): boolean {
  let hit = false;
  for (const [a, b] of edges(ring)) {
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) hit = !hit;
  }
  return hit;
}

/**
 * The part lies wholly in the area (touching the line is inside). Each edge of the part is cut where the area's corners meet it
 * and where it crosses the area's edges; the middle of every piece must be in the area.
 */
export function within(part: Pt[], area: Pt[]): boolean {
  const ok = (p: Pt) => onBoundary(p, area) || inside(p, area);
  for (const [a, b] of edges(part)) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    const cuts = [0, 1];
    for (const [c, d] of edges(area)) {
      const den = dx * (d[1] - c[1]) - dy * (d[0] - c[0]);
      if (den) cuts.push(((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den);
      if (len) cuts.push(((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / len);
    }
    const t = cuts.filter((x) => x >= 0 && x <= 1).sort((x, y) => x - y);
    if (!ok(a)) return false;
    for (let i = 1; i < t.length; i++) {
      const m = (t[i - 1]! + t[i]!) / 2;
      if (!ok([a[0] + m * dx, a[1] + m * dy])) return false;
    }
  }
  return true;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const crosses = (a: Pt, b: Pt, c: Pt, d: Pt) => cross(c, d, a) * cross(c, d, b) < 0 && cross(a, b, c) * cross(a, b, d) < 0;

/** The two shapes overlap, or come closer than clearanceFt. */
export function tooClose(a: Pt[], b: Pt[], clearanceFt: number): boolean {
  const ba = bounds(a);
  const bb = bounds(b);
  const gap = clearanceFt - 1e-6;
  if (ba.minX >= bb.maxX + gap || bb.minX >= ba.maxX + gap || ba.minY >= bb.maxY + gap || bb.minY >= ba.maxY + gap) return false;
  if (a.some((p) => inside(p, b)) || b.some((p) => inside(p, a))) return true;
  for (const [p, q] of edges(a)) {
    for (const [r, s] of edges(b)) {
      if (crosses(p, q, r, s)) return true;
      if (Math.min(distanceToEdge(p, r, s), distanceToEdge(q, r, s), distanceToEdge(r, p, q), distanceToEdge(s, p, q)) < gap) return true;
    }
  }
  return false;
}

export type Placement = { fits: boolean; outside: string[]; hits: string[] };

/** Every part (already placed) against the area and the buildings. */
export function checkPlacement(site: PlanSite, placed: Part[]): Placement {
  const outside = placed.filter((p) => !within(p.ringFt, site.area)).map((p) => p.name);
  const hits = placed.filter((p) => site.buildings.some((b) => tooClose(p.ringFt, b.ringFt, BUILDING_CLEARANCE_FT))).map((p) => p.name);
  return { fits: outside.length === 0 && hits.length === 0, outside, hits };
}

/* ---------- the street ---------- */

/** The turn that faces a plan's front at the lot's longest street front edge; null when no front edge is on record. */
export function streetTurn(site: Pick<PlanSite, "fronts" | "lot">): number | null {
  let best: [Pt, Pt] | null = null;
  let len = 0;
  for (const [a, b] of site.fronts) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > len) {
      len = l;
      best = [a, b];
    }
  }
  if (!best || len === 0) return null;
  const [a, b] = best;
  const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let n: Pt = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
  // The outward side of the edge is the street: a short step along it leaves the lot.
  if (site.lot.length >= 3 && inside([mid[0] + n[0] * 0.5, mid[1] + n[1] * 0.5], site.lot)) n = [-n[0], -n[1]];
  return normalizeDeg((Math.atan2(n[1], n[0]) * 180) / Math.PI + 90);
}

/** The turn, between -45 and 45 degrees, that squares a building to the area's longest side. */
export function squareTurn(area: Pt[]): number {
  let best = 0;
  let angle = 0;
  for (const [a, b] of edges(area)) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > best) {
      best = len;
      angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    }
  }
  const t = ((angle % 90) + 90) % 90;
  return round(t > 45 ? t - 90 : t, 1);
}

/* ---------- the starting spot ---------- */

const centroidOf = (ring: Pt[]): Pt => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
const areaOf = (ring: Pt[]) => Math.abs(edges(ring).reduce((s, [a, b]) => s + a[0] * b[1] - b[0] * a[1], 0)) / 2;

/** The buildings standing on this lot (a neighbour's building that only reaches over the line is an obstacle, not "the building"). */
export function buildingsOnLot(site: Pick<PlanSite, "lot" | "buildings">): Building[] {
  return site.buildings.filter((b) => inside(centroidOf(b.ringFt), site.lot));
}

function mainBuilding(site: PlanSite): Building | null {
  const on = buildingsOnLot(site);
  return on.find((b) => b.id === "primary") ?? [...on].sort((a, b) => areaOf(b.ringFt) - areaOf(a.ringFt))[0] ?? null;
}

export type SpotWhere = "front_setback" | "behind" | "beside" | "in_front" | "none";
export type Spot = {
  center: { x: number; y: number };
  turnDeg: number;
  fits: boolean;
  where: SpotWhere;
  /** True when the front could not face the street and the plan was turned to fit. */
  turned: boolean;
};

const STEPS = 150;

function axis(from: number, to: number, extra: number): number[] {
  const step = Math.max(0.5, (to - from) / STEPS);
  const out: number[] = [];
  for (let v = from; v < to; v += step) out.push(v);
  out.push(to);
  if (extra > from && extra < to) out.push(extra);
  return out;
}

/**
 * The best spot for the plan's parts (in the plan's own frame, front south).
 *
 * Bare lot: the main house, front to the street, on the front setback line, centred in the buildable width.
 * A lot with a building: behind it (the side away from the street) at the back of the buildable area; else beside it; else in
 * front of it. turnDeg fixes the turn; left out, the front faces the street, and other turns are tried only if that does not fit.
 */
export function findSpot(site: PlanSite, parts: Part[], opts: { turnDeg?: number } = {}): Spot {
  const street = streetTurn(site);
  const base = street ?? squareTurn(site.area);
  const turns = opts.turnDeg !== undefined ? [normalizeDeg(opts.turnDeg)] : [...new Set([0, 90, -90, 180].map((d) => normalizeDeg(base + d)))];
  // Work with the street below (south): every shape turned back by the base turn.
  const back = (r: Pt[]) => r.map((p) => rotate(p, -base));
  const world: PlanSite = {
    ...site,
    lot: back(site.lot),
    area: back(site.area),
    buildings: site.buildings.map((b) => ({ id: b.id, ringFt: back(b.ringFt) })),
  };
  const room = bounds(world.area);
  const main = mainBuilding(world);
  const house = main ? bounds(main.ringFt) : null;
  const wantX = house ? (house.minX + house.maxX) / 2 : (room.minX + room.maxX) / 2;
  const finish = (c: { x: number; y: number }, rel: number, where: SpotWhere, fits: boolean): Spot => {
    const [x, y] = rotate([c.x, c.y], base);
    const turnDeg = normalizeDeg(base + rel);
    return { center: { x: round(x, 1), y: round(y, 1) }, turnDeg, fits, where, turned: fits && opts.turnDeg === undefined && rel !== 0 };
  };

  for (const turn of turns) {
    const rel = normalizeDeg(turn - base);
    const shaped = parts.map((p) => ({ name: p.name, ringFt: p.ringFt.map((q) => rotate(q, rel)) }));
    const box = bounds(shaped.flatMap((p) => p.ringFt));
    // Centre positions that keep the plan's box inside the area's box.
    const x0 = room.minX - box.minX;
    const x1 = room.maxX - box.maxX;
    const y0 = room.minY - box.minY;
    const y1 = room.maxY - box.maxY;
    if (x1 < x0 - EDGE_TOLERANCE_FT || y1 < y0 - EDGE_TOLERANCE_FT) continue;
    const midX = wantX - (box.minX + box.maxX) / 2;
    const xs = axis(x0, Math.max(x0, x1), midX).sort((a, b) => Math.abs(a - midX) - Math.abs(b - midX));
    const ys = axis(y0, Math.max(y0, y1), y0);
    const tiers: Array<{ where: SpotWhere; rows: number[] }> = house
      ? [
          { where: "behind", rows: ys.filter((y) => y + box.minY >= house.maxY).sort((a, b) => b - a) },
          { where: "beside", rows: ys.filter((y) => y + box.maxY > house.minY).sort((a, b) => b - a) },
          { where: "in_front", rows: [...ys].sort((a, b) => b - a) },
        ]
      : [{ where: "front_setback", rows: [...ys].sort((a, b) => a - b) }];
    for (const tier of tiers) {
      for (const y of tier.rows) {
        for (const x of xs) {
          const placed = shaped.map((p) => ({ name: p.name, ringFt: p.ringFt.map(([px, py]) => [px + x, py + y] as Pt) }));
          if (checkPlacement(world, placed).fits) return finish({ x, y }, rel, tier.where, true);
        }
      }
    }
  }

  // Nothing fits: draw it where it would go (behind the building, else the middle of the area) so the person sees why.
  const rel = opts.turnDeg !== undefined ? normalizeDeg(opts.turnDeg - base) : 0;
  const box = bounds(parts.flatMap((p) => p.ringFt.map((q) => rotate(q, rel))));
  const x = wantX - (box.minX + box.maxX) / 2;
  const y = house ? house.maxY + BUILDING_CLEARANCE_FT - box.minY : (room.minY + room.maxY) / 2 - (box.minY + box.maxY) / 2;
  return finish({ x, y }, rel, "none", false);
}

/* ---------- words ---------- */

const feetNumber = (ft: number) => {
  const inches = Math.round(ft * 12);
  return inches % 12 === 0 ? String(inches / 12) : `${Math.floor(inches / 12)}'-${inches % 12}"`;
};
/** "32 by 28 ft". */
export const planSize = (widthFt: number, depthFt: number) => `${feetNumber(widthFt)} by ${feetNumber(depthFt)} ft`;

const LINE_WORD: Record<FitBasis, string> = { setbacks: "setbacks", whole_lot_no_setbacks_on_record: "lot lines", lot_lines: "lot lines" };

/** One plain sentence for a lot with no spot at all. */
export function noSpotSentence(site: PlanSite, widthFt: number, depthFt: number, hasExtras: boolean): string {
  const size = `${planSize(widthFt, depthFt)} spot${hasExtras ? " with its porches and patios" : ""}`;
  return buildingsOnLot(site).length
    ? `The existing building and ${LINE_WORD[site.basis]} leave no ${size}.`
    : `The ${LINE_WORD[site.basis]} leave no ${size} on this lot.`;
}

/** What the fit was checked against, and what was not. Said once, under the fit line. */
export function checkedWords(site: PlanSite): string {
  return [
    site.basis === "whole_lot_no_setbacks_on_record" ? "Setbacks are not on record for this lot." : "",
    site.lotLinesWhy === "not_drawn" ? "Setbacks could not be drawn for this lot, so only the lot lines were checked." : "",
    site.lotLinesWhy === "not_read" ? "Setbacks and existing buildings could not be read just now, so only the lot lines were checked." : "",
    !site.buildingsKnown && site.lotLinesWhy !== "not_read" ? "Existing buildings are not on record for this lot." : "",
    site.flood ? `The record shows flood hazard on this lot (${site.flood}); where it falls on the lot is not checked.` : "",
    "Easements were not checked.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The fit line for the spot drawn. */
export function fitLine(site: PlanSite, r: Placement): string {
  const inside_ = site.basis === "setbacks" ? "inside the setbacks" : site.basis === "lot_lines" ? "inside the lot lines" : "inside the lot";
  if (r.fits) return `It fits ${inside_}${buildingsOnLot(site).length ? " and clear of the existing building" : ""} at this spot.`;
  const list = (names: string[]) => `the ${names.join(" and the ")}`;
  const why = [
    r.outside.length ? `${list(r.outside)} ${r.outside.length > 1 ? "cross" : "crosses"} outside the ${site.basis === "setbacks" ? "setbacks" : "lot"}` : "",
    r.hits.length ? `${list(r.hits)} ${r.hits.length > 1 ? "are" : "is"} on or within ${BUILDING_CLEARANCE_FT} ft of an existing building` : "",
  ].filter(Boolean);
  return `It does not fit at this spot: ${why.join(", and ")}.`;
}
