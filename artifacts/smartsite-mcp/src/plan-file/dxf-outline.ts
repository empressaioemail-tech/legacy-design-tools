/**
 * Plan file -> building outline. A pure, bounded reader for ASCII DXF drawings: it finds the closed
 * shape that most likely is the building's outside edge and returns it in feet, centred on itself.
 *
 * Ported in part from smart-files src/dxf-reader.mjs (hand-written, no dependency), keeping its bounds:
 * a byte cap, an entity cap, a point budget counted BEFORE points are made, a wall clock, and no loop
 * that depends on a file-supplied number (angles and segment counts use caps, never `while`).
 */

export type PlanOutlineRefusal =
  | "too_large"
  | "binary_dxf"
  | "not_dxf"
  | "truncated"
  | "too_many_entities"
  | "no_closed_outline"
  | "units_unknown"
  | "too_small"
  | "too_big";

export interface PlanOutline {
  ok: true;
  ringFt: Array<[number, number]>;
  widthFt: number;
  depthFt: number;
  areaSqFt: number;
  units: "feet" | "inches" | "millimeters" | "centimeters" | "meters";
  unitsFrom: "header" | "guessed";
  layer: string | null;
  candidates: number;
  notes: string[];
}

export type PlanOutlineResult = PlanOutline | { ok: false; reason: PlanOutlineRefusal; message: string };

export interface PlanOutlineOptions {
  maxMillis?: number;
  /** Test hooks: tighter caps than the defaults. */
  maxBytes?: number;
  maxEntities?: number;
  maxPoints?: number;
}

const LIMITS = { maxBytes: 30 * 1024 * 1024, maxEntities: 200_000, maxPoints: 2_000_000, maxMillis: 2_000 };
const MAX_RING_POINTS = 200;
const MAX_ARC_SEGS = 16;
const MAX_LINE_SEGMENTS = 5_000;
const MAX_WORK_POINTS = 4_000; // before simplifying a ring, never work on more than this

type Pt = [number, number];
type Units = PlanOutline["units"];

const MESSAGES: Record<PlanOutlineRefusal, string> = {
  too_large: "This plan file is too big or too detailed for me to read. Try saving a simpler copy of just the floor plan.",
  binary_dxf: "This plan file is saved in a form I can't read. Please save it as an ASCII DXF and try again.",
  not_dxf: "This doesn't look like a DXF plan file. Please save the plan as an ASCII DXF and try again.",
  truncated: "This plan file seems to be cut off before the end. Please save or export it again and try again.",
  too_many_entities: "This plan has too many drawing pieces for me to read. Try saving a copy with only the floor plan.",
  no_closed_outline: "I couldn't find a closed outline of a building in this plan. The outer walls need to be one closed shape.",
  units_unknown: "I couldn't tell whether this plan is drawn in feet, inches, or metric. Please tell me the units, or save it again with units set.",
  too_small: "The outline I found is smaller than 100 square feet, so it's probably not the whole building.",
  too_big: "The outline I found is longer than 500 feet on one side, so it's probably not a single building.",
};

function refuse(reason: PlanOutlineRefusal): { ok: false; reason: PlanOutlineRefusal; message: string } {
  return { ok: false, reason, message: MESSAGES[reason] };
}

class Overrun extends Error {}
class TooManyEntities extends Error {}

const FT_PER: Record<Units, number> = {
  feet: 1,
  inches: 1 / 12,
  millimeters: 1 / 304.8,
  centimeters: 1 / 30.48,
  meters: 1 / 0.3048,
};
const INSUNITS: Record<number, Units> = { 1: "inches", 2: "feet", 4: "millimeters", 5: "centimeters", 6: "meters" };
const UNIT_ORDER: Units[] = ["feet", "inches", "millimeters", "centimeters", "meters"];

