/**
 * Inspect-card property-boundary-edge READ, through the one door: the record's
 * facts.boundaryEdges (hauska-engine #637), filled by factory parcel-boundary-edges
 * from the property-boundary-edge atoms. This module no longer opens the atoms store.
 * The notes below describe the atom payload shape, which the one-door fact carries as is.
 *
 * Writer seam `boundaryEdgeIdFromParts` (ident-p55 boundary-instances.ts)
 * stores entity_id = `${countyFips}:${propId}:boundary:${edgeIndex}`.
 * Geometry lives on the atom body (interior.edgeEndpoints Local-ENU metres,
 * propertyLineTags with provenance.kind=gis-approximate). Do not SELECT
 * GIS parcel outline / txgio_parcel / bake ring as this field.
 *
 * Dual grammar (R-07 Q8): the parcel PREFIX is stored as both
 * `{fips}:{prop}` and `{fips}:{prop}.00000000`. Bind tries both as
 * prefix-ranges `[prefix:boundary:, prefix:boundary;)`. Miss on both is a
 * typed refusal that names the prefixes, never a silent null and never a
 * copied GIS outline. Q8 edge bind rate is UNMEASURED; this file invents
 * no percent.
 *
 * Ring tessellation happens at WRITE. This module never queries bake /
 * place_layer_snapshots / CAD / GIS / txgio_parcel.
 *
 * ONE DOOR (Nick 12-12: "everything should be from the master table
 * lookup"). The edges are read from the one-door record
 * (`facts.boundaryEdges`, hauska-engine GET /property-nodes/:id/record), never
 * from the atoms store by served id: on Williamson 48491 the served id is
 * R-form and the atoms are numeric-keyed, so the by-id atom read missed every
 * parcel. The factory writes the same edge rows (same payload, the same
 * dual-grammar and retired-edge rules as `interpretBoundaryEdgeFactRows`) to
 * the master table under the parcel's index key. This module no longer holds
 * an atoms connection.
 *
 * Do not copy special-district `:sd:` picker. Do not copy pipeline
 * `entity_id = ANY(bare parcel)` (that misses `:boundary:${n}`).
 */

import {
  readOneDoorRecord,
  type OneDoorRecord,
} from "./oneDoor/oneDoorReaderClient";
import {
  serveBoundaryEdgeSetback,
  type BoundaryEdgeSetbackServe,
} from "./setbackProvenanceDisposition";

export type { BoundaryEdgeSetbackServe };

const PADDED_SUFFIX = ".00000000";
export const BOUNDARY_EDGE_ENTITY_TYPE = "property-boundary-edge" as const;
export const BOUNDARY_EDGE_SOURCE = "property-boundary-edge" as const;

const ROLES = ["front", "side", "rear", "side_corner"] as const;
export type BoundaryEdgeRole = (typeof ROLES)[number];

const ADJACENCY_KINDS = ["ROW", "alley", "neighbor-parcel", "unmapped"] as const;
export type BoundaryAdjacencyKind = (typeof ADJACENCY_KINDS)[number];

export type BoundaryEdgeFactBindPrefixes = readonly [string, string];

export type BoundaryEdgeFactPrefixRanges = {
  integerStart: string;
  integerEnd: string;
  paddedStart: string;
  paddedEnd: string;
};

/**
 * Both parcel-prefix grammars, always, in stable order: integer then padded.
 * Inbound `{fips}:{prop}.00000000` inverts to the integer prefix; inbound
 * integer appends the suffix. Never returns one prefix. Never appends
 * :boundary: or :sd:.
 */
export function boundaryEdgeFactBindPrefixes(
  parcelNodeId: string,
): BoundaryEdgeFactBindPrefixes {
  if (parcelNodeId.endsWith(PADDED_SUFFIX)) {
    const integerForm = parcelNodeId.slice(0, -PADDED_SUFFIX.length);
    return [integerForm, parcelNodeId];
  }
  return [parcelNodeId, `${parcelNodeId}${PADDED_SUFFIX}`];
}

/** Writer-derived prefix-range bounds. `:boundary:` then `:boundary;` closes. */
export function boundaryEdgeFactPrefixRanges(
  prefixes: BoundaryEdgeFactBindPrefixes,
): BoundaryEdgeFactPrefixRanges {
  return {
    integerStart: `${prefixes[0]}:boundary:`,
    integerEnd: `${prefixes[0]}:boundary;`,
    paddedStart: `${prefixes[1]}:boundary:`,
    paddedEnd: `${prefixes[1]}:boundary;`,
  };
}

