/**
 * A building given by its dimensions instead of a plan file (place_my_plan `footprint`). Smart Site reads no images: the host
 * AI reads the overall dimension strings off the person's floor plan, or the person says them. A scale is never invented.
 *
 * Frame, before any turn: feet, x east, y north, the main walls centred on their own centroid. The front of the plan faces
 * south; left and right are as seen looking at the front, so left is west. Porches and patios hang off the main walls'
 * bounding box.
 *
 * Pure. No I/O.
 */

import type { Pt } from "./placed-building.js";

export const ATTACHMENT_SIDES = ["front", "back", "left", "right"] as const;
export type AttachmentSide = (typeof ATTACHMENT_SIDES)[number];
export const FOOTPRINT_SOURCES = ["image", "dimensions"] as const;

export type FootprintAttachment = { label: string; widthFt: number; depthFt: number; side: AttachmentSide; offsetFt?: number };
export type Footprint = {
  widthFt: number;
  depthFt: number;
  outline?: Array<[number, number]>;
  attachments?: FootprintAttachment[];
  source?: (typeof FOOTPRINT_SOURCES)[number];
};

export type CheckedFootprint = {
  widthFt: number;
  depthFt: number;
  ringFt: Pt[];
  areaSqFt: number;
  attachments: FootprintAttachment[];
  from: (typeof FOOTPRINT_SOURCES)[number];
};

export const MAIN_MIN_FT = 4;
export const PART_MIN_FT = 1;
export const MAX_FT = 1000;
const MAX_OUTLINE_POINTS = 200;
const MAX_ATTACHMENTS = 12;
const BBOX_TOLERANCE_FT = 0.5;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 12.667 -> 12'-8". Nearest inch. */
export function feetInches(ft: number): string {
  const inches = Math.round(Math.abs(ft) * 12);
  return `${ft < 0 && inches ? "-" : ""}${Math.floor(inches / 12)}'-${inches % 12}"`;
}

export const sizeWords = (widthFt: number, depthFt: number) => `${feetInches(widthFt)} × ${feetInches(depthFt)}`;

export function bbox(pts: Pt[]): { minX: number; minY: number; maxX: number; maxY: number } {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const onSegment = (p: Pt, a: Pt, b: Pt) =>
  Math.abs(cross(a, b, p)) < 1e-9 && p[0] >= Math.min(a[0], b[0]) - 1e-9 && p[0] <= Math.max(a[0], b[0]) + 1e-9 && p[1] >= Math.min(a[1], b[1]) - 1e-9 && p[1] <= Math.max(a[1], b[1]) + 1e-9;

function segmentsTouch(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  return onSegment(a, c, d) || onSegment(b, c, d) || onSegment(c, a, b) || onSegment(d, a, b);
}

/** No edge touches another except neighbours at their shared corner. */
function isSimple(ring: Pt[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    if (a[0] === b[0] && a[1] === b[1]) return false;
    // a spike: the next edge doubles back over this one
    const c = ring[(i + 2) % n]!;
    if (onSegment(c, a, b) || onSegment(a, b, c)) return false;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsTouch(a, b, ring[j]!, ring[(j + 1) % n]!)) return false;
    }
  }
  return true;
}

function areaAndCentroid(ring: Pt[]): { area: number; cx: number; cy: number } {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    const k = p[0] * q[1] - q[0] * p[1];
    a += k;
    cx += (p[0] + q[0]) * k;
    cy += (p[1] + q[1]) * k;
  }
  return { area: Math.abs(a / 2), cx: cx / (3 * a), cy: cy / (3 * a) };
}

