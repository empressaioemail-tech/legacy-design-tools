/**
 * Baked node-facet READ endpoint — the map inspect-card's pure-read source.
 *
 *   GET /api/brokerage/v1/place/node/:parcelNodeId/facets
 *
 * Serves the Tier-1 node facets pre-computed by the node-facet bake
 * (`nodeFacetBakeTier1Cli.ts`) out of `place_layer_snapshots`, keyed by
 * `place_key = "node:{parcelNodeId}"` under `adapter_key = "node-facets:tier1"`.
 * The bake stored the CHEAP, DETERMINISTIC, GATE-PASSED facets (base facts,
 * land-use, zoning, setbacks/envelope) so this read is a PURE DB lookup:
 *
 *   - ZERO AI. No model call is on this path, ever. Browse stays anonymous.
 *   - ZERO live compute. No adapter / OSM / FEMA / 3DEP fetch. Just a SELECT.
 *   - ANONYMOUS. Mounted BEFORE the brokerage auth gate (peer of the public
 *     `/gtm` and `/billing` return-page routes) so no API key is required —
 *     browse is a public-tier read.
 *
 * Owner privacy: the bake NEVER selected the owner column, so a baked payload
 * structurally cannot carry an owner. This route additionally strips any
 * owner-shaped key defense-in-depth (see {@link sanitizeNodeFacetPayload}) so
 * even a malformed/legacy row can never leak an owner to an anonymous caller.
 *
 * Honest absence is served, not hidden: a node that legitimately lacks a facet
 * (Comal land-use, a gate-blocked county, a parcel outside every zoning
 * polygon, a declined envelope) carries that absence in its payload
 * (`facetCoverage`, null facets, envelope.status). The web card renders those
 * as an explicit "not verified in this area" state — a designed trust signal,
 * not an empty cell — so this route passes the absence through verbatim.
 *
 * SNAPSHOT FLOOD IS NOT SERVED HERE (lane SS-W16, 2026-08-19). `tier2.flood`
 * is always null and carries a typed refusal in `tier2.floodDisposition`
 * instead. The replacement is a sibling field `floodHazardFact` read from
 * flood-hazard-fact atoms (lane s1-flood-inspect, 2026-08-21). That read is
 * a NEW lookup, not a revival of the tile-centre NFHL bake. The reasoning
 * for the snapshot cut is on {@link disposeTier2Flood} below.
 *
 * LAND-USE ATOM IS A ROOT SIBLING (lane s7-land-use-inspect, 2026-08-21).
 * `landUseFact` is read from land-use-fact atoms. Baked
 * `facets.baseFacts.landUse` stays the retiredStore cad-roll object this
 * pass. Never SELECT the CAD roll table for `landUseFact`.
 *
 * SPECIAL-DISTRICT ATOM IS A ROOT SIBLING (lane serve P-48, 2026-08-21).
 * `specialDistrictFact` is read from special-district-fact atoms. Dual
 * grammar on the parcel PREFIX only; districtId is the writer `:sd:`
 * suffix. mud is a districtType on that family, not a second atom.
 * Never SELECT bake / place_layer_snapshots / CAD / mud-pid for this field.
 *
 * PIPELINE ATOM IS A ROOT SIBLING (lane serve P-49, 2026-08-22).
 * `pipelineFact` is read from rrc-pipeline-fact atoms. Writer keys by
 * bare parcelNodeId; dual grammar is ANY(parcel keys). Spatial attach is
 * write-time buffer-intersect, not a live texas-rrc / tx_rrc_pipeline
 * query and not a special-district :sd: picker. Never SELECT bake /
 * place_layer_snapshots / CAD / GIS for this field.
 *
 * WELL ATOM IS A ROOT SIBLING (lane serve P-50, 2026-08-22).
 * `wellFact` is read from well-fact atoms. Writer keys
 * entity_id = `${parcelNodeId}:${wellKey}`; dual grammar is prefix-range
 * on both parcel prefixes, not pipeline ANY(bare parcel) and not the
 * special-district :sd: picker. Spatial attach is write-time 152 m
 * on-or-near. Never SELECT bake / place_layer_snapshots / CAD / GIS /
 * texas-rrc / tx_rrc_well for this field.
 *
 * BUILDING-FOOTPRINT ATOM IS A ROOT SIBLING (lane serve P-51, 2026-08-22).
 * `buildingFootprintFact` is read from building-footprint atoms. Writer
 * keys entity_id = `${parcelNodeId}:footprint:${footprintId}` on today's
 * store. Dual grammar is prefix-range on both parcel prefixes.
 * structureRole is body.structureRole — do not parse `:primary` as
 * identity. Spatial attach is write-time staged overlap. Never SELECT
 * bake / place_layer_snapshots / CAD / GIS / tx_building_footprint.
 *
 * BOUNDARY-EDGE ATOM IS A ROOT SIBLING (lane serve P-53, 2026-08-22).
 * `boundaryEdgeFact` is read from property-boundary-edge atoms. Writer
 * keys entity_id = `${countyFips}:${propId}:boundary:${edgeIndex}`. Dual
 * grammar is prefix-range on both parcel prefixes for `:boundary:`
 * suffixes. Geometry is the atom body, never GIS parcel outline /
 * txgio_parcel / bake ring. Never SELECT bake / place_layer_snapshots /
 * CAD / GIS / txgio_parcel for this field.
 *
 * CITY LIMITS IS A ROOT SIBLING (lane P-76, 2026-08-24).
 * `cityLimitsFact` is PIP against `tx_city_boundary`, not an atom.
 * Status is incorporated | unincorporated | unmeasured. ETJ is
 * `etjStatus: unresolved` — no buffer, no offset ring. Empty table
 * is unmeasured, never unincorporated. Query point is the bake
 * lat/lng index and is served on the fact as `queryPoint` (null when
 * the bake holds the 0,0 sentinel). Never copy situs city as
 * incorporated place.
 *
 * ZONING VERDICT DERIVES FROM CITY LIMITS (CTX card F, 2026-08-28).
 * For a parcel WITHOUT a zoning stamp, `facets.zoning` is the verdict
 * `zoningVerdictFromCityLimits` builds from `cityLimitsFact` and the
 * county roster: `stamp-missing` inside an incorporated place (the
 * place named), `not-applicable` only when the index is populated, the
 * point is outside every place, and the county's unincorporated
 * territory is unzoned; `unmeasured` otherwise, carrying the reason.
 * `baseFacts.situsCity` is never an input: until this card a null
 * situsCity (which the conformant bake wrote for every parcel) served
 * central Austin as `not-applicable: unincorporated`. The land-use
 * fact receives the same verdict only when it is `not-applicable`.
 *
 * UTILITY SERVICE IS A ROOT SIBLING, PARCEL_RECORD-ONLY (F-01, serve/prod
 * cutover for ACQUIRE-GIS wave 1 + PARCEL wave 2, 2026-09-04).
 * `utilityServiceFact` is read from parcel_record via
 * loadUtilityServiceFactForServe. UNLIKE every other root-sibling fact
 * above, this one has no atom and no legacy path at all -- there was never
 * a `utilityService` facet served anywhere before this card, so there is
 * nothing to swap and nothing to retire. `water`, `sewer`, and `electric`
 * are independent slots, not a picked lead: a parcel served by more than
 * one shows all of them. BUGFIX 2026-09-04: the original cutover only read
 * water/sewer (rowIndex 0/1), missing the electric slot (rowIndex 2) PARCEL
 * wave 2 added to the same writer -- caught live via this card's own
 * post-deploy witness-parcel check, not a unit test. See
 * utilityServiceFactRead.ts's module doc for detail. No gate verdict has
 * yet been computed for this rail (the scheduled evaluation has no
 * automatic trigger and has never been run against utilityService as of
 * this card -- see PARCEL-B-GATE-SCHED's own close), so every request
 * today resolves to the typed `not-cut-over` refusal until that evaluation
 * lands. Never SELECT bake / place_layer_snapshots / CAD / GIS for this
 * field.
 *
 * OVERLAY DISTRICTS IS A ROOT SIBLING, PARCEL_RECORD-ONLY (F-01, serve/prod
 * cutover for ACQUIRE-GIS wave 1 + PARCEL wave 2, 2026-09-04).
 * `overlayDistrictsFact` is read from parcel_record via
 * loadOverlayDistrictsFactForServe. No atom, no legacy path -- nothing to
 * swap, nothing to retire. `districts` is a plural array (a parcel can
 * carry more than one overlay at once; there is no single "lead" the way
 * wells/specialDistricts pick one). No gate verdict has yet been computed
 * for this rail. Never SELECT bake / place_layer_snapshots / CAD / GIS for
 * this field.
 *
 * AG VALUATION IS A ROOT SIBLING, PARCEL_RECORD-ONLY (F-01, serve/prod
 * cutover for ACQUIRE-GIS wave 1 + PARCEL wave 2, 2026-09-04).
 * `agValuationFact` is read from parcel_record via
 * loadAgValuationFactForServe. Williamson (48491) and Travis (48453) ONLY
 * -- the writer refuses every other county outright. No atom, no legacy
 * path. `entries` is plural (a parcel can carry multiple WCAD/TCAD land
 * records). No gate verdict has yet been computed for this rail. Never
 * SELECT bake / place_layer_snapshots / CAD / GIS for this field.
 *
 * SCHOOL DISTRICT IS A ROOT SIBLING, PARCEL_RECORD-ONLY (F-01, serve/prod
 * cutover for ACQUIRE-GIS wave 1 + PARCEL wave 2, 2026-09-04).
 * `schoolDistrictFact` is read from parcel_record via
 * loadSchoolDistrictFactForServe. No atom, no legacy path. `districtCode`
 * is the hyphenated CCC-DDD form. A 13-parcel, program-wide zero-hit/multi-
 * hit anomaly class (see schoolDistrictFactRead.ts's module doc) serves as
 * an ordinary unaccounted refusal, not a defect. No gate verdict has yet
 * been computed for this rail. Never SELECT bake / place_layer_snapshots /
 * CAD / GIS for this field.
 *
 * MAX IMPERVIOUS COVER PCT IS A ROOT SIBLING, PARCEL_RECORD-ONLY (F-01,
 * serve/prod cutover for ACQUIRE-GIS wave 1 + PARCEL wave 2, 2026-09-04).
 * `maxImperviousCoverPctFact` is read from parcel_record via
 * loadMaxImperviousCoverPctFactForServe. Travis (48453) / Austin ONLY. No
 * atom, no legacy path. Most Travis parcels sit outside Austin's
 * watershed-regulation area entirely and are deliberately untouched (not
 * an anomaly). No gate verdict has yet been computed for this rail. Never
 * SELECT bake / place_layer_snapshots / CAD / GIS for this field.
 *
 * SETBACKS IS A ROOT SIBLING, PARCEL_RECORD-ONLY (PE/MCP-vs-facets parity
 * audit, 2026-09-07, finding D6). `setbacksFact` is read from parcel_record
 * via loadSetbacksFactForServe -- the SAME loader propertyExplorer.ts's
 * research/brief path already uses. Before this fix, this route's baked
 * `facets.envelope` was UNCONDITIONALLY null (stripZombieEnvelopeFromFacets,
 * anti-zombie WDLL 3.7) and no live setbacks fact was ever fetched, so this
 * route reported NO setback data for ANY parcel, in ANY county, ever, while
 * the brief/MCP path already had real frontFt/sideFt/rearFt/cornerFt figures
 * for gate-passing counties -- the single largest capability gap the audit
 * found. `setbacksFact` is additive: it does NOT resurrect `facets.envelope`
 * (that stays permanently null by design), it is a new sibling field, same
 * pattern as utilityServiceFact/overlayDistrictsFact/etc. above. No gate
 * verdict has yet been computed for this rail. Never SELECT bake /
 * place_layer_snapshots / CAD / GIS for this field.
 *
 * FIVE MORE ROOT SIBLINGS, PARCEL_RECORD-ONLY, NO LEGACY PATH (OPS-21 S5,
 * P-148, 2026-09-11) -- the "written but no consumer" gap S4/P-135 found:
 * `setbackRulesFact`, `parcelAreaSqFtFact`, `maxHeightFtFact`,
 * `maxLotCoveragePctFact`, `maxFootprintSqFtFact` are read from parcel_record
 * via their own loadXFactForServe wrappers, same pattern as
 * utilityServiceFact/overlayDistrictsFact/etc. above. Only parcelAreaSqFt is
 * slated (5 counties, Hays excluded); the other four ship wired but
 * permanently inert until a future lane slates them (blocked on the
 * 3,376-parcel zoningDistrict residual Z1/P-147 owns) -- resolving to a typed
 * not-cut-over refusal for every parcel today, by construction. setbackRules
 * is READ FROM A COMPANION ROW, not the cell's own value field (live-verified
 * distinct from its Ft-suffixed siblings setbackFrontFt/SideFt/RearFt/
 * CornerFt -- see setbackRulesFactRead.ts's own module doc). Never SELECT
 * bake / place_layer_snapshots / CAD / GIS for any of these five fields.
 *
 * ZONING LEDGER PARITY (PE/MCP-vs-facets parity audit, 2026-09-07, finding
 * D5). `facets.zoning` above (attachVerdictLayersToFacets) now also takes a
 * `parcelRecordZoningFact` read via loadZoningFactForServe -- the SAME
 * loader and the SAME "record wins unconditionally over the baked stamp
 * whenever it has genuinely earned one" rule
 * r1BriefCompose.ts's composeZoningBriefSectionFromParcelRecord already
 * applies for the brief path. Before this fix the baked stamp always won
 * here when present and this route never consulted the live ledger at all,
 * so the two surfaces could report different zoning districts for the same
 * parcel. See structuralFactToFacetsWire.ts's own module doc for the exact
 * precedence logic.
 *
 * OWNER ATOM IS A ROOT SIBLING (lane serve P-54, 2026-08-22; gate
 * tightened 2026-08-24; WIDENED 2026-09-05 to include Property Unlock).
 * `ownerFact` is read from owner-fact atoms. Writer keys
 * entity_id = `${parcelNodeId}:${taxYear}` (same CAD-year family as
 * land-use-fact). Dual grammar is LIKE prefix:% on both parcel prefixes;
 * taxYear is the writer suffix. Owner name and mailing leave this route
 * only when `grantsOwnerCoGatedFields` grants: PE entitlement is studio or
 * team, OR the caller holds an active Property Unlock for THIS parcel
 * (operator, 2026-09-05: "owner needs to be a part of unlock too. i just
 * kept it out of solo as a way to graduate user through the tiers" — Solo's
 * exclusion is confirmed deliberate and unchanged). Anonymous, free, Solo,
 * and identified-only brokerage sessions receive a typed `studio-gated`
 * refusal with no ownerName and no mailing, and do not query atoms.
 * Identified session is not the gate. Operator / extension API keys are not
 * a session. Share-loop full-fidelity is a locked exception on the share
 * path, not this read. Never SELECT cad-parcel-roll / bake / cad_property /
 * GIS ParcelCardData.owner for this field. Do not run
 * sanitizeNodeFacetPayload on a granted ownerFact (it would strip
 * ownerName).
 *
 * CAD TAX-ASSESSED DOLLAR VALUES CO-GATE WITH OWNER (OPS-16 A-103 item 5 /
 * A-104, 2026-09-05; co-gate widened same day). `facets.baseFacts.cadRoll.
 * {marketValue,assessedValue,landValue,improvementValue}` are county
 * tax-assessment figures — the operator's own distinction is that this is a
 * sourced, factual figure from the CAD roll, NOT a market-valuation
 * opinion, so Masters 06's "not a valuation tool" stance does not apply to
 * it. It is cleared to display, and ruled to unlock at the exact same tier
 * as owner info: gated by `grantsOwnerFact` (Studio|Team OR an active
 * Property Unlock for this parcel — the SAME predicate `ownerFact` uses
 * just above, never a second one). Before this gate these four fields were
 * written into the response by `attachCadRollOverlaysToFacets` with NO GATE
 * AT ALL, a live (if inert — nothing rendered it) exposure.
 * `gateCadRollValuationOnFacets` runs AFTER the overlay merge so it catches
 * dollar values regardless of whether they came from the live overlay or
 * straight off the offline-baked snapshot; refused callers get a typed
 * `studio-gated` refusal per field, never a silent omission. `livingAreaSqft`
 * is not a dollar field and is not part of this ruling.
 */

