/**
 * Drawable stub for get_smart_site (P-87 WDLL 22–26).
 *
 * Server projects once: stored Local-ENU metres → US survey feet.
 * Seed confidence never crosses as a float. Fixture setback zeros omitted.
 * Unknown hatch overlays require an in-region label or the stub is refused.
 */

import type { EnvelopeDimensions } from "./buildableEnvelope/envelopeDimensions";

export const SMARTSITE_PARCEL_URL_PREFIX = "https://smartsite.cloud/p/";

export type DrawOverlayState =
  | "present"
  | "refused"
  | "unknown"
  | "absent-verified";

export type DrawOverlay = {
  id: string;
  label: string;
  draw: string;
  state: DrawOverlayState;
  /**
   * P-153: `"none"` (the honest default — no geometry) or a real polygon
   * ring in the SAME local frame as the top-level `ring` (feet, centroid-
   * relative, true-north y-axis), closed (first point repeats as last).
   * Only a `state: "present"` overlay carries the array form.
   */
  geom?: "none" | [number, number][];
  scope?: string;
  /** 2026-10-12 tristate fix: `null` is a genuinely unknown SFHA determination, never defaulted to false. */
  sfha?: boolean | null;
  reason?: string;
  /**
   * P-153: a short caveat token for a `state: "present"` overlay whose
   * geometry is modelled rather than measured (e.g. `"modelled-figure-withheld"`
   * for the buildable envelope — see smartsite-mcp's `envelopeBasisHuman`
   * for the customer-facing text). Distinct from `reason`, which stays
   * reserved for non-present (refused/unknown) overlays — `basis` never
   * implies the overlay was refused.
   */
  basis?: string;
  /** Nick 12-23: envelope overlay only. How the envelope was made: `setbacks` or `whole_lot_no_setbacks_on_record`. */
  envelopeBasis?: "setbacks" | "whole_lot_no_setbacks_on_record";
  /** Envelope overlay only, whole-lot basis: the plain sentence that no setbacks are on record. */
  note?: string;
  provenance?: string;
  vintage?: string;
  citations?: string[];
  citationsDegraded?: boolean;
  /** P-445: why source+vintage cannot be attached. Declared, never blank. */
  citationsUnavailableReason?: string;
  vintageDeclaredWhy?: string;
  /** CARD F2: flood only -- every zone touching the parcel, row 0 first (the largest share). */
  zones?: Array<{
    zone: string | null;
    subtype: string | null;
    /** 2026-10-12 tristate fix: `null` is a genuinely unknown SFHA determination, never defaulted to false. */
    isSfha: boolean | null;
    floodway: boolean;
    bfe: number | null;
    areaShare: number | null;
  }>;
  /** CARD F2, operator ruling D1: a sliver SFHA touch -- never "in", never hidden. */
  touchesSfhaEdge?: boolean;
};

export type DrawFrameAnchor = { lat: number; lng: number };

type DrawEdgeBase = {
  id: string;
  role: string;
  seg: [number, number];
  ft: number | null;
  bearing: string | null;
  adjacency: string | null;
  roadNode: string | null;
  roadClass?: string;
  sourceAdapter: string | null;
};

/**
 * X2: edge disposition is a discriminated union, not a check.
 * `present` with a neighbour id requires `reciprocity: "pass"` — the old
 * `{ state: "present" }` literal is not assignable. No neighbour id is
 * `unknown`, not present. A neighbour nobody cross-checked is `unknown`.
 * A payload that positively contradicts is `refused` with `agentGuidance`.
 * `neighbor` is always keyed.
 */
export type DrawEdge =
  | (DrawEdgeBase & {
      state: "present";
      neighbor: string;
      reciprocity: "pass";
    })
  | (DrawEdgeBase & {
      state: "unknown";
      neighbor: string | null;
      reason: string;
    })
  | (DrawEdgeBase & {
      state: "refused";
      neighbor: string | null;
      reason: string;
      agentGuidance: string;
    });

export type NeighborCheck =
  | { result: "reciprocal" }
  | { result: "contradicted"; agentGuidance: string }
  | { result: "unchecked" };

export type ParcelDrawStub = {
  node: string;
  kind: "parcel";
  label: string;
  url: string;
  asOf: string | null;
  frame: {
    units: "ft";
    origin: "centroid";
    yAxis: "true-north";
    convertedFrom: "local-enu-m";
    factor: "us-survey-foot";
    quality: "gis-approximate";
    /** Absolute centroid. Null when the bake coord index is missing. */
    anchor: DrawFrameAnchor | null;
  };
  ring?: [number, number][];
  ringOrder?: "ccw";
  edges?: DrawEdge[];
  attrs: Record<string, unknown>;
  overlays: DrawOverlay[];
  /**
   * Site-to-house (Nick 12-11 ruling 6): the modelled envelope's width and depth in feet, present ONLY when the
   * envelope polygon is drawn from a ruled setback table and the front edge was read from a street centreline. Labelled
   * modelled, not a survey. Area is never carried.
   */
  envelopeDimensions?: EnvelopeDimensions;
  /**
   * Nick 12-23: how the envelope was made, present only when an envelope is drawn. With no setbacks on record the
   * envelope is the whole lot and `buildableAreaSqFt` equals the lot area; the setbacks basis never carries an area.
   */
  envelope?: {
    envelopeBasis: "setbacks" | "whole_lot_no_setbacks_on_record";
    label?: string;
    note?: string;
    buildableAreaSqFt?: number;
  };
  confidence: "seed";
};

