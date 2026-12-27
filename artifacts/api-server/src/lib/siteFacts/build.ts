/**
 * site-facts/1 builder. Pure: one-door record in, document out. It reads ONLY `record.facts` (the reader's
 * `GET /property-nodes/:id/record`). No other source: no draw block, no client-side value, no DXF, no default.
 *
 * Provenance per field: `on_record` (the door states it), `derived` (computed here, or by the door, from facts on
 * the record; `method` says how) or `not_on_record` (value null, never 0; `reason` says why).
 */
import { boundaryEdgeFactFromRecord, type BoundaryEdgeItem } from "../boundaryEdgeFactRead";
import { resolveInSfha } from "../floodHazardFactFromParcelRecord";
import type { ParcelRecordFloodZoneRow } from "../parcelRecordFactRead";
import type { OneDoorFact, OneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import type { OneDoorGroundElevationResult, OneDoorLiveFactsResult } from "../oneDoor/oneDoorLiveFacts";
import { SITE_FACTS_CANONICALIZATION, siteFactsSha256 } from "./canonical";
import { SITE_FACTS_FIELD_NAMES, SITE_FACTS_SCHEMA, type SiteFactsFieldName } from "./fieldList";
import { branchTestFromCondition, validBranchTest, type BranchTest } from "./branchTest";
import { frontFrame, LOCAL_FRAME_METHOD, matchEdgesToRing, minAreaRectangle, outerRingOf, ringAreaSqFt, segLengthFt, toLocalFt, toLocalFtExact, type EdgeEndpoints, type EdgeSegs, type LonLat, type XY } from "./geometry";

export const ENVELOPE_BASIS_WHOLE_LOT = "whole_lot_no_setbacks_on_record" as const;
export const ENVELOPE_BASIS_SETBACKS = "setbacks" as const;
export const WHOLE_LOT_LABEL = "Whole lot: no setbacks on record";
export const WHOLE_LOT_WORDS = "No setbacks are on record for this parcel; the envelope is the whole lot.";

export type Status = "on_record" | "derived" | "not_on_record";
export type Field<T> = {
  value: T | null;
  status: Status;
  source: string | null;
  asOf: string | null;
  method?: string;
  reason?: string;
  wouldComeFrom?: string;
};

const DOOR = "one-door record";
const NOT_SERVED_BY_RECORD = "The one-door record does not serve this fact.";

/**
 * One sentence break, never two: reasons are composed from the door's own words (which may already end in a period)
 * plus our own sentences, so a doubled period ("..") is collapsed to one. A real ellipsis ("...") is left alone.
 */
export function tidyReason(text: string): string {
  return text.replace(/(?<!\.)\.\.(?!\.)/g, ".");
}

function notOn<T>(reason: string, wouldComeFrom?: string): Field<T> {
  return { value: null, status: "not_on_record", source: null, asOf: null, reason: tidyReason(reason), ...(wouldComeFrom ? { wouldComeFrom } : {}) };
}

function srcOf(f: OneDoorFact | undefined, fallback = DOOR): string {
  const a = f?.source?.adapter;
  const v = f?.source?.vintage;
  return a ? (v ? `${a} ${v}` : a) : fallback;
}

function onRecord<T>(f: OneDoorFact, value: T, extra: Partial<Field<T>> = {}): Field<T> {
  return { value, status: "on_record", source: srcOf(f), asOf: f.source?.asOf ?? null, ...extra };
}

function derived<T>(f: OneDoorFact | undefined, value: T, method: string, extra: Partial<Field<T>> = {}): Field<T> {
  return { value, status: "derived", source: srcOf(f), asOf: f?.source?.asOf ?? null, method, ...extra };
}

/** Why a fact is not a value, in the door's own words plus its code. Never a number. */
function whyNot(f: OneDoorFact | undefined, rail: string): string {
  if (!f) return `The record carries no ${rail} fact.`;
  const code = typeof f.detail?.code === "string" ? f.detail.code : null;
  const words = f.words && f.words.trim() ? f.words.trim() : f.state;
  return code ? `${words} (${f.state}: ${code})` : `${words} (${f.state})`;
}

function asRec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
const r2 = (n: number): number => Math.round(n * 100) / 100;
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A number from a scalar fact: a bare number, or an object carrying `value` / `feet`. */
function numberOf(f: OneDoorFact | undefined): number | null {
  if (!f || f.state !== "value") return null;
  const direct = numOrNull(f.value);
  if (direct !== null) return direct;
  const rec = asRec(f.value);
  return rec ? (numOrNull(rec.value) ?? numOrNull(rec.feet)) : null;
}

function scalar<T extends number | string>(f: OneDoorFact | undefined, rail: string, pick: (f: OneDoorFact) => T | null, wouldComeFrom?: string): Field<T> {
  if (!f || f.state !== "value") return notOn(whyNot(f, rail), wouldComeFrom);
  const v = pick(f);
  return v === null ? notOn(`The ${rail} fact is a value the reader could not read as a ${rail}.`, wouldComeFrom) : onRecord(f, v);
}

// ---------------------------------------------------------------------------
// Setbacks
// ---------------------------------------------------------------------------

export type Branch = { condition: string | null; label: string | null; citation: string | null; valueFt: number | null; text: string | null; test?: BranchTest };
export type SideSetback = Field<number> & { conditional: boolean; basis?: string; branches?: Branch[] };

const SIDE_RAILS = [
  ["front", "setbackFrontFt", "front"],
  ["rear", "setbackRearFt", "rear"],
  ["side", "setbackSideFt", "side"],
  ["streetSide", "setbackCornerFt", "corner"],
] as const;

export const CONDITIONAL_FLATTEN_METHOD = "flattened: the largest numeric branch value (the most restrictive); every branch is kept in `branches`";

function sideSetback(f: OneDoorFact | undefined, rail: string, dim: string): SideSetback {
  const rec = f && f.state === "value" ? asRec(f.value) : null;
  if (f && rec && rec.kind === "conditional" && Array.isArray(rec.branches)) {
    const branches: Branch[] = rec.branches.map((b) => {
      const br = asRec(b) ?? {};
      const d = asRec(br[dim]) ?? {};
      const condition = strOrNull(br.condition);
      // Only a condition the rule text states as a number gets a machine-readable test; never invented.
      const test = validBranchTest(br.test) ?? branchTestFromCondition(condition);
      return {
        condition,
        label: strOrNull(br.label),
        citation: strOrNull(br.citation),
        valueFt: numOrNull(d.value),
        text: strOrNull(d.text),
        ...(test ? { test } : {}),
      };
    });
    const nums = branches.map((b) => b.valueFt).filter((n): n is number => n !== null);
    const basis = `Conditional ordinance: the setback depends on the condition in each branch. ${nums.length ? "The number shown is the largest branch value." : "No branch states one number."}`;
    if (nums.length === 0) {
      return { ...notOn<number>("A conditional set with no single number; see branches."), conditional: true, basis, branches };
    }
    return { ...derived(f, Math.max(...nums), CONDITIONAL_FLATTEN_METHOD), conditional: true, basis, branches };
  }
  const n = numberOf(f);
  if (f && n !== null) return { ...onRecord(f, n), conditional: false };
  return { ...notOn<number>(f && f.state === "value" ? `The ${rail} value is not a number.` : whyNot(f, rail)), conditional: false };
}

/** A ring of [lon, lat] numbers, open (a repeated closing point dropped), or null. */
function ringOfLonLat(raw: unknown): LonLat[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LonLat[] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || typeof p[0] !== "number" || typeof p[1] !== "number" || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    out.push([p[0], p[1]]);
  }
  const f = out[0];
  const l = out[out.length - 1];
  if (out.length > 1 && f && l && f[0] === l[0] && f[1] === l[1]) out.pop();
  return out.length >= 3 ? out : null;
}

// ---------------------------------------------------------------------------
// Edges
// ---------------------------------------------------------------------------

export type EdgeLabel = "front" | "rear" | "side" | "street_side";
const LABELS: Record<string, EdgeLabel> = { front: "front", rear: "rear", side: "side", side_corner: "street_side" };

type Vertex = { index: number; lonLat: LonLat; localFt: XY };

export type EdgeRecord = {
  edge: number;
  atomEdgeIndexes: number[];
  label: EdgeLabel | null;
  segs: number[] | null;
  startVertex: Vertex | null;
  endVertex: Vertex | null;
  lengthFt: number | null;
  setbackFt: Field<number> & { conditional?: true };
  streetName: Field<string>;
  roadNodeId: string | null;
  adjacency: string | null;
  status: Status;
  source: string | null;
  asOf: string | null;
  reason?: string;
};

function endpointsOf(e: BoundaryEdgeItem): EdgeEndpoints | null {
  const raw = e.interior?.edgeEndpoints;
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [a, b] = raw as unknown[];
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  const nums = [a[0], a[1], b[0], b[1]];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return { edgeIndex: e.edgeIndex, start: [a[0] as number, a[1] as number], end: [b[0] as number, b[1] as number] };
}

type Group = { items: BoundaryEdgeItem[]; label: EdgeLabel | null };

/**
 * Consecutive atoms of the same front or street-side label on the same road are ONE frontage (a curve chorded into many atoms),
 * including a frontage split where the atom numbering starts and ends. Two consecutive atoms of one label with no outline
 * corner between them (the served outline is simplified) are also one edge.
 */