const PREFERRED = ["FOOTPRINT", "OUTLINE", "BLDG", "BUILDING", "A-WALL-EXTR", "A-WALL", "WALL", "EXTERIOR", "SLAB", "FOUNDATION"];
const isPreferredLayer = (name: string): boolean => {
  const u = name.toUpperCase();
  return PREFERRED.some((p) => u.includes(p));
};

const fin = (...xs: number[]): boolean => xs.every((x) => Number.isFinite(x));
const num = (v: string): number => Number.parseFloat(v.trim());

/** Group-code / value pairs; code is NaN for an unreadable code, value is null for a code with no value. */
function* pairs(text: string): Generator<[number, string | null]> {
  let pos = 0;
  const n = text.length;
  const nextLine = (): string | null => {
    if (pos >= n) return null;
    let end = text.indexOf("\n", pos);
    if (end === -1) end = n;
    let line = text.slice(pos, end);
    pos = end + 1;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    return line;
  };
  for (;;) {
    const c = nextLine();
    if (c === null) return;
    if (c.trim() === "" && pos >= n) return;
    const v = nextLine();
    const code = /^\s*-?\d+\s*$/.test(c) ? Number.parseInt(c.trim(), 10) : Number.NaN;
    if (v === null) {
      yield [code, null];
      return;
    }
    yield [code, v];
  }
}

const shoelace = (pts: Pt[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

interface Candidate {
  pts: Pt[];
  layer: string;
  area: number;
}

interface Vert {
  x: number;
  y: number;
  bulge: number;
}

export function readDxfOutline(bytes: Uint8Array, o: PlanOutlineOptions = {}): PlanOutlineResult {
  const lim = { ...LIMITS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === "number")) } as typeof LIMITS;
  const deadline = Date.now() + lim.maxMillis;
  let spent = 0;
  const spend = (n: number): void => {
    spent += n;
    if (spent > lim.maxPoints || Date.now() > deadline) throw new Overrun();
  };
  try {
    return read(bytes, lim, spend);
  } catch (e) {
    if (e instanceof Overrun) return refuse("too_large");
    if (e instanceof TooManyEntities) return refuse("too_many_entities");
    throw e;
  }
}

/** Points along the bulge arc from p to q, excluding p and including q. Segment count is capped. */
function bulgeSegment(p: Pt, q: Pt, bulge: number, spend: (n: number) => void): Pt[] {
  if (!bulge || !fin(bulge)) return [q];
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const chord = Math.hypot(dx, dy);
  if (!(chord > 0)) return [q];
  const theta = 4 * Math.atan(bulge);
  if (Math.abs(theta) < 1e-6) return [q];
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (p[0] + q[0]) / 2;
  const my = (p[1] + q[1]) / 2;
  const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
  const side = bulge > 0 ? 1 : -1;
  const cx = mx - (side * h * dy) / chord;
  const cy = my + (side * h * dx) / chord;
  const a0 = Math.atan2(p[1] - cy, p[0] - cx);
  const segs = Math.min(MAX_ARC_SEGS, Math.max(2, Math.ceil(Math.abs(theta) / (Math.PI / 8))));
  spend(segs);
  const out: Pt[] = [];
  for (let i = 1; i < segs; i++) {
    const a = a0 + (theta * i) / segs;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  out.push(q);
  return out;
}

/** The vertex list as a ring path (bulges expanded). The ring is implicitly closed; no repeated end point. */
function ringPath(verts: Vert[], spend: (n: number) => void): Pt[] {
  spend(verts.length);
  const pts: Pt[] = [];
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i]!;
    const b = verts[(i + 1) % verts.length]!;
    pts.push([a.x, a.y]);
    if (a.bulge) {
      const seg = bulgeSegment([a.x, a.y], [b.x, b.y], a.bulge, spend);
      for (let k = 0; k < seg.length - 1; k++) pts.push(seg[k]!);
    }
  }
  return pts;
}

/** Drop consecutive duplicates and a repeated closing point. */
function dedupe(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  while (out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1]) out.pop();
  return out;
}