const inRange = (n: unknown, min: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= min && n <= MAX_FT;

export type FootprintCheck = { ok: true; value: CheckedFootprint } | { ok: false; reason: string; message: string };

const no = (reason: string, message: string): FootprintCheck => ({ ok: false, reason, message });

export function checkFootprint(x: unknown): FootprintCheck {
  const f = (x && typeof x === "object" ? x : {}) as Partial<Footprint>;
  const { widthFt, depthFt } = f;
  if (!inRange(widthFt, MAIN_MIN_FT) || !inRange(depthFt, MAIN_MIN_FT)) {
    return no("plan_footprint_size", `Give the building's overall width and depth in feet, each between ${MAIN_MIN_FT} and ${MAX_FT}. Smart Site does not guess a scale.`);
  }

  let ring: Pt[] = [[0, 0], [widthFt, 0], [widthFt, depthFt], [0, depthFt]];
  if (f.outline !== undefined) {
    const bad = no("plan_footprint_outline", `The outline must be a closed shape of 4 to ${MAX_OUTLINE_POINTS} corners, in feet, whose sides do not cross.`);
    if (!Array.isArray(f.outline) || f.outline.length < 4 || f.outline.length > MAX_OUTLINE_POINTS + 1) return bad;
    const pts: Pt[] = [];
    for (const p of f.outline) {
      if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100_000)) return bad;
      pts.push([p[0], p[1]]);
    }
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (first[0] === last[0] && first[1] === last[1]) pts.pop();
    if (pts.length < 4 || pts.length > MAX_OUTLINE_POINTS || !isSimple(pts)) return bad;
    const b = bbox(pts);
    const w = b.maxX - b.minX;
    const d = b.maxY - b.minY;
    if (Math.abs(w - widthFt) > BBOX_TOLERANCE_FT || Math.abs(d - depthFt) > BBOX_TOLERANCE_FT) {
      return no("plan_footprint_outline_size", `The outline measures ${sizeWords(w, d)} but the width and depth given are ${sizeWords(widthFt, depthFt)}. Check the dimensions and ask again.`);
    }
    ring = pts;
  }
  const { area, cx, cy } = areaAndCentroid(ring);
  const ringFt = ring.map(([px, py]) => [round2(px - cx), round2(py - cy)] as Pt);

  const raw = f.attachments ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS) return no("plan_footprint_attachment", `Give at most ${MAX_ATTACHMENTS} porches, patios or other attachments.`);
  const attachments: FootprintAttachment[] = [];
  for (const a of raw as Array<Partial<FootprintAttachment>>) {
    const label = typeof a?.label === "string" ? a.label.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) : "";
    if (!label || !inRange(a.widthFt, PART_MIN_FT) || !inRange(a.depthFt, PART_MIN_FT) || !ATTACHMENT_SIDES.includes(a.side as AttachmentSide)) {
      return no("plan_footprint_attachment", `Each porch or patio needs a name, a width and depth between ${PART_MIN_FT} and ${MAX_FT} feet, and a side: ${ATTACHMENT_SIDES.join(", ")}.`);
    }
    const side = a.side as AttachmentSide;
    if (a.offsetFt !== undefined) {
      const along = side === "front" || side === "back" ? widthFt : depthFt;
      if (!inRange(a.offsetFt, 0) || a.offsetFt + a.widthFt > along + BBOX_TOLERANCE_FT) {
        return no("plan_footprint_attachment", `The ${label} starts too far along the ${side} side to fit on that wall. Check its offset.`);
      }
    }
    attachments.push({ label, widthFt: a.widthFt, depthFt: a.depthFt, side, ...(a.offsetFt !== undefined ? { offsetFt: a.offsetFt } : {}) });
  }

  return { ok: true, value: { widthFt, depthFt, ringFt, areaSqFt: Math.round(area), attachments, from: f.source === "image" ? "image" : "dimensions" } };
}

/** Each attachment's rectangle in the plan frame, against the main walls' bounding box. */
export function attachmentRings(planRingFt: Pt[], attachments: FootprintAttachment[]): Array<{ label: string; name: string; ringFt: Pt[] }> {
  const b = bbox(planRingFt);
  return attachments.map((a) => {
    const frontBack = a.side === "front" || a.side === "back";
    const along = frontBack ? b.maxX - b.minX : b.maxY - b.minY;
    const start = (frontBack ? b.minX : b.minY) + (a.offsetFt ?? (along - a.widthFt) / 2);
    const end = start + a.widthFt;
    const [x0, y0, x1, y1] =
      a.side === "front"
        ? [start, b.minY - a.depthFt, end, b.minY]
        : a.side === "back"
          ? [start, b.maxY, end, b.maxY + a.depthFt]
          : a.side === "left"
            ? [b.minX - a.depthFt, start, b.minX, end]
            : [b.maxX, start, b.maxX + a.depthFt, end];
    const ringFt: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => [round2(x!), round2(y!)] as Pt);
    return { name: a.label, label: `${a.label} ${sizeWords(a.widthFt, a.depthFt)}`, ringFt };
  });
}