export type DrawBoundaryEdgeIn = {
  entityId: string;
  edgeIndex: number;
  role: string | null;
  adjacencyKind: string | null;
  parcelNeighborPropId: string | null;
  facingRoad: {
    roadNodeId: string | null;
    classification: string | null;
  } | null;
  interior: { edgeEndpoints: unknown } | null;
  propertyLineTags: {
    bearing: string | null;
    distanceFeet: number | null;
  } | null;
  sourceAdapter: string | null;
  status?: string | null;
  neighborCheck?: NeighborCheck;
};

export type AssembleParcelDrawInput = {
  parcelNodeId: string;
  label: string | null;
  bakedAt: string | null;
  countyFips: string | null;
  zoning: unknown;
  landUse: unknown;
  yearBuilt: {
    v: number;
    source: "cad_property";
    sourceVintage: string | null;
  } | null;
  /**
   * P-445: the building-footprint fact this overlay must read. Absent keeps
   * today's hardcoded unmeasured overlay so existing callers stay byte-identical.
   */
  buildingFootprint?: {
    state: "present" | "absent" | "refused";
    source?: string | null;
    sourceVintage?: string | null;
  } | null;
  /** Absolute centroid of the local-ENU frame. Null if unknown. */
  anchor: DrawFrameAnchor | null;
  boundary:
    | { state: "present"; edges: DrawBoundaryEdgeIn[] }
    | { state: "refused" | "absent"; code?: string };
  flood:
    | {
        state: "present";
        floodZone: string | null;
        zoneSubtype: string | null;
        /** 2026-10-12 tristate fix: `null` is a genuinely unknown SFHA determination, never defaulted to false. */
        inSpecialFloodHazardArea: boolean | null;
        citations?: string[];
        /** CARD F2: every zone touching the parcel, row 0 first (the largest share). */
        zones?: Array<{
          zone: string | null;
          subtype: string | null;
          /** 2026-10-12 tristate fix: `null` is a genuinely unknown SFHA determination, never defaulted to false. */
          isSfha: boolean | null;
          floodway: boolean;
          bfe: number | null;
          areaShare: number | null;
        }>;
        /** Operator ruling D1: a sliver SFHA touch -- never "in", never hidden. */
        touchesSfhaEdge?: boolean;
      }
    | { state: "refused" | "absent"; sourceVintage?: string | null };
  /**
   * P-339: REQUIRED, and required as a non-null `string` on purpose. This stub
   * cannot know whether a property atom chain exists, so it must never mint a
   * reason of its own — the old `?? "atom_path_pending"` default in
   * `envelopeOverlay` below asserted "not ruled or baked for this jurisdiction
   * yet" about parcels whose own payload ruled the table. The reason is now
   * decided upstream and only carried here (`tryAssembleParcelDrawFromReads`
   * takes it from the drawing route's own outcome when the route ran, and from
   * the bake when it did not).
   */
  envelopeRefusalReason: string;
  /**
   * P-153: when the atom-chain path is pending but a real district + setback
   * table + geometry resolved (the SAME derivation the map/export route
   * runs — see `../lib/buildableEnvelope/parcelDrawEnvelopeModel.ts`), the
   * caller threads the modelled polygon + applied setbacks + disclosure
   * through here so `assembleParcelDraw` can draw it. `null`/absent (or a
   * ring with fewer than 4 vertices, or no `anchor` to project against)
   * keeps TODAY'S hardcoded refused envelope overlay unchanged.
   */
  envelopeModelled?: {
    /** WGS84 [lng, lat] outer-ring vertices. */
    ringLngLat: [number, number][];
    /** WGS84 [lng, lat] outer ring of the parcel itself; registers the draw ring to the anchor. */
    parcelRingLngLat?: [number, number][];
    setbacks: {
      front_ft: number;
      side_ft: number;
      rear_ft: number;
      side_corner_ft?: number;
      district: string;
    } | null;
    /** Nick 12-23: absent means `setbacks`. `whole_lot_no_setbacks_on_record`: the envelope is the parcel outline. */
    envelopeBasis?: "setbacks" | "whole_lot_no_setbacks_on_record";
    envelopeNote?: string;
    /** Whole-lot basis only: equals the lot area, sq ft. */
    buildableAreaSqFt?: number;
    disclosure: string;
    /** Modelled width and depth (see `buildableEnvelope/envelopeDimensions.ts`). */
    dimensions?: EnvelopeDimensions;
  } | null;
  pipeline:
    | {
        state: "present";
        nearPipeline: boolean;
        bufferMeters: number | null;
        sourceVintage: string | null;
      }
    | { state: "refused" | "absent"; sourceVintage?: string | null };
  well:
    | { state: "present" }
    | { state: "refused" | "absent"; code?: string; sourceVintage?: string | null };
  specialDistrict:
    | { state: "present"; districtName?: string | null; districtId?: string | null }
    | { state: "absent"; sourceVintage?: string | null }
    | { state: "refused"; code?: string };
};