function groupEdges(items: readonly BoundaryEdgeItem[], noCornerBetween: (a: number, b: number) => boolean): Group[] {
  const sorted = [...items].sort((a, b) => a.edgeIndex - b.edgeIndex);
  const groups: Group[] = [];
  for (const it of sorted) {
    const label = it.role ? (LABELS[it.role] ?? null) : null;
    const prev = groups[groups.length - 1];
    const prevLast = prev?.items[prev.items.length - 1];
    const mergeable =
      prev !== undefined &&
      prevLast !== undefined &&
      label !== null &&
      prev.label === label &&
      prevLast.edgeIndex + 1 === it.edgeIndex &&
      (prevLast.facingRoad?.roadNodeId ?? null) === (it.facingRoad?.roadNodeId ?? null) &&
      (label === "front" || label === "street_side" || noCornerBetween(prevLast.edgeIndex, it.edgeIndex));
    if (mergeable) prev!.items.push(it);
    else groups.push({ items: [it], label });
  }
  // The seam: the last atom and atom 0 are neighbours on the ring too.
  const first = groups[0];
  const last = groups[groups.length - 1];
  if (first && last && first !== last && first.label !== null && first.label === last.label) {
    const head = first.items[0]!;
    const tail = last.items[last.items.length - 1]!;
    const wraps = head.edgeIndex === 0 && tail.edgeIndex === sorted.length - 1;
    const sameRoad = (tail.facingRoad?.roadNodeId ?? null) === (head.facingRoad?.roadNodeId ?? null);
    if (wraps && sameRoad && (first.label === "front" || first.label === "street_side" || noCornerBetween(tail.edgeIndex, head.edgeIndex))) {
      first.items.unshift(...last.items);
      groups.pop();
    }
  }
  return groups;
}

/**
 * A street edge's name, from the boundary-edge atom's `facingRoad` (factory #720; the engine passes it through unchanged).
 * `on_record` only when the atom states a name. Otherwise not_on_record with the reason: never a guess from the road class.
 */
function edgeStreetName(items: readonly BoundaryEdgeItem[], road: string | null, doorSource: string, doorAsOf: string | null): Field<string> {
  const named = items.map((i) => i.facingRoad).find((r) => r && strOrNull(r.streetName));
  const name = named ? strOrNull(named.streetName) : null;
  if (named && name) {
    return { value: name, status: "on_record", source: strOrNull(named.streetNameSource) ?? `${doorSource} (road name)`, asOf: strOrNull(named.streetNameAsOf) ?? doorAsOf };
  }
  const wouldComeFrom = "Factory #720 street names on the boundary-edge facingRoad, once re-run for this county on production.";
  if (!road) return notOn("The record carries no road for this edge.", wouldComeFrom);
  return notOn(`The record names the road by node id (${road}) and class only; its facingRoad carries no streetName.`, wouldComeFrom);
}

function vertexAt(ring: readonly LonLat[], local: readonly XY[], i: number): Vertex {
  return { index: i, lonLat: ring[i]!, localFt: local[i]! };
}

function groupSetback(items: readonly BoundaryEdgeItem[], doorSource: string, asOf: string | null): Field<number> {
  const vals = items.map((i) => i.setback);
  const bad = vals.find((s) => s.state !== "value");
  if (bad) return notOn(`The edge carries no setback figure (${bad.state}): ${bad.basis}`);
  const feet = vals.map((s) => (s.state === "value" ? s.feet : NaN));
  if (feet.some((f) => f !== feet[0])) return notOn("The chorded segments of this edge carry differing setbacks.");
  return { value: feet[0]!, status: "on_record", source: doorSource, asOf };
}

/**
 * One edge, one number. On a CONDITIONAL side the per-edge setbackFt is exactly the side's own field (same value, status, source,
 * asOf and method words; `conditional: true`), not the door's atom figure for the edge, which can be a different branch. The raw
 * branches stay on setbacksPerSideFt only. A side that is not conditional keeps the edge's own figure.
 */
const EDGE_LABEL_SIDE: Record<EdgeLabel, "front" | "rear" | "side" | "streetSide"> = { front: "front", rear: "rear", side: "side", street_side: "streetSide" };
function edgeSetbackAsSide(label: EdgeLabel | null, own: Field<number>, perSide: Record<string, SideSetback>, atomStatesNone: boolean): Field<number> & { conditional?: true } {
  const s = label ? perSide[EDGE_LABEL_SIDE[label]] : undefined;
  // Neither the side nor the edge atom has a figure: the edge says what the side says (does not apply, not on record), never
  // the atom writer's own lookup words.
  if (s && !s.conditional && s.value === null && atomStatesNone) {
    const { conditional: _c, ...field } = s;
    return field;
  }
  if (!s || !s.conditional) return own;
  const { conditional: _c, basis: _b, branches: _br, ...field } = s;
  return { ...field, conditional: true };
}

// ---------------------------------------------------------------------------
// Flood
// ---------------------------------------------------------------------------

function floodRows(f: OneDoorFact | undefined): ParcelRecordFloodZoneRow[] | null {
  if (!f || f.state !== "value" || !Array.isArray(f.value)) return null;
  const rows: ParcelRecordFloodZoneRow[] = [];
  for (const p of f.value) {
    const r = asRec(p);
    if (!r) continue;
    rows.push({
      zone: strOrNull(r.zone),
      subtype: strOrNull(r.subtype),
      isSfha: typeof r.isSfha === "boolean" ? r.isSfha : null,
      floodway: r.floodway === true,
      baseFloodElevation: numOrNull(r.bfe),
      dfirmId: strOrNull(r.dfirmId),
      areaShare: numOrNull(r.areaShare),
      overlap: r.overlap === "partial" || r.overlap === "sliver" ? r.overlap : "single",
      method: strOrNull(r.method),
      sourceVintage: strOrNull(r.sourceVintage),
    });
  }
  return rows.length ? rows : null;
}

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

export const SITE_FACTS_FOLLOW_UPS = [
  "ASCE 7 wind speed.",
  "NOAA Atlas 14 rainfall intensity at 5 minutes and 1 hour.",
  "Ground temperature.",
] as const;

export type SiteFactsDocument = {
  schema: typeof SITE_FACTS_SCHEMA;
  parcelId: string;
  retrievedAt: string;
  sha256: string;
  canonicalization: typeof SITE_FACTS_CANONICALIZATION;
  units: Record<string, string>;
  doorMode: string;
  facts: Record<SiteFactsFieldName, unknown>;
  gaps: Array<{ field: string; reason: string; wouldComeFrom: string | null }>;
  followUps: readonly string[];
};

export const SITE_FACTS_UNITS = {
  length: "international_foot (1 ft = 0.3048 m exactly)",
  area: "square_foot",
  percent: "0 to 100 (40 means 40 percent)",
  elevation: "foot, datum named on the field; no datum is assumed",
  angle: "degrees clockwise from true north unless a field says otherwise",
  polygonCrs: "EPSG:4326, coordinates [longitude, latitude] in degrees",
  ringWinding: "counter-clockwise, interior on the left",
  ringClosed: "false: the first point is not repeated at the end",
  localFrame: "east/north feet about referencePoint on the WGS84 ellipsoid (M north-south, N*cos(lat) east-west at the reference latitude), +y true north (derived)",
  segmentIndex: "seg i is the segment from ring point i to ring point i+1; the last seg closes to point 0",
  setbackSides: "front, rear, side, streetSide; streetSide is the corner (street-side) setback",
  frontEdgeBearingDeg: "true bearing, degrees clockwise from north, from the start of the first front seg to the end of the last",
  edgeLabels: "front | rear | side | street_side; street_side is the record's side_corner",
} as const;

/** The field leaves a gap can sit on: the four sides, the street-tied lot dimensions inside lotDimensions, or the field itself. */
function gapLeaves(name: string, f: unknown): Array<[string, Field<unknown>]> {
  if (name === "setbacksPerSideFt") return Object.entries(f as Record<string, Field<unknown>>).map(([k, v]) => [`${name}.${k}`, v]);
  const leaves: Array<[string, Field<unknown>]> = [[name, f as Field<unknown>]];
  const tied = name === "lotDimensions" ? asRec((f as Field<unknown>).value)?.streetTied : null;
  if (tied && typeof tied === "object") leaves.push([`${name}.streetTied`, tied as Field<unknown>]);
  return leaves;
}

/** What the one door's service said when asked for soil and climate. `undefined` means it was not asked. */
export type SiteFactsLive = OneDoorLiveFactsResult | undefined;

export const SOIL_SOURCE = "USDA SSURGO via Soil Data Access";
export const CLIMATE_SOURCE = "NOAA NCEI climate normals 1991-2020 (nearest station)";
export const DESIGN_CONDITIONS_SOURCE = "NOAA NCEI Integrated Surface Database (ISD) hourly observations, computed by Smart Site (hauska-engine design-conditions table)";
const LIVE_ROUTE = "retrieval-api GET /live-facts (hauska-engine #686), the one door's soil and climate service";

/** The State Plane CRS and unit this response states, from the statePlaneCrs fact. Every other length stays in international feet. */
function statePlaneUnitWords(f: Field<Record<string, unknown>>): string {
  const v = f.value;
  if (f.status === "not_on_record" || !v) return "not on record: no State Plane CRS is stated for this parcel";
  const m = typeof v.unitInMeters === "number" ? `, 1 ft = ${v.unitInMeters} m` : "";
  return `${v.crs} (${v.datum ?? "NAD83"} ${v.zone ?? "Texas State Plane"}), unit ${v.unit}${m}; used only by statePlaneCrs, no length in this document is in this unit`;
}

/** What the reader said when asked for ground elevation over this parcel's outline. `undefined` means it was not asked. */
export type SiteFactsGround = OneDoorGroundElevationResult | undefined;

export const GROUND_ELEVATION_SOURCE = "USGS 3DEP bare-earth DEM, derived live by the one-door reader over the parcel outline";
const GROUND_ROUTE = "retrieval-api GET /live-facts?lat&lng&parcelId&only=groundElevation (hauska-engine), derived from the USGS 3DEP DEM";
export const BFE_DATUM_NOT_CARRIED_REASON = "datum not carried in the stored flood rows; re-ingest needed";