export function entityIdInBoundaryEdgePrefixRange(
  entityId: string,
  prefixes: BoundaryEdgeFactBindPrefixes,
): boolean {
  const ranges = boundaryEdgeFactPrefixRanges(prefixes);
  return (
    (entityId >= ranges.integerStart && entityId < ranges.integerEnd) ||
    (entityId >= ranges.paddedStart && entityId < ranges.paddedEnd)
  );
}

export type BoundaryFacingRoad = {
  roadNodeId: string | null;
  classification: string | null;
  provenance: string | null;
  osmHighwayTag: string | null;
  /** Factory #720: the road's own name, with where it came from and when. Absent until #720 is re-run for the county. */
  streetName?: string | null;
  streetNameSource?: string | null;
  streetNameAsOf?: string | null;
};

export type BoundaryInterior = {
  ringCcw: boolean | null;
  centroidInside: boolean | null;
  inwardNormal: { x: number; y: number } | null;
  edgeEndpoints: unknown;
};

export type BoundaryPropertyLineTags = {
  bearing: string | null;
  distanceFeet: number | null;
  provenance: {
    kind: string | null;
    honesty: string | null;
    source: string | null;
  } | null;
};

export type BoundaryEdgeItem = {
  entityId: string;
  edgeIndex: number;
  role: BoundaryEdgeRole | null;
  adjacencyKind: BoundaryAdjacencyKind | null;
  parcelNeighborPropId: string | null;
  facingRoad: BoundaryFacingRoad | null;
  frontBasis: string | null;
  setback: BoundaryEdgeSetbackServe;
  interior: BoundaryInterior | null;
  propertyLineTags: BoundaryPropertyLineTags | null;
  status: string | null;
  sourceAdapter: string | null;
};

export type BoundaryEdgeFactPresent = {
  state: "present";
  source: typeof BOUNDARY_EDGE_SOURCE;
  boundAs: string;
  tried: BoundaryEdgeFactBindPrefixes;
  entityId: string;
  edgeIndex: number;
  role: BoundaryEdgeRole | null;
  adjacencyKind: BoundaryAdjacencyKind | null;
  parcelNeighborPropId: string | null;
  facingRoad: BoundaryFacingRoad | null;
  frontBasis: string | null;
  setback: BoundaryEdgeSetbackServe;
  interior: BoundaryInterior | null;
  propertyLineTags: BoundaryPropertyLineTags | null;
  edges: BoundaryEdgeItem[];
  sourceAdapter: string | null;
  extractedAt: string | null;
};

export type BoundaryEdgeFactRefusal = {
  state: "refused";
  code:
    | "atom-miss"
    | "bind-conflict"
    | "atoms-store-not-configured"
    | "one-door-unavailable"
    | "malformed-atom";
  source: typeof BOUNDARY_EDGE_SOURCE;
  tried: BoundaryEdgeFactBindPrefixes | [];
  reason: string;
};

export type BoundaryEdgeFactRead =
  | BoundaryEdgeFactPresent
  | BoundaryEdgeFactRefusal;

type AtomRow = { entity_id: string; body: unknown };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asNullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function prefixOfEntityId(
  entityId: string,
  prefixes: BoundaryEdgeFactBindPrefixes,
): string | null {
  if (entityId.startsWith(`${prefixes[0]}:boundary:`)) return prefixes[0];
  if (entityId.startsWith(`${prefixes[1]}:boundary:`)) return prefixes[1];
  return null;
}

function asRole(value: unknown): BoundaryEdgeRole | null {
  if (typeof value !== "string") return null;
  return (ROLES as readonly string[]).includes(value)
    ? (value as BoundaryEdgeRole)
    : null;
}

function asAdjacencyKind(value: unknown): BoundaryAdjacencyKind | null {
  if (typeof value !== "string") return null;
  return (ADJACENCY_KINDS as readonly string[]).includes(value)
    ? (value as BoundaryAdjacencyKind)
    : null;
}