export const US_SURVEY_FEET_PER_METRE = 3937 / 1200;

export function metresToSurveyFeet(metres: number): number {
  return Math.round(metres * US_SURVEY_FEET_PER_METRE * 100) / 100;
}

/**
 * A metres field printed in the feet frame with no more precision than the
 * source: the source's decimal resolution (0.1 m for `152.4`) is converted
 * to feet and the label keeps only the decimals that resolution supports.
 * `152.4` prints `500 ft`; `30.48` prints `100.0 ft`; `100` prints `328 ft`.
 */
export function feetLabelFromMetres(metres: number): string {
  const text = String(metres);
  const dot = text.indexOf(".");
  const metreDecimals = dot < 0 ? 0 : text.length - dot - 1;
  const resolutionFeet =
    Math.pow(10, -metreDecimals) * US_SURVEY_FEET_PER_METRE;
  const feetDecimals = Math.max(0, Math.floor(-Math.log10(resolutionFeet)));
  return `${(metres * US_SURVEY_FEET_PER_METRE).toFixed(feetDecimals)} ft`;
}

/**
 * P-153. Equirectangular metres-per-degree approximation, anchored at the
 * PARCEL's own `anchor` (not the envelope polygon's own centroid) so the
 * envelope overlay's points land in the SAME local frame as the parcel's
 * existing `ring`/`edges`. Mirrors `projectRing` in
 * `buildableEnvelope/geometry.ts` (same `EARTH_RADIUS_M`, same formula),
 * anchored differently on purpose — that module anchors at the ring's own
 * centroid, which is right for computing the envelope in isolation, but
 * wrong here: this frame must align with a point the caller already fixed.
 */
const ENVELOPE_EARTH_RADIUS_M = 6_378_137;

function projectRelativeToAnchor(
  lngLat: [number, number],
  anchor: DrawFrameAnchor,
): { x: number; y: number } {
  const latRad = (anchor.lat * Math.PI) / 180;
  const mPerDegLat = (Math.PI / 180) * ENVELOPE_EARTH_RADIUS_M;
  const mPerDegLng = mPerDegLat * Math.cos(latRad);
  return {
    x: (lngLat[0] - anchor.lng) * mPerDegLng,
    y: (lngLat[1] - anchor.lat) * mPerDegLat,
  };
}

/**
 * WGS84 envelope ring -> this draw frame's local feet (US survey foot,
 * centroid-relative to the parcel's own `anchor`, true-north y-axis).
 * Closes the ring (repeats the first point as the last) per this field's
 * own convention — see the doc comment on `DrawOverlay.geom`.
 */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * The translation that lays `ring` (local feet, its own origin) onto
 * `reference` (local feet, the anchor's origin), or null when none is needed
 * or none fits. Tries each reference vertex as the partner of ring[0] and keeps
 * the shift with the smallest mean nearest-vertex distance; applies it only
 * when that fit is within 3 ft and the shift is over 1 ft.
 */
export function registerRingToAnchor(
  ring: readonly [number, number][],
  reference: readonly [number, number][],
): [number, number] | null {
  if (ring.length < 3 || reference.length < 3) return null;
  const ref = reference.slice(0, -1).length >= 3 ? reference.slice(0, -1) : reference;
  const nearest = (x: number, y: number) =>
    Math.min(...ref.map(([rx, ry]) => Math.hypot(rx - x, ry - y)));
  let best: { t: [number, number]; cost: number } | null = null;
  for (const [px, py] of ref) {
    const t: [number, number] = [px - ring[0]![0], py - ring[0]![1]];
    const cost = ring.reduce((sum, [x, y]) => sum + nearest(x + t[0], y + t[1]), 0) / ring.length;
    if (!best || cost < best.cost) best = { t, cost };
  }
  if (!best || best.cost > 3 || Math.hypot(best.t[0], best.t[1]) <= 1) return null;
  return best.t;
}

export function envelopeRingToLocalFeet(
  ringLngLat: readonly [number, number][],
  anchor: DrawFrameAnchor,
): [number, number][] {
  const points: [number, number][] = ringLngLat.map((lngLat) => {
    const { x, y } = projectRelativeToAnchor(lngLat, anchor);
    return [metresToSurveyFeet(x), metresToSurveyFeet(y)];
  });
  if (points.length === 0) return points;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    points.push([first[0], first[1]]);
  }
  return points;
}

function knownVintage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toUpperCase() === "UNKNOWN") return null;
  return trimmed;
}

export type VerifiedAbsence =
  | { state: "absent-verified"; provenance: "present"; vintage: string }
  | { state: "unknown"; reason: string; provenance?: "degraded"; vintage?: string };