import { Router, type IRouter, type Request, type Response } from "express";
import { refuseUnservedNode } from "../lib/servedLookupGate";
import { db, placeLayerSnapshots } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { brokerageCors } from "../middlewares/brokerageCors";
import { gtmErrorBody } from "../lib/gtmErrorClass";
import { refusePayloadAtServe, retiredRecordAtServe } from "../lib/serveGuards";
import type { Tier1RecordRetirement } from "../lib/recordRetirement";
import { TIER1_ADAPTER_KEY } from "../lib/nodeFacetTier1Constants";
import { TIER2_ADAPTER_KEY } from "../lib/nodeFacetTier2Constants";
import { loadFloodHazardFactForServe } from "../lib/floodHazardFactServeCutover";
import { loadLandUseFactAtom } from "../lib/landUseFactRead";
import { loadSpecialDistrictFactForServe } from "../lib/specialDistrictFactServeCutover";
import { loadPipelineFactAtom } from "../lib/pipelineFactRead";
import { loadWellFactForServe } from "../lib/wellFactServeCutover";
import { loadUtilityServiceFactForServe } from "../lib/utilityServiceFactServeCutover";
import { loadOverlayDistrictsFactForServe } from "../lib/overlayDistrictsFactServeCutover";
import { loadAgValuationFactForServe } from "../lib/agValuationFactServeCutover";
import { loadSchoolDistrictFactForServe } from "../lib/schoolDistrictFactServeCutover";
import { loadMaxImperviousCoverPctFactForServe } from "../lib/maxImperviousCoverPctFactServeCutover";
import { loadValueHistoryFactForServe } from "../lib/valueHistoryFactServeCutover";
import { gateValueHistoryFactValuation } from "../lib/valueHistoryFactRead";
import {
  applyExemptionTypesServeToNodeFacetsResponse,
  exemptionDetailLevelForOwnerCoGate,
} from "../lib/exemptionTypesServe";
import { loadZoningFactForServe } from "../lib/zoningFactServeCutover";
import { loadSetbacksFactForServe } from "../lib/setbacksFactServeCutover";
import { loadSetbackRulesFactForServe } from "../lib/setbackRulesFactServeCutover";
import { loadParcelAreaSqFtFactForServe } from "../lib/parcelAreaSqFtFactServeCutover";
import { loadMaxHeightFtFactForServe } from "../lib/maxHeightFtFactServeCutover";
import { loadMaxLotCoveragePctFactForServe } from "../lib/maxLotCoveragePctFactServeCutover";
import { loadMaxFootprintSqFtFactForServe } from "../lib/maxFootprintSqFtFactServeCutover";
import { loadBuildingFootprintFactAtom } from "../lib/buildingFootprintFactRead";
import { loadBoundaryEdgeFactAtom } from "../lib/boundaryEdgeFactRead";
import {
  studioGatedOwnerFactRefusal,
  loadOwnerFactAtom,
} from "../lib/ownerFactRead";
import {
  grantsOwnerCoGatedFields,
  resolvePeEntitlement,
} from "../lib/peEntitlement";
import { loadStructuralFactAtom } from "../lib/structuralFactRead";
import { loadCityLimitsFactForServe } from "../lib/cityLimitsFactServeCutover";
import { usableCityLimitsQueryPoint } from "@workspace/cad-ingest/city-limits";
import { enrichLandUseFactWithZoningVerdict } from "../lib/landUseFactVerdict";
import { zoningVerdictFromCityLimits } from "../lib/verdictLayerServe";
import {
  attachVerdictLayersToFacets,
  attachCadRollOverlaysToFacets,
  gateCadRollValuationOnFacets,
} from "../lib/structuralFactToFacetsWire";
import { resolveCadRollOverlaysForServe } from "../lib/cadRollServeCutover";
import { parseParcelNodeId } from "../lib/parcelNodeId";
import { enrichFacetsResponseWithRegistry } from "@workspace/instrument-registry";
import {
  authenticatedBrokerageUserId,
  extractBrokerageApiKey,
  isIdentifiedUserSession,
} from "../middlewares/brokerageAuth";
import { verifySessionToken } from "../lib/sessionToken";
import {
  oneDoorEntitlementsFor,
  oneDoorModeOf,
  readOneDoorRecord,
  recordHasFailedFact,
  transportFailedRecord,
  type OneDoorRead,
  type OneDoorRecord,
} from "../lib/oneDoor/oneDoorReaderClient";
import { enqueueOneDoorShadowDiffs } from "../lib/oneDoor/oneDoorShadowDiff";
import { enterRecordEntitlements } from "../lib/oneDoor/recordEntitlementsContext";
import {
  composeOneDoorFacetsBody,
  oneDoorShadowDiffRows,
  ONE_DOOR_SURFACE_RAILS,
  type OneDoorPlacement,
} from "../lib/oneDoor/oneDoorSurfaces";
import { oneDoorParcelGeometry } from "../lib/oneDoor/oneDoorParcelGeometry";
import {
  extractEnvelopeBriefRefusal,
  type EnvelopeBriefRefusal,
} from "../lib/envelopeBriefRefusal";

