/**
 * Does the placed building sit inside the buildable area, at the spot it is drawn?
 *
 * What it is checked against depends on what Smart Site may read for free. The free lookup carries the lot lines only. The
 * buildable envelope (from setbacks) and the flood record are part of the property's paid read, so they are used only when this
 * account has ALREADY paid for that property's lookup: place_my_plan is free and never causes a charge.
 * No easement geometry is on the record, and flood is stated for the whole parcel, so neither is drawn over the building.
 */

import { LOOKUP_WINDOW_DAYS, REPORT_KIND_ACTION } from "@workspace/db/smartsite-credits";

import { cortexFetch, type CortexClientConfig } from "./cortex-client.js";
import { US_SURVEY_FOOT_M, type Pt } from "./placed-building.js";

const EDGE_TOLERANCE_FT = 0.1;

function distanceToEdge(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

const edges = (ring: Pt[]) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const);
const onBoundary = (p: Pt, ring: Pt[]) => edges(ring).some(([a, b]) => distanceToEdge(p, a, b) <= EDGE_TOLERANCE_FT);

function inside(p: Pt, ring: Pt[]): boolean {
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

export type FitArea = {
  ringFt: Pt[];
  basis: "setbacks" | "whole_lot_no_setbacks_on_record" | "lot_lines";
  /** A parcel-wide flood hazard statement, when the paid record carries one. */
  flood: string | null;
};

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function ringOf(v: unknown): Pt[] | null {
  if (!Array.isArray(v)) return null;
  const out: Pt[] = [];
  for (const p of v.slice(0, 2000)) {
    const q = rec(p);
    const x = Array.isArray(p) ? p[0] : q?.x;
    const y = Array.isArray(p) ? p[1] : q?.y;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    out.push([x, y]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && out.length > 1 && first[0] === last[0] && first[1] === last[1]) out.pop();
  return out.length >= 3 ? out : null;
}

/** Feet to add to the paid draw's points so they sit in the card's frame (both are centred on a parcel point). */
function frameShift(drawAnchor: unknown, anchor: { lat: number; lon: number }): [number, number] {
  const a = rec(drawAnchor);
  const lat = a?.lat;
  const lon = a?.lon ?? a?.lng;
  if (typeof lat !== "number" || typeof lon !== "number") return [0, 0];
  const mPerDeg = 111_132.954;
  return [((lon - anchor.lon) * mPerDeg * Math.cos((anchor.lat * Math.PI) / 180)) / US_SURVEY_FOOT_M, ((lat - anchor.lat) * mPerDeg) / US_SURVEY_FOOT_M];
}

/** The area to check against: the paid draw's envelope when there is one, else the lot lines from the free lookup. */
export function fitArea(card: Record<string, unknown>, paidDraw: Record<string, unknown> | null, anchor: { lat: number; lon: number }): FitArea | null {
  const overlays = [paidDraw, rec(card.draw)].flatMap((d) => (Array.isArray(d?.overlays) ? (d!.overlays as unknown[]) : [])).map(rec);
  const flood = overlays.find((o) => o?.id === "flood" && o.sfha === true);
  const floodWords = flood ? (typeof flood.label === "string" && flood.label.trim() ? flood.label.trim().slice(0, 120) : "Special Flood Hazard Area") : null;
  const envelope = overlays.find((o) => o?.id === "envelope" && o.state === "present");
  const ring = envelope ? ringOf(envelope.geom) : null;
  if (envelope && ring) {
    const fromPaid = Array.isArray(paidDraw?.overlays) && (paidDraw!.overlays as unknown[]).includes(envelope);
    const [dx, dy] = fromPaid ? frameShift(rec(paidDraw!.frame)?.anchor, anchor) : [0, 0];
    return {
      ringFt: ring.map(([x, y]) => [x + dx, y + dy] as Pt),
      basis: envelope.envelopeBasis === "whole_lot_no_setbacks_on_record" ? "whole_lot_no_setbacks_on_record" : "setbacks",
      flood: floodWords,
    };
  }
  const lot = ringOf(rec(card.draw)?.ring);
  return lot ? { ringFt: lot, basis: "lot_lines", flood: floodWords } : null;
}

export type PlanFit = { fits: boolean; checkedAgainst: FitArea["basis"]; outside: string[]; flood: string | null; words: string };

const LINE_WORD: Record<FitArea["basis"], string> = {
  setbacks: "the buildable area inside the setbacks",
  whole_lot_no_setbacks_on_record: "the lot (no setbacks are on record)",
  lot_lines: "the lot lines",
};

export function checkFit(area: FitArea, parts: Array<{ name: string; ringFt: Pt[] }>): PlanFit {
  const outside = parts.filter((p) => !within(p.ringFt, area.ringFt)).map((p) => p.name);
  const fits = outside.length === 0;
  const words = [
    fits
      ? `It fits inside ${LINE_WORD[area.basis]} at this spot.`
      : `It does not fit at this spot: the ${outside.join(" and the ")} ${outside.length > 1 ? "cross" : "crosses"} outside ${LINE_WORD[area.basis]}.`,
    area.basis === "lot_lines" ? "Setbacks were not checked." : "",
    area.flood ? `The record shows flood hazard on this lot (${area.flood}); where it falls on the lot is not checked.` : "",
    "Easements were not checked.",
  ];
  return { fits, checkedAgainst: area.basis, outside, flood: area.flood, words: words.filter(Boolean).join(" ") };
}

const OPENS_LOOKUP = new Set<string>(["lookup", ...Object.values(REPORT_KIND_ACTION)]);

/**
 * The property's full-read draw block, ONLY when this account has already paid for that lookup, so reading it costs nothing.
 * The brief route charges an unpaid caller, so the ledger is read first and anything unclear returns null. A day is held back
 * from the window so a lookup about to lapse is never read.
 */
export async function readPaidDraw(
  config: CortexClientConfig,
  who: { userId: string; devRole: boolean },
  parcelNodeId: string,
  deps: { fetchImpl?: typeof cortexFetch; now?: () => number } = {},
): Promise<Record<string, unknown> | null> {
  const fetcher = deps.fetchImpl ?? cortexFetch;
  if (!who.devRole) {
    const res = await fetcher(config, "/api/property-explorer/v1/credits/activity", { userId: who.userId });
    if (!res.ok) return null;
    const entries = rec(await res.json())?.entries;
    if (!Array.isArray(entries)) return null;
    const since = (deps.now ?? Date.now)() - (LOOKUP_WINDOW_DAYS - 1) * 86_400_000;
    let open = 0;
    for (const raw of entries) {
      const e = rec(raw);
      if (!e || e.parcelNodeId !== parcelNodeId || !OPENS_LOOKUP.has(String(e.action)) || !(Date.parse(String(e.at)) > since)) continue;
      if (e.kind === "spend") open += 1;
      else if (e.kind === "reversal") open -= 1;
    }
    if (open <= 0) return null;
  }
  const res = await fetcher(config, "/api/property-explorer/v1/research/brief", {
    method: "POST",
    userId: who.userId,
    body: JSON.stringify({ parcelNodeId, depth: "node" }),
  });
  return res.ok ? rec(rec(await res.json())?.draw) : null;
}