function asFacingRoad(value: unknown): BoundaryFacingRoad | null {
  const rec = asRecord(value);
  if (!rec) return null;
  return {
    roadNodeId: asNullableString(rec.roadNodeId),
    classification: asNullableString(rec.classification),
    provenance: asNullableString(rec.provenance),
    osmHighwayTag: asNullableString(rec.osmHighwayTag),
    // Additive: a key the door did not send is not added, so a pre-#720 body reads byte-identical to before.
    ...("streetName" in rec ? { streetName: asNullableString(rec.streetName) } : {}),
    ...("streetNameSource" in rec ? { streetNameSource: asNullableString(rec.streetNameSource) } : {}),
    ...("streetNameAsOf" in rec ? { streetNameAsOf: asNullableString(rec.streetNameAsOf) } : {}),
  };
}

function asInterior(value: unknown): BoundaryInterior | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const normal = asRecord(rec.inwardNormal);
  return {
    ringCcw: asNullableBoolean(rec.ringCcw),
    centroidInside: asNullableBoolean(rec.centroidInside),
    inwardNormal:
      normal &&
      typeof normal.x === "number" &&
      typeof normal.y === "number"
        ? { x: normal.x, y: normal.y }
        : null,
    edgeEndpoints: rec.edgeEndpoints ?? null,
  };
}

function asPropertyLineTags(value: unknown): BoundaryPropertyLineTags | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const provenance = asRecord(rec.provenance);
  return {
    bearing: asNullableString(rec.bearing),
    distanceFeet: asNullableNumber(rec.distanceFeet),
    provenance: provenance
      ? {
          kind: asNullableString(provenance.kind),
          honesty: asNullableString(provenance.honesty),
          source: asNullableString(provenance.source),
        }
      : null,
  };
}

function presentEdgeFromRow(
  entityId: string,
  body: unknown,
): BoundaryEdgeItem | { malformed: string } {
  const rec = asRecord(body);
  if (!rec) {
    return {
      malformed: `property-boundary-edge entity_id ${entityId} has a non-object body.`,
    };
  }
  if (rec.entityType != null && rec.entityType !== BOUNDARY_EDGE_ENTITY_TYPE) {
    return {
      malformed: `property-boundary-edge entity_id ${entityId} body.entityType is ${String(rec.entityType)}, not property-boundary-edge.`,
    };
  }
  const edgeIndex = asNullableNumber(rec.edgeIndex);
  if (edgeIndex == null) {
    return {
      malformed: `property-boundary-edge entity_id ${entityId} is missing body.edgeIndex. Refusing rather than inventing an edge or copying a GIS ring.`,
    };
  }
  return {
    entityId,
    edgeIndex,
    role: asRole(rec.role),
    adjacencyKind: asAdjacencyKind(rec.adjacencyKind),
    parcelNeighborPropId: asNullableString(rec.parcelNeighborPropId),
    facingRoad: asFacingRoad(rec.facingRoad),
    frontBasis: asNullableString(rec.frontBasis),
    setback: serveBoundaryEdgeSetback(rec.setback),
    interior: asInterior(rec.interior),
    propertyLineTags: asPropertyLineTags(rec.propertyLineTags),
    status: asNullableString(rec.status),
    sourceAdapter: asNullableString(rec.sourceAdapter),
  };
}

function leadEdge(items: BoundaryEdgeItem[]): BoundaryEdgeItem {
  return [...items].sort((a, b) => {
    const aFront = a.role === "front" ? 0 : 1;
    const bFront = b.role === "front" ? 0 : 1;
    if (aFront !== bFront) return aFront - bFront;
    if (a.edgeIndex !== b.edgeIndex) return a.edgeIndex - b.edgeIndex;
    return a.entityId.localeCompare(b.entityId);
  })[0];
}

function edgeIndexSet(items: BoundaryEdgeItem[]): string {
  return [...new Set(items.map((e) => String(e.edgeIndex)))].sort().join("|");
}

