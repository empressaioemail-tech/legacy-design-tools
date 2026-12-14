/**
 * A building a person placed on their lot ("your building"), as the export paths take it.
 * ring = [lng, lat] points (WGS84), open or closed; label is drawn at the building.
 * Pure: no I/O. Person-facing text never prints coordinates.
 */
import { createHash } from "node:crypto";

export type ProposedBuildingInput = { ring: Array<[number, number]>; label: string };

export const PROPOSED_RING_MIN_POINTS = 4;
export const PROPOSED_RING_MAX_POINTS = 200;
export const PROPOSED_LABEL_MAX_CHARS = 80;

export type ProposedBuildingCheck =
  | { ok: true; value: ProposedBuildingInput }
  | { ok: false; reason: string };

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

export function checkProposedBuilding(x: unknown): ProposedBuildingCheck {
  if (!x || typeof x !== "object" || Array.isArray(x)) return { ok: false, reason: "no_building" };
  const o = x as Record<string, unknown>;
  if (!Array.isArray(o.ring)) return { ok: false, reason: "bad_ring" };
  if (o.ring.length < PROPOSED_RING_MIN_POINTS) return { ok: false, reason: "ring_too_short" };
  if (o.ring.length > PROPOSED_RING_MAX_POINTS) return { ok: false, reason: "ring_too_long" };
  const ring: Array<[number, number]> = [];
  for (const p of o.ring) {
    if (!Array.isArray(p) || p.length !== 2) return { ok: false, reason: "bad_ring" };
    const [lng, lat] = p as unknown[];
    if (typeof lng !== "number" || typeof lat !== "number" || !Number.isFinite(lng) || !Number.isFinite(lat)) {
      return { ok: false, reason: "bad_ring" };
    }
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return { ok: false, reason: "ring_out_of_range" };
    ring.push([lng, lat]);
  }
  if (typeof o.label !== "string") return { ok: false, reason: "bad_label" };
  const label = o.label.replace(CONTROL_CHARS, "").trim();
  if (label.length < 1) return { ok: false, reason: "bad_label" };
  if (label.length > PROPOSED_LABEL_MAX_CHARS) return { ok: false, reason: "label_too_long" };
  return { ok: true, value: { ring, label } };
}

/** What a person is told when their building cannot be used. No coordinates. */
export const PROPOSED_BUILDING_REFUSAL_MESSAGE =
  "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.";

/**
 * Short stable id of one building (first 16 hex of sha256 over the 7-decimal ring and the label).
 * The same building is the same id; a moved or relabelled one is a different one.
 */
export function proposedBuildingHash(b: ProposedBuildingInput): string {
  const norm = JSON.stringify({ r: b.ring.map(([x, y]) => [Number(x.toFixed(7)), Number(y.toFixed(7))]), l: b.label });
  return createHash("sha256").update(norm).digest("hex").slice(0, 16);
}

/** The export kinds that can draw a building. Terrain and feasibility cannot, so they refuse one before any charge. */
export const BUILDING_EXPORT_KINDS = ["siteplan", "flood"] as const;
