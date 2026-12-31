/**
 * Where a plan goes on a lot, and whether it fits there (Nick 12-29). One pure module, used by the server (place_my_plan) and
 * by the card (the same checks re-run live while the footprint is dragged or turned).
 *
 * Frame: feet, x east, y north, about the parcel anchor (the card's draw frame). A plan's own frame has its front facing south.
 *
 * What the fit means: every part (walls, porches, patios) lies inside the buildable area (the setback envelope, or the whole lot
 * when no setbacks are on record), stays clear of every existing building by BUILDING_CLEARANCE_FT and, where the line is mapped,
 * of a pipeline by PIPELINE_BUFFER_FT. No easement geometry is on the record. No I/O.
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
  /** Street front edges of the lot, from the property record, else from the road centreline by the lot. Empty when neither. */
  fronts: Array<[Pt, Pt]>;
  /** Which of those two the fronts are; null or absent when there are none or it was not said. */
  frontsSource?: "record" | "osm_road" | null;
  /** A parcel-wide flood statement, when the record shows hazard. */
  flood: string | null;
  /** FEMA high-risk areas around the lot (frame feet), when they could be read. Placement stays out of them. */
  floodRings?: Pt[][];
  /** The setback distances on record, in words ("front 25 ft, side 5 ft"). */
  setbackWords?: string | null;
  /** Easements on record. Their location is not mapped, so they are never checked. */
  easements?: { state: "on_record" | "none_on_record" | "unknown"; count: number } | null;
  pipeline?: PipelineSite | null;
};

/**
 * near: a line is recorded within the record's search distance; nearestFt is from the lot itself (0: on or across it).
 * lines: the line where it is mapped (frame feet), else empty.
 */
export type PipelineSite = { state: "near" | "none" | "unknown"; nearestFt: number | null; searchFt: number | null; lines: Pt[][] };

export const BUILDING_CLEARANCE_FT = 5;
/** Keep-out each side of a pipeline line. */
export const PIPELINE_BUFFER_FT = 25;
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

export type Placement = { fits: boolean; outside: string[]; hits: string[]; onPipeline?: string[] };

const lineSegments = (line: Pt[]) => line.slice(1).map((b, i) => [line[i]!, b] as const);

/** Feet from a shape to an open line; 0 where they cross. */
export function lineDistanceFt(ring: Pt[], line: Pt[]): number {
  let best = Infinity;
  for (const [c, d] of lineSegments(line)) {
    if (inside(c, ring) || inside(d, ring)) return 0;
    for (const [a, b] of edges(ring)) {
      if (crosses(a, b, c, d)) return 0;
      best = Math.min(best, distanceToEdge(a, c, d), distanceToEdge(c, a, b), distanceToEdge(d, a, b));
    }
  }
  return best;
}

/** Feet between two shapes; 0 where they touch or overlap. */
export function ringDistanceFt(a: Pt[], b: Pt[]): number {
  if (a.some((p) => inside(p, b)) || b.some((p) => inside(p, a))) return 0;
  let best = Infinity;
  for (const [p, q] of edges(a)) {
    for (const [r, s] of edges(b)) {
      if (crosses(p, q, r, s)) return 0;
      best = Math.min(best, distanceToEdge(p, r, s), distanceToEdge(r, p, q));
    }
  }
  return best;
}

/** Feet from the placed plan to the nearest building; null with no buildings. */
export function nearestBuildingFt(site: Pick<PlanSite, "buildings">, placed: Part[]): number | null {
  if (!site.buildings.length) return null;
  return Math.min(...placed.flatMap((p) => site.buildings.map((b) => ringDistanceFt(p.ringFt, b.ringFt))));
}

/** Feet from the placed plan to the nearest lot line. */
export function nearestLotLineFt(site: Pick<PlanSite, "lot">, placed: Part[]): number {
  let best = Infinity;
  for (const p of placed) {
    for (const [a, b] of edges(p.ringFt)) {
      for (const [c, d] of edges(site.lot)) {
        if (crosses(a, b, c, d)) return 0;
        best = Math.min(best, distanceToEdge(a, c, d), distanceToEdge(c, a, b));
      }
    }
  }
  return best;
}