/**
 * F5 (triage D6): absent-verified is earned, never asserted. The draw wire's
 * provenance is read off the vintage the fact carries: a known vintage is
 * present provenance; a vintage the atom spells UNKNOWN is degraded
 * provenance (the record declares it does not know); no vintage at all is
 * no provenance. Only the first earns absent-verified. The other two are
 * unknown, with `reason` naming what is missing.
 */
export function verifiedAbsence(basis: {
  sourceVintage?: string | null;
}): VerifiedAbsence {
  const raw = basis.sourceVintage;
  const vintage = knownVintage(raw);
  if (vintage) {
    return { state: "absent-verified", provenance: "present", vintage };
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    return {
      state: "unknown",
      reason: "provenance degraded; vintage unknown",
      provenance: "degraded",
      vintage: raw.trim(),
    };
  }
  return { state: "unknown", reason: "provenance unknown; vintage unknown" };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isHttpCitation(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

/** Http citation URLs only. Prose sourceCitation strings are not citations. */
export function httpCitationUrls(value: unknown): string[] {
  const urls = new Set<string>();
  const visit = (candidate: unknown, key?: string): void => {
    if (typeof candidate === "string") {
      if (
        key &&
        (          key === "sourceCitation" ||
          key === "citationUrl" ||
          key === "sourceUrl" ||
          key === "provenance" ||
          /(?:citation|source).*url|url.*(?:citation|source)/i.test(key)) &&
        isHttpCitation(candidate)
      ) {
        urls.add(candidate.trim());
      }
      return;
    }
    if (Array.isArray(candidate)) {
      if (key === "citations") {
        for (const item of candidate) {
          if (isHttpCitation(item)) urls.add(item.trim());
        }
        return;
      }
      candidate.forEach((item) => visit(item, key));
      return;
    }
    const record = asRecord(candidate);
    if (record) {
      Object.entries(record).forEach(([nestedKey, nestedValue]) =>
        visit(nestedValue, nestedKey),
      );
    }
  };
  visit(value);
  return [...urls];
}

function citationPosture(citations: string[]): {
  citations: string[];
  citationsDegraded?: boolean;
  citationsUnavailableReason?: string;
} {
  const http = citations.filter(isHttpCitation).map((url) => url.trim());
  if (http.length > 0) return { citations: http };
  return {
    citations: [],
    citationsDegraded: true,
    citationsUnavailableReason:
      "present overlay has no http citation URL; vintage is the overlay vintage or undeclared",
  };
}

function presentCitationDishonest(rail: {
  state?: unknown;
  citations?: unknown;
  citationsDegraded?: unknown;
}): boolean {
  if (rail.state !== "present") return false;
  const citations = Array.isArray(rail.citations)
    ? rail.citations.filter(isHttpCitation)
    : [];
  return citations.length === 0 && rail.citationsDegraded !== true;
}

function parseEndpoints(
  raw: unknown,
): [[number, number], [number, number]] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const a = raw[0];
  const b = raw[1];
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) {
    return null;
  }
  const nums = [a[0], a[1], b[0], b[1]];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) {
    return null;
  }
  return [
    [nums[0] as number, nums[1] as number],
    [nums[2] as number, nums[3] as number],
  ];
}

function countyFipsFromNode(parcelNodeId: string): string | null {
  const fips = parcelNodeId.split(":")[0];
  return fips && /^\d{5}$/.test(fips) ? fips : null;
}

/**
 * The district/zone/code string off a baked zoning facet, in that priority
 * order. Exported (P-153) so the get_smart_site draw-block orchestration
 * (`propertyExplorer.ts` / `buildableEnvelope/parcelDrawEnvelopeModel.ts`)
 * can test "is a zoning code resolvable" with the SAME extraction
 * `zoningAttrs` below uses for the draw's own `attrs.zoning`, rather than a
 * second, driftable copy.
 */
export function districtCodeFromZoningFacet(zoning: unknown): string | null {
  const rec = asRecord(zoning);
  if (!rec) return null;
  return (
    (typeof rec.district === "string" && rec.district) ||
    (typeof rec.zone === "string" && rec.zone) ||
    (typeof rec.code === "string" && rec.code) ||
    null
  );
}

function zoningAttrs(zoning: unknown): Record<string, unknown> | null {
  const rec = asRecord(zoning);
  if (!rec) return null;
  const district = districtCodeFromZoningFacet(zoning);
  if (!district) return null;
  const jurisdiction =
    (typeof rec.cityKey === "string" && rec.cityKey) ||
    (typeof rec.jurisdiction === "string" && rec.jurisdiction) ||
    (typeof rec.jurisdictionKey === "string" && rec.jurisdictionKey) ||
    null;
  const codeRefs: string[] = [];
  const sourceRef = asRecord(rec.sourceCodeAtomRef);
  if (typeof sourceRef?.atomDid === "string") codeRefs.push(sourceRef.atomDid);
  const refs = asRecord(rec.codeSectionRefs);
  if (refs) {
    for (const value of Object.values(refs)) {
      const nested = asRecord(value);
      if (typeof nested?.atomDid === "string" && !codeRefs.includes(nested.atomDid)) {
        codeRefs.push(nested.atomDid);
      }
    }
  }
  return {
    v: district,
    ...(jurisdiction ? { jurisdiction } : {}),
    ...(typeof rec.matchBasis === "string" ? { matchBasis: rec.matchBasis } : {}),
    ...(codeRefs.length > 0
      ? { codeRefs, refBasis: "body-denorm" }
      : {}),
    state: "present",
  };
}

