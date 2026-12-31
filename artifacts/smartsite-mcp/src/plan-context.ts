/**
 * The wire shape of cortex research/plan-context (api-server lib/planContext), parsed tolerantly. All rings are [lng, lat].
 * Pure.
 */

import { checkFootprint, type FootprintAttachment } from "./plan-footprint.js";
import type { Pt } from "./plan-place.js";

export type SavedPlan = {
  label: string;
  widthFt: number;
  depthFt: number;
  outline: Pt[] | null;
  attachments: FootprintAttachment[];
  eastFt: number;
  northFt: number;
  turnDeg: number;
  /** The frame the offsets are in (the parcel centroid), so an export can draw it. */
  anchor: { lat: number; lon: number } | null;
  /** When it was kept (set by the server). */
  savedAt?: string;
};

export type PlanContext = {
  lot: Pt[] | null;
  envelope: { state: "setbacks" | "whole_lot" | "not_drawn"; ring: Pt[] | null };
  frontEdges: Array<[Pt, Pt]>;
  /** Where the front edges came from. Absent or null when there are none, or an older cortex did not say. */
  frontEdgesSource?: "record" | "osm_road" | null;
  buildings: Array<{ id: string; ring: Pt[] }>;
  buildingsState: "present" | "none" | "unknown";
  buildingsSource: string | null;
  buildingsVintage: string | null;
  setbacks: { frontFt: number | null; sideFt: number | null; rearFt: number | null; streetSideFt: number | null } | null;
  easements: { state: "on_record" | "none_on_record" | "unknown"; count: number } | null;
  /** nearestFt is from the lot itself. No line geometry is served. */
  pipeline: { state: "near" | "none" | "unknown"; nearestFt: number | null; searchFt: number | null } | null;
  savedPlan: SavedPlan | null;
  /** This account has saved the property, so a placement can be kept on it. */
  propertySaved: boolean;
};

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const point = (p: unknown): Pt | null => (Array.isArray(p) && fin(p[0]) && fin(p[1]) ? [p[0], p[1]] : null);
function ring(v: unknown): Pt[] | null {
  if (!Array.isArray(v) || v.length > 4000) return null;
  const out: Pt[] = [];
  for (const p of v) {
    const q = point(p);
    if (!q) return null;
    out.push(q);
  }
  return out.length >= 3 ? out : null;
}

export function parseSavedPlan(v: unknown): SavedPlan | null {
  const r = rec(v);
  if (!r || !fin(r.eastFt) || !fin(r.northFt) || !fin(r.turnDeg)) return null;
  const checked = checkFootprint({ widthFt: r.widthFt, depthFt: r.depthFt, ...(r.outline ? { outline: r.outline } : {}), attachments: r.attachments });
  if (!checked.ok) return null;
  return {
    label: typeof r.label === "string" && r.label.trim() ? r.label.trim().slice(0, 80) : "Your building",
    widthFt: checked.value.widthFt,
    depthFt: checked.value.depthFt,
    outline: r.outline ? checked.value.ringFt : null,
    attachments: checked.value.attachments,
    eastFt: r.eastFt,
    northFt: r.northFt,
    turnDeg: r.turnDeg,
    anchor: fin(rec(r.anchor)?.lat) && fin(rec(r.anchor)?.lon) ? { lat: rec(r.anchor)!.lat as number, lon: rec(r.anchor)!.lon as number } : null,
    ...(typeof r.savedAt === "string" ? { savedAt: r.savedAt.slice(0, 40) } : {}),
  };
}

export function parsePlanContext(v: unknown): PlanContext | null {
  const r = rec(v);
  if (!r || r.schema !== "plan-context/1") return null;
  const env = rec(r.envelope);
  const state = env?.state === "setbacks" || env?.state === "whole_lot" ? env.state : "not_drawn";
  const frontEdges: Array<[Pt, Pt]> = [];
  for (const e of Array.isArray(r.frontEdges) ? r.frontEdges.slice(0, 50) : []) {
    const a = Array.isArray(e) ? point(e[0]) : null;
    const b = Array.isArray(e) ? point(e[1]) : null;
    if (a && b) frontEdges.push([a, b]);
  }
  const buildings: PlanContext["buildings"] = [];
  for (const raw of Array.isArray(r.buildings) ? r.buildings.slice(0, 200) : []) {
    const b = rec(raw);
    const g = ring(b?.ring);
    if (b && g) buildings.push({ id: typeof b.id === "string" ? b.id.slice(0, 60) : "building", ring: g });
  }
  const saved = parseSavedPlan(r.savedPlan);
  const num = (v: unknown) => (fin(v) && v >= 0 ? v : null);
  const word = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);
  const sb = rec(r.setbacks);
  const ea = rec(r.easements);
  const pl = rec(r.pipeline);
  return {
    lot: ring(r.lot),
    envelope: { state, ring: ring(env?.ring) },
    frontEdges,
    frontEdgesSource: frontEdges.length && (r.frontEdgesSource === "record" || r.frontEdgesSource === "osm_road") ? r.frontEdgesSource : null,
    buildings,
    buildingsState: r.buildingsState === "present" || r.buildingsState === "none" ? r.buildingsState : "unknown",
    buildingsSource: word(r.buildingsSource),
    buildingsVintage: word(r.buildingsVintage),
    setbacks: sb ? { frontFt: num(sb.frontFt), sideFt: num(sb.sideFt), rearFt: num(sb.rearFt), streetSideFt: num(sb.streetSideFt) } : null,
    easements:
      ea && (ea.state === "on_record" || ea.state === "none_on_record" || ea.state === "unknown") ? { state: ea.state, count: num(ea.count) ?? 0 } : null,
    pipeline:
      pl && (pl.state === "near" || pl.state === "none" || pl.state === "unknown") ? { state: pl.state, nearestFt: num(pl.nearestFt), searchFt: num(pl.searchFt) } : null,
    savedPlan: saved,
    propertySaved: r.propertySaved === true || saved !== null,
  };
}