/** Every part (already placed) against the area and the buildings. */
export function checkPlacement(site: PlanSite, placed: Part[]): Placement {
  const outside = placed.filter((p) => !within(p.ringFt, site.area)).map((p) => p.name);
  const hits = placed.filter((p) => site.buildings.some((b) => tooClose(p.ringFt, b.ringFt, BUILDING_CLEARANCE_FT))).map((p) => p.name);
  const lines = site.pipeline?.lines ?? [];
  const onPipeline = lines.length
    ? placed.filter((p) => lines.some((l) => lineDistanceFt(p.ringFt, l) < PIPELINE_BUFFER_FT)).map((p) => p.name)
    : [];
  return { fits: outside.length === 0 && hits.length === 0 && onPipeline.length === 0, outside, hits, ...(onPipeline.length ? { onPipeline } : {}) };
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
  if (site.lot.length >= 3) {
    const step = (k: number): Pt => [mid[0] + n[0] * k, mid[1] + n[1] * k];
    if (inside(step(0.5), site.lot)) n = [-n[0], -n[1]];
    else if (!inside(step(-0.5), site.lot)) {
      // The edge is a chord that runs outside the outline: the street is the side away from the middle of the lot.
      const c = centroidOf(site.lot);
      if ((mid[0] - c[0]) * n[0] + (mid[1] - c[1]) * n[1] < 0) n = [-n[0], -n[1]];
    }
  }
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

/** A footprint smaller than this is taken for a shed or garage when looking for the house by the street. */
const HOUSE_MIN_SQFT = 800;

/**
 * The main building: with a street front on record, the house-sized building nearest it (a barn at the back can be bigger than
 * the house); else the record's primary footprint, else the largest.
 */
function mainBuilding(site: Pick<PlanSite, "lot" | "buildings" | "fronts">): Building | null {
  const on = buildingsOnLot(site);
  const bySize = [...on].sort((a, b) => areaOf(b.ringFt) - areaOf(a.ringFt));
  if (!site.fronts.length) return on.find((b) => b.id === "primary") ?? bySize[0] ?? null;
  const toStreet = (b: Building) => Math.min(...site.fronts.map(([p, q]) => distanceToEdge(centroidOf(b.ringFt), p, q)));
  const houses = bySize.filter((b, i) => i === 0 || areaOf(b.ringFt) >= HOUSE_MIN_SQFT);
  return houses.sort((a, b) => toStreet(a) - toStreet(b))[0] ?? null;
}

export type SpotWhere = "front_setback" | "between" | "behind" | "beside" | "in_front" | "none";
export type Spot = {
  center: { x: number; y: number };
  turnDeg: number;
  fits: boolean;
  where: SpotWhere;
  /** True when the front could not face the street and the plan was turned to fit. */
  turned: boolean;
};
/** A ranked place for the plan, with one plain reason. */
export type Candidate = Spot & { reason: string; slopePct: number | null };

/** The ground at a point of the frame, when a terrain model is at hand. */
export type Ground = (xFt: number, yFt: number) => { slopePct: number; elevFt: number } | null;

export type SpotIntent = "between" | "road" | "behind" | "beside";

export function parseIntent(hint: unknown): SpotIntent | null {
  if (typeof hint !== "string") return null;
  const t = hint.toLowerCase();
  if (/\bbetween\b/.test(t)) return "between";
  if (/\b(behind|back ?yard|rear)\b/.test(t)) return "behind";
  if (/\b(beside|next to|side of)\b/.test(t)) return "beside";
  if (/\b(road|street|front)\b/.test(t)) return "road";
  return null;
}

type FindOpts = { turnDeg?: number; intent?: SpotIntent | null; ground?: Ground | null };

const STEPS = 150;
/** How far from the existing buildings the plan is looked for before the whole lot is. */
const NEAR_FT = 200;
/** The separation from an existing building that is preferred. */
const APART_MIN_FT = 20;
const APART_MAX_FT = 60;
/** Ground steeper than this ranks behind ground that is not. */
const STEEP_PCT = 10;
/** Candidates are at least this far from one another. */
const DISTINCT_FT = 40;

function axis(from: number, to: number, step: number, extra: number): number[] {
  const out: number[] = [];
  for (let v = from; v < to; v += step) out.push(v);
  out.push(to);
  if (extra > from && extra < to) out.push(extra);
  return out;
}

/** The average slope and height under a placed plan (world frame), or null. */
export function groundUnder(ground: Ground | null | undefined, rings: Pt[][]): { slopePct: number; elevFt: number } | null {
  if (!ground || !rings.length) return null;
  const all = rings.flat();
  const b = bounds(all);
  const samples = [...rings[0]!, [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2] as Pt].map(([x, y]) => ground(x, y));
  const got = samples.filter((g): g is { slopePct: number; elevFt: number } => g !== null);
  if (!got.length) return null;
  return { slopePct: got.reduce((s, g) => s + g.slopePct, 0) / got.length, elevFt: got.reduce((s, g) => s + g.elevFt, 0) / got.length };
}

type Scored = { x: number; y: number; where: SpotWhere; score: number; near: number; slopePct: number | null; flood: boolean };

/**
 * Up to three ranked places for the plan's parts (in the plan's own frame, front south), best first. Empty when nothing fits.
 *
 * Bare lot: the front to the street, on the front setback line, centred in the buildable width, then either side of centre.
 * A lot with buildings: near them. Behind the main one (the side away from the street, near it) when it fits there, else between
 * two of them, else beside it, else in front (Nick 12-30); a hint moves one of these first. Asked for behind, no spot on the
 * street side of the main building is offered at all. With no street front known "behind" is not known, so the score alone ranks. Spots close to a building, not against a lot line, flatter,
 * higher and out of the flood area score better. turnDeg fixes the turn; left out, the front faces the street, and other turns
 * are tried only if that does not fit.
 */
export function findCandidates(site: PlanSite, parts: Part[], opts: FindOpts = {}): Candidate[] {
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
    fronts: site.fronts.map(([a, b]) => back([a, b]) as [Pt, Pt]),
    floodRings: (site.floodRings ?? []).map(back),
    pipeline: site.pipeline ? { ...site.pipeline, lines: site.pipeline.lines.map(back) } : null,
  };
  const ground: Ground | null = opts.ground ? (x, y) => opts.ground!(...rotate([x, y], base)) : null;
  const room = bounds(world.area);
  const on = buildingsOnLot(world);
  const main = mainBuilding(world);
  const house = main ? bounds(main.ringFt) : null;
  const mid = (r: Pt[]): Pt => {
    const b = bounds(r);
    return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  };
  const houseMid = main ? mid(main.ringFt) : null;
  // The building the plan could go between the main one and.
  const other = houseMid
    ? on
        .filter((b) => b !== main)
        .map((b) => ({ at: mid(b.ringFt), d: Math.hypot(mid(b.ringFt)[0] - houseMid[0], mid(b.ringFt)[1] - houseMid[1]) }))
        .filter((b) => b.d <= 300)
        .sort((a, b) => a.d - b.d)[0]?.at ?? null
    : null;
  const roadFt = (c: Pt) => (world.fronts.length ? Math.min(...world.fronts.map(([a, b]) => distanceToEdge(c, a, b))) : c[1] - room.minY);

  const out = (c: Scored, rel: number): Candidate => {
    const [x, y] = rotate([c.x, c.y], base);
    return {
      center: { x: round(x, 1), y: round(y, 1) },
      turnDeg: normalizeDeg(base + rel),
      fits: true,
      where: c.where,
      turned: opts.turnDeg === undefined && rel !== 0,
      slopePct: c.slopePct === null ? null : round(c.slopePct, 0),
      reason: reasonFor(c, on.length, street !== null),
    };
  };

  for (const turn of turns) {
    const rel = normalizeDeg(turn - base);
    const shaped = parts.map((p) => ({ name: p.name, ringFt: p.ringFt.map((q) => rotate(q, rel)) }));
    const box = bounds(shaped.flatMap((p) => p.ringFt));
    // Centre positions that keep the plan's box inside the area's box.
    const x0 = room.minX - box.minX;
    const x1 = Math.max(x0, room.maxX - box.maxX);
    const y0 = room.minY - box.minY;
    const y1 = Math.max(y0, room.maxY - box.maxY);
    if (room.maxX - box.maxX < x0 - EDGE_TOLERANCE_FT || room.maxY - box.maxY < y0 - EDGE_TOLERANCE_FT) continue;
    const at = (x: number, y: number) => shaped.map((p) => ({ name: p.name, ringFt: p.ringFt.map(([px, py]) => [px + x, py + y] as Pt) }));
    const scored = (x: number, y: number, where: SpotWhere | null): Scored | null => {
      const centre: Pt = [x + (box.minX + box.maxX) / 2, y + (box.minY + box.maxY) / 2];
      // Asked for behind the house: never between the house and the street.
      if (opts.intent === "behind" && street !== null && houseMid && centre[1] < houseMid[1]) return null;
      const placed = at(x, y);
      if (!checkPlacement(world, placed).fits) return null;
      const near = nearestBuildingFt(world, placed) ?? Infinity;
      const under = groundUnder(ground, placed.map((p) => p.ringFt));
      const flood = (world.floodRings ?? []).some((f) => placed.some((p) => tooClose(p.ringFt, f, 0)));
      let tier: SpotWhere = where ?? "in_front";
      let shape = 0;
      if (!where && house && houseMid) {
        const spansX = x + box.maxX >= house.minX - 60 && x + box.minX <= house.maxX + 60;
        const between = other ? betweenness(centre, houseMid, other) : null;
        if (y + box.minY >= house.maxY && spansX) {
          tier = "behind";
          shape = Math.abs(centre[0] - houseMid[0]) * 0.4;
        } else if (between && between.t >= 0.2 && between.t <= 0.8 && between.offFt <= 50 && centre[1] >= house.minY) {
          tier = "between";
          shape = between.offFt + Math.abs(between.t - 0.5) * 40;
        } else if (y + box.maxY > house.minY && y + box.minY < house.maxY) {
          tier = "beside";
          shape = Math.abs(centre[1] - houseMid[1]) * 0.4;
        } else if (opts.intent === "behind" && y + box.minY >= house.maxY) {
          // Behind, but well off to one side.
          tier = "behind";
          shape = Math.abs(centre[0] - houseMid[0]) * 0.4;
        }
      }
      let score = shape;
      if (Number.isFinite(near)) {
        score += near < APART_MIN_FT ? (APART_MIN_FT - near) * 3 : near > APART_MAX_FT ? (near - APART_MAX_FT) * 1.5 : 0;
        score += near * 0.1;
      }
      const lineGap = nearestLotLineFt(world, placed);
      if (house && lineGap < 15) score += (15 - lineGap) * 2;
      score += roadFt(centre) * (opts.intent === "road" ? 1.5 : 0.05);
      if (under) score += under.slopePct * 4 - under.elevFt * 0.3;
      if (flood) score += 10_000;
      if (pipelineClearance(world, placed) === "may_be_within") score += 500;
      return { x, y, where: tier, score, near, slopePct: under?.slopePct ?? null, flood };
    };

    const found: Scored[] = [];
    if (house) {
      const all = bounds(on.flatMap((b) => b.ringFt));
      for (const reach of [NEAR_FT, Infinity]) {
        const ax = Math.max(x0, all.minX - reach);
        const bx = Math.min(x1, all.maxX + reach);
        const ay = Math.max(y0, all.minY - reach);
        const by = Math.min(y1, all.maxY + reach);
        if (bx < ax || by < ay) continue;
        const step = Math.max(reach === Infinity ? 0.5 : 4, (bx - ax) / STEPS, (by - ay) / STEPS);
        for (const y of axis(ay, by, step, y0)) {
          for (const x of axis(ax, bx, step, (houseMid![0]) - (box.minX + box.maxX) / 2)) {
            const s = scored(x, y, null);
            if (s) found.push(s);
          }
        }
        if (found.length) break;
      }
    } else {
      // The front setback line: the lowest row that fits, centred, then either side of centre.
      const midX = (room.minX + room.maxX) / 2 - (box.minX + box.maxX) / 2;
      const step = Math.max(0.5, (x1 - x0) / STEPS);
      const xs = axis(x0, x1, step, midX).sort((a, b) => Math.abs(a - midX) - Math.abs(b - midX));
      for (const y of axis(y0, y1, Math.max(0.5, (y1 - y0) / STEPS), y0)) {
        for (const x of xs) {
          const s = scored(x, y, "front_setback");
          if (s) found.push({ ...s, score: Math.abs(x - midX) });
        }
        if (found.length) break;
      }
    }
    if (!found.length) continue;

    found.sort((a, b) => a.score - b.score);
    const picks: Scored[] = [];
    const add = (c: Scored | undefined) => {
      if (c && picks.length < 3 && picks.every((p) => Math.hypot(p.x - c.x, p.y - c.y) >= DISTINCT_FT)) picks.push(c);
    };
    if (house) {
      const order: SpotWhere[] = street === null ? [] : ["behind", "between", "beside", "in_front"];
      const first: SpotWhere | null = opts.intent === "behind" || opts.intent === "beside" || opts.intent === "between" ? opts.intent : null;
      // Near the road: score alone decides (the road weighs heavily in it).
      if (opts.intent === "road") add(found[0]);
      for (const where of first ? [first, ...order.filter((w) => w !== first)] : order) add(found.find((s) => s.where === where && !s.flood));
    }
    for (const s of found) add(s);
    // Steep ground ranks after ground that is not, whatever kind of spot it is.
    const steep = (c: Scored) => (c.slopePct !== null && c.slopePct > STEEP_PCT ? 1 : 0);
    picks.sort((a, b) => steep(a) - steep(b));
    return picks.map((c) => out(c, rel));
  }
  return [];
}