function taxYearFromLandUse(rec: Record<string, unknown>): number | null {
  if (typeof rec.taxYear === "number" && Number.isFinite(rec.taxYear)) {
    return rec.taxYear;
  }
  if (typeof rec.taxYear === "string" && /^\d{4}$/.test(rec.taxYear.trim())) {
    return Number(rec.taxYear.trim());
  }
  if (typeof rec.vintage === "string") {
    const trimmed = rec.vintage.trim();
    if (/^\d{4}$/.test(trimmed)) return Number(trimmed);
    const leading = trimmed.match(/^(\d{4})\b/);
    return leading ? Number(leading[1]) : null;
  }
  return null;
}

function landUseAttrs(landUse: unknown): Record<string, unknown> | null {
  const rec = asRecord(landUse);
  if (!rec) return null;
  const code =
    (typeof rec.landUseCode === "string" && rec.landUseCode) ||
    (typeof rec.code === "string" && rec.code) ||
    null;
  if (!code) return null;
  const desc =
    (typeof rec.landUseDescription === "string" && rec.landUseDescription) ||
    (typeof rec.desc === "string" && rec.desc) ||
    (typeof rec.description === "string" && rec.description) ||
    null;
  const taxYear = taxYearFromLandUse(rec);
  const citations = citationPosture(httpCitationUrls(landUse));
  return {
    v: code,
    ...(desc ? { desc } : {}),
    ...(taxYear != null ? { taxYear } : {}),
    state: "present",
    ...citations,
  };
}

function floodOverlay(
  flood: AssembleParcelDrawInput["flood"],
): DrawOverlay {
  if (flood.state === "absent") {
    return {
      id: "flood",
      label: "No mapped flood zone of record",
      geom: "none",
      draw: "legend-only",
      ...verifiedAbsence(flood),
    };
  }
  if (flood.state !== "present") {
    return {
      id: "flood",
      label: "Flood record not checked",
      geom: "none",
      draw: "legend-only",
      state: "unknown",
    };
  }
  const zone = flood.floodZone?.trim() || "unlabelled";
  const subtype = flood.zoneSubtype?.trim();
  const zones = flood.zones ?? [];
  const extraZoneCount = zones.length > 1 ? zones.length - 1 : 0;
  // CARD F2, operator ruling D1: a sliver SFHA touch is never "in" the
  // flood zone -- the ring's own label must not claim it is, even though
  // inSpecialFloodHazardArea is already false for this case. Every zone's
  // share still ships on `zones` for a consumer that wants the full list.
  const label = flood.touchesSfhaEdge
    ? `Touches Zone ${zone} at the edge`
    : subtype
      ? `Zone ${zone} ${subtype}`
      : extraZoneCount > 0
        ? `Zone ${zone} (+${extraZoneCount} more zone${extraZoneCount > 1 ? "s" : ""})`
        : `Zone ${zone}`;
  const citations = citationPosture(
    flood.citations?.filter(isHttpCitation) ?? httpCitationUrls(flood),
  );
  return {
    id: "flood",
    label,
    sfha: flood.inSpecialFloodHazardArea,
    scope: "parcel-wide",
    geom: "none",
    draw: "tint-ring",
    state: "present",
    ...(zones.length > 0 ? { zones } : {}),
    ...(flood.touchesSfhaEdge !== undefined ? { touchesSfhaEdge: flood.touchesSfhaEdge } : {}),
    ...citations,
  };
}

/**
 * P-153: the polygon-only reversal of Ruling B. When a real, modelled
 * envelope resolved (see `envelopeModelled`'s own doc comment on
 * `AssembleParcelDrawInput`) AND there is an `anchor` to project it against
 * AND the ring carries at least a triangle's worth of vertices, draw it
 * (`state: "present"`, real `geom`, no `reason`). Any other case — no
 * modelled envelope, no anchor, or too few vertices — keeps TODAY'S
 * hardcoded refused overlay, byte-for-byte unchanged (regression guard: see
 * parcelDrawStub.test.ts).
 */
function footprintOverlay(
  yearBuilt: AssembleParcelDrawInput["yearBuilt"],
  footprint: AssembleParcelDrawInput["buildingFootprint"],
): DrawOverlay {
  if (footprint?.state === "present") {
    const year =
      yearBuilt && Number.isFinite(yearBuilt.v) ? yearBuilt.v : null;
    const vintage = knownVintage(footprint.sourceVintage);
    return {
      id: "footprint",
      label:
        year != null
          ? `Structure of record (${year})`
          : "Building footprint",
      geom: "none",
      draw: "hatch-interior",
      state: "present",
      basis: "measured-fact",
      provenance: footprint.source ?? "building-footprint",
      ...(vintage
        ? { vintage }
        : {
            vintageDeclaredWhy:
              "building-footprint atom is present but sourceVintage is unknown or blank",
          }),
    };
  }
  const yearLabel =
    yearBuilt && Number.isFinite(yearBuilt.v)
      ? `Structure of record (${yearBuilt.v}), footprint unmeasured`
      : "Structure footprint unmeasured";
  return {
    id: "footprint",
    label: yearLabel,
    geom: "none",
    draw: "hatch-interior",
    state: "unknown",
  };
}