/**
 * The vertical datum of the BFE this document states as bfeFt (the highest BFE across the parcel's zones).
 *   - The datum is the one FEMA states on the NFHL row that carries that BFE (V_DATUM, carried by the factory as `verticalDatum`).
 *   - Every BFE-bearing row agrees (case and spacing aside): on_record. They differ: DERIVED, the datum of the row that carries
 *     the highest BFE, and the method names the others (the figure bfeFt is that row's own).
 *   - No BFE-bearing row has the key at all: the stored rows predate the datum. not_on_record with the factory re-ingest reason.
 *   - The key is present and null on the row that carries the highest BFE: FEMA states none for it. not_on_record, and it says so.
 *   - A length unit stated and not feet makes bfeFt unusable as feet; both are then not_on_record (never converted by guess).
 * NAVD88 is never assumed, whatever the county.
 */
function bfeDatumField(flood: OneDoorFact, payloads: readonly unknown[]): { datum: Field<string>; unitNotFeet: string | null } {
  const bfeRows = payloads
    .map((p) => asRec(p))
    .filter((r): r is Record<string, unknown> => !!r && r.isSfha !== false && numOrNull(r.bfe) !== null);
  const wouldComeFrom = "hauska-factory flood-ingest (verticalDatum / lenUnit from FEMA NFHL V_DATUM / LEN_UNIT), after nfhl-flood-zone-sub is rebuilt and flood-ingest is re-run for this county";
  if (bfeRows.length === 0) return { datum: notOn("No base flood elevation on the record for this parcel's flood zones, so there is no BFE datum to state."), unitNotFeet: null };
  const carried = bfeRows.filter((r) => "verticalDatum" in r);
  if (carried.length === 0) return { datum: notOn(BFE_DATUM_NOT_CARRIED_REASON, wouldComeFrom), unitNotFeet: null };
  const top = Math.max(...bfeRows.map((r) => r.bfe as number));
  const topRows = bfeRows.filter((r) => r.bfe === top);
  const unit = [...bfeRows].map((r) => strOrNull(r.lenUnit)).find((u) => u !== null && !/^(feet|foot|ft)$/i.test(u)) ?? null;
  if (unit) return { datum: notOn(`The flood rows state the BFE's length unit as "${unit}", not feet; bfeFt is not a figure in feet and no datum is served for it.`), unitNotFeet: unit };
  const topDatum = topRows.map((r) => strOrNull(r.verticalDatum)).find((d) => d !== null) ?? null;
  if (!topDatum) {
    const others = [...new Set(carried.map((r) => strOrNull(r.verticalDatum)).filter((d): d is string => d !== null))];
    return {
      datum: notOn(`FEMA states no vertical datum (V_DATUM is blank) on the flood row that carries the highest BFE${others.length ? `; other BFE rows state ${others.join(", ")}, which is not borrowed for it` : ""}.`),
      unitNotFeet: null,
    };
  }
  const key = (d: string) => d.toUpperCase().replace(/[\s_-]+/g, "");
  const datums = [...new Map(carried.map((r) => strOrNull(r.verticalDatum)).filter((d): d is string => d !== null).map((d) => [key(d), d] as const)).values()];
  const missing = bfeRows.length - carried.filter((r) => strOrNull(r.verticalDatum) !== null).length;
  if (datums.length === 1 && missing === 0) return { datum: onRecord(flood, topDatum), unitNotFeet: null };
  const others = datums.filter((d) => key(d) !== key(topDatum));
  return {
    datum: derived(flood, topDatum, `the datum FEMA states on the flood row that carries the highest BFE (bfeFt)${others.length ? `; other BFE rows state ${others.join(", ")}` : ""}${missing ? `; ${missing} BFE row(s) state none` : ""}`),
    unitNotFeet: null,
  };
}

/**
 * Ground elevation at the envelope. DERIVED live by the reader from the USGS 3DEP DEM over the parcel's own outline; the datum
 * is the one the 3DEP source raster states (read from the service's catalog, never assumed). `scope` says what the numbers cover:
 *   envelope: the envelope IS the whole lot (no setbacks on record), so the lot's numbers are the envelope's.
 *   lot: the door serves no envelope polygon when setbacks are on record, so these are the whole lot's numbers; the envelope
 *        lies inside the lot, so its min and max sit within them.
 * A nodata or zero-fill cell is never an elevation: the reader drops them, and a lot it cannot measure is not_on_record.
 */
function groundElevationField(ground: SiteFactsGround, wholeLot: boolean, doorMode: string): Field<Record<string, unknown>> {
  if (ground === undefined) {
    return notOn(doorMode === "on" ? "Ground elevation was not asked: the record carries no placement point to ask the reader about." : "The one door does not serve this county (mode off or shadow).", GROUND_ROUTE);
  }
  if (ground.kind === "skip") return notOn(`No ground elevation: ${ground.reason}.`, GROUND_ROUTE);
  if (ground.kind === "failed") return notOn("The live ground-elevation lookup failed just now; retry.", GROUND_ROUTE);
  const f = ground.fact;
  const v = f.state === "value" ? asRec(f.value) : null;
  if (f.state !== "value" || !v) {
    return notOn(f.state === "failed" ? "The live ground-elevation lookup failed just now; retry." : `Ground elevation is not on record for this parcel: ${strOrNull(f.words) ?? f.state}.`, GROUND_ROUTE);
  }
  const lot = asRec(v.lot);
  const datum = strOrNull(v.verticalDatum);
  const [min, max, mean] = [numOrNull(lot?.minFt), numOrNull(lot?.maxFt), numOrNull(lot?.meanFt)];
  if (!lot || !datum || min === null || max === null || mean === null) {
    return notOn("The reader's ground-elevation fact is not complete (no min, max, mean or datum); nothing is served from it.", GROUND_ROUTE);
  }
  const src = asRec(f.source);
  const scope = wholeLot ? "envelope" : "lot";
  return {
    value: {
      scope,
      minFt: min,
      maxFt: max,
      meanFt: mean,
      verticalDatum: datum,
      verticalDatumText: strOrNull(v.verticalDatumText),
      unit: "international foot",
      lot,
      envelope: wholeLot ? lot : null,
      envelopeIsWholeLot: wholeLot,
      sourceProject: strOrNull(v.sourceProject),
      acquisitionDate: strOrNull(v.acquisitionDate),
      resolutionMetersFetched: numOrNull(v.resolutionMetersFetched),
      nativePixelSize: numOrNull(v.nativePixelSize),
      meaning: wholeLot
        ? "The envelope is the whole lot (no setbacks on record), so these are the ground elevations over the lot outline."
        : "Setbacks are on record. The envelope polygon is served separately (envelopePolygon); these ground elevations are over the whole lot outline, not over that polygon. The envelope lies inside the lot, so its own minimum and maximum are within these.",
    },
    status: "derived",
    source: GROUND_ELEVATION_SOURCE,
    asOf: strOrNull(src?.asOf),
    method: `${strOrNull(v.method) ?? "mean, min and max of the USGS 3DEP DEM cells inside the polygon"}${wholeLot ? "; the envelope is the whole lot, so the polygon is the lot outline" : "; computed over the whole lot outline, not over the separately served envelopePolygon"}`,
  };
}

