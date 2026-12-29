/**
 * plan-context/1: what "see a plan on your lot" needs, free (Nick 12-29: setbacks are used and drawn by default, never
 * charged). The lot outline, the buildable area, the street front edges and the existing buildings, all as [lng, lat].
 * Every value comes from what the record already serves; nothing is derived here beyond choosing it:
 *
 *   lot, envelope  site-facts/1 over the one-door record (parcelPolygon, envelopePolygon: the setback inset, or the whole
 *                  lot when no setbacks are on record). Where setbacks are on record but no inset polygon is served, the
 *                  card draw's own envelope derivation.
 *   frontEdges     the record's boundary edges with role front (side_corner, the second street side, is not a front).
 *   buildings      the building-footprint atoms.
 *
 * No owner data is read into the answer.
 */

import { boundaryEdgeFactFromRecord } from "../boundaryEdgeFactRead";
import { loadBuildingFootprintFactAtom } from "../buildingFootprintFactRead";
import { tryComposeEnvelopeModelForDraw } from "../buildableEnvelope/parcelDrawEnvelopeModel";
import { readOneDoorRecord, type OneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import { buildSiteFacts, ENVELOPE_BASIS_WHOLE_LOT } from "../siteFacts/build";

export type LngLat = [number, number];

export type PlanContext = {
  schema: "plan-context/1";
  parcelNodeId: string;
  lot: LngLat[] | null;
  envelope: { state: "setbacks" | "whole_lot" | "not_drawn"; ring: LngLat[] | null };
  frontEdges: Array<[LngLat, LngLat]>;
  buildings: Array<{ id: string; ring: LngLat[] }>;
  /** unknown: the footprint read refused, so "no buildings" must not be read from an empty list. */
  buildingsState: "present" | "none" | "unknown";
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const point = (v: unknown): LngLat | null =>
  Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "number" && Number.isFinite(v[0]) && Number.isFinite(v[1]) ? [v[0], v[1]] : null;

/** An open or closed ring of at least three [lng, lat] points, returned open. */
function ringOf(v: unknown): LngLat[] | null {
  if (!Array.isArray(v)) return null;
  const out: LngLat[] = [];
  for (const p of v) {
    const q = point(p);
    if (!q) return null;
    out.push(q);
  }
  const [first, last] = [out[0], out[out.length - 1]];
  if (out.length > 1 && first![0] === last![0] && first![1] === last![1]) out.pop();
  return out.length >= 3 ? out : null;
}

function frontEdgesOf(parcelNodeId: string, record: OneDoorRecord | null): PlanContext["frontEdges"] {
  const read = boundaryEdgeFactFromRecord(parcelNodeId, record);
  if (read.state !== "present") return [];
  const out: PlanContext["frontEdges"] = [];
  for (const e of read.edges) {
    if (e.role !== "front") continue;
    const ends = obj(e.interior)?.edgeEndpoints;
    const a = Array.isArray(ends) ? point(ends[0]) : null;
    const b = Array.isArray(ends) ? point(ends[1]) : null;
    if (a && b) out.push([a, b]);
  }
  return out;
}

async function buildingsOf(parcelNodeId: string): Promise<Pick<PlanContext, "buildings" | "buildingsState">> {
  const read = await loadBuildingFootprintFactAtom(parcelNodeId).catch(() => null);
  if (!read || read.state === "refused") return { buildings: [], buildingsState: "unknown" };
  if (read.state === "absent") return { buildings: [], buildingsState: "none" };
  const buildings: PlanContext["buildings"] = [];
  for (const f of read.footprints) {
    const coords = f.footprintGeometry?.coordinates;
    const ring = Array.isArray(coords) ? ringOf(coords[0]) : null;
    if (ring) buildings.push({ id: f.footprintId ?? f.structureRole ?? "building", ring });
  }
  // Footprints on record with no usable outline cannot be avoided: that is not "no buildings".
  return { buildings, buildingsState: buildings.length ? "present" : "unknown" };
}

async function envelopeOf(parcelNodeId: string, record: OneDoorRecord, lot: LngLat[] | null): Promise<PlanContext["envelope"]> {
  const facts = buildSiteFacts(record).facts as Record<string, unknown>;
  const basis = obj(obj(facts.envelopeBasis)?.value)?.basis;
  if (basis === ENVELOPE_BASIS_WHOLE_LOT) return { state: "whole_lot", ring: lot };
  const served = ringOf(obj(obj(facts.envelopePolygon)?.value)?.ring);
  if (served) return { state: "setbacks", ring: served };
  const geom = record.facts.parcelGeometry;
  const place = geom?.state === "value" ? obj(obj(geom.value)?.placementPoint) : null;
  if (typeof place?.lat !== "number" || typeof place?.lng !== "number") return { state: "not_drawn", ring: null };
  const drawn = await tryComposeEnvelopeModelForDraw({ parcelNodeId, queryPoint: { latitude: place.lat, longitude: place.lng } }).catch(() => null);
  if (drawn?.state !== "modelled") return { state: "not_drawn", ring: null };
  const ring = ringOf(drawn.model.ringLngLat);
  if (!ring) return { state: "not_drawn", ring: null };
  return { state: drawn.model.envelopeBasis === ENVELOPE_BASIS_WHOLE_LOT ? "whole_lot" : "setbacks", ring };
}

export type PlanContextRead = { kind: "context"; context: PlanContext } | { kind: "parcel-not-found" } | { kind: "unavailable" };

export async function readPlanContext(parcelNodeId: string): Promise<PlanContextRead> {
  const read = await readOneDoorRecord(parcelNodeId, { entitlements: [] });
  if (read.kind === "parcel-not-found") return { kind: "parcel-not-found" };
  if (read.kind === "unavailable") return { kind: "unavailable" };
  const geom = read.record.facts.parcelGeometry;
  const geometry = geom?.state === "value" ? obj(obj(geom.value)?.geometry) : null;
  const coords = geometry?.coordinates;
  const siteLot = ringOf(obj(obj((buildSiteFacts(read.record).facts as Record<string, unknown>).parcelPolygon)?.value)?.ring);
  const lot = siteLot ?? (geometry?.type === "Polygon" && Array.isArray(coords) ? ringOf(coords[0]) : null);
  const [envelope, buildings] = await Promise.all([envelopeOf(parcelNodeId, read.record, lot), buildingsOf(parcelNodeId)]);
  return {
    kind: "context",
    context: { schema: "plan-context/1", parcelNodeId, lot, envelope, frontEdges: frontEdgesOf(parcelNodeId, read.record), ...buildings },
  };
}