function envelopeOverlay(
  envelopeRefusalReason: string,
  envelopeModelled: AssembleParcelDrawInput["envelopeModelled"],
  anchor: DrawFrameAnchor | null,
): DrawOverlay {
  if (envelopeModelled && anchor && envelopeModelled.ringLngLat.length >= 3) {
    if (envelopeModelled.envelopeBasis === "whole_lot_no_setbacks_on_record") {
      return {
        id: "envelope",
        label: "Whole lot: no setbacks on record",
        geom: envelopeRingToLocalFeet(envelopeModelled.ringLngLat, anchor),
        draw: "inset-fill",
        state: "present",
        basis: "whole_lot_no_setbacks_on_record",
        envelopeBasis: "whole_lot_no_setbacks_on_record",
        note: envelopeModelled.envelopeNote ?? "No setbacks are on record for this parcel; the envelope is the whole lot.",
      };
    }
    return {
      id: "envelope",
      label: "Buildable envelope (modelled from setbacks)",
      geom: envelopeRingToLocalFeet(envelopeModelled.ringLngLat, anchor),
      draw: "inset-fill",
      state: "present",
      basis: "modelled-figure-withheld",
      envelopeBasis: "setbacks",
    };
  }
  return {
    id: "envelope",
    label: "Buildable envelope not computed",
    geom: "none",
    draw: "suppress-setback-line",
    state: "refused",
    // P-339: no fallback. The old `?? "atom_path_pending"` here was the last
    // place a surface could invent "Withheld, setbacks unruled" out of having
    // been told nothing; the caller now always states the reason it has.
    reason: envelopeRefusalReason,
  };
}

export function assertDrawStub(draw: ParcelDrawStub): void {
  for (const overlay of draw.overlays) {
    if (
      overlay.state === "unknown" &&
      overlay.draw === "hatch-interior" &&
      !overlay.label.trim()
    ) {
      throw new Error(
        "unknown hatch-interior overlay requires a non-empty in-region label",
      );
    }
    if (overlay.id === "flood" && presentCitationDishonest(overlay)) {
      throw new Error(
        "present flood overlay ships an empty citation array; set citationsDegraded or attach an http citation",
      );
    }
    if (
      overlay.state === "absent-verified" &&
      (overlay.provenance !== "present" || knownVintage(overlay.vintage) === null)
    ) {
      throw new Error(
        `${overlay.id} overlay is absent-verified without provenance present and a known vintage`,
      );
    }
  }
  if (draw.edges) {
    for (const edge of draw.edges) {
      if (edge.state === "present" && !edge.neighbor) {
        throw new Error(`${edge.id} is present without a neighbour id`);
      }
      if (
        edge.state === "present" &&
        edge.neighbor !== null &&
        edge.reciprocity !== "pass"
      ) {
        throw new Error(
          `${edge.id} is present with a neighbour id but no reciprocity pass`,
        );
      }
      if (edge.state === "unknown" && !edge.reason?.trim()) {
        throw new Error(`${edge.id} is unknown without a reason`);
      }
      if (edge.state === "refused" && (!edge.reason?.trim() || !edge.agentGuidance.trim())) {
        throw new Error(`${edge.id} is refused without reason and agentGuidance`);
      }
    }
  }
  const landUse = asRecord(draw.attrs.landUse);
  if (landUse && presentCitationDishonest(landUse)) {
    throw new Error(
      "present landUse ships an empty citation array; set citationsDegraded or attach an http citation",
    );
  }
  const blob = JSON.stringify(draw);
  if (
    blob.includes("calibratedConfidence") ||
    blob.includes('"estimate":0.7') ||
    blob.includes('"estimate":0.9')
  ) {
    throw new Error("seed confidence float must not cross the draw wire");
  }
}

function thisPropIdFromNode(parcelNodeId: string): string | null {
  const idx = parcelNodeId.indexOf(":");
  if (idx < 0) return null;
  const rest = parcelNodeId.slice(idx + 1);
  const padded = rest.endsWith(".00000000")
    ? rest.slice(0, -".00000000".length)
    : rest;
  return padded || null;
}

function neighborNodeId(
  parcelNeighborPropId: string | null,
  fips: string | null,
): string | null {
  if (!parcelNeighborPropId || !fips) return null;
  return `${fips}:${parcelNeighborPropId}`;
}

/**
 * X2 leaf disposition. A neighbour nobody cross-checked is unknown. A
 * neighbour the payload positively contradicts is refused. Reciprocity
 * pass is the only path to present-with-id.
 */
