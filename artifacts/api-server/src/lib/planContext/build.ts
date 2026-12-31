/**
 * plan-context/1: what "see a plan on your lot" needs, free (Nick 12-29: setbacks are used and drawn by default, never
 * charged). The lot outline, the buildable area, the street front edges and the existing buildings, all as [lng, lat].
 * Every value comes from what the record already serves; nothing is derived here beyond choosing it:
 *
 *   lot, envelope  site-facts/1 over the one-door record (parcelPolygon, envelopePolygon: the setback inset, or the whole
 *                  lot when no setbacks are on record). Where setbacks are on record but no inset polygon is served, the
 *                  card draw's own envelope derivation.
 *   frontEdges     the parcel outline's segments under the record's boundary edges with role front (side_corner, the second
 *                  street side, is not a front). The edges' own end points are local metres and are never served. Where the
 *                  record names no front, the segments along the street centreline that runs by the lot (the situs street
 *                  first), read as the envelope draw reads it. Never from lot shape or a point: no road, no front.
 *                  frontEdgesSource says which of the two it was, so an inferred front is never taken for a recorded one.
 *   buildings      the building-footprint atoms.
 *   setbacks, easements, pipeline  the record's own figures; a pipeline is a distance from the lot, never a line.
 *
 * No owner data is read into the answer.
 */