export function buildSiteFacts(record: OneDoorRecord, opts: { now?: () => Date; live?: SiteFactsLive; ground?: SiteFactsGround } = {}): SiteFactsDocument {
  const F = record.facts;
  const parcelId = record.parcelNodeId;
  const facts = {} as Record<SiteFactsFieldName, unknown>;
  const reserve = (name: SiteFactsFieldName, reason: string, from: string) => (facts[name] = notOn(reason, from));

  // ---- identity -----------------------------------------------------------
  facts.parcelId = { value: parcelId, status: "on_record", source: DOOR, asOf: record.readAt };
  const line = F.situsAddress;
  if (line && line.state === "value" && strOrNull(line.value)) {
    facts.address = onRecord(line, {
      line: strOrNull(line.value),
      city: F.situsCity?.state === "value" ? strOrNull(F.situsCity.value) : null,
      state: F.situsState?.state === "value" ? strOrNull(F.situsState.value) : null,
      zip: F.situsZip?.state === "value" ? strOrNull(F.situsZip.value) : null,
    });
  } else facts.address = notOn(whyNot(line, "situsAddress"));
  facts.streetName = notOn("No boundary edges on the record, so no front edge to take a street name from.", "Factory #720 street names on the boundary-edge facingRoad (front edge).");
  const countyName = F.countyName;
  const fips = record.countyFips ?? (F.countyFips?.state === "value" ? strOrNull(F.countyFips.value) : null) ?? (/^\d{5}/.test(parcelId) ? parcelId.slice(0, 5) : null);
  facts.county =
    countyName && countyName.state === "value" && strOrNull(countyName.value)
      ? onRecord(countyName, { name: strOrNull(countyName.value), fips })
      : fips
        ? { value: { name: null, fips }, status: "derived", source: DOOR, asOf: record.readAt, method: "county FIPS read from the parcel id", reason: "county name not on the record" }
        : notOn(whyNot(countyName, "countyName"));
  const countyNameOut = (): string | null => (facts.county as Field<{ name: string | null }>).value?.name ?? null;

  // ---- outline ------------------------------------------------------------
  const geomFact = F.parcelGeometry;
  const gv = geomFact && geomFact.state === "value" ? asRec(geomFact.value) : null;
  const outer = gv ? outerRingOf(gv.geometry) : null;
  const place = asRec(gv?.placementPoint);
  const lon0 = numOrNull(place?.lng);
  const lat0 = numOrNull(place?.lat);
  const origin: LonLat | null = lon0 !== null && lat0 !== null ? [lon0, lat0] : null;
  let ring: LonLat[] | null = null;
  let localRing: XY[] | null = null;
  /** The same vertices, unrounded: every length, area and dimension below is computed from these. */
  let exactRing: XY[] | null = null;
  if (outer && origin && geomFact) {
    ring = outer.ring;
    localRing = toLocalFt(ring, origin);
    exactRing = toLocalFtExact(ring, origin);
    facts.parcelPolygon = onRecord(geomFact, {
      crs: "EPSG:4326",
      ring,
      winding: "ccw",
      closed: false,
      partCount: outer.partCount,
      note: outer.partCount > 1 ? "A multi-part parcel: this is the largest part." : null,
      sourceWinding: outer.sourceWinding,
    });
    facts.parcelPolygonLocalFt = derived(geomFact, { crs: "local east/north feet about referencePoint", ring: localRing, winding: "ccw", closed: false }, LOCAL_FRAME_METHOD);
    facts.referencePoint = onRecord(geomFact, { lon: origin[0], lat: origin[1], crs: "EPSG:4326", meaning: "the record's placement point; origin of parcelPolygonLocalFt" });
    facts.gridConvergenceDeg = derived(geomFact, 0, "the local frame is true-north aligned; the State Plane convergence is under statePlaneCrs");
  } else {
    const why = whyNot(geomFact, "parcelGeometry");
    facts.parcelPolygon = notOn(why);
    facts.parcelPolygonLocalFt = notOn(why);
    facts.referencePoint = notOn(why);
    facts.gridConvergenceDeg = notOn("No outline, so no frame to state a convergence for.");
  }
  // State Plane CRS and its grid convergence (hauska-engine #691): derived on the door from the county and the outline.
  const spFact = F.statePlaneCrs;
  const spv = spFact && spFact.state === "value" ? asRec(spFact.value) : null;
  const spCode = numOrNull(spv?.epsgUsFt);
  const spWould = "hauska-engine #691: facts.statePlaneCrs and facts.statePlaneConvergenceDeg on the one-door record (not yet deployed or not served for this county).";
  if (spFact && spv && spCode !== null && strOrNull(spv.crs) && strOrNull(spv.unit)) {
    const convFact = F.statePlaneConvergenceDeg;
    const convDeg = convFact && convFact.state === "value" ? numOrNull(convFact.value) : null;
    const sign = strOrNull(convFact?.detail?.signConvention);
    const conv: Field<number> & { unit: "degrees"; signConvention: string | null } =
      convFact && convDeg !== null && sign
        ? { ...derived(convFact, convDeg, strOrNull(convFact.detail?.method) ?? "Lambert Conformal Conic convergence at the parcel centroid"), unit: "degrees", signConvention: sign }
        : { ...notOn<number>(convFact ? (convDeg === null ? "The record's State Plane convergence is not a number." : "The record's State Plane convergence carries no sign convention, so it is not served.") : `The record carries no State Plane convergence${!ring ? " (no outline on the record to take a centroid from)" : ""}.`, spWould), unit: "degrees" as const, signConvention: null };
    facts.statePlaneCrs = derived(
      spFact,
      {
        crs: strOrNull(spv.crs),
        epsg: spCode,
        unit: strOrNull(spv.unit),
        unitInMeters: numOrNull(spv.unitInMeters),
        zone: strOrNull(spv.zone),
        zoneCode: strOrNull(spv.zoneCode),
        datum: strOrNull(spv.datum),
        projection: strOrNull(spv.projection),
        epsgMeters: numOrNull(spv.epsgMeters),
        centralMeridianDeg: numOrNull(spv.centralMeridianDeg),
        // The grid-to-true-north angle for THIS zone at the parcel centroid. The top-level gridConvergenceDeg is the local frame's own (0).
        gridConvergenceDeg: conv,
        meaning: "NAD83 Texas State Plane zone for the county. Its unit is the US survey foot, which differs from the international foot every length in this document uses.",
      },
      strOrNull(spFact.detail?.method) ?? "county to Texas State Plane zone table",
    );
  } else {
    facts.statePlaneCrs = notOn(spFact ? whyNot(spFact, "statePlaneCrs") : "The record carries no State Plane CRS (hauska-engine #691 is not deployed, or the county is outside the table).", spWould);
  }

  // ---- lot ----------------------------------------------------------------
  const la = F.lotArea;
  const laV = la && la.state === "value" ? asRec(la.value) : null;
  const sqft = numOrNull(laV?.sqft);
  if (exactRing && geomFact) {
    facts.lotAreaSqFt = derived(geomFact, Math.round(ringAreaSqFt(exactRing)), `area of parcelPolygonLocalFt (shoelace, unrounded vertices), in the ${LOCAL_FRAME_METHOD}; the parcel shape, not the deeded roll acreage`);
  } else {
    facts.lotAreaSqFt = la && laV && sqft !== null ? derived(la, sqft, `door-derived lot area, method ${strOrNull(laV.method) ?? "unstated"} (shape area; not the deeded roll acreage; no outline on the record to recompute it from)`) : notOn(whyNot(la, "lotArea"));
  }
  const ld = F.lotDimensions;
  const ldV = ld && ld.state === "value" ? asRec(ld.value) : null;
  const mar = exactRing ? minAreaRectangle(exactRing) : null;
  facts.lotDimensions =
    exactRing && geomFact && mar
      ? derived(
          geomFact,
          {
            shortSideFt: Math.round(mar.shortSideFt * 100) / 100,
            longSideFt: Math.round(mar.longSideFt * 100) / 100,
            rectangularity: Math.round(mar.rectangularity * 1000) / 1000,
            irregular: mar.rectangularity < 0.75,
            meaning: "sides of the smallest rectangle (any rotation) holding the parcel shape; not a surveyed frontage and not tied to the street. The street-tied frontage and depth, when a single front edge is named, are in streetTied",
          },
          `smallest-area bounding rectangle of parcelPolygonLocalFt (rotating hull edges, unrounded vertices), in the ${LOCAL_FRAME_METHOD}; irregular when rectangularity is under 0.75`,
        )
      : ld && ldV
      ? derived(
          ld,
          {
            shortSideFt: numOrNull(ldV.shortSideFt),
            longSideFt: numOrNull(ldV.longSideFt),
            rectangularity: numOrNull(ldV.rectangularity),
            irregular: typeof ldV.irregular === "boolean" ? ldV.irregular : null,
            meaning: "sides of the smallest rectangle holding the parcel shape; not a surveyed frontage and not tied to the street",
          },
          `door-derived, method ${strOrNull(ldV.method) ?? "unstated"}`,
        )
      : notOn(whyNot(ld, "lotDimensions"));

  // ---- setbacks per side --------------------------------------------------
  const perSide: Record<string, SideSetback> = {};
  for (const [name, rail, dim] of SIDE_RAILS) perSide[name] = sideSetback(F[rail], rail, dim);
  facts.setbacksPerSideFt = perSide;

  // ---- edges, front edge --------------------------------------------------
  const edgeRead = boundaryEdgeFactFromRecord(parcelId, record);
  const edgeFact = F.boundaryEdges;
  let edges: EdgeRecord[] = [];
  let frontIdx: number[] = [];
  if (edgeRead.state === "present" && edgeFact) {
    const endpoints = edgeRead.edges.map(endpointsOf);
    const allEnd = endpoints.every((e) => e !== null);
    const matched: EdgeSegs[] =
      ring && origin && allEnd
        ? matchEdgesToRing(ring, origin, endpoints as EdgeEndpoints[])
        : edgeRead.edges.map((e) => ({ edgeIndex: e.edgeIndex, segs: null, reason: !ring ? "No parcel outline on the record to tie edges to." : "An edge carries no end points." }));
    const segsOf = new Map(matched.map((m) => [m.edgeIndex, m]));
    const groups = groupEdges(edgeRead.edges, (a, b) => {
      const ma = segsOf.get(a);
      const mb = segsOf.get(b);
      return !!ma && !!mb && ma.segs !== null && mb.segs !== null && !ma.endOnVertex && !mb.startOnVertex;
    });
    const asOf = edgeFact.source?.asOf ?? null;
    const doorSource = srcOf(edgeFact);
    edges = groups.map((g, i) => {
      const ms = g.items.map((it) => segsOf.get(it.edgeIndex)!);
      const found = ms.every((m) => m.segs !== null) ? (ms as Array<Extract<EdgeSegs, { segs: number[] }>>) : null;
      // An edge is tied only when it starts and ends on outline vertices: a part of a segment has no seg index of its own.
      const whole = !!found && found[0]!.startOnVertex && found[found.length - 1]!.endOnVertex && found.some((m) => m.segs.length > 0);
      const tied = whole;
      let segs: number[] | null = null;
      let startV: Vertex | null = null;
      let endV: Vertex | null = null;
      let reason: string | undefined;
      if (tied && ring && localRing) {
        const parts = found!;
        segs = [...new Set(parts.flatMap((m) => m.segs))];
        startV = vertexAt(ring, localRing, parts[0]!.startVertex);
        endV = vertexAt(ring, localRing, parts[parts.length - 1]!.endVertex);
      } else {
        const bad = ms.find((m) => m.segs === null) as Extract<EdgeSegs, { segs: null }> | undefined;
        reason = bad?.reason ?? "The edge does not start and end on parcel outline vertices (it covers only part of an outline segment), so it is not tied to a ring segment.";
      }
      let len: number | null = null;
      if (segs && exactRing) {
        const er = exactRing;
        len = Math.round(segs.reduce((s, k) => s + segLengthFt(er, k), 0) * 100) / 100;
      }
      const road = g.items[0]!.facingRoad?.roadNodeId ?? null;
      return {
        edge: i,
        atomEdgeIndexes: g.items.map((it) => it.edgeIndex),
        label: g.label,
        segs,
        startVertex: startV,
        endVertex: endV,
        lengthFt: len,
        setbackFt: edgeSetbackAsSide(g.label, groupSetback(g.items, doorSource, asOf), perSide, g.items.every((it) => it.setback.state !== "value")),
        streetName: edgeStreetName(g.items, road, doorSource, asOf),
        roadNodeId: road,
        adjacency: g.items[0]!.adjacencyKind,
        status: g.label ? ("on_record" as const) : ("not_on_record" as const),
        source: doorSource,
        asOf,
        ...(reason ? { reason } : {}),
      };
    });
    frontIdx = edges.filter((e) => e.label === "front").map((e) => e.edge);
    facts.setbacksPerEdge = onRecord(edgeFact, edges, edges.some((e) => e.segs === null) ? { reason: "Some edges could not be tied to a ring segment; see each edge's reason." } : {});
  } else {
    facts.setbacksPerEdge = notOn(edgeRead.state === "refused" ? edgeRead.reason : "No boundary edges on the record.");
  }
  if (edges.length === 0) {
    facts.frontEdge = notOn("No boundary edges on the record, so no front edge is named. It is never guessed from the shortest edge.");
  } else if (frontIdx.length === 0) {
    facts.frontEdge = notOn("No edge on the record is labelled front (no street was read for this parcel). It is never guessed from the shortest edge.");
  } else if (edgeRead.state === "present" && edgeFact) {
    const fronts = frontIdx.map((i) => edges[i]!);
    const basis = edgeRead.edges.find((e) => e.role === "front")?.frontBasis ?? null;
    // ALWAYS a list: one entry, or two (or more) for a through or corner lot, none chosen. Each entry is the same edge record
    // that setbacksPerEdge carries (segs a plain list of ints; startVertex the start of the first seg, endVertex the end of the last).
    facts.frontEdge = onRecord(
      edgeFact,
      fronts.map((e) => ({
        edge: e.edge,
        segs: e.segs,
        startVertex: e.startVertex,
        endVertex: e.endVertex,
        basis,
        note: fronts.length > 1 ? "More than one separate front edge (a through or corner lot); each is listed and none is chosen." : null,
      })),
    );
  }

  // ---- parcel street name: the front edge's name, or nothing --------------
  {
    const wouldComeFrom = "Factory #720 street names on the boundary-edge facingRoad (front edge), once re-run for this county on production.";
    if (edges.length === 0) facts.streetName = notOn("No boundary edges on the record, so no front edge to take a street name from.", wouldComeFrom);
    else if (frontIdx.length === 0) facts.streetName = notOn("No edge on the record is labelled front, so the parcel's street name is not taken from any edge.", wouldComeFrom);
    else {
      const fronts = frontIdx.map((i) => edges[i]!);
      const names = [...new Set(fronts.map((e) => e.streetName.value).filter((n): n is string => n !== null))];
      if (fronts.some((e) => e.streetName.value === null)) {
        facts.streetName = notOn(`The front edge has no streetName: ${fronts.find((e) => e.streetName.value === null)!.streetName.reason}`, wouldComeFrom);
      } else if (names.length > 1) {
        facts.streetName = notOn(`Separate front edges name different streets (${names.join(", ")}); none is chosen.`);
      } else {
        const lead = fronts[0]!.streetName;
        facts.streetName = { value: names[0]!, status: "derived", source: lead.source, asOf: lead.asOf, method: "the street name of the edge the record labels front" };
      }
    }
  }

  // ---- envelope -----------------------------------------------------------
  const eb = F.envelopeBasis;
  const ebVal = eb && eb.state === "value" ? strOrNull(eb.value) : null;
  const buildable = F.buildableAreaSqFt;
  if (eb && ebVal === ENVELOPE_BASIS_WHOLE_LOT) {
    facts.envelopeBasis = derived(eb, { basis: ENVELOPE_BASIS_WHOLE_LOT, label: WHOLE_LOT_LABEL, words: WHOLE_LOT_WORDS }, "derived by the reader from the setback facts on the record: none is on record, so the envelope is the whole lot");
  } else if (eb && ebVal === ENVELOPE_BASIS_SETBACKS) {
    facts.envelopeBasis = derived(eb, { basis: ENVELOPE_BASIS_SETBACKS, label: null, words: null }, "derived by the reader: a buildable area is served and a setback is on record");
  } else {
    facts.envelopeBasis = notOn("The record carries no envelopeBasis (it appears once hauska-engine #690 is deployed). The basis is never guessed here.", "hauska-engine one-door facts.envelopeBasis (#690).");
  }
  const bav = numberOf(buildable);
  const wholeLot = ebVal === ENVELOPE_BASIS_WHOLE_LOT;
  // Whole lot: the buildable area IS the lot area, so it is that same number (7.7 item 1's ellipsoid area), not the door's
  // spherical figure.
  const lotAreaOut = (facts.lotAreaSqFt as Field<number>).value;
  if (buildable && bav !== null) {
    facts.buildableAreaSqFt = wholeLot
      ? derived(buildable, lotAreaOut ?? bav, "whole lot: equals the lot area because no setbacks are on record")
      : onRecord(buildable, bav, ebVal === ENVELOPE_BASIS_SETBACKS ? { method: "the door's own figure, measured in the engine's spherical frame (R = 6378137 m), which can differ from the ellipsoid frame by a few tenths of a percent; used because no setback inset polygon is stated to measure instead" } : {});
  } else facts.buildableAreaSqFt = notOn(whyNot(buildable, "buildableAreaSqFt"));

  // The front frame: exactly one front edge tied to the outline gives a chord (from the start of its first seg to the end of its last).
  // Shared by envelopeDimensions and lotDimensions.streetTied, so both refuse in the same words.
  let frontRef: { from: XY; to: XY; edge: EdgeRecord } | { reason: string };
  if (frontIdx.length !== 1) {
    frontRef = { reason: frontIdx.length === 0 ? "No front edge, so no front frame: width and depth are not stated." : "More than one front edge: width and depth are not stated for an ambiguous front." };
  } else {
    const fe = edges[frontIdx[0]!]!;
    frontRef =
      fe.startVertex && fe.endVertex && exactRing
        ? { from: exactRing[fe.startVertex.index]!, to: exactRing[fe.endVertex.index]!, edge: fe }
        : { reason: fe.reason ?? "The front edge is not tied to the parcel outline, so no front frame." };
  }
  const BEARING_MEANING = "true bearing, degrees clockwise from north, from the start of the first front seg to the end of the last";

  // The polygon the envelope is, and the exact local vertices its dimensions are measured on.
  let envelopeLocalExact: XY[] | null = null;
  let envelopeKind: "whole_lot" | "setback_inset" | null = null;
  const insetWouldComeFrom = "hauska-engine #693: facts.envelopeInset on the one-door record (the setback inset polygon; not yet deployed, or not computable for this parcel).";
  if (wholeLot && ring && localRing && geomFact) {
    envelopeLocalExact = exactRing;
    envelopeKind = "whole_lot";
    facts.envelopePolygon = derived(
      geomFact,
      { crs: "EPSG:4326", ring, winding: "ccw", closed: false, localFt: localRing, localFrame: "the same frame, vertices and vertex order as parcelPolygonLocalFt, so seg indexes line up", sameAs: "parcelPolygon" },
      `whole lot: the envelope is the parcel outline; localFt is parcelPolygonLocalFt (${LOCAL_FRAME_METHOD})`,
    );
  } else if (wholeLot) {
    facts.envelopePolygon = notOn("No parcel outline on the record.");
  } else if (ebVal !== ENVELOPE_BASIS_SETBACKS) {
    facts.envelopePolygon = notOn("The record carries no envelopeBasis, so it is not known whether the envelope is the whole lot or a setback inset; no polygon is stated.", "hauska-engine one-door facts.envelopeBasis (#690).");
  } else {
    const ins = F.envelopeInset;
    const insV = ins && ins.state === "value" ? asRec(ins.value) : null;
    const insRing = insV ? ringOfLonLat(insV.ring) : null;
    if (!ins) {
      facts.envelopePolygon = notOn("Setbacks are on record, but the record carries no envelopeInset fact: the door serves the buildable area figure and not the inset polygon.", insetWouldComeFrom);
    } else if (ins.state !== "value" || !insV) {
      const why = strOrNull(ins.detail?.reason) ?? strOrNull(ins.words) ?? ins.state;
      facts.envelopePolygon = notOn(`The setback inset polygon is not served: ${why}${strOrNull(ins.detail?.code) ? ` (${strOrNull(ins.detail?.code)})` : ""}`, insetWouldComeFrom);
    } else if (!insRing || !ring || !origin || !exactRing || !geomFact) {
      facts.envelopePolygon = notOn(!ring || !origin ? "No parcel outline on the record to state the inset polygon against." : "The record's envelopeInset ring is not a polygon of [longitude, latitude] points, so it is not served.", insetWouldComeFrom);
    } else {
      const exactInset = toLocalFtExact(insRing, origin);
      const area = ringAreaSqFt(exactInset);
      const doorArea = numOrNull(insV.areaSqFt);
      // The door's own side numbers must be the numbers this document states for each side: two read paths may not disagree.
      const doorSides = asRec(insV.sideSetbacksFt) ?? {};
      const clash = (["front", "rear", "side", "streetSide"] as const).find((k) => {
        const used = numOrNull(doorSides[k]);
        return used !== null && perSide[k]?.value !== used;
      });
      if (doorArea === null || Math.abs(doorArea - area) > 1) {
        facts.envelopePolygon = notOn("The record's envelopeInset area does not match its own ring in the document's frame, so the polygon is not served.", insetWouldComeFrom);
      } else if (clash) {
        facts.envelopePolygon = notOn(`The record's envelopeInset used a ${clash} setback of ${numOrNull(doorSides[clash])} ft, but setbacksPerSideFt.${clash} states ${perSide[clash]?.value ?? "no number"}; the two do not agree, so the polygon is not served.`, insetWouldComeFrom);
      } else {
        envelopeLocalExact = exactInset;
        envelopeKind = "setback_inset";
        // One document, one area: the buildable area is the inset polygon's area in the document's ellipsoid frame, as lotAreaSqFt is the outline's.
        facts.buildableAreaSqFt = derived(ins, Math.round(area * 100) / 100, `area of envelopePolygon.localFt (shoelace, unrounded vertices), in the ${LOCAL_FRAME_METHOD}; replaces the door's buildableAreaSqFt${bav !== null ? ` (${bav}, measured in the engine's spherical frame)` : ""} so the document carries one area for the envelope`);
        const flat = Array.isArray(insV.flattenedConditionalSides) ? (insV.flattenedConditionalSides as unknown[]).filter((x): x is string => typeof x === "string") : [];
        facts.envelopePolygon = derived(
          ins,
          {
            crs: "EPSG:4326",
            ring: insRing,
            winding: "ccw",
            closed: false,
            localFt: exactInset.map(([x, y]) => [r2(x), r2(y)] as XY),
            localFrame: "the same east/north feet about referencePoint as parcelPolygonLocalFt. These are the inset polygon's OWN vertices, not the parcel's, so seg indexes do not apply to them",
            sameAs: null,
            areaSqFt: Math.round(area * 100) / 100,
            parcelSegInsetFt: Array.isArray(insV.perSegmentInsetFt) ? insV.perSegmentInsetFt : null,
            parcelSegLabels: Array.isArray(insV.segmentLabels) ? insV.segmentLabels : null,
            sideSetbacksFt: { front: numOrNull(doorSides.front), rear: numOrNull(doorSides.rear), side: numOrNull(doorSides.side), streetSide: numOrNull(doorSides.streetSide) },
            conditionalSidesFlattened: flat,
            meaning: "The parcel outline moved inward, segment by segment, by that segment's own setback. Not an inscribed rectangle and not a footprint.",
          },
          `inset of the parcel outline, each segment by its side's setback (front, rear, side, streetSide by edge label); a conditional side uses the served largest-branch value (${CONDITIONAL_FLATTEN_METHOD})${flat.length ? `, here: ${flat.join(", ")}` : ", none here"}; computed by the one door (facts.envelopeInset) in the WGS84 ellipsoid frame; areaSqFt and localFt are measured on the door's lon/lat ring in the ${LOCAL_FRAME_METHOD}; buildableAreaSqFt is this polygon's area`,
        );
      }
    }
  }
  let dims: Field<unknown>;
  if (!envelopeKind || !envelopeLocalExact) {
    dims = wholeLot
      ? "reason" in frontRef
        ? notOn(frontRef.reason)
        : notOn("No parcel outline on the record, so no front frame.")
      : notOn(`Envelope dimensions need the envelope polygon, which is not stated: ${(facts.envelopePolygon as Field<unknown>).reason ?? "no polygon"}`, insetWouldComeFrom);
  } else if ("reason" in frontRef) {
    dims = notOn(frontRef.reason);
  } else {
    const fr = frontFrame(envelopeLocalExact, frontRef.from, frontRef.to);
    const what = envelopeKind === "whole_lot" ? "the whole-lot polygon" : "the setback inset polygon";
    dims = fr
      ? derived(
          geomFact,
          {
            widthAlongFrontFt: fr.widthAlongFrontFt,
            depthFromFrontFt: fr.depthFromFrontFt,
            frontEdgeBearingDeg: fr.frontEdgeBearingDeg,
            frontEdgeBearingMeaning: BEARING_MEANING,
            fillRatio: fr.fillRatio,
            polygonFrontFrameFt: fr.polygonFt,
            meaning:
              "Bounding extents of the envelope polygon: width along the front edge (its chord from the first to the last front segment), depth square to it into the lot. Not an inscribed rectangle: for an odd shape they overstate what fits, and fillRatio (polygon area over width times depth) says by how much. No eaves or projections are applied.",
          },
          `bounding extents of ${what} in the front frame (+x along the front chord, +y into the lot), from unrounded vertices of the ${LOCAL_FRAME_METHOD}; frontEdgeBearingDeg is a TRUE bearing, degrees clockwise from north, pointing from the start of the first front seg to the end of the last`,
        )
      : notOn(frontRef.edge.reason ?? "The front edge is not tied to the parcel outline, so no front frame.");
  }
  facts.envelopeDimensions = dims;

  // ---- lot dimensions tied to the street ------------------------------------
  // Added inside lotDimensions.value (no new top-level key): the frontage along the one front edge and the depth square to it.
  {
    const ldField = facts.lotDimensions as Field<Record<string, unknown>>;
    if (ldField.value && ldField.status !== "not_on_record") {
      let tied: Field<unknown>;
      if (!exactRing || !geomFact) tied = notOn("No parcel outline on the record, so the lot cannot be measured against a front edge.");
      else if ("reason" in frontRef) tied = notOn(frontRef.reason);
      else {
        const fr = frontFrame(exactRing, frontRef.from, frontRef.to);
        const fe = frontRef.edge;
        const basis = edgeRead.state === "present" ? (edgeRead.edges.find((e) => e.role === "front")?.frontBasis ?? null) : null;
        tied = fr
          ? derived(
              geomFact,
              {
                frontageWidthFt: r2(Math.hypot(frontRef.to[0] - frontRef.from[0], frontRef.to[1] - frontRef.from[1])),
                depthSquareToFrontFt: fr.depthFromFrontFt,
                frontEdgeBearingDeg: fr.frontEdgeBearingDeg,
                frontEdgeBearingMeaning: BEARING_MEANING,
                frontEdge: fe.edge,
                frontEdgeLengthAlongEdgeFt: fe.lengthFt,
                streetName: fe.streetName.value,
                roadNodeId: fe.roadNodeId,
                frontBasis: basis,
                lotExtentAlongFrontFt: fr.widthAlongFrontFt,
                fillRatio: fr.fillRatio,
                meaning:
                  "Street-tied lot dimensions. frontageWidthFt is the length of the front edge along the front (the chord from the start of its first seg to the end of its last). depthSquareToFrontFt is the extent of the whole lot square to the front edge's bearing. lotExtentAlongFrontFt is the lot's widest extent along the front direction, which can exceed the frontage on a flag lot or a widening lot. No eaves or projections are applied.",
              },
              `frontage = chord of the single front edge; depth = extent of parcelPolygonLocalFt square to that chord (unrounded vertices of the ${LOCAL_FRAME_METHOD}); defined only for exactly one front edge tied to the outline`,
            )
          : notOn(fe.reason ?? "The front edge is not tied to the parcel outline, so no front frame.");
      }
      ldField.value = { ...ldField.value, streetTied: tied };
    }
  }

  // ---- jurisdiction, zoning ----------------------------------------------
  const city = F.cityLimits;
  const etj = F.etjStatus;
  const cityName = city?.state === "value" ? strOrNull(city.value) : null;
  const etjRaw = etj?.state === "value" ? (strOrNull(etj.value) ?? strOrNull(asRec(etj.value)?.status)) : null;
  if (city && cityName && etjRaw === "present") {
    facts.jurisdiction = notOn("The record says both inside city limits and inside an ETJ; the two disagree and neither is chosen.");
  } else if (city && cityName) {
    facts.jurisdiction = onRecord(city, { status: "in_city_limits", city: cityName, county: countyNameOut() });
  } else if (etj && etjRaw === "present") {
    facts.jurisdiction = onRecord(etj, { status: "etj", city: strOrNull(asRec(etj.value)?.cityName), county: countyNameOut() });
  } else if (city && city.state === "not-on-record" && etjRaw !== "unresolved" && etjRaw !== "conflicting") {
    facts.jurisdiction = onRecord(city, { status: "unincorporated", city: null, county: countyNameOut() }, { reason: "city limits checked and none on record" });
  } else facts.jurisdiction = notOn(whyNot(city, "cityLimits"));
  const iz = F.ieccClimateZone;
  const izv = iz && iz.state === "value" ? asRec(iz.value) : null;
  if (iz && izv && strOrNull(izv.zone)) {
    facts.ieccClimateZone = derived(
      iz,
      { zone: strOrNull(izv.zone), zoneNumber: numOrNull(izv.zoneNumber), moisture: strOrNull(izv.moisture), countyFips: strOrNull(izv.countyFips), edition: strOrNull(iz.detail?.edition) ?? "IECC 2021" },
      `county table: ${strOrNull(iz.detail?.table) ?? "IECC 2021 county climate zones (DOE/PNNL-33270)"}`,
    );
  } else {
    facts.ieccClimateZone = notOn(iz ? whyNot(iz, "ieccClimateZone") : "The record carries no IECC climate zone (hauska-engine #691 is not deployed, or the county is outside the table).", "hauska-engine #691: facts.ieccClimateZone, the IECC 2021 county table (DOE/PNNL-33270).");
  }
  facts.zoningDistrict = scalar(F.zoningDistrict, "zoningDistrict", (f) => strOrNull(f.value) ?? strOrNull(asRec(f.value)?.district));

  // ---- flood --------------------------------------------------------------
  const flood = F.flood;
  const rows = floodRows(flood);
  if (flood && rows) {
    const primary = rows.find((r) => r.zone) ?? rows[0]!;
    facts.floodZone = onRecord(flood, { zone: primary.zone, subtype: primary.subtype, floodway: rows.some((r) => r.floodway) });
    const { inSfha, touchesSfhaEdge } = resolveInSfha(rows);
    facts.sfha =
      inSfha === null
        ? notOn("At least one flood zone on the record cannot be classed as in or out of the special flood hazard area, and none is in.")
        : derived(flood, { sfha: inSfha, touchesSfhaEdge }, "any SFHA zone with a non-sliver overlap makes the parcel in; a sliver-only touch is NOT in (touchesSfhaEdge true)");
    facts.floodZones = onRecord(
      flood,
      rows.map((r) => ({ zone: r.zone, subtype: r.subtype, isSfha: r.isSfha, floodway: r.floodway, bfeFt: r.baseFloodElevation, areaShare: r.areaShare, overlap: r.overlap })),
    );
    const bfes = rows.filter((r) => r.isSfha !== false).map((r) => r.baseFloodElevation).filter((n): n is number => n !== null);
    const { datum, unitNotFeet } = bfeDatumField(flood, flood.value as unknown[]);
    facts.bfeFt = unitNotFeet
      ? notOn(`The flood rows state the BFE's length unit as "${unitNotFeet}", not feet; it is not served as a figure in feet.`)
      : bfes.length ? derived(flood, Math.max(...bfes), "the highest base flood elevation among the parcel's flood zones (zone rows carry no separate parcel-level BFE)") : notOn("No base flood elevation on the record for this parcel's flood zones.");
    facts.bfeDatum = datum;
  } else {
    const why = flood && flood.state === "not-on-record" ? `Flood checked and no flood zone on record (${flood.words})` : whyNot(flood, "flood");
    facts.floodZone = notOn(why);
    facts.sfha = notOn(flood && flood.state === "not-on-record" ? "No flood zone on the record; the special flood hazard flag is not stated." : why);
    facts.floodZones = notOn(why);
    facts.bfeFt = notOn(why);
    facts.bfeDatum = notOn(why);
  }
  facts.groundElevationAtEnvelopeFt = groundElevationField(opts.ground, ebVal === ENVELOPE_BASIS_WHOLE_LOT, record.mode);

  // ---- soil ---------------------------------------------------------------
  const soil = F.soil;
  const sv = soil && soil.state === "value" ? asRec(soil.value) : null;
  const live = opts.live;
  const liveSoil = live && live.kind === "facts" ? live.facts.soil : undefined;
  const liveSv = liveSoil && liveSoil.state === "value" ? asRec(liveSoil.value) : null;
  const liveSoilAsOf = strOrNull(asRec(liveSoil?.source)?.asOf);
  // Why there is no soil value, never a number: the record's own word, then what the live route said.
  let soilWhy = `${whyNot(soil, "soil")} Soil is a live-only fact on the record.`;
  if (!sv) {
    if (live === undefined) soilWhy += " The live soil route was not asked.";
    else if (live.kind === "skip") soilWhy += ` The live soil route (${LIVE_ROUTE}) is not reachable or not armed on this reader.`;
    else if (!liveSoil) soilWhy += " The live soil route carried no soil fact.";
    else if (liveSoil.state === "failed") soilWhy += ` The live soil lookup failed just now (${LIVE_ROUTE}); retry.`;
    else if (liveSoil.state !== "value") soilWhy += ` The live soil lookup answered: ${strOrNull(liveSoil.words) ?? liveSoil.state}.`;
    else soilWhy += " The live soil value could not be read.";
  }
  const soilFrom = `${LIVE_ROUTE}; the record does not serve it.`;
  /** A value the door's soil service states: `on_record`, sourced to USDA, dated by the lookup. Map-unit representative values, not a site test. */
  const liveField = <T extends number | string>(v: T): Field<T> => ({ value: v, status: "on_record", source: SOIL_SOURCE, asOf: liveSoilAsOf });
  const soilNum = (key: string, name: SiteFactsFieldName) => {
    const n = numOrNull(sv?.[key]);
    const ln = numOrNull(liveSv?.[key]);
    if (sv && soil) facts[name] = n !== null ? onRecord(soil, n) : notOn(`The soil fact carries no ${key}.`);
    else if (liveSv) facts[name] = ln !== null ? liveField(ln) : notOn(`The USDA map unit carries no ${key}; it is not on record for this map unit.`);
    else facts[name] = notOn(soilWhy, soilFrom);
  };
  const soilStr = (key: string, name: SiteFactsFieldName) => {
    const s = strOrNull(sv?.[key]);
    const ls = strOrNull(liveSv?.[key]);
    if (sv && soil) facts[name] = s !== null ? onRecord(soil, s) : notOn(`The soil fact carries no ${key}.`);
    else if (liveSv) facts[name] = ls !== null ? liveField(ls) : notOn(`The USDA map unit carries no ${key}; it is not on record for this map unit.`);
    else facts[name] = notOn(soilWhy, soilFrom);
  };
  soilNum("saturatedHydraulicConductivitySurfaceUmPerS", "saturatedHydraulicConductivitySurfaceUmPerS");
  soilNum("saturatedHydraulicConductivityMinTop150cmUmPerS", "saturatedHydraulicConductivityMinTop150cmUmPerS");
  soilNum("bulkDensitySurfaceGPerCm3", "bulkDensitySurfaceGPerCm3");
  soilNum("bulkDensityWeightedTop150cmGPerCm3", "bulkDensityWeightedTop150cmGPerCm3");
  soilStr("hydrologicSoilGroup", "hydrologicSoilGroup");
  soilStr("drainageClass", "drainageClass");
  soilNum("waterTableDepthMinFeet", "waterTableDepthMinFt");
  soilNum("depthToBedrockMinFeet", "depthToBedrockMinFt");
  const geotech = "From a geotechnical report; Smart Site never estimates it.";
  facts.soilCohesionC = notOn(geotech, "A geotechnical report for the lot.");
  facts.soilFrictionAnglePhi = notOn(geotech, "A geotechnical report for the lot.");
  facts.soilUnitWeightGamma = notOn(geotech, "A geotechnical report for the lot.");

  // ---- on record only -----------------------------------------------------
  facts.platBuildingLines = notOn("No platted building-line fact exists on the door.", "The recorded plat (county plat records), not on the door.");
  const rowsOf = (f: OneDoorFact | undefined, rail: string): Field<unknown[]> =>
    f && f.state === "value" && Array.isArray(f.value) && f.value.length > 0 ? onRecord(f, f.value) : notOn(f && f.state === "value" ? `The ${rail} fact has no rows.` : whyNot(f, rail));
  facts.easements = rowsOf(F.easements, "easements");
  facts.utilityService = rowsOf(F.utilityService, "utilityService");
  facts.septicOssf = rowsOf(F.ossf, "ossf");
  const pct = (rail: string) => scalar(F[rail], rail, (f) => numberOf(f));
  facts.maxLotCoveragePct = pct("maxLotCoveragePct");
  facts.maxImperviousCoverPct = pct("maxImperviousCoverPct");
  facts.maxHeightFt = pct("maxHeightFt");

  // ---- reserved (not in v1) ----------------------------------------------
  const liveClimate = live && live.kind === "facts" ? live.facts.climate : undefined;
  const cv = liveClimate && liveClimate.state === "value" ? asRec(liveClimate.value) : null;
  const station = asRec(cv?.station);
  if (cv && station && numOrNull(station.distanceKm) !== null) {
    const annualIn = asRec(cv.annual);
    const monthlyIn = Array.isArray(cv.monthly) ? cv.monthly.map((m) => asRec(m)) : [];
    const monthly = monthlyIn.length === 12 && monthlyIn.every((m) => m !== null)
      ? monthlyIn.map((m, i) => ({
          month: numOrNull(m!.month) ?? i + 1,
          meanTempF: numOrNull(m!.meanTempF),
          maxTempF: numOrNull(m!.maxTempF),
          minTempF: numOrNull(m!.minTempF),
          precipIn: numOrNull(m!.precipitationInches),
          hdd65F: numOrNull(m!.heatingDegreeDaysBase65F),
          cdd65F: numOrNull(m!.coolingDegreeDaysBase65F),
          // NCEI publishes dew point only in the hourly normals (first-order stations); null when this station has none.
          dewPointF: numOrNull(m!.dewPointF),
        }))
      : null;
    const dewIn = asRec(cv.dewPoint);
    const dewServed = monthly !== null && monthly.some((m) => m.dewPointF !== null);
    const dsIn = asRec(cv.dewPointSource);
    const dsStation = asRec(dsIn?.station);
    const dsKind = dsIn?.kind === "hourly-normals-1991-2020" || dsIn?.kind === "isd-2015-2024" ? dsIn.kind : null;
    const dewPointSource =
      dewServed && dsKind && dsStation && numOrNull(dsStation.distanceMiles) !== null
        ? { kind: dsKind, period: strOrNull(dsIn?.period), station: { id: strOrNull(dsStation.id), name: strOrNull(dsStation.name), distanceMiles: numOrNull(dsStation.distanceMiles) } }
        : null;
    const dewFromIsd = dewPointSource?.kind === "isd-2015-2024";
    const dewPointReason = dewServed
      ? monthly!.some((m) => m.dewPointF === null)
        ? (strOrNull(dewIn?.reason) ?? "Some months of the station's hourly dew point normals were incomplete; those months are null.")
        : null
      : monthly === null
        ? "No 12-month normals set, so no monthly dew point is served."
        : (strOrNull(dewIn?.reason) ?? "The station carries no hourly dew point normals (NCEI publishes dew point only in the hourly normals), so none is served.");
    facts.noaaClimateNormals = {
      value: {
        normalsPeriod: strOrNull(cv.normalsPeriod),
        station: {
          id: strOrNull(station.id),
          name: strOrNull(station.name),
          latitudeDeg: numOrNull(station.latitude),
          longitudeDeg: numOrNull(station.longitude),
          elevationM: numOrNull(station.elevationMeters),
          distanceKm: numOrNull(station.distanceKm),
          distanceMiles: numOrNull(station.distanceMiles),
        },
        // Annual normals, unit suffixes in the names: heating and cooling degree days base 65 F, precipitation in inches, mean temperature in F.
        annual: {
          hdd65F: numOrNull(annualIn?.heatingDegreeDaysBase65F),
          cdd65F: numOrNull(annualIn?.coolingDegreeDaysBase65F),
          precipIn: numOrNull(annualIn?.precipitationInches),
          meanTempF: numOrNull(annualIn?.meanTempF),
        },
        // 12 entries, January first; a normals set that is not 12 months is not served as monthly.
        monthly,
        monthlyMeanTempF: monthly ? monthly.map((m) => m.meanTempF) : null,
        // 12 values, January first: the mean of the month's hourly dew point normals (F), from the station's HLY-DEWP-NORMAL. Null with dewPointReason when the station lacks it.
        monthlyMeanDewPointF: dewServed ? monthly!.map((m) => m.dewPointF) : null,
        dewPointReason,
        // Where the dew point came from: the normals station's own hourly normals 1991-2020, or (when it has none) the nearest qualifying NOAA ISD station's 2015-2024 monthly means within 75 miles. Null when neither exists.
        dewPointSource,
        meaning: "the nearest NOAA station's normals, not interpolated to the site; the station and its distance are stated",
      },
      // The normals are on record; a dew point taken from ISD observations is computed by Smart Site, so the field is derived and says which part.
      status: dewFromIsd ? "derived" : "on_record",
      source: dewFromIsd ? `${CLIMATE_SOURCE}; dew point: NOAA NCEI Integrated Surface Database hourly observations ${dewPointSource!.period ?? "2015-2024"}` : CLIMATE_SOURCE,
      asOf: strOrNull(asRec(liveClimate?.source)?.asOf),
      ...(dewFromIsd
        ? {
            method: `Every key except dewPointF and monthlyMeanDewPointF is NCEI's 1991-2020 normal for the station. The monthly dew point is the mean of each month's hourly dew point observations ${dewPointSource!.period ?? "2015-2024"} at NOAA ISD station ${dewPointSource!.station.name ?? dewPointSource!.station.id} (${dewPointSource!.station.distanceMiles} miles away), computed by Smart Site because the normals station publishes no hourly normals; a month counts at 85 percent or more of its hours with a dew point. It is not a 1991-2020 normal.`,
          }
        : {}),
    };
  } else {
    let why = "Climate normals come from the live route (NOAA NCEI, engine #684).";
    if (live === undefined) why += " The live route was not asked.";
    else if (live.kind === "skip") why += ` ${LIVE_ROUTE} is not reachable or not armed on this reader.`;
    else if (!liveClimate) why += " The live route carried no climate fact.";
    else if (liveClimate.state === "failed") why += " The lookup failed just now; retry.";
    else if (liveClimate.state !== "value") why += ` It answered: ${strOrNull(liveClimate.words) ?? liveClimate.state}.`;
    else why += ` The value carried no station and distance, so it is not served.${strOrNull(cv?.normalsReason) ? ` ${strOrNull(cv?.normalsReason)}` : ""}`;
    facts.noaaClimateNormals = notOn(why, `NOAA NCEI 1991-2020 normals via ${LIVE_ROUTE}.`);
  }
  // Design conditions: computed by Smart Site from NOAA ISD hourly observations (engine design-conditions table), carried on the live climate fact.
  const dc = asRec(cv?.designConditions);
  const dcStation = asRec(dc?.station);
  if (dc && dcStation && numOrNull(dc.heatingDb99_6F) !== null && numOrNull(dc.coolingDb1F) !== null && numOrNull(dc.coolingMcwb1F) !== null && numOrNull(dcStation.distanceMiles) !== null) {
    facts.ashraeDesignConditions = {
      value: {
        heatingDb99_6F: numOrNull(dc.heatingDb99_6F),
        coolingDb1F: numOrNull(dc.coolingDb1F),
        coolingMcwb1F: numOrNull(dc.coolingMcwb1F),
        station: {
          id: strOrNull(dcStation.id),
          name: strOrNull(dcStation.name),
          latitudeDeg: numOrNull(dcStation.latitudeDeg),
          longitudeDeg: numOrNull(dcStation.longitudeDeg),
          // Station elevation from the ISD station metadata: metres above mean sea level, and the same in international feet.
          elevationM: numOrNull(dcStation.elevationM),
          elevationFt: numOrNull(dcStation.elevationFt),
          distanceMiles: numOrNull(dcStation.distanceMiles),
        },
        periodYears: numOrNull(dc.periodYears),
        hoursUsed: numOrNull(dc.hoursUsed),
        // Winter coincident humidity at the heating design hours (dry bulb within 1 F of heatingDb99_6F), computed by Smart Site from the same ISD hours. Not ASHRAE's published figures. Null with heatingCoincidentReason when too few hours.
        heatingCoincidentDewPointF: numOrNull(dc.heatingCoincidentDewPointF),
        heatingCoincidentHumidityRatioGrPerLb: numOrNull(dc.heatingCoincidentHumidityRatioGrPerLb),
        heatingCoincidentReason: strOrNull(dc.heatingCoincidentReason),
        // Station pressure in hPa and which method gave it: "isd-observed-mean" (mean of the reports' own station pressure) or "standard-atmosphere-from-elevation".
        stationPressureHpa: numOrNull(dc.stationPressureHpa),
        stationPressureSource: strOrNull(dc.stationPressureSource),
        meaning: "design dry bulb and mean coincident wet bulb computed by Smart Site from the nearest qualifying NOAA station's hourly observations; not ASHRAE's published figures, not interpolated to the site; the station and its distance are stated",
      },
      status: "derived",
      source: DESIGN_CONDITIONS_SOURCE,
      asOf: strOrNull(asRec(liveClimate?.source)?.asOf),
      method: strOrNull(dc.method) ?? "Computed by Smart Site from NOAA ISD hourly observations; not ASHRAE's published figures.",
    };
  } else {
    let why = "Design conditions are computed by Smart Site from NOAA ISD hourly observations and arrive on the live route's climate fact (hauska-engine design-conditions table).";
    if (live === undefined) why += " The live route was not asked.";
    else if (live.kind === "skip") why += ` ${LIVE_ROUTE} is not reachable or not armed on this reader.`;
    else if (!liveClimate) why += " The live route carried no climate fact.";
    else if (liveClimate.state === "failed") why += " The lookup failed just now; retry.";
    else if (liveClimate.state !== "value") why += ` It answered: ${strOrNull(liveClimate.words) ?? liveClimate.state}.`;
    else why += strOrNull(cv?.designConditionsReason) ? ` ${strOrNull(cv?.designConditionsReason)}` : " The climate fact carried no design conditions.";
    facts.ashraeDesignConditions = notOn(why, "NOAA NCEI ISD hourly observations (Smart Site design-conditions table).");
  }
  reserve("asce7WindSpeed", "Not in site-facts/1; reserved for a later version.", "ASCE 7 Hazard Tool / ATC.");
  reserve("atlas14RainfallIntensity5minAnd1hr", "Not in site-facts/1; reserved for a later version.", "NOAA Atlas 14 point precipitation frequency (5-minute and 1-hour intensity).");
  reserve("groundTemperature", "Not in site-facts/1; reserved for a later version.", "No standard national source.");

  // every listed field is present, in list order (serialisation sorts keys)
  const ordered = {} as Record<SiteFactsFieldName, unknown>;
  for (const name of SITE_FACTS_FIELD_NAMES) ordered[name] = facts[name] ?? notOn(NOT_SERVED_BY_RECORD);

  const gaps: SiteFactsDocument["gaps"] = [];
  for (const name of SITE_FACTS_FIELD_NAMES) {
    const f = ordered[name];
    const leaves = gapLeaves(name, f);
    for (const [path, leaf] of leaves) if (leaf.status === "not_on_record") gaps.push({ field: path, reason: leaf.reason ?? "not on record", wouldComeFrom: leaf.wouldComeFrom ?? null });
  }

  // A county the one door does not serve (mode off or shadow): the record's facts are not the authority, so every field is
  // not_on_record with that reason and the document keeps its full fixed key list. Only the parcel id (the key asked for) is echoed.
  if (record.mode !== "on") {
    const why = `The one door does not serve this county yet (mode ${record.mode}), so its record is not read for site facts.`;
    const from = "The county switched on at the one door (mode on).";
    for (const name of SITE_FACTS_FIELD_NAMES) {
      if (name === "parcelId") continue;
      ordered[name] =
        name === "setbacksPerSideFt"
          ? Object.fromEntries(["front", "rear", "side", "streetSide"].map((k) => [k, { ...notOn<number>(why, from), conditional: false }]))
          : notOn(why, from);
    }
  }
  // (gaps are read from the fields as they now stand)
  gaps.length = 0;
  for (const name of SITE_FACTS_FIELD_NAMES) {
    const f = ordered[name];
    const leaves = gapLeaves(name, f);
    for (const [path, leaf] of leaves) if (leaf.status === "not_on_record") gaps.push({ field: path, reason: leaf.reason ?? "not on record", wouldComeFrom: leaf.wouldComeFrom ?? null });
  }

  const now = (opts.now ?? (() => new Date()))();
  const doc: SiteFactsDocument = {
    schema: SITE_FACTS_SCHEMA,
    parcelId,
    retrievedAt: now.toISOString(),
    sha256: "",
    canonicalization: SITE_FACTS_CANONICALIZATION,
    units: { ...SITE_FACTS_UNITS, statePlane: statePlaneUnitWords(ordered.statePlaneCrs as Field<Record<string, unknown>>) },
    doorMode: record.mode,
    facts: ordered,
    gaps,
    followUps: SITE_FACTS_FOLLOW_UPS,
  };
  doc.sha256 = siteFactsSha256(doc as unknown as Record<string, unknown>);
  return doc;
}