/** Where a point sits along the segment from a to b (0 to 1) and how far off it. */
function betweenness(p: Pt, a: Pt, b: Pt): { t: number; offFt: number } | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  if (!len) return null;
  return { t: ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len, offFt: Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / Math.sqrt(len) };
}

function reasonFor(c: Scored, buildings: number, hasStreet: boolean): string {
  const ft = Math.round(c.near);
  const tail = `${c.slopePct === null ? "" : `, about ${Math.round(c.slopePct)}% slope`}${c.flood ? ", in the mapped flood area" : ""}.`;
  if (c.where === "front_setback") return `On the front setback line${hasStreet ? ", facing the street" : ""}${tail}`;
  if (c.where === "between") return `Between two existing buildings, ${ft} ft from the closest${tail}`;
  // No street front on record: which side is the back or the front is not known, so neither is said.
  if (!hasStreet && (c.where === "behind" || c.where === "in_front")) return `Clear of the existing building${buildings > 1 ? "s" : ""}, ${ft} ft from ${buildings > 1 ? "the closest" : "it"}${tail}`;
  if (c.where === "behind") return `Behind the main building, away from the street, ${ft} ft from ${buildings > 1 ? "the closest building" : "it"}${tail}`;
  if (c.where === "beside") return `Beside the main building, ${ft} ft from ${buildings > 1 ? "the closest building" : "it"}${tail}`;
  return `On the street side of the main building, ${ft} ft from ${buildings > 1 ? "the closest building" : "it"}${tail}`;
}