import { boundaryEdgeFactFromRecord } from "../boundaryEdgeFactRead";
import { loadBuildingFootprintFactAtom } from "../buildingFootprintFactRead";
import { loadPipelineFactAtom } from "../pipelineFactRead";
import { tryComposeEnvelopeModelForDraw } from "../buildableEnvelope/parcelDrawEnvelopeModel";
import { labelEdges } from "../buildableEnvelope/edgeLabeling";
import { fetchNearbyRoads, namedRoadsToCandidates, type NamedRoad } from "../buildableEnvelope/roads";
import { readOneDoorRecord, type OneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import { buildSiteFacts, ENVELOPE_BASIS_WHOLE_LOT } from "../siteFacts/build";
import { matchEdgesToRing, outerRingOf, type EdgeEndpoints } from "../siteFacts/geometry";

export type LngLat = [number, number];

export type PlanContext = {
  schema: "plan-context/1";
  parcelNodeId: string;
  lot: LngLat[] | null;
  envelope: { state: "setbacks" | "whole_lot" | "not_drawn"; ring: LngLat[] | null };
  frontEdges: Array<[LngLat, LngLat]>;
  /** record: the property record names the front. osm_road: read from the road map. null when frontEdges is empty. */
  frontEdgesSource: "record" | "osm_road" | null;
  buildings: Array<{ id: string; ring: LngLat[] }>;
  /** unknown: the footprint read refused, so "no buildings" must not be read from an empty list. */
  buildingsState: "present" | "none" | "unknown";
  buildingsSource: string | null;
  buildingsVintage: string | null;
  /** The setback distances on record; null when none are. */
  setbacks: { frontFt: number | null; sideFt: number | null; rearFt: number | null; streetSideFt: number | null } | null;
  easements: { state: "on_record" | "none_on_record" | "unknown"; count: number };
  /** nearestFt is from the lot itself (0: on or across it). searchFt is how far out the record looked. */
  pipeline: { state: "near" | "none" | "unknown"; nearestFt: number | null; searchFt: number | null };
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

/**
 * The edge atoms' end points are local metres in their own frame, not [lng, lat]. They are laid onto the parcel outline
 * (as site-facts does) and the front is the outline's own segments. Nothing is returned when they cannot be laid on it.
 */
function frontEdgesOf(parcelNodeId: string, record: OneDoorRecord | null): PlanContext["frontEdges"] {
  const read = boundaryEdgeFactFromRecord(parcelNodeId, record);
  if (read.state !== "present") return [];
  const geom = record?.facts.parcelGeometry;
  const value = geom?.state === "value" ? obj(geom.value) : null;
  const outer = value ? outerRingOf(value.geometry) : null;
  const place = obj(value?.placementPoint);
  if (!outer || typeof place?.lng !== "number" || typeof place?.lat !== "number") return [];
  const ends: EdgeEndpoints[] = [];
  for (const e of read.edges) {
    const raw = obj(e.interior)?.edgeEndpoints;
    const a = Array.isArray(raw) ? point(raw[0]) : null;
    const b = Array.isArray(raw) ? point(raw[1]) : null;
    // Every edge is needed to register the outline: one without end points leaves the front untied.
    if (!a || !b) return [];
    ends.push({ edgeIndex: e.edgeIndex, start: a, end: b });
  }
  const front = new Set(read.edges.filter((e) => e.role === "front").map((e) => e.edgeIndex));
  const segs = new Set(matchEdgesToRing(outer.ring, [place.lng, place.lat], ends).flatMap((m) => (front.has(m.edgeIndex) ? (m.segs ?? []) : [])));
  return [...segs].sort((a, b) => a - b).map((k) => [outer.ring[k]!, outer.ring[(k + 1) % outer.ring.length]!]);
}

/** OSM ways a lot does not front on: driveways and tracks (often the lot's own), paths, and roads with no access. */
const NOT_A_STREET = new Set([
  "service", "track", "footway", "path", "cycleway", "bridleway", "steps", "pedestrian", "corridor", "platform",
  "proposed", "construction", "abandoned", "raceway", "motorway", "motorway_link",
]);
/** How far past the lot's farthest corner a street centreline may run; the labeller's own frontage bound is 45 m. */
const ROAD_REACH_M = 45;
const ROAD_RADIUS_MAX_M = 800;
const M_PER_DEG_LAT = 111_320;

/**
 * The front from road centrelines, for a lot whose record names none (unincorporated lots with no street read). The search
 * reaches the lot's farthest corner: on acreage the street is far outside a small circle round the middle.
 */
async function roadFrontEdges(lot: LngLat[] | null, situsAddress: string | null): Promise<PlanContext["frontEdges"]> {
  if (!lot) return [];
  const lat = lot.reduce((s, p) => s + p[1], 0) / lot.length;
  const lng = lot.reduce((s, p) => s + p[0], 0) / lot.length;
  const k = Math.cos((lat * Math.PI) / 180);
  const reach = Math.max(...lot.map(([x, y]) => Math.hypot((x - lng) * k, y - lat) * M_PER_DEG_LAT));
  // Counter-clockwise, as the labeller numbers its edges.
  const area = lot.reduce((s, [x, y], i) => s + (x - lng) * (lot[(i + 1) % lot.length]![1] - lat) - (lot[(i + 1) % lot.length]![0] - lng) * (y - lat), 0);
  const ring = area < 0 ? [...lot].reverse() : lot;
  const radiusMeters = Math.min(ROAD_RADIUS_MAX_M, Math.ceil(reach + ROAD_REACH_M));
  // Bounded under the caller's 30 s: one try and one retry.
  const roads = (await fetchNearbyRoads({ lat, lng, radiusMeters, timeoutMs: 8_000 }).catch((): NamedRoad[] => [])).filter((r) => !NOT_A_STREET.has(r.highway ?? ""));
  if (!roads.length) return [];
  const labeled = labelEdges({ ring, roads: namedRoadsToCandidates(roads), situsAddress });
  if (labeled?.signal !== "road") return [];
  return labeled.edges.filter((e) => e.label === "front").map((e) => [ring[e.index]!, ring[(e.index + 1) % ring.length]!]);
}

type BuildingsPart = Pick<PlanContext, "buildings" | "buildingsState" | "buildingsSource" | "buildingsVintage">;

async function buildingsOf(parcelNodeId: string): Promise<BuildingsPart> {
  const read = await loadBuildingFootprintFactAtom(parcelNodeId).catch(() => null);
  const none = { buildings: [], buildingsSource: null, buildingsVintage: null };
  if (!read || read.state === "refused") return { ...none, buildingsState: "unknown" };
  if (read.state === "absent") return { ...none, buildingsState: "none", buildingsSource: read.sourceAdapter ?? read.source };
  const buildings: PlanContext["buildings"] = [];
  for (const f of read.footprints) {
    const coords = f.footprintGeometry?.coordinates;
    const ring = Array.isArray(coords) ? ringOf(coords[0]) : null;
    if (ring) buildings.push({ id: f.footprintId ?? f.structureRole ?? "building", ring });
  }
  // Footprints on record with no usable outline cannot be avoided: that is not "no buildings".
  return {
    buildings,
    buildingsState: buildings.length ? "present" : "unknown",
    buildingsSource: read.sourceAdapter ?? read.source,
    buildingsVintage: read.sourceVintage,
  };
}

const FT_PER_M = 3.28084;
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function setbacksOf(facts: Record<string, unknown>): PlanContext["setbacks"] {
  const sides = obj(facts.setbacksPerSideFt);
  const side = (k: string) => numOrNull(obj(sides?.[k])?.value);
  const out = { frontFt: side("front"), sideFt: side("side"), rearFt: side("rear"), streetSideFt: side("streetSide") };
  return Object.values(out).some((v) => v !== null) ? out : null;
}

function easementsOf(record: OneDoorRecord): PlanContext["easements"] {
  const f = record.facts.easements;
  if (f?.state === "value" && Array.isArray(f.value) && f.value.length > 0) return { state: "on_record", count: f.value.length };
  return { state: f?.state === "not-on-record" ? "none_on_record" : "unknown", count: 0 };
}

/** The nearest line from the record's pipeline rows (or value): near with a distance, none, or nothing to say. */
function pipelineClaim(rows: Obj[]): PlanContext["pipeline"] | null {
  const near = rows.filter((r) => r.nearPipeline === true);
  const searchM = rows.map((r) => numOrNull(r.bufferMeters)).find((n) => n !== null) ?? null;
  const searchFt = searchM === null ? null : Math.round(searchM * FT_PER_M);
  if (near.length) {
    const metres = near.map((r) => numOrNull(r.nearestPipelineDistanceMeters)).filter((n): n is number => n !== null);
    return { state: "near", nearestFt: metres.length ? Math.round(Math.min(...metres) * FT_PER_M * 10) / 10 : null, searchFt };
  }
  return rows.some((r) => r.nearPipeline === false) ? { state: "none", nearestFt: null, searchFt } : null;
}

async function pipelineOf(parcelNodeId: string, record: OneDoorRecord): Promise<PlanContext["pipeline"]> {
  const f = record.facts.pipelines;
  if (f?.state === "value") {
    const rows = (Array.isArray(f.value) ? f.value : [f.value]).map(obj).filter((r): r is Obj => r !== null);
    const claim = pipelineClaim(rows);
    if (claim) return claim;
  }
  const unknown = { state: "unknown" as const, nearestFt: null, searchFt: null };
  // A county served by the record only: its word stands. Elsewhere the pipeline atom the property read already uses.
  if (record.mode === "on") return unknown;
  const atom = await loadPipelineFactAtom(parcelNodeId).catch(() => null);
  return atom?.state === "present" ? (pipelineClaim([atom as unknown as Obj]) ?? unknown) : unknown;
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
  const facts = buildSiteFacts(read.record).facts as Record<string, unknown>;
  const siteLot = ringOf(obj(obj(facts.parcelPolygon)?.value)?.ring);
  const lot = siteLot ?? (geometry?.type === "Polygon" && Array.isArray(coords) ? ringOf(coords[0]) : null);
  const recorded = frontEdgesOf(parcelNodeId, read.record);
  const situs = read.record.facts.situsAddress;
  const [frontEdges, envelope, buildings, pipeline] = await Promise.all([
    recorded.length ? recorded : roadFrontEdges(lot, situs?.state === "value" && typeof situs.value === "string" ? situs.value : null),
    envelopeOf(parcelNodeId, read.record, lot),
    buildingsOf(parcelNodeId),
    pipelineOf(parcelNodeId, read.record),
  ]);
  return {
    kind: "context",
    context: {
      schema: "plan-context/1",
      parcelNodeId,
      lot,
      envelope,
      frontEdges,
      frontEdgesSource: frontEdges.length ? (recorded.length ? "record" : "osm_road") : null,
      ...buildings,
      setbacks: setbacksOf(facts),
      easements: easementsOf(read.record),
      pipeline,
    },
  };
}