export type { EnvelopeBriefRefusal } from "../lib/envelopeBriefRefusal";
export { extractEnvelopeBriefRefusal };

/** The place_key form the bake writes for a parcel node. */
export function placeKeyForNode(parcelNodeId: string): string {
  return `node:${parcelNodeId}`;
}

/**
 * A parcel node id is `"{fips}:{normalizedPropId}"` — a 5-digit county FIPS,
 * a colon, then a non-empty appraisal prop id (digits, or verbatim for a
 * non-numeric id). Reject anything else BEFORE touching the DB so a junk path
 * segment cannot become a wildcard/anything lookup.
 */
const PARCEL_NODE_ID_RE = /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isValidParcelNodeId(raw: string): boolean {
  return PARCEL_NODE_ID_RE.test(raw);
}

/**
 * Reuse the existing brokerage identified-session signal without remounting
 * this public route behind 401. Operator / extension keys stay anonymous
 * for ownerFact (`authenticatedBrokerageUserId` requires tier `user`).
 */
function applyExistingIdentifiedBrokerageSession(req: Request): void {
  if (authenticatedBrokerageUserId(req) != null) return;
  const provided = extractBrokerageApiKey(req);
  if (!provided?.includes(".")) return;
  if (!process.env.SESSION_SECRET?.trim()) return;
  let verified: ReturnType<typeof verifySessionToken>;
  try {
    verified = verifySessionToken(provided);
  } catch {
    return;
  }
  if (verified.ok && isIdentifiedUserSession(verified.session)) {
    req.session = verified.session;
    req.brokerageAuth = { tier: "user" };
  }
}