export function disposeDrawEdgeNeighbor(args: {
  parcelNodeId: string;
  parcelNeighborPropId: string | null;
  fips: string | null;
  neighborCheck?: NeighborCheck;
}):
  | { state: "present"; neighbor: string; reciprocity: "pass" }
  | { state: "unknown"; neighbor: string | null; reason: string }
  | {
      state: "refused";
      neighbor: string | null;
      reason: string;
      agentGuidance: string;
    } {
  const neighbor = neighborNodeId(args.parcelNeighborPropId, args.fips);
  const self = thisPropIdFromNode(args.parcelNodeId);
  if (args.parcelNeighborPropId && self && args.parcelNeighborPropId === self) {
    return {
      state: "refused",
      neighbor,
      reason: "neighbour id names this parcel",
      agentGuidance:
        "Neighbor id names this parcel. The payload contradicts a shared-boundary claim.",
    };
  }
  const check = args.neighborCheck ?? { result: "unchecked" };
  if (check.result === "contradicted") {
    return {
      state: "refused",
      neighbor,
      reason: "neighbour claim contradicted",
      agentGuidance: check.agentGuidance,
    };
  }
  if (neighbor === null) {
    return {
      state: "unknown",
      neighbor: null,
      reason: "no neighbour of record",
    };
  }
  if (check.result === "reciprocal") {
    return { state: "present", neighbor, reciprocity: "pass" };
  }
  return {
    state: "unknown",
    neighbor,
    reason: "neighbour not cross-checked",
  };
}

export function isRetiredEdgeStatus(status: string | null | undefined): boolean {
  return (status ?? "").trim() === "retired";
}