function presentFromItems(
  items: BoundaryEdgeItem[],
  bodyByEntityId: Map<string, Record<string, unknown>>,
  tried: BoundaryEdgeFactBindPrefixes,
): BoundaryEdgeFactPresent | BoundaryEdgeFactRefusal {
  if (items.length === 0) {
    return {
      state: "refused",
      code: "malformed-atom",
      source: BOUNDARY_EDGE_SOURCE,
      tried,
      reason:
        "property-boundary-edge present set was empty after filtering. Refusing rather than inventing an edge or copying a GIS ring.",
    };
  }
  const lead = leadEdge(items);
  const rec = bodyByEntityId.get(lead.entityId) ?? {};
  return {
    state: "present",
    source: BOUNDARY_EDGE_SOURCE,
    boundAs: lead.entityId,
    tried,
    entityId: lead.entityId,
    edgeIndex: lead.edgeIndex,
    role: lead.role,
    adjacencyKind: lead.adjacencyKind,
    parcelNeighborPropId: lead.parcelNeighborPropId,
    facingRoad: lead.facingRoad,
    frontBasis: lead.frontBasis,
    // Already classified at presentEdgeFromRow. Do not recopy raw body.setback.
    setback: lead.setback,
    interior: lead.interior,
    propertyLineTags: lead.propertyLineTags,
    edges: [...items].sort((a, b) => {
      if (a.edgeIndex !== b.edgeIndex) return a.edgeIndex - b.edgeIndex;
      return a.entityId.localeCompare(b.entityId);
    }),
    sourceAdapter: asNullableString(rec.sourceAdapter),
    extractedAt: asNullableString(rec.extractedAt),
  };
}

/**
 * Interpret already-fetched atom rows. Pure. Tests drive this with fixtures
 * so a miss, a padded-only hit, gold present, and a GIS-junk snapshot leak
 * are observed without a store.
 */
export function interpretBoundaryEdgeFactRows(
  parcelNodeId: string,
  rows: ReadonlyArray<AtomRow>,
): BoundaryEdgeFactRead {
  const tried = boundaryEdgeFactBindPrefixes(parcelNodeId);
  const hits = rows.filter((r) =>
    entityIdInBoundaryEdgePrefixRange(r.entity_id, tried),
  );
  if (hits.length === 0) {
    return {
      state: "refused",
      code: "atom-miss",
      source: BOUNDARY_EDGE_SOURCE,
      tried,
      reason: `No property-boundary-edge atom for parcel prefix ${tried[0]} or ${tried[1]}. Atom miss, not a GIS parcel outline.`,
    };
  }

  const integerPresent: BoundaryEdgeItem[] = [];
  const paddedPresent: BoundaryEdgeItem[] = [];
  const bodyByEntityId = new Map<string, Record<string, unknown>>();
  let retiredDropped = 0;

  for (const row of hits) {
    const rec = asRecord(row.body);
    if (rec) bodyByEntityId.set(row.entity_id, rec);
    const parsed = presentEdgeFromRow(row.entity_id, row.body);
    if ("malformed" in parsed) {
      return {
        state: "refused",
        code: "malformed-atom",
        source: BOUNDARY_EDGE_SOURCE,
        tried,
        reason: parsed.malformed,
      };
    }
    if ((parsed.status ?? "").trim() === "retired") {
      retiredDropped += 1;
      continue;
    }
    const prefix = prefixOfEntityId(row.entity_id, tried);
    if (prefix === tried[0]) integerPresent.push(parsed);
    else paddedPresent.push(parsed);
  }

  if (
    integerPresent.length === 0 &&
    paddedPresent.length === 0 &&
    retiredDropped > 0
  ) {
    return presentFromItems([], bodyByEntityId, tried);
  }

  if (integerPresent.length > 0 && paddedPresent.length > 0) {
    if (edgeIndexSet(integerPresent) !== edgeIndexSet(paddedPresent)) {
      return {
        state: "refused",
        code: "bind-conflict",
        source: BOUNDARY_EDGE_SOURCE,
        tried,
        reason: `property-boundary-edge atoms at prefixes ${tried[0]} and ${tried[1]} disagree on edgeIndex set. Refusing rather than picking a ring.`,
      };
    }
    return presentFromItems(integerPresent, bodyByEntityId, tried);
  }
  if (integerPresent.length > 0) {
    return presentFromItems(integerPresent, bodyByEntityId, tried);
  }
  if (paddedPresent.length > 0) {
    return presentFromItems(paddedPresent, bodyByEntityId, tried);
  }

  return {
    state: "refused",
    code: "atom-miss",
    source: BOUNDARY_EDGE_SOURCE,
    tried,
    reason: `No property-boundary-edge atom for parcel prefix ${tried[0]} or ${tried[1]}. Atom miss, not a GIS parcel outline.`,
  };
}

/** The one-door fact the factory writes the edges under. Mirrors hauska-engine `BOUNDARY_EDGES_FACT`. */
export const BOUNDARY_EDGES_FACT = "boundaryEdges" as const;