export function isIdentifiedOwnerFactCaller(req: Request): boolean {
  applyExistingIdentifiedBrokerageSession(req);
  return authenticatedBrokerageUserId(req) != null;
}

/**
 * Studio|Team PE entitlement OR an active Property Unlock for THIS parcel
 * is the owner-name gate (widened 2026-09-05 — operator: "owner needs to
 * be a part of unlock too. i just kept it out of solo as a way to graduate
 * user through the tiers." Solo's exclusion is unchanged and deliberate;
 * Property Unlock's was not). Identified session alone is not enough
 * (2026-08-24). Solo still refuses.
 */
export async function callerGrantsOwnerFact(
  req: Request,
  parcelNodeId: string,
): Promise<boolean> {
  const caller = await resolveOwnerFactCaller(req);
  if (caller == null) return false;
  return grantsOwnerCoGatedFields(caller.userId, caller.devRole, parcelNodeId);
}

/**
 * The caller half of {@link callerGrantsOwnerFact}, split out so a surface
 * that serves MANY parcels per request (the map-data `parcels` gis-layer,
 * the motivated-seller composite) resolves the caller ONCE and then asks
 * `grantsOwnerCoGatedFields` per parcel — the plan grant covers every
 * parcel, a Property Unlock covers only its own parcel. `null` = no
 * identified brokerage user session (anonymous, operator / extension /
 * service key): such a caller is never granted owner co-gated fields.
 */
export async function resolveOwnerFactCaller(
  req: Request,
): Promise<{
  userId: string | null;
  devRole: boolean;
} | null> {
  applyExistingIdentifiedBrokerageSession(req);
  if (authenticatedBrokerageUserId(req) == null) return null;
  const snap = await resolvePeEntitlement(req);
  return { userId: snap.userId, devRole: snap.devRole };
}

function isOwnerIshKey(key: string): boolean {
  if (/^owner(?![a-z])/i.test(key) || /^owner[_A-Z]/.test(key)) return true;
  return /^(cad|gis|txgio)[_-]?owner/i.test(key);
}

/**
 * Defense-in-depth owner strip. The bake never writes an owner, so this is a
 * belt-and-suspenders guard against a malformed or legacy row: recursively
 * drop any object key whose name looks owner-ish (owner, ownerName,
 * owner_name, ...) at ANY depth. Returns a structurally identical payload with
 * every owner-shaped key removed. Pure — does not mutate the input.
 */
export function sanitizeNodeFacetPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => sanitizeNodeFacetPayload(v));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      // Match `owner`, `ownerName`, `owner_name`, `cadOwner`, `gisOwner`,
      // `txgioOwner` — any key that can paint a CAD/GIS owner name.
      if (isOwnerIshKey(key)) {
        continue;
      }
      out[key] = sanitizeNodeFacetPayload(v);
    }
    return out;
  }
  return value;
}