export function assembleParcelDraw(
  input: AssembleParcelDrawInput,
): ParcelDrawStub {
  const fips = input.countyFips ?? countyFipsFromNode(input.parcelNodeId);
  const overlays: DrawOverlay[] = [];
  const attrs: Record<string, unknown> = {};

  const zoning = zoningAttrs(input.zoning);
  if (zoning) attrs.zoning = zoning;
  const landUse = landUseAttrs(input.landUse);
  if (landUse) attrs.landUse = landUse;
  if (
    input.yearBuilt &&
    typeof input.yearBuilt.v === "number" &&
    Number.isFinite(input.yearBuilt.v)
  ) {
    attrs.yearBuilt = {
      v: input.yearBuilt.v,
      state: "present",
      source: input.yearBuilt.source,
      sourceVintage: input.yearBuilt.sourceVintage,
    };
  }

  overlays.push(floodOverlay(input.flood));

  overlays.push(footprintOverlay(input.yearBuilt, input.buildingFootprint));

  overlays.push(
    envelopeOverlay(input.envelopeRefusalReason, input.envelopeModelled, input.anchor),
  );

  if (input.pipeline.state === "present" && input.pipeline.nearPipeline === false) {
    const metres = input.pipeline.bufferMeters;
    overlays.push({
      id: "pipeline",
      label:
        metres != null && Number.isFinite(metres)
          ? `No pipeline within ${feetLabelFromMetres(metres)}`
          : "No pipeline within screening distance",
      draw: "legend-only",
      ...verifiedAbsence(input.pipeline),
    });
  } else if (input.pipeline.state === "present") {
    overlays.push({
      id: "pipeline",
      label: "Pipeline within screening distance",
      draw: "legend-only",
      state: "present",
    });
  } else if (input.pipeline.state === "absent") {
    overlays.push({
      id: "pipeline",
      label: "No pipeline of record",
      draw: "legend-only",
      ...verifiedAbsence(input.pipeline),
    });
  } else {
    overlays.push({
      id: "pipeline",
      label: "Pipeline records not checked",
      draw: "legend-only",
      state: "unknown",
    });
  }

  if (input.specialDistrict.state === "absent") {
    overlays.push({
      id: "specialDistrict",
      label: "Outside mapped special districts",
      draw: "legend-only",
      ...verifiedAbsence(input.specialDistrict),
    });
  } else if (input.specialDistrict.state === "present") {
    const name =
      input.specialDistrict.districtName ||
      input.specialDistrict.districtId ||
      "special district";
    overlays.push({
      id: "specialDistrict",
      label: name,
      draw: "legend-only",
      state: "present",
    });
  } else {
    overlays.push({
      id: "specialDistrict",
      label: "Special districts not checked",
      draw: "legend-only",
      state: "unknown",
    });
  }

  if (input.well.state === "present") {
    overlays.push({
      id: "well",
      label: "Well of record",
      draw: "legend-only",
      state: "present",
    });
  } else if (input.well.state === "absent") {
    overlays.push({
      id: "well",
      label: "No well of record within screening distance",
      draw: "legend-only",
      ...verifiedAbsence(input.well),
    });
  } else {
    overlays.push({
      id: "well",
      label: "Well records not checked",
      draw: "legend-only",
      state: "unknown",
    });
  }

  const draw: ParcelDrawStub = {
    node: input.parcelNodeId,
    kind: "parcel",
    label: input.label?.trim() || input.parcelNodeId,
    url: `${SMARTSITE_PARCEL_URL_PREFIX}${input.parcelNodeId}`,
    asOf: input.bakedAt,
    frame: {
      units: "ft",
      origin: "centroid",
      yAxis: "true-north",
      convertedFrom: "local-enu-m",
      factor: "us-survey-foot",
      quality: "gis-approximate",
      anchor: input.anchor,
    },
    attrs,
    overlays,
    ...(input.envelopeModelled && input.anchor && input.envelopeModelled.ringLngLat.length >= 3
      ? {
          envelope:
            input.envelopeModelled.envelopeBasis === "whole_lot_no_setbacks_on_record"
              ? {
                  envelopeBasis: "whole_lot_no_setbacks_on_record" as const,
                  label: "Whole lot: no setbacks on record",
                  note: input.envelopeModelled.envelopeNote ?? "No setbacks are on record for this parcel; the envelope is the whole lot.",
                  ...(typeof input.envelopeModelled.buildableAreaSqFt === "number"
                    ? { buildableAreaSqFt: input.envelopeModelled.buildableAreaSqFt }
                    : {}),
                }
              : { envelopeBasis: "setbacks" as const },
        }
      : {}),
    ...(input.envelopeModelled?.dimensions &&
    input.anchor &&
    input.envelopeModelled.ringLngLat.length >= 3
      ? { envelopeDimensions: input.envelopeModelled.dimensions }
      : {}),
    confidence: "seed",
  };

  if (input.boundary.state !== "present" || input.boundary.edges.length === 0) {
    overlays.unshift({
      id: "boundary",
      label: "Parcel boundary unmeasured",
      geom: "none",
      draw: "hatch-interior",
      state: "unknown",
    });
    assertDrawStub(draw);
    return draw;
  }

  const sorted = [...input.boundary.edges]
    .filter((e) => !isRetiredEdgeStatus(e.status))
    .sort((a, b) => a.edgeIndex - b.edgeIndex);
  if (sorted.length === 0) {
    overlays.unshift({
      id: "boundary",
      label: "Parcel boundary unmeasured",
      geom: "none",
      draw: "hatch-interior",
      state: "unknown",
    });
    assertDrawStub(draw);
    return draw;
  }
  const ringMetres: [number, number][] = [];
  const edges: DrawEdge[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const edge = sorted[i]!;
    const pair = parseEndpoints(edge.interior?.edgeEndpoints);
    if (!pair) {
      overlays.unshift({
        id: "boundary",
        label: "Parcel boundary unmeasured",
        geom: "none",
        draw: "hatch-interior",
        state: "unknown",
      });
      assertDrawStub(draw);
      return draw;
    }
    if (i === 0) ringMetres.push(pair[0]);
    ringMetres.push(pair[1]);
    const roadClass = edge.facingRoad?.classification ?? undefined;
    const disposition = disposeDrawEdgeNeighbor({
      parcelNodeId: input.parcelNodeId,
      parcelNeighborPropId: edge.parcelNeighborPropId,
      fips,
      neighborCheck: edge.neighborCheck,
    });
    edges.push({
      id: edge.entityId,
      role: edge.role ?? `index-${edge.edgeIndex}`,
      seg: [i, (i + 1) % sorted.length],
      ft:
        typeof edge.propertyLineTags?.distanceFeet === "number"
          ? Math.round(edge.propertyLineTags.distanceFeet * 100) / 100
          : metresToSurveyFeet(
              Math.hypot(
                pair[1][0] - pair[0][0],
                pair[1][1] - pair[0][1],
              ),
            ),
      bearing: edge.propertyLineTags?.bearing ?? null,
      adjacency: edge.adjacencyKind,
      roadNode: edge.facingRoad?.roadNodeId ?? null,
      sourceAdapter: edge.sourceAdapter,
      ...(roadClass ? { roadClass } : {}),
      ...disposition,
    });
  }

  // Last vertex repeats the first; drop the close.
  if (ringMetres.length === sorted.length + 1) {
    ringMetres.pop();
  }

  draw.ring = ringMetres.map(([x, y]) => [
    metresToSurveyFeet(x),
    metresToSurveyFeet(y),
  ]);
  // The boundary ring's origin is its own corner average after lot-line
  // scrubbing; the anchor the aerial is centred on averages the raw county
  // ring's vertices. When scrubbing drops a vertex the two disagree and the
  // outline slides off the photo (906 FARM ST: 56 ft). Register the ring to the
  // anchor using the parcel's own lat/lng ring when one came with the envelope.
  const parcelRing = input.envelopeModelled?.parcelRingLngLat;
  if (input.anchor && parcelRing && parcelRing.length >= 3) {
    const shift = registerRingToAnchor(draw.ring, envelopeRingToLocalFeet(parcelRing, input.anchor));
    if (shift) draw.ring = draw.ring.map(([x, y]) => [round2(x + shift[0]), round2(y + shift[1])]);
  }
  draw.ringOrder = "ccw";
  draw.edges = edges;

  assertDrawStub(draw);
  return draw;
}