/**
 * Interpret the row payloads of `facts.boundaryEdges`. Pure. Each payload is
 * the edge the factory carried from the atom body (same field names), already
 * bound to the parcel by the factory, so there is no prefix filter here: the
 * payload's own entityId is the atom id (numeric on 48491), not the served
 * R-form id. Retired edges are dropped; a payload without a finite edgeIndex
 * is malformed (never an invented edge). Setback is classified at parse, as
 * for atom rows.
 */
export function interpretBoundaryEdgePayloads(
  parcelNodeId: string,
  payloads: ReadonlyArray<unknown>,
): BoundaryEdgeFactRead {
  const tried = boundaryEdgeFactBindPrefixes(parcelNodeId);
  const items: BoundaryEdgeItem[] = [];
  const bodyByEntityId = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < payloads.length; i++) {
    const rec = asRecord(payloads[i]);
    const entityId =
      rec && typeof rec.entityId === "string" && rec.entityId.trim()
        ? rec.entityId
        : `${tried[0]}:boundary:${i}`;
    if (rec) bodyByEntityId.set(entityId, rec);
    const parsed = presentEdgeFromRow(entityId, payloads[i]);
    if ("malformed" in parsed) {
      return {
        state: "refused",
        code: "malformed-atom",
        source: BOUNDARY_EDGE_SOURCE,
        tried,
        reason: parsed.malformed,
      };
    }
    if ((parsed.status ?? "").trim() === "retired") continue;
    items.push(parsed);
  }
  return presentFromItems(items, bodyByEntityId, tried);
}

function refusedMiss(
  parcelNodeId: string,
  code: "atom-miss" | "one-door-unavailable" | "malformed-atom",
  reason: string,
): BoundaryEdgeFactRefusal {
  return {
    state: "refused",
    code,
    source: BOUNDARY_EDGE_SOURCE,
    tried: boundaryEdgeFactBindPrefixes(parcelNodeId),
    reason,
  };
}

/** The edge fact from a one-door record already in hand. Pure. */
export function boundaryEdgeFactFromRecord(
  parcelNodeId: string,
  record: OneDoorRecord | null,
): BoundaryEdgeFactRead {
  if (!record) {
    return refusedMiss(
      parcelNodeId,
      "one-door-unavailable",
      "The one-door record for this parcel could not be read, so its boundary edges are unavailable. Refusing rather than reading atoms, place_layer_snapshots, CAD, GIS, txgio_parcel, or emitting a silent null.",
    );
  }
  const fact = record.facts[BOUNDARY_EDGES_FACT];
  if (fact?.state === "value" && Array.isArray(fact.value)) {
    return interpretBoundaryEdgePayloads(parcelNodeId, fact.value);
  }
  if (fact?.state === "failed") {
    return refusedMiss(
      parcelNodeId,
      "one-door-unavailable",
      "The one-door record's boundary edges failed to load just now. Refusing rather than reading atoms or emitting a silent null.",
    );
  }
  if (fact?.state === "held") {
    const detail = fact.detail ?? {};
    const reason = typeof detail.reason === "string" ? detail.reason : fact.words;
    return refusedMiss(parcelNodeId, "malformed-atom", `The one-door record holds this parcel's boundary edges: ${reason}`);
  }
  return refusedMiss(
    parcelNodeId,
    "atom-miss",
    `No property-boundary-edge on the one-door record for parcel ${parcelNodeId}. Not on record, not a GIS parcel outline.`,
  );
}

/**
 * The boundary edges of one parcel, through the ONE door. `opts.record` is the
 * record the caller already read (no second fetch); without it the record is
 * read here (public: no entitlements are needed for the edges). Never throws:
 * a reader that cannot be reached is the typed `one-door-unavailable` refusal.
 *
 * (The name is historical: it kept the callers and their mocks stable when the
 * source moved from the atoms store to the master table.)
 */
export async function loadBoundaryEdgeFactAtom(
  parcelNodeId: string,
  opts: { record?: OneDoorRecord | null } = {},
): Promise<BoundaryEdgeFactRead> {
  if (opts.record) return boundaryEdgeFactFromRecord(parcelNodeId, opts.record);
  const read = await readOneDoorRecord(parcelNodeId, { entitlements: [] });
  if (read.kind === "parcel-not-found") {
    return refusedMiss(
      parcelNodeId,
      "atom-miss",
      `The one-door record has no parcel ${parcelNodeId}, so no boundary edges. Not a GIS parcel outline.`,
    );
  }
  return boundaryEdgeFactFromRecord(parcelNodeId, read.kind === "record" ? read.record : null);
}