function read(bytes: Uint8Array, lim: typeof LIMITS, spend: (n: number) => void): PlanOutlineResult {
  if (!bytes || bytes.length === 0) return refuse("not_dxf");
  if (bytes.length > lim.maxBytes) return refuse("too_large");
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 22));
  if (head.startsWith("AutoCAD Binary DXF")) return refuse("binary_dxf");
  const text = new TextDecoder("utf-8").decode(bytes);

  let insunits = 0;
  const candidates: Candidate[] = [];
  const lines: Array<{ a: Pt; b: Pt; layer: string }> = [];
  let blocks = 0;
  let hatches = 0;
  let entityCount = 0;

  let sawPair = false;
  let sawSection = false;
  let sawEntities = false;
  let sawEof = false;
  let inSection = false;
  let sectionName: string | null = null;
  let expectName = false;
  let lastHeaderVar: string | null = null;

  // the entity being collected
  let curType: string | null = null;
  let cur: Array<[number, string]> = [];
  // the open POLYLINE collecting VERTEX records
  let poly: { flags: number; layer: string; paper: boolean; verts: Vert[] } | null = null;

  const get = (g: Array<[number, string]>, code: number): string | undefined => {
    for (let i = 0; i < g.length; i++) if (g[i]![0] === code) return g[i]![1];
    return undefined;
  };
  const getNum = (g: Array<[number, string]>, code: number, d = Number.NaN): number => {
    const v = get(g, code);
    return v === undefined ? d : num(v);
  };

  const addCandidate = (raw: Pt[], layer: string): void => {
    const pts = dedupe(raw.filter((p) => fin(p[0], p[1])));
    if (pts.length < 4) return;
    const area = Math.abs(shoelace(pts));
    if (!(area > 0) || !Number.isFinite(area)) return;
    candidates.push({ pts, layer, area });
  };

  const finishPoly = (): void => {
    if (!poly) return;
    const p = poly;
    poly = null;
    if (p.paper || p.flags & (16 | 64)) return; // paper space, or a mesh
    const first = p.verts[0];
    const last = p.verts[p.verts.length - 1];
    const closed = (p.flags & 1) === 1 || (!!first && !!last && p.verts.length > 3 && first.x === last.x && first.y === last.y);
    if (!closed) return;
    addCandidate(ringPath(p.verts, spend), p.layer);
  };

  const handle = (type: string, g: Array<[number, string]>): void => {
    if (type === "SEQEND") return finishPoly();
    if (type === "VERTEX") {
      if (!poly) return;
      spend(1);
      const flags = Math.trunc(getNum(g, 70, 0)) || 0;
      if (flags & 128 && !(flags & 64)) return;
      const x = getNum(g, 10);
      const y = getNum(g, 20);
      if (fin(x, y)) poly.verts.push({ x, y, bulge: getNum(g, 42, 0) || 0 });
      return;
    }
    finishPoly();
    const paper = Math.trunc(getNum(g, 67, 0)) === 1;
    if (paper) return;
    entityCount++;
    if (entityCount > lim.maxEntities) throw new TooManyEntities();
    const layer = (get(g, 8) ?? "0").trim();
    switch (type) {
      case "LWPOLYLINE": {
        const flags = Math.trunc(getNum(g, 70, 0)) || 0;
        const flip = getNum(g, 230, 1) < 0 ? -1 : 1;
        const verts: Vert[] = [];
        for (const [c, v] of g) {
          if (c === 10) {
            spend(1);
            verts.push({ x: num(v) * flip, y: Number.NaN, bulge: 0 });
          } else if (verts.length) {
            const cv = verts[verts.length - 1]!;
            if (c === 20 && Number.isNaN(cv.y)) cv.y = num(v);
            else if (c === 42) cv.bulge = num(v) || 0;
          }
        }
        const good = verts.filter((v) => fin(v.x, v.y));
        const first = good[0];
        const last = good[good.length - 1];
        const closed = (flags & 1) === 1 || (!!first && !!last && good.length > 3 && first.x === last.x && first.y === last.y);
        if (closed && good.length >= 3) addCandidate(ringPath(good, spend), layer);
        break;
      }
      case "POLYLINE":
        poly = { flags: Math.trunc(getNum(g, 70, 0)) || 0, layer, paper: false, verts: [] };
        break;
      case "LINE": {
        const x1 = getNum(g, 10), y1 = getNum(g, 20), x2 = getNum(g, 11), y2 = getNum(g, 21);
        if (fin(x1, y1, x2, y2) && lines.length < MAX_LINE_SEGMENTS + 1) lines.push({ a: [x1, y1], b: [x2, y2], layer });
        break;
      }
      case "INSERT":
        blocks++;
        break;
      case "HATCH":
        hatches++;
        break;
      default:
        break;
    }
  };

  const flush = (): void => {
    if (curType !== null) handle(curType, cur);
    curType = null;
    cur = [];
  };

  let walked = 0;
  for (const [code, value] of pairs(text)) {
    if ((++walked & 4095) === 0) spend(0); // the wall clock, every few thousand pairs
    if (Number.isNaN(code) || value === null) {
      if (!sawPair) return refuse("not_dxf");
      break; // garbage or a code with no value after a good start: cut off
    }
    if (!sawPair) {
      if (code !== 0 && code !== 999) return refuse("not_dxf");
    }
    sawPair = true;
    const v = value.trim();
    if (code === 0) {
      if (inSection && sectionName === "ENTITIES") flush();
      if (v === "SECTION") {
        sawSection = true;
        inSection = true;
        sectionName = null;
        expectName = true;
        continue;
      }
      if (v === "ENDSEC") {
        if (sectionName === "ENTITIES") finishPoly();
        inSection = false;
        sectionName = null;
        continue;
      }
      if (v === "EOF") {
        sawEof = true;
        break;
      }
      if (inSection && sectionName === "ENTITIES") curType = v.toUpperCase();
      continue;
    }
    if (expectName && code === 2) {
      sectionName = v.toUpperCase();
      expectName = false;
      if (sectionName === "ENTITIES") sawEntities = true;
      continue;
    }
    if (inSection && sectionName === "HEADER") {
      if (code === 9) lastHeaderVar = v.toUpperCase();
      else if (lastHeaderVar === "$INSUNITS" && code === 70) {
        insunits = Math.trunc(num(v)) || 0;
        lastHeaderVar = null;
      }
      continue;
    }
    if (inSection && sectionName === "ENTITIES" && curType !== null) cur.push([code, value.replace(/^\s+/, "")]);
  }

  if (!sawSection) return refuse("not_dxf");
  if (!sawEof) return refuse("truncated");
  if (!sawEntities) return refuse("no_closed_outline");

  const notes: string[] = [];

  // Closed loops made only of LINEs: a layer's lines count when they form clean single cycles.
  let looseLines = 0;
  if (lines.length) {
    looseLines = lines.length;
    if (lines.length <= MAX_LINE_SEGMENTS) looseLines -= lineLoops(lines, addCandidate, spend);
  }

  if (!candidates.length) return refuse("no_closed_outline");

  // Choose: preferred layers first, then the largest area.
  const preferred = candidates.filter((c) => isPreferredLayer(c.layer));
  const pool = preferred.length ? preferred : candidates;
  let best = pool[0]!;
  for (const c of pool) if (c.area > best.area) best = c;

  // Units.
  let units: Units | undefined = INSUNITS[insunits];
  let unitsFrom: "header" | "guessed" = "header";
  if (!units) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of best.pts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const longSide = Math.max(maxX - minX, maxY - minY);
    const fits = UNIT_ORDER.filter((u) => {
      const ft = longSide * FT_PER[u];
      return ft >= 10 && ft <= 400;
    });
    // US house plans are drawn in feet or inches: when one of those fits, it wins the tie (the person confirms the size on the card).
    const pick = fits.includes("feet") ? "feet" : fits.includes("inches") ? "inches" : fits.length === 1 ? fits[0] : undefined;
    if (!pick) return refuse("units_unknown");
    units = pick;
    unitsFrom = "guessed";
    const others = fits.filter((u) => u !== pick);
    notes.push(
      others.length
        ? `The drawing didn't say its units, so I guessed ${units} from its size. If it is drawn in ${others.join(" or ")}, tell me.`
        : `The drawing didn't say its units, so I guessed ${units} from its size.`,
    );
  } else {
    notes.push(`Read in ${units} from the drawing's header.`);
  }

  const k = FT_PER[units];
  let ring: Pt[] = best.pts.map((p) => [p[0] * k, p[1] * k] as Pt);

  // Centroid, counter-clockwise.
  if (shoelace(ring) < 0) ring.reverse();
  ring = simplify(ring, spend);
  if (ring.length < 4) return refuse("no_closed_outline");
  const c = centroid(ring);
  ring = ring.map((p) => [round(p[0] - c[0], 4), round(p[1] - c[1], 4)] as Pt);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of ring) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const area = Math.abs(shoelace(ring));
  if (area < 100) return refuse("too_small");
  if (Math.max(maxX - minX, maxY - minY) > 500) return refuse("too_big");

  notes.push(
    preferred.length
      ? `Picked the largest closed outline on layer ${best.layer}.`
      : `No layer looked like a building outline, so I picked the largest closed shape (layer ${best.layer}).`,
  );
  const skipped: string[] = [];
  if (blocks) skipped.push(`${blocks} ${blocks === 1 ? "block" : "blocks"}`);
  if (hatches) skipped.push(`${hatches} ${hatches === 1 ? "hatch" : "hatches"}`);
  if (skipped.length) notes.push(`Skipped ${skipped.join(" and ")}.`);
  if (looseLines > 0) notes.push(`Skipped ${looseLines} loose ${looseLines === 1 ? "line" : "lines"} that don't join into a closed shape.`);

  return {
    ok: true,
    ringFt: ring,
    widthFt: round(maxX - minX, 1),
    depthFt: round(maxY - minY, 1),
    areaSqFt: Math.round(area),
    units,
    unitsFrom,
    layer: best.layer,
    candidates: candidates.length,
    notes,
  };
}