/** The best spot for the plan's parts: the first candidate, else where it would go, so the person sees why it does not fit. */
export function findSpot(site: PlanSite, parts: Part[], opts: FindOpts = {}): Spot {
  const best = findCandidates(site, parts, opts)[0];
  if (best) {
    const { reason: _r, slopePct: _s, ...spot } = best;
    return spot;
  }
  return fallbackSpot(site, parts, opts.turnDeg);
}

/** Nothing fits: behind the main building, else the middle of the buildable area. */
export function fallbackSpot(site: PlanSite, parts: Part[], turnDeg?: number): Spot {
  const base = streetTurn(site) ?? squareTurn(site.area);
  const back = (r: Pt[]) => r.map((p) => rotate(p, -base));
  const world = {
    lot: back(site.lot),
    buildings: site.buildings.map((b) => ({ id: b.id, ringFt: back(b.ringFt) })),
    fronts: site.fronts.map(([a, b]) => back([a, b]) as [Pt, Pt]),
  };
  const room = bounds(back(site.area));
  const main = mainBuilding(world);
  const house = main ? bounds(main.ringFt) : null;
  const rel = turnDeg !== undefined ? normalizeDeg(turnDeg - base) : 0;
  const box = bounds(parts.flatMap((p) => p.ringFt.map((q) => rotate(q, rel))));
  const wantX = house ? (house.minX + house.maxX) / 2 : (room.minX + room.maxX) / 2;
  const cx = wantX - (box.minX + box.maxX) / 2;
  const cy = house ? house.maxY + BUILDING_CLEARANCE_FT - box.minY : (room.minY + room.maxY) / 2 - (box.minY + box.maxY) / 2;
  const [x, y] = rotate([cx, cy], base);
  return { center: { x: round(x, 1), y: round(y, 1) }, turnDeg: normalizeDeg(base + rel), fits: false, where: "none", turned: false };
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
export function noSpotSentence(site: PlanSite, widthFt: number, depthFt: number, hasExtras: boolean, intent: SpotIntent | null = null): string {
  const size = `${planSize(widthFt, depthFt)} spot${hasExtras ? " with its porches and patios" : ""}`;
  const n = buildingsOnLot(site).length;
  // Asked for behind, only the back was searched, so only the back is spoken for.
  const behind = intent === "behind" && streetTurn(site) !== null ? " behind the main building" : "";
  return n
    ? `The existing building${n > 1 ? "s" : ""} and ${LINE_WORD[site.basis]} leave no ${size}${behind}.`
    : `The ${LINE_WORD[site.basis]} leave no ${size} on this lot.`;
}

export type CheckName = "setbacks" | "easements" | "pipeline" | "slope";
export type FitCheck = { name: CheckName; state: "checked" | "not_checked"; value: string };

/**
 * How the placed plan stands to a recorded pipeline. Where the line is not mapped, the record's distance is from the lot itself,
 * so the plan is at least that plus its own distance to the lot line away.
 */
export function pipelineClearance(site: PlanSite, placed: Part[]): "clear" | "may_be_within" | "unknown" {
  const p = site.pipeline;
  if (!p || p.state === "unknown") return "unknown";
  if (p.lines.length) return placed.some((q) => p.lines.some((l) => lineDistanceFt(q.ringFt, l) < PIPELINE_BUFFER_FT)) ? "may_be_within" : "clear";
  if (p.state === "none") return "clear";
  if (p.nearestFt === null || p.nearestFt <= 0) return "may_be_within";
  return p.nearestFt + nearestLotLineFt(site, placed) >= PIPELINE_BUFFER_FT ? "clear" : "may_be_within";
}

function setbackCheck(site: PlanSite): FitCheck {
  if (site.basis === "setbacks") return { name: "setbacks", state: "checked", value: site.setbackWords || "the buildable area drawn from the setbacks on record" };
  const value =
    site.basis === "whole_lot_no_setbacks_on_record"
      ? "Setbacks are not on record for this lot, so the whole lot is used."
      : site.lotLinesWhy === "not_read"
        ? "Setbacks and existing buildings could not be read just now, so only the lot lines were checked."
        : `Setbacks could not be drawn for this lot, so only the lot lines were checked.${site.setbackWords ? ` On record: ${site.setbackWords}.` : ""}`;
  return { name: "setbacks", state: "not_checked", value };
}

function easementCheck(site: PlanSite): FitCheck {
  const e = site.easements;
  const value =
    e?.state === "on_record"
      ? `${e.count} on record; where ${e.count === 1 ? "it lies" : "they lie"} is not mapped.`
      : e?.state === "none_on_record"
        ? "None are on record for this lot."
        : "No easement record is available for this lot.";
  return { name: "easements", state: "not_checked", value };
}

function pipelineCheck(site: PlanSite, placed: Part[]): FitCheck {
  const p = site.pipeline;
  const state = pipelineClearance(site, placed);
  if (!p || state === "unknown") return { name: "pipeline", state: "not_checked", value: "No pipeline record is available for this lot." };
  if (p.lines.length) {
    const d = Math.round(Math.min(...placed.flatMap((q) => p.lines.map((l) => lineDistanceFt(q.ringFt, l)))));
    return { name: "pipeline", state: "checked", value: `this spot is ${d} ft from the mapped line${d < PIPELINE_BUFFER_FT ? `, inside the ${PIPELINE_BUFFER_FT} ft keep-out` : ""}` };
  }
  if (p.state === "none") return { name: "pipeline", state: "checked", value: `no recorded pipeline within ${p.searchFt ?? 500} ft of the lot` };
  const d = Math.round(p.nearestFt ?? 0);
  if (state === "clear") {
    return { name: "pipeline", state: "checked", value: `a line is recorded ${d} ft from the lot; this spot is at least ${Math.round((p.nearestFt ?? 0) + nearestLotLineFt(site, placed))} ft from it` };
  }
  const where = p.nearestFt === null ? "near this lot" : p.nearestFt <= 0 ? "on or across this lot" : `${d} ft from this lot`;
  return { name: "pipeline", state: "not_checked", value: `A pipeline is recorded ${where}. Where it runs is not mapped here, so this spot may be within ${PIPELINE_BUFFER_FT} ft of it.` };
}

/** Setbacks, easements, pipeline and slope at this spot, each by name. */
export function planChecks(site: PlanSite, placed: Part[], slopePct: number | null): FitCheck[] {
  return [
    setbackCheck(site),
    easementCheck(site),
    pipelineCheck(site, placed),
    slopePct === null
      ? { name: "slope", state: "not_checked", value: "" }
      : { name: "slope", state: "checked", value: `about ${Math.round(slopePct)}% at this spot` },
  ];
}

const NAME: Record<CheckName, [string, string]> = { setbacks: ["Setbacks", "were"], easements: ["Easements", "were"], pipeline: ["Pipeline", "was"], slope: ["Slope", "was"] };
const checkSentence = (c: FitCheck) =>
  c.state === "checked" ? `${NAME[c.name][0]} checked: ${c.value}.` : `${NAME[c.name][0]} ${NAME[c.name][1]} not checked.${c.value ? ` ${c.value}` : ""}`;

/** What the fit was checked against, and what was not. Said once, under the fit line. */
export function checkedWords(site: PlanSite, checks: FitCheck[] = planChecks(site, [], null)): string {
  return [
    ...checks.map(checkSentence),
    !site.buildingsKnown && site.lotLinesWhy !== "not_read" ? "Existing buildings are not on record for this lot." : "",
    site.flood
      ? `The record shows flood hazard on this lot (${site.flood}); ${site.floodRings?.length ? "the FEMA map's high-risk areas were used to choose spots." : "where it falls on the lot is not checked."}`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The fit line for the spot drawn. */
export function fitLine(site: PlanSite, r: Placement): string {
  const inside_ = site.basis === "setbacks" ? "inside the setbacks" : site.basis === "lot_lines" ? "inside the lot lines" : "inside the lot";
  const n = buildingsOnLot(site).length;
  if (r.fits) return `It fits ${inside_}${n ? ` and clear of the existing building${n > 1 ? "s" : ""}` : ""} at this spot.`;
  const list = (names: string[]) => `the ${names.join(" and the ")}`;
  const why = [
    r.outside.length ? `${list(r.outside)} ${r.outside.length > 1 ? "cross" : "crosses"} outside the ${site.basis === "setbacks" ? "setbacks" : "lot"}` : "",
    r.hits.length ? `${list(r.hits)} ${r.hits.length > 1 ? "are" : "is"} on or within ${BUILDING_CLEARANCE_FT} ft of an existing building` : "",
    r.onPipeline?.length ? `${list(r.onPipeline)} ${r.onPipeline.length > 1 ? "are" : "is"} within ${PIPELINE_BUFFER_FT} ft of a pipeline` : "",
  ].filter(Boolean);
  return `It does not fit at this spot: ${why.join(", and ")}.`;
}