/** Assert no owner-shaped key survives — used by the route AND the test. */
export function payloadHasOwnerKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((v) => payloadHasOwnerKey(v));
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (isOwnerIshKey(key)) return true;
      if (payloadHasOwnerKey(v)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Tier-2 FLOOD IS RETIRED AT THE READ PATH (lane SS-W16, 2026-08-19, P-45).
//
// WHY. The Tier-2 bake does not ask FEMA about the parcel. It quantises the
// parcel centroid onto a 0.005-degree tile (`nodeFacetBakeTier2Cli.ts:126`
// FEMA_TILE_DEG, `:287-291` tileKey, `:666` femaTile) and issues ONE NFHL point
// query at the TILE CENTRE (`:507-508` `tileCenter(key)` -> `arcgisPointQuery`).
// The answer is then stamped onto every parcel that fell in that tile. Measured
// displacement from the parcel it answers for: median 227 m, max 366 m.
//
// Lane SS-W11 adjudicated 5,756 disagreements against FEMA NFHL directly: the
// `flood-hazard-fact` atom was right in 5,714 of 5,714 non-split cases and this
// instrument in ZERO — including 1,995 parcels told they were OUTSIDE a Special
// Flood Hazard Area whose centroid is INSIDE one. A wrong flood determination
// served anonymously is a safety claim, not a completeness number, so the serve
// stops here rather than waiting on the replacement.
//
// `fema:nfhl-flood-zone` is not a second store to retire separately. It is the
// adapterKey this same bake stamps into its own provenance. Same bake, same
// quantiser, one instrument — so they retire as a pair, which is what the
// producer-keyed refusal below implements.
//
// SCOPE. This retires the BAKED Tier-2 flood facet on the node-facets read path
// ONLY. The live `fema:nfhl-flood-zone` map-layer adapter (brokerageGisLayers,
// engineSpineMapLayers, planReviewLayerRun, warmingHarness) queries FEMA at a
// real point rather than through the tile quantiser; it is a different
// instrument that happens to share an adapter-key STRING, and retiring it on
// the string match would be exactly the syntactic reasoning this cut exists to
// remove. The Tier-2 BAKE itself is also untouched: its stored rows are the
// evidence SS-W11 adjudicated against, and retirement sequences consumers-first.
// ---------------------------------------------------------------------------

/**
 * Every instrument that has ever authored the `flood` facet of a
 * `node-facets:tier2` row, identified by the `provenance.adapterKey` the facet
 * carries ABOUT ITSELF.
 *
 * This list is the branch input, and that is the whole design. The guard this
 * replaces asked `if (!p.flood || typeof p.flood !== "object")` — a presence
 * plus shape test with ONE input, satisfied by any object, including the
 * tile-quantised one. The guard one repo over in hauska-map
 * (`apps/property-explorer/src/lib/baked-facets.ts:430`) asks
 * `base.includes("/property-atoms")` — a SUBSTRING test on a configuration
 * string deciding which of two semantically different flood answers a caller
 * receives. Both decide a hazard determination by syntax.
 *
 * This asks a different question: WHICH INSTRUMENT produced this value, by
 * exact string equality against a closed set, and is every member of that set
 * accounted for. Adding a producer here without adding its `case` in
 * {@link disposeTier2Flood} is a TYPECHECK FAILURE at the `never` assignment,
 * not a silent pass-through.
 */
export const TIER2_FLOOD_PRODUCERS = ["fema:nfhl-flood-zone"] as const;
export type Tier2FloodProducer = (typeof TIER2_FLOOD_PRODUCERS)[number];

/**
 * Why no flood value is on the wire for this node. Every variant is a REFUSAL:
 * after the SS-W16 retirement there is no input for which this read path emits
 * a flood determination, and the type says so rather than the comment saying so.
 *
 * This is a distinct state from `tier2: null`, which means "no Tier-2 row exists
 * for this node at all". Collapsing "refused" into "absent" would hide the
 * retirement from every consumer, which is the failure mode the enforcement
 * doctrine names: correct prose over a live store, consumers unable to tell.
 */
export type Tier2FloodDisposition =
  | {
      state: "refused";
      code: "retired-instrument";
      producer: Tier2FloodProducer;
      retiredOn: string;
      supersededBy: string;
      reason: string;
    }
  | {
      state: "refused";
      code: "unrecognised-producer";
      producer: string | null;
      reason: string;
    }
  | {
      state: "refused";
      code: "no-flood-facet";
      producer: null;
      reason: string;
    };

/** Read the facet's self-declared producer. Never infers one. */
function readFloodProducer(floodFacet: Record<string, unknown>): string | null {
  const provenance = floodFacet.provenance;
  if (!provenance || typeof provenance !== "object") return null;
  const adapterKey = (provenance as Record<string, unknown>).adapterKey;
  return typeof adapterKey === "string" && adapterKey.trim()
    ? adapterKey.trim()
    : null;
}

/** Exact membership in the closed producer set. No substring, no prefix. */
function asRecognisedProducer(raw: string | null): Tier2FloodProducer | null {
  if (raw === null) return null;
  return (TIER2_FLOOD_PRODUCERS as readonly string[]).includes(raw)
    ? (raw as Tier2FloodProducer)
    : null;
}

/**
 * Decide what happens to a stored Tier-2 flood facet. Total and fail-closed:
 * every input — recognised producer, unrecognised producer, absent provenance,
 * missing facet, malformed row — resolves to a refusal carrying its basis. No
 * branch returns a value, and no branch falls through to a default that serves
 * one.
 */
export function disposeTier2Flood(floodFacet: unknown): Tier2FloodDisposition {
  if (
    !floodFacet ||
    typeof floodFacet !== "object" ||
    Array.isArray(floodFacet)
  ) {
    return {
      state: "refused",
      code: "no-flood-facet",
      producer: null,
      reason:
        "This Tier-2 row carries no flood facet. Absent is not a determination.",
    };
  }

  const raw = readFloodProducer(floodFacet as Record<string, unknown>);
  const producer = asRecognisedProducer(raw);
  if (producer === null) {
    return {
      state: "refused",
      code: "unrecognised-producer",
      producer: raw,
      reason:
        "This flood facet declares no recognised producing instrument, so its " +
        "fitness to answer cannot be established. Refusing rather than " +
        "defaulting to serve.",
    };
  }

  switch (producer) {
    case "fema:nfhl-flood-zone":
      return {
        state: "refused",
        code: "retired-instrument",
        producer,
        retiredOn: "2026-08-19",
        supersededBy: "flood-hazard-fact",
        reason:
          "Retired 2026-08-19 (lane SS-W16, P-45). This instrument queried FEMA " +
          "NFHL once per 0.005-degree tile at the tile centre, a measured median " +
          "227 m and maximum 366 m from the parcel it answered for. Adjudicated " +
          "against FEMA NFHL over 5,756 disagreements it was correct in 0 cases, " +
          "including 1,995 parcels reported outside a Special Flood Hazard Area " +
          "whose centroid is inside one. Read flood hazard from the " +
          "flood-hazard-fact atom instead.",
      };
    default: {
      // Exhaustiveness gate. If TIER2_FLOOD_PRODUCERS grows a member without a
      // case above, `producer` is that member here rather than `never` and this
      // line fails `pnpm run typecheck`. A new producer therefore cannot reach
      // a caller without an explicit ruling on whether it may answer.
      const unhandled: never = producer;
      return {
        state: "refused",
        code: "unrecognised-producer",
        producer: String(unhandled),
        reason:
          "A recognised producer reached the read path with no disposition " +
          "ruling. Refusing.",
      };
    }
  }
}

/**
 * The Tier-2 overlay composed onto the Tier-1 base.
 *
 * `flood` is typed as the literal `null`, not `unknown`. That is a second,
 * independent mechanism from {@link disposeTier2Flood}: even if the runtime
 * switch were edited away, assigning a flood value to this field fails
 * `tsc`. The comment is not the guarantee; the type is.
 *
 * `envelope` is likewise always null — anti-zombie (WDLL 3.7): the buildable
 * envelope comes from the property atom chain, never from a Tier-2 row.
 *
 * A node with NO Tier-2 row still gets `tier2: null`. A node WITH a Tier-2 row
 * gets this overlay carrying `floodDisposition`, so "we hold a row and refuse
 * its flood facet" is distinguishable on the wire from "nothing is baked here".
 * The rest of the Tier-2 payload (schema version, county echo) stays internal.
 * Owner-strip still runs over the composed result defense-in-depth.
 */
export interface Tier2Overlay {
  flood: null;
  floodDisposition: Tier2FloodDisposition;
  envelope: null;
  bakedAt: unknown;
  snapshotAt: string | null;
}

export interface BakedNodeFacetSnapshot {
  parcelNodeId: string;
  facets: unknown;
  snapshotAt: string | null;
  tier2: Tier2Overlay | null;
  /** Honest envelope refusal derived from raw Tier-1 payload before strip. */
  envelopeBriefRefusal: EnvelopeBriefRefusal;
  /** Bake coord index. Absent/null when missing, non-finite, or 0,0. */
  queryPoint?: { longitude: number; latitude: number } | null;
}

export function extractTier2Overlay(
  payloadJson: unknown,
  snapshotAt: Date | string | null,
): Tier2Overlay | null {
  // The only question this branch answers is whether a Tier-2 ROW exists. It no
  // longer inspects the flood facet to decide whether to emit an overlay: that
  // was the presence-shaped guard, and a row's flood facet now determines a
  // REFUSAL REASON, never whether a caller receives a determination.
  if (!payloadJson || typeof payloadJson !== "object") return null;
  const p = payloadJson as Record<string, unknown>;
  return {
    flood: null,
    floodDisposition: disposeTier2Flood(p.flood),
    envelope: null,
    bakedAt: p.bakedAt ?? null,
    snapshotAt:
      snapshotAt instanceof Date
        ? snapshotAt.toISOString()
        : (snapshotAt ?? null),
  };
}

/**
 * Strip baked Tier-1 envelope from the wire so legacy multiply snapshots cannot
 * remain product truth after the anti-zombie cut. Land-use / zoning / baseFacts
 * stay; envelope is atom-path only.
 */
export function stripZombieEnvelopeFromFacets(facets: unknown): unknown {
  if (!facets || typeof facets !== "object") return facets;
  const f = facets as Record<string, unknown>;
  const coverage =
    f.facetCoverage && typeof f.facetCoverage === "object"
      ? {
          ...(f.facetCoverage as Record<string, unknown>),
          envelope: false,
        }
      : f.facetCoverage;
  return {
    ...f,
    envelope: null,
    facetCoverage: coverage,
  };
}

export const brokerageNodeFacetsRouter: IRouter = Router();

brokerageNodeFacetsRouter.use(brokerageCors);

/**
 * P-206 (2026-09-16). What a node's baked read actually resolved to.
 *
 * `loadBakedNodeFacetSnapshot` below collapses `retired` and `none` into the
 * same `null`, which is what forced the P-180 decline to be reported as the
 * generic `404 no_coverage/not_baked` and, on the property-explorer route, as
 * `parcel_not_found`. Those are two DIFFERENT facts and the serve now says
 * which one it is: `retired` carries the earned retirement it declined for,
 * `none` means no tier-1 row was ever written.
 */
export type BakedNodeFacetRead =
  | { kind: "snapshot"; snapshot: BakedNodeFacetSnapshot }
  | { kind: "retired"; retirement: Tier1RecordRetirement }
  | { kind: "none" };

/**
 * Shared pure-read path for the public facet endpoint and paid Property
 * Explorer reports. Keeps R1 tethered to the same owner-free baked snapshot
 * rather than introducing a second query or compute path.
 */
export async function readBakedNodeFacetSnapshot(
  parcelNodeId: string,
): Promise<BakedNodeFacetRead> {
  const placeKey = placeKeyForNode(parcelNodeId);
  const rows = await db
    .select({
      adapterKey: placeLayerSnapshots.adapterKey,
      payloadJson: placeLayerSnapshots.payloadJson,
      snapshotAt: placeLayerSnapshots.snapshotAt,
      latRounded: placeLayerSnapshots.latRounded,
      lngRounded: placeLayerSnapshots.lngRounded,
    })
    .from(placeLayerSnapshots)
    .where(
      and(
        inArray(placeLayerSnapshots.adapterKey, [
          TIER1_ADAPTER_KEY,
          TIER2_ADAPTER_KEY,
        ]),
        eq(placeLayerSnapshots.placeKey, placeKey),
      ),
    )
    .limit(2);

  const row = rows.find((r) => r.adapterKey === TIER1_ADAPTER_KEY);
  if (!row) return { kind: "none" };
  // P-180: a retired record in a gate-blocked county declines at serve rather
  // than presenting a hollow account-keyed card (48209:84639 and siblings).
  // P-206: the decline keeps the retirement it declined for, so callers can
  // declare it instead of reporting the node as never-having-existed.
  const retirement = retiredRecordAtServe(parcelNodeId, row.payloadJson);
  if (retirement) return { kind: "retired", retirement };
  try {
    refusePayloadAtServe(row.payloadJson);
  } catch (err) {
    const code = (err as { code?: string }).code ?? "SERVE_REFUSED";
    throw Object.assign(new Error(String((err as Error).message)), { code });
  }
  const tier2Row = rows.find((r) => r.adapterKey === TIER2_ADAPTER_KEY);
  const tier2Raw = tier2Row
    ? extractTier2Overlay(tier2Row.payloadJson, tier2Row.snapshotAt)
    : null;

  return { kind: "snapshot", snapshot: {
    parcelNodeId,
    facets: sanitizeNodeFacetPayload(
      stripZombieEnvelopeFromFacets(row.payloadJson),
    ),
    snapshotAt:
      row.snapshotAt instanceof Date
        ? row.snapshotAt.toISOString()
        : (row.snapshotAt ?? null),
    tier2:
      tier2Raw != null
        ? (sanitizeNodeFacetPayload(tier2Raw) as Tier2Overlay)
        : null,
    envelopeBriefRefusal: extractEnvelopeBriefRefusal(row.payloadJson),
    queryPoint: usableCityLimitsQueryPoint(
      Number(row.lngRounded),
      Number(row.latRounded),
    ),
  } };
}

/**
 * The pre-P-206 shape, kept for every caller that only wants the snapshot.
 *
 * P-206: this deliberately still collapses `retired` and `none` into `null`,
 * so no existing consumer's behaviour moved. A caller that must tell the two
 * apart reads `readBakedNodeFacetSnapshot` instead.
 */
export async function loadBakedNodeFacetSnapshot(
  parcelNodeId: string,
): Promise<BakedNodeFacetSnapshot | null> {
  const read = await readBakedNodeFacetSnapshot(parcelNodeId);
  return read.kind === "snapshot" ? read.snapshot : null;
}

/**
 * ONE DOOR (WP-L): PLACEMENT ONLY. The bake's rounded coordinate for this
 * node, and nothing else from the snapshot row: `on` mode keeps the bake for
 * placement (spec §1) and reads no baked fact. `null` when there is no tier-1
 * row or the coordinate is unusable.
 */
export async function readBakedPlacementQueryPoint(
  parcelNodeId: string,
): Promise<{ longitude: number; latitude: number } | null> {
  const rows = await db
    .select({
      latRounded: placeLayerSnapshots.latRounded,
      lngRounded: placeLayerSnapshots.lngRounded,
    })
    .from(placeLayerSnapshots)
    .where(
      and(
        eq(placeLayerSnapshots.adapterKey, TIER1_ADAPTER_KEY),
        eq(placeLayerSnapshots.placeKey, placeKeyForNode(parcelNodeId)),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return usableCityLimitsQueryPoint(Number(row.lngRounded), Number(row.latRounded));
}

/** Test seam for the placement read (the route suites mock `db`). */
let placementReader: (parcelNodeId: string) => Promise<{ longitude: number; latitude: number } | null> =
  readBakedPlacementQueryPoint;
export function setOneDoorPlacementReaderForTests(
  next: ((parcelNodeId: string) => Promise<{ longitude: number; latitude: number } | null>) | null,
): void {
  placementReader = next ?? readBakedPlacementQueryPoint;
}

async function placementOrNull(
  parcelNodeId: string,
): Promise<{ longitude: number; latitude: number } | null> {
  try {
    return await placementReader(parcelNodeId);
  } catch {
    return null;
  }
}

/**
 * ONE DOOR `on` placement: the reader's `parcelGeometry.placementPoint` first
 * (`_design/2026-10-15_burnet_publish_without_bake.md` item 3), the bake's
 * rounded coordinate only when the reader has no geometry value for the
 * parcel. Placement only, never a fact. The bake is not read at all when the
 * reader placed the parcel.
 */
export async function resolveOneDoorPlacement(
  parcelNodeId: string,
  record: OneDoorRecord | null,
): Promise<OneDoorPlacement> {
  const geometry = oneDoorParcelGeometry(record);
  if (geometry) {
    return { queryPoint: geometry.placementPoint, source: "reader-parcel-geometry" };
  }
  const queryPoint = await placementOrNull(parcelNodeId);
  return { queryPoint, source: queryPoint ? "bake-latlng-index" : null };
}

/**
 * ONE DOOR `on` mode for the facets route: every fact from the reader; the
 * placement coordinate from the reader's geometry, else the bake. A reader
 * that is unreachable for an `on` county serves every surface fact as
 * `failed` (never cached).
 */
async function serveOneDoorFacets(
  res: Response,
  parcelNodeId: string,
  read: OneDoorRead,
): Promise<void> {
  if (read.kind === "parcel-not-found") {
    res.status(404).json(
      gtmErrorBody("no_coverage", "parcel-not-found", "No parcel on record for this node", {
        oneDoorMode: "on",
      }),
    );
    return;
  }
  const record =
    read.kind === "record"
      ? read.record
      : transportFailedRecord(parcelNodeId, ONE_DOOR_SURFACE_RAILS);
  const placement = await resolveOneDoorPlacement(parcelNodeId, record);
  if (recordHasFailedFact(record)) res.setHeader("Cache-Control", "no-store");
  res.json(composeOneDoorFacetsBody({ parcelNodeId, record, placement }));
}

/** ONE DOOR `shadow` mode: diff what this response showed against the reader, off the response path. */
function shadowFacetsAfterResponse(
  read: OneDoorRead,
  parcelNodeId: string,
  oldBody: unknown,
): void {
  if (read.kind !== "record" || read.record.mode !== "shadow") return;
  const record = read.record;
  setImmediate(() => {
    try {
      enqueueOneDoorShadowDiffs(
        oneDoorShadowDiffRows({ surface: "cortex-facets", parcelNodeId, record, oldBody }),
      );
    } catch {
      // shadow evidence is best-effort and never affects a response
    }
  });
}

brokerageNodeFacetsRouter.get(
  "/node/:parcelNodeId/facets",
  async (req: Request, res: Response) => {
    const parcelNodeId = decodeURIComponent(
      (Array.isArray(req.params.parcelNodeId)
        ? req.params.parcelNodeId[0]
        : req.params.parcelNodeId) ?? "",
    ).trim();

    if (!parcelNodeId || !isValidParcelNodeId(parcelNodeId)) {
      res
        .status(400)
        .json(
          gtmErrorBody(
            "validation_error",
            "invalid_request",
            "parcelNodeId must be '{fips}:{propId}' (e.g. 48055:10068)",
          ),
        );
      return;
    }

    // Served-county gate (owner ruling 2026-12-19), before any read.
    if (await refuseUnservedNode(res, parcelNodeId, { parcelNodeId })) return;

    const grantsOwnerFact = await callerGrantsOwnerFact(req, parcelNodeId);
    // ONE DOOR (WP-L): the reader decides the mode per request, read as the
    // END USER (#813/#814 entitlement). `off` falls through to today's path
    // unchanged; `on` never reaches the fan-out below.
    const recordEntitlements = oneDoorEntitlementsFor(grantsOwnerFact);
    const oneDoorRead = await readOneDoorRecord(parcelNodeId, {
      entitlements: recordEntitlements,
    });
    if (oneDoorModeOf(oneDoorRead) === "on") {
      await serveOneDoorFacets(res, parcelNodeId, oneDoorRead);
      return;
    }
    // Every legacy /record read below runs as the END USER (#525 withholds the
    // gated rails on the legacy wire unless X-Hauska-Entitlements grants them).
    // One parcel per request, so the rest of this handler is one scope.
    enterRecordEntitlements(recordEntitlements);
    let bakedRead: BakedNodeFacetRead;
    let floodHazardFact;
    let landUseFactRaw;
    let specialDistrictFact;
    let pipelineFact;
    let wellFact;
    let buildingFootprintFact;
    let boundaryEdgeFact;
    let ownerFactLoaded;
    let structuralFact;
    let cadRollOverlay;
    let utilityServiceFact;
    let overlayDistrictsFact;
    let agValuationFact;
    let schoolDistrictFact;
    let maxImperviousCoverPctFact;
    let valueHistoryFact;
    let setbacksFact;
    let parcelRecordZoningFact;
    let setbackRulesFact;
    let parcelAreaSqFtFact;
    let maxHeightFtFact;
    let maxLotCoveragePctFact;
    let maxFootprintSqFtFact;
    try {
      const parsedForOverlay = parseParcelNodeId(parcelNodeId);
      [
        bakedRead,
        floodHazardFact,
        landUseFactRaw,
        specialDistrictFact,
        pipelineFact,
        wellFact,
        buildingFootprintFact,
        boundaryEdgeFact,
        ownerFactLoaded,
        structuralFact,
        cadRollOverlay,
        utilityServiceFact,
        overlayDistrictsFact,
        agValuationFact,
        schoolDistrictFact,
        maxImperviousCoverPctFact,
        valueHistoryFact,
        setbacksFact,
        parcelRecordZoningFact,
        setbackRulesFact,
        parcelAreaSqFtFact,
        maxHeightFtFact,
        maxLotCoveragePctFact,
        maxFootprintSqFtFact,
      ] = await Promise.all([
        readBakedNodeFacetSnapshot(parcelNodeId),
        loadFloodHazardFactForServe(parcelNodeId),
        loadLandUseFactAtom(parcelNodeId),
        loadSpecialDistrictFactForServe(parcelNodeId),
        loadPipelineFactAtom(parcelNodeId),
        loadWellFactForServe(parcelNodeId),
        loadBuildingFootprintFactAtom(parcelNodeId),
        loadBoundaryEdgeFactAtom(parcelNodeId),
        grantsOwnerFact
          ? loadOwnerFactAtom(parcelNodeId)
          : Promise.resolve(null),
        loadStructuralFactAtom(parcelNodeId),
        // PARCEL-B-SLATE2: a malformed parcelNodeId already 400'd above this
        // handler's own reachable code, but parseParcelNodeId is defensive
        // regardless -- a null parse resolves every rail to "keep legacy"
        // rather than throwing mid-Promise.all.
        parsedForOverlay
          ? resolveCadRollOverlaysForServe(parsedForOverlay.countyFips, parsedForOverlay.propId)
          : Promise.resolve({
              marketValue: null,
              assessedValue: null,
              landValue: null,
              improvementValue: null,
              livingAreaSqft: null,
              yearBuilt: null,
            }),
        loadUtilityServiceFactForServe(parcelNodeId),
        loadOverlayDistrictsFactForServe(parcelNodeId),
        loadAgValuationFactForServe(parcelNodeId),
        loadSchoolDistrictFactForServe(parcelNodeId),
        loadMaxImperviousCoverPctFactForServe(parcelNodeId),
        loadValueHistoryFactForServe(parcelNodeId),
        loadSetbacksFactForServe(parcelNodeId),
        loadZoningFactForServe(parcelNodeId),
        loadSetbackRulesFactForServe(parcelNodeId),
        loadParcelAreaSqFtFactForServe(parcelNodeId),
        loadMaxHeightFtFactForServe(parcelNodeId),
        loadMaxLotCoveragePctFactForServe(parcelNodeId),
        loadMaxFootprintSqFtFactForServe(parcelNodeId),
      ]);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "ACCESS_NOT_DEFAULTED" || code === "SITUS_PUNCTUATION_ONLY") {
        res.status(422).json(
          gtmErrorBody("serve_refused", code, (err as Error).message),
        );
        return;
      }
      throw err;
    }
    // P-206: `retired` and `none` are different facts with different answers,
    // so the route keeps the typed read and only the snapshot half is threaded
    // through the existing rail code unchanged.
    const snapshot = bakedRead.kind === "snapshot" ? bakedRead.snapshot : null;
    const ownerFact =
      ownerFactLoaded ?? studioGatedOwnerFactRefusal(parcelNodeId);
    // City limits FIRST: the zoning verdict derives incorporation from this
    // containment fact and from nothing else (CTX card F). A null situsCity
    // is not evidence of anything.
    const cityLimitsFact = await loadCityLimitsFactForServe(
      parcelNodeId,
      snapshot?.queryPoint ?? null,
    );
    const zoningVerdict = snapshot
      ? zoningVerdictFromCityLimits(parcelNodeId, snapshot.facets, cityLimitsFact)
      : null;
    const landUseFact = enrichLandUseFactWithZoningVerdict(
      landUseFactRaw,
      zoningVerdict,
    );
    if (!snapshot) {
      // Node has no baked snapshot. This is NOT an error the card should hide —
      // the web app falls back to a live envelope fetch for un-baked nodes — so
      // we answer 404 with the honest "not baked" signal and the node id so the
      // client can route to its fallback deterministically.
      //
      // P-206 (2026-09-16). A DECLINED EARNED RETIREMENT is not "no baked
      // snapshot". P-180 declined it here correctly but reported it through
      // this same branch, and the collapse was measured live on production:
      // `48209:84629` (retired, per P-180's own store read) and `48209:999999`
      // (a fabricated id) both answered this byte-identical body, so the panel
      // could not tell a deliberate retirement from a node that never existed.
      // The retirement is in hand at this point; it is served instead of
      // discarded. Same 404 status and same `no_coverage` class as before, so
      // the client's fallback routing is untouched and this change cannot
      // become an outage; what moves is the `error` token, from the generic
      // `not_baked` to a declared `record_retired`, plus the retirement
      // object itself. The GTM error CLASS taxonomy is deliberately NOT
      // widened here -- adding a class is a ruled change with its own
      // consumers, and the token already carries the distinction.
      if (bakedRead.kind === "retired") {
        res.status(404).json(
          gtmErrorBody(
            "no_coverage",
            "record_retired",
            "This parcel node's record is retired: an earned, verified absence. The node was checked and the county carries no current parcel for it, so there is no card to bake.",
            { retirement: bakedRead.retirement },
          ),
        );
        shadowFacetsAfterResponse(oneDoorRead, parcelNodeId, {});
        return;
      }
      res.status(404).json(
        gtmErrorBody(
          "no_coverage",
          "not_baked",
          "No baked facets for this parcel node",
        ),
      );
      shadowFacetsAfterResponse(oneDoorRead, parcelNodeId, {});
      return;
    }

    const servedBody =
      applyExemptionTypesServeToNodeFacetsResponse(
        enrichFacetsResponseWithRegistry({
      parcelNodeId,
      adapterKey: TIER1_ADAPTER_KEY,
      source: "baked-snapshot",
      snapshotAt: snapshot.snapshotAt,
      // CAD tax-assessed dollar rails (marketValue/assessedValue/landValue/
      // improvementValue) are gated Studio|Team, same predicate as ownerFact
      // just below (OPS-16 A-103 item 5 / A-104). livingAreaSqft is not a
      // dollar field and is never touched by this gate.
      facets: gateCadRollValuationOnFacets(
        attachCadRollOverlaysToFacets(
          attachVerdictLayersToFacets(
            snapshot.facets as Record<string, unknown>,
            structuralFact,
            zoningVerdict,
            cadRollOverlay.livingAreaSqft,
            parcelRecordZoningFact,
          ),
          cadRollOverlay,
        ),
        grantsOwnerFact,
      ),
      // `null` when the node has no Tier-2 row at all. When a row exists, the
      // overlay carries `flood: null` plus a typed `floodDisposition` saying
      // why — retired instrument, unrecognised producer, or no facet.
      // Snapshot flood values never leave this field (SS-W16, 2026-08-19).
      tier2: snapshot.tier2,
      // Replacement flood determination. Dual-grammar bind of flood-hazard-fact
      // atoms. Typed refusal on miss / conflict / unconfigured store. Never
      // copied from the baked Tier-2 snapshot.
      floodHazardFact,
      // Land-use-fact atom. Dual grammar on the parcel PREFIX only; taxYear
      // comes from the atom row. Baked facets.baseFacts.landUse stays
      // retiredStore. Never copied off the CAD roll table.
      landUseFact,
      // Special-district-fact atom. Dual grammar on the parcel PREFIX only;
      // districtId comes from the writer `:sd:` suffix. Never copied off
      // bake / CAD / mud-pid. mud is a districtType, not a second family.
      specialDistrictFact,
      // rrc-pipeline-fact atom. Dual grammar on the parcel keys (writer
      // stores bare parcelNodeId). Spatial attach is write-time, not a
      // live texas-rrc overlay. Never copied off bake / CAD / GIS.
      pipelineFact,
      // well-fact atom. Dual grammar on the parcel PREFIX only; wellKey
      // is the writer suffix. Spatial attach is write-time 152 m. Never
      // copied off bake / CAD / GIS / texas-rrc / tx_rrc_well.
      wellFact,
      // building-footprint atom. Dual grammar on the parcel PREFIX only.
      // structureRole is body.structureRole, never the :primary token.
      // Spatial attach is write-time staged overlap. Never copied off
      // bake / CAD / GIS / tx_building_footprint.
      buildingFootprintFact,
      // property-boundary-edge atom. Dual grammar on the parcel PREFIX
      // only for :boundary: suffixes. Geometry is the atom body, never
      // GIS parcel outline / txgio_parcel / bake ring.
      boundaryEdgeFact,
      // owner-fact atom. Dual grammar on the parcel PREFIX only; taxYear
      // is the writer suffix. Studio|Team only. Everyone else is a typed
      // studio-gated refusal with no ownerName / mailing and no atoms
      // SELECT. Never copied off cad-parcel-roll / bake / cad_property / GIS.
      ownerFact,
      // Structural/CAMA layer (living_area_sqft, year_built). bulk_primary
      // counties on stratmap-roll tier return lookup-failed; populated
      // counties return present. Never upgrades lookup-failed in transit.
      structuralFact,
      // City limits PIP against tx_city_boundary. Not an atom. Empty
      // index is unmeasured. ETJ is unresolved, never a buffer. Carries
      // the query point the containment (and the zoning verdict) rests on.
      cityLimitsFact,
      // parcel_record-only, no legacy path (see module doc). water/sewer
      // are independent slots. Resolves to a typed not-cut-over refusal
      // until a gate evaluation for this rail lands.
      utilityServiceFact,
      // parcel_record-only, no legacy path (see module doc). districts is
      // plural, never a picked lead. Resolves to a typed not-cut-over
      // refusal until a gate evaluation for this rail lands.
      overlayDistrictsFact,
      // parcel_record-only, no legacy path (see module doc). Williamson +
      // Travis only. entries is plural, never a picked lead. Resolves to a
      // typed not-cut-over refusal until a gate evaluation for this rail
      // lands.
      agValuationFact,
      // parcel_record-only, no legacy path (see module doc). A known
      // 13-parcel anomaly class serves as an ordinary unaccounted refusal.
      // Resolves to a typed not-cut-over refusal until a gate evaluation
      // for this rail lands.
      schoolDistrictFact,
      // parcel_record-only, no legacy path (see module doc). Travis/Austin
      // only. Resolves to a typed not-cut-over refusal until a gate
      // evaluation for this rail lands.
      maxImperviousCoverPctFact,
      // parcel_record-only, no legacy path (see module doc). All six
      // counties; entries is plural, one per distinct tax_year, never a
      // picked lead. Resolves to a typed not-cut-over refusal until a gate
      // evaluation for this rail lands.
      //
      // P-246 (2026-09-16): gated with the SAME grantsOwnerFact predicate
      // as ownerFact above (grantsOwnerCoGatedFields) -- a Solo caller was
      // getting a typed studio-gated refusal on the CAD dollar rails and
      // the identical dollar figures unabridged one field later on
      // valueHistoryFact.entries[]. Never a second independent tier check.
      valueHistoryFact: gateValueHistoryFactValuation(
        valueHistoryFact,
        grantsOwnerFact,
      ),
      // parcel_record-only, no legacy path (see module doc, D6). Additive --
      // does not resurrect facets.envelope, which stays permanently null.
      // Resolves to a typed not-cut-over refusal until a gate evaluation for
      // this rail lands.
      setbacksFact,
      // parcel_record-only, no legacy path (OPS-21 S5, P-148). Read from a
      // companion row, not the cell's own value field (see module doc).
      // Resolves to a typed not-cut-over refusal until this rail is slated.
      setbackRulesFact,
      // parcel_record-only, no legacy path (OPS-21 S5, P-148). The ONE rail
      // this card slates (5 counties, Hays excluded). Independent of
      // zoningDistrict, unlike its four siblings below.
      parcelAreaSqFtFact,
      // parcel_record-only, no legacy path (OPS-21 S5, P-148). NOT slated --
      // blocked on the zoningDistrict residual. Resolves to a typed
      // not-cut-over refusal for every parcel today, by construction.
      maxHeightFtFact,
      // parcel_record-only, no legacy path (OPS-21 S5, P-148). NOT slated --
      // same zoningDistrict-residual block as maxHeightFt.
      maxLotCoveragePctFact,
      // parcel_record-only, no legacy path (OPS-21 S5, P-148). NOT slated --
      // derived from parcelAreaSqFt x maxLotCoveragePct, so it inherits
      // maxLotCoveragePct's own block.
      maxFootprintSqFtFact,
      }),
        exemptionDetailLevelForOwnerCoGate(grantsOwnerFact),
      );
    res.json(servedBody);
    shadowFacetsAfterResponse(oneDoorRead, parcelNodeId, servedBody);
  },
);