const round = (x: number, d: number): number => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};

function centroid(ring: Pt[]): Pt {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    const cr = p[0] * q[1] - q[0] * p[1];
    a += cr;
    cx += (p[0] + q[0]) * cr;
    cy += (p[1] + q[1]) * cr;
  }
  if (Math.abs(a) < 1e-9) {
    let sx = 0, sy = 0;
    for (const p of ring) { sx += p[0]; sy += p[1]; }
    return [sx / ring.length, sy / ring.length];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/**
 * Closed loops from LINEs: lines on one layer whose ends meet (to 0.001 drawing units) in a component where every
 * corner joins exactly two lines. Returns how many LINEs were used in loops.
 */
function lineLoops(
  lines: Array<{ a: Pt; b: Pt; layer: string }>,
  add: (pts: Pt[], layer: string) => void,
  spend: (n: number) => void,
): number {
  spend(lines.length * 2);
  const key = (p: Pt): string => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
  const byLayer = new Map<string, number[]>();
  lines.forEach((l, i) => {
    const arr = byLayer.get(l.layer);
    if (arr) arr.push(i);
    else byLayer.set(l.layer, [i]);
  });
  let used = 0;
  for (const [layer, idxs] of byLayer) {
    const adj = new Map<string, number[]>();
    for (const i of idxs) {
      for (const p of [lines[i]!.a, lines[i]!.b]) {
        const k = key(p);
        const arr = adj.get(k);
        if (arr) arr.push(i);
        else adj.set(k, [i]);
      }
    }
    const seen = new Set<number>();
    for (const start of idxs) {
      if (seen.has(start)) continue;
      // walk the chain from `start`, bounded by the number of lines on the layer
      const ring: Pt[] = [];
      const members: number[] = [];
      let ok = true;
      let line = start;
      let at = key(lines[start]!.a);
      for (let step = 0; step <= idxs.length; step++) {
        const l = lines[line]!;
        const ka = key(l.a);
        const from = ka === at ? l.a : l.b;
        const to = ka === at ? l.b : l.a;
        members.push(line);
        ring.push(from);
        const next = key(to);
        const nbrs = adj.get(next) ?? [];
        if (nbrs.length !== 2 || (adj.get(at) ?? []).length !== 2) {
          ok = false;
          break;
        }
        const other = nbrs[0] === line ? nbrs[1]! : nbrs[0]!;
        at = next;
        line = other;
        if (line === start) break;
        if (step === idxs.length) ok = false;
      }
      for (const m of members) seen.add(m);
      if (ok && line === start && key(lines[start]!.a) !== key(lines[start]!.b) && ring.length >= 4 && members.length === new Set(members).size) {
        add(ring, layer);
        used += members.length;
      }
    }
  }
  return used;
}

/** Douglas-Peucker on a ring, iterative, with a growing tolerance until it fits, then an even stride as a last resort. */
function simplify(ringIn: Pt[], spend: (n: number) => void): Pt[] {
  let ring = removeCollinear(ringIn);
  if (ring.length <= MAX_RING_POINTS) return ring;
  if (ring.length > MAX_WORK_POINTS) {
    const stride = Math.ceil(ring.length / MAX_WORK_POINTS);
    ring = ring.filter((_, i) => i % stride === 0);
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of ring) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  let tol = Math.max(maxX - minX, maxY - minY) * 0.0005;
  let out = ring;
  for (let round_ = 0; round_ < 14 && out.length > MAX_RING_POINTS; round_++) {
    spend(ring.length);
    out = dp(ring, tol);
    tol *= 2;
  }
  if (out.length > MAX_RING_POINTS) {
    const stride = Math.ceil(out.length / MAX_RING_POINTS);
    out = out.filter((_, i) => i % stride === 0).slice(0, MAX_RING_POINTS);
  }
  return out;
}

function removeCollinear(ring: Pt[]): Pt[] {
  if (ring.length < 4) return ring;
  const out: Pt[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[(i + ring.length - 1) % ring.length]!;
    const q = ring[i]!;
    const r = ring[(i + 1) % ring.length]!;
    const cross = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]);
    if (Math.abs(cross) > 1e-9) out.push(q);
  }
  return out.length >= 4 ? out : ring;
}

function dp(ring: Pt[], tol: number): Pt[] {
  const n = ring.length;
  // split the ring at point 0 and the point farthest from it, then simplify each half
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(ring[i]![0] - ring[0]![0], ring[i]![1] - ring[0]![1]);
    if (d > fd) { fd = d; far = i; }
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[far] = 1;
  const halves: Pt[][] = [ring.slice(0, far + 1), [...ring.slice(far), ring[0]!]];
  const offsets = [0, far];
  halves.forEach((h, hi) => {
    const stack: Array<[number, number]> = [[0, h.length - 1]];
    for (let guard = 0; stack.length && guard < 4 * h.length + 8; guard++) {
      const [s, e] = stack.pop()!;
      if (e - s < 2) continue;
      const a = h[s]!, b = h[e]!;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      let md = -1, mi = -1;
      for (let i = s + 1; i < e; i++) {
        const p = h[i]!;
        const d = len > 0 ? Math.abs(dx * (a[1] - p[1]) - (a[0] - p[0]) * dy) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) {
        keep[(offsets[hi]! + mi) % n] = 1;
        stack.push([s, mi], [mi, e]);
      }
    }
  });
  return ring.filter((_, i) => keep[i] === 1);
}
