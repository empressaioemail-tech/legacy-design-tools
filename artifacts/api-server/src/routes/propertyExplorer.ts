/**
 * Property Explorer v1 API — saved properties, entitlement, deep research scaffold.
 *
 * WDLL items 13, 14, 15, 17 (R1 scaffold).
 */

import { adMatchFromHeaders } from "../lib/peAdMatch";
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod/v4";
import { readPlanContext } from "../lib/planContext/build";
import { readSiteFacts } from "../lib/siteFacts/serve";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, peSavedProperties, peShareGrants, peWorkbenchState } from "@workspace/db";
import {
  addToScreen,
  attachScreenStubs,
  createScreen,
  listScreens,
  saveProperty,
  setPropertyStatus,
  type Screen,
  type ScreenSaveRefuse,
} from "../lib/peScreenSave";
import { emitLotSaved, emitShareSent } from "../lib/peLifecycleHooks";
import { LIFECYCLE_EVENT_ID_FIELD } from "../lib/peLifecycleTypes";
import { createDrizzleScreenSaveStore } from "../lib/peScreenSaveDb";
import { cortexNodeLookup, cortexQueryResolver } from "../lib/peScreenSaveResolve";
import {
  countyFipsOfNodeId,
  readServedLookupSnapshot,
  refuseUnservedNode,
  servedVerdictForFips,
  unservedRefusal,
} from "../lib/servedLookupGate";
import type { NodeLookup } from "../lib/peScreenSave";
import {
  hasPeDevPaidBypass,
  isPePropertyEntitled,
  requirePeAuthenticated,
  requirePePaidOrPropertyUnlocked,
  peEntitlementAccountBody,
  peEntitlementBaseBody,
  resolvePeEntitlement,
  resolvePeOwnerUserId,
  grantsOwnerCoGatedFields,
} from "../lib/peEntitlement";
import { randomUUID } from "node:crypto";
import { chargeOrRefuse, creditsBlock, ensureFreeGrant, reverseCharge } from "../lib/smartsiteCredits";
import { readSavedPropertyStubs } from "../lib/savedPropertyStubs";
import { getPeUserEmail, setPeDevRole } from "../lib/peIdentity";
import { readAiConnections } from "../lib/peAiConnections";
import {
  parseActivationEvent,
  recordActivationEvent,
} from "../lib/peActivationEvents";
import { requireServiceToken } from "../middlewares/serviceAuth";
import { DEFAULT_TENANT_ID } from "../middlewares/session";
import {
  isValidParcelNodeId,
  loadBakedNodeFacetSnapshot,
  readBakedNodeFacetSnapshot,
  resolveOneDoorPlacement,
} from "./brokerageNodeFacets";
import { oneDoorParcelGeometry } from "../lib/oneDoor/oneDoorParcelGeometry";
import { legacyStubOutlineDraw, oneDoorStubOutlineDraw } from "../lib/oneDoor/oneDoorStubOutline";
import {
  oneDoorEntitlementsFor,
  oneDoorModeOf,
  readOneDoorRecord,
  recordHasFailedFact,
  transportFailedRecord,
} from "../lib/oneDoor/oneDoorReaderClient";
import { enqueueOneDoorShadowDiffs } from "../lib/oneDoor/oneDoorShadowDiff";
import { withRecordEntitlements } from "../lib/oneDoor/recordEntitlementsContext";
import {
  composeOneDoorBriefBody,
  oneDoorShadowDiffRows,
  oneDoorSitusLabel,
  ONE_DOOR_SURFACE_RAILS,
} from "../lib/oneDoor/oneDoorSurfaces";
import { mergeLiveFacts, readOneDoorLiveFacts } from "../lib/oneDoor/oneDoorLiveFacts";
import { loadFloodHazardFactForServe } from "../lib/floodHazardFactServeCutover";
import { loadParcelRecordFloodFact } from "../lib/parcelRecordFactRead";
import { loadZoningFactForServe } from "../lib/zoningFactServeCutover";
import { loadSetbacksFactForServe } from "../lib/setbacksFactServeCutover";
import { loadBoundaryEdgeFactAtom } from "../lib/boundaryEdgeFactRead";
import { loadPipelineFactAtom } from "../lib/pipelineFactRead";
import { loadWellFactForServe } from "../lib/wellFactServeCutover";
import { loadStructuralFactAtom } from "../lib/structuralFactRead";
import { loadLandUseFactAtom } from "../lib/landUseFactRead";
import { structuralFactWithParcelRecordOverlay } from "../lib/structuralFactResolve";
import { loadSpecialDistrictFactForServe } from "../lib/specialDistrictFactServeCutover";
import { loadCityLimitsFactForServe } from "../lib/cityLimitsFactServeCutover";
import { loadUtilityServiceFactForServe } from "../lib/utilityServiceFactServeCutover";
import { loadOverlayDistrictsFactForServe } from "../lib/overlayDistrictsFactServeCutover";
import { loadAgValuationFactForServe } from "../lib/agValuationFactServeCutover";
import { loadSchoolDistrictFactForServe } from "../lib/schoolDistrictFactServeCutover";
import { loadMaxImperviousCoverPctFactForServe } from "../lib/maxImperviousCoverPctFactServeCutover";
import { loadValueHistoryFactForServe } from "../lib/valueHistoryFactServeCutover";
import { gateValueHistoryFactValuation } from "../lib/valueHistoryFactRead";
import {
  applyExemptionTypesServeToResearchBriefBody,
  exemptionDetailLevelForOwnerCoGate,
} from "../lib/exemptionTypesServe";
import { loadSetbackRulesFactForServe } from "../lib/setbackRulesFactServeCutover";
import { loadParcelAreaSqFtFactForServe } from "../lib/parcelAreaSqFtFactServeCutover";
import { loadMaxHeightFtFactForServe } from "../lib/maxHeightFtFactServeCutover";
import { loadMaxLotCoveragePctFactForServe } from "../lib/maxLotCoveragePctFactServeCutover";
import { loadMaxFootprintSqFtFactForServe } from "../lib/maxFootprintSqFtFactServeCutover";
import { loadOwnerFactAtom, studioGatedOwnerFactRefusal } from "../lib/ownerFactRead";
import { loadBuildingFootprintFactAtom } from "../lib/buildingFootprintFactRead";
import { resolveCadRollOverlaysForServe } from "../lib/cadRollServeCutover";
import { attachCadRollOverlaysToFacets } from "../lib/structuralFactToFacetsWire";
import { parseParcelNodeId } from "../lib/parcelNodeId";
import {
  tryAssembleParcelDrawFromReads,
  tryAssembleGeometryOnlyParcelDraw,
  atomPathPending,
} from "../lib/parcelDrawFromReads";
import { tryComposeEnvelopeModelForDraw } from "../lib/buildableEnvelope/parcelDrawEnvelopeModel";
import { dropDimensionsForPublicOwner } from "../lib/buildableEnvelope/envelopeDimensionsPublicOwner";
import {
  lookUpEnvelopeTableRow,
  reconcileMaxFootprintSqFtFact,
  reconcileMaxHeightFtFact,
  reconcileMaxLotCoveragePctFact,
} from "../lib/envelopeDerivedFactCoherence";
import { resolveSitusCity } from "../lib/situsCompose";
import { serializeTwinOnRecord } from "../lib/twinOnRecordSerialize";
import type { EnvelopeBriefRefusal } from "../lib/envelopeBriefRefusal";
import { buildR1Brief } from "../lib/r1BriefCompose";
import {
  isPunctuationOnlySitus,
  projectSavedPropertyLabel,
  rollSitusCityFromFacets,
  rollSitusCityIsDeclaredAbsent,
} from "../lib/situsCompose";
import { parseSmartSiteBriefRequest } from "../lib/smartSiteBriefRequest";
import {
  assembleSmartSiteStubBody,
  newStubModeProbe,
  readSmartSiteStub,
  type StubModeProbe,
} from "../lib/smartSiteStubServe";
import { withoutStubValues } from "../lib/smartSiteStubValues";
import { resolveNearestParcelsQueryable } from "../lib/nearestParcelsDb";
import { searchNearestParcels } from "../lib/txgioNearestParcels";
import { loadNearestParcelFactRow } from "../lib/nearestParcelFacts";
import { gtmErrorBody } from "../lib/gtmErrorClass";
import { installIdFromRequest } from "../lib/brokerageInstallId";
import { claimInstallHistoryForUser } from "../lib/brokerageInstallClaim";
import { isStripeConfigured } from "../lib/brokerageStripe";
import {
  createPeBillingPortalSession,
  defaultPeCheckoutSuccessUrl,
  isAllowedPeReturnUrl,
  PE_BILLING_PORTAL_ROUTE,
} from "../lib/pePaywallStripe";
import { countyFipsFromParcelNodeId } from "../lib/verdictLayerServe";
import { isP85CountyFips } from "../lib/p85ClerkPortalRegistry";
import {
  ensurePeRecordsEngagement,
  findPeRecordsEngagement,
} from "../lib/peRecordsEngagement";
import {
  createRecordsRequestJob,
  listRecordsRequestInboxWire,
  listRecordsRequestJobsWire,
} from "../lib/recordsRequestService";
import {
  approveRecordsRequestPurchase,
  declineRecordsRequestPurchase,
} from "../lib/recordsRequestPurchaseDecision";
import { processRecordsRequestJobVisionReads } from "../lib/recordsRequestVisionRead";
import { notifyRecordsRequestCompletion } from "../lib/recordsRequestCompletionEmail";
import { loadRecordsRequestArtifactDocumentForUser } from "../lib/recordsRequestDocumentServe";
import { logger } from "../lib/logger";

const router: IRouter = Router();

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function buildR1RunId(parcelNodeId: string, bakedAt: string | null): string {
  return `pe-r1-${Buffer.from(parcelNodeId).toString("base64url")}.${Buffer.from(
    bakedAt ?? "undated",
  ).toString("base64url")}`;
}

function parcelNodeIdFromR1RunId(runId: string): string | null {
  const match = /^pe-r1-([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/.exec(runId);
  if (!match) return null;
  try {
    const parcelNodeId = Buffer.from(match[1], "base64url").toString("utf8");
    return isValidParcelNodeId(parcelNodeId) ? parcelNodeId : null;
  } catch {
    return null;
  }
}

/**
 * `grantsCadRollValuation` gates the four CAD tax-assessed dollar rails
 * (marketValue/assessedValue/landValue/improvementValue) — OPS-16 A-103
 * item 5 / A-104, same predicate as owner-info display
 * (`callerGrantsOwnerFact` / `grantsOwnerCoGatedFields`): Studio|Team OR an
 * active Property Unlock for this specific parcel (widened 2026-09-05 —
 * Solo stays excluded, confirmed deliberate). This route already runs
 * behind `requirePeAuthenticated`, so the caller is guaranteed identified
 * before this function is ever reached. The caller computes this boolean
 * PER PARCEL (see `grantsCadRollValuationFor` at the route handler) since
 * Property Unlock is parcel-scoped and cannot be hoisted across a batch
 * request the way the tier check alone could be — never a fourth
 * independent tier check, reuse `grantsOwnerCoGatedFields` directly
 * (OPS-16 A-087).
 */
async function assembleNodeBriefBody(
  parcelNodeId: string,
  grantsCadRollValuation: boolean,
): Promise<Record<string, unknown> | null> {
  const parsedForOverlay = parseParcelNodeId(parcelNodeId);
  const [
    snapshot,
    floodHazardFact,
    boundaryFact,
    pipelineFact,
    wellFact,
    structuralFactLegacy,
    specialDistrictFact,
    parcelRecordFloodFact,
    cadRollOverlay,
    parcelRecordZoningFact,
    parcelRecordSetbacksFact,
    // OPS-16 A-103 item 6 / A-104: get_smart_site depth "node" is the MCP
    // connector's equivalent of the web app's Brief/Inspect dock (operator
    // ruling "we need the same brief type information... a snapshot of the
    // basic property info"). These six reads are the exact facts the dock
    // shows (InspectCard.tsx's cityLimits/utilityService/overlayDistricts/
    // agValuation/schoolDistrict/maxImperviousCoverPct rows) that this
    // response never fetched before -- same loader functions
    // brokerageNodeFacets.ts's own node-facets route already uses for the
    // identical facts, reused rather than re-derived (invariant I2).
    utilityServiceFact,
    overlayDistrictsFact,
    agValuationFact,
    schoolDistrictFact,
    maxImperviousCoverPctFact,
    buildingFootprintFact,
    // PE/MCP-vs-facets parity audit (2026-09-07, D1): valueHistoryFact was
    // fetched and served by brokerageNodeFacets.ts's facets route but never
    // fetched here at all -- same loader, reused rather than re-derived.
    valueHistoryFact,
    // OPS-21 S5 (P-148): the five wrapper-less rails S4/P-135 found written
    // but never consumed -- same loaders brokerageNodeFacets.ts's own
    // node-facets route now uses, reused rather than re-derived. Only
    // parcelAreaSqFt is slated; the other four resolve to a typed
    // not-cut-over refusal for every parcel until a future lane slates them.
    setbackRulesFact,
    parcelAreaSqFtFact,
    maxHeightFtFact,
    maxLotCoveragePctFact,
    maxFootprintSqFtFact,
    // PE/MCP-vs-facets parity audit (2026-09-07, D3): ownerFact was checked
    // first, not just added -- confirmed the SAME gate already flows into
    // this function. `grantsCadRollValuation` (this function's own
    // parameter) IS `grantsOwnerCoGatedFields(...)`'s result at every real
    // call site (the route handler's `grantsCadRollValuationFor` returns
    // false immediately unless depth === "node", which is the only depth
    // that ever reaches this function) -- the exact predicate
    // brokerageNodeFacets.ts's `callerGrantsOwnerFact` uses to gate its own
    // ownerFact. This route also already runs behind `requirePeAuthenticated`,
    // so the caller is guaranteed identified before this function is ever
    // reached (stronger than that route's own extra identified-session
    // check). Reusing the gate that already exists, never a second one.
    ownerFactLoaded,
    // PE/MCP-vs-facets parity audit (2026-09-07, D2): brokerageNodeFacets.ts's
    // facets route already reads the real land-use-fact atom; this response
    // only ever read the retired baked/CAD-roll baseFacts.landUse value.
    // Unconditional, same as that route -- no allowlist/gate cutover exists
    // for this fact (landUseFactRead.ts).
    landUseFact,
  ] = await Promise.all([
    loadBakedNodeFacetSnapshot(parcelNodeId),
    loadFloodHazardFactForServe(parcelNodeId),
    loadBoundaryEdgeFactAtom(parcelNodeId),
    loadPipelineFactAtom(parcelNodeId),
    loadWellFactForServe(parcelNodeId),
    loadStructuralFactAtom(parcelNodeId),
    loadSpecialDistrictFactForServe(parcelNodeId),
    loadParcelRecordFloodFact(parcelNodeId),
    // PARCEL-B-SLATE2: livingAreaSqft + yearBuilt overlay, merged onto the
    // legacy structural read below rather than a whole-object swap.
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
    // OPS-16 A-096/A-097/A-098: zoning/setbacks not-applicable fix.
    loadZoningFactForServe(parcelNodeId),
    loadSetbacksFactForServe(parcelNodeId),
    loadUtilityServiceFactForServe(parcelNodeId),
    loadOverlayDistrictsFactForServe(parcelNodeId),
    loadAgValuationFactForServe(parcelNodeId),
    loadSchoolDistrictFactForServe(parcelNodeId),
    loadMaxImperviousCoverPctFactForServe(parcelNodeId),
    loadBuildingFootprintFactAtom(parcelNodeId),
    loadValueHistoryFactForServe(parcelNodeId),
    loadSetbackRulesFactForServe(parcelNodeId),
    loadParcelAreaSqFtFactForServe(parcelNodeId),
    loadMaxHeightFtFactForServe(parcelNodeId),
    loadMaxLotCoveragePctFactForServe(parcelNodeId),
    loadMaxFootprintSqFtFactForServe(parcelNodeId),
    grantsCadRollValuation
      ? loadOwnerFactAtom(parcelNodeId)
      : Promise.resolve(null),
    loadLandUseFactAtom(parcelNodeId),
  ]);
  const ownerFact = ownerFactLoaded ?? studioGatedOwnerFactRefusal(parcelNodeId);
  const structuralFact = structuralFactWithParcelRecordOverlay(structuralFactLegacy, {
    livingAreaSqft: cadRollOverlay.livingAreaSqft,
    yearBuilt: cadRollOverlay.yearBuilt,
  });
  if (!snapshot) return null;
  // City limits depends on the snapshot's own query point, same call-order
  // dependency brokerageNodeFacets.ts's route already documents at its own
  // call site (cityLimitsFactRoute.contract.test.ts pins the order there);
  // this is a second call site for the same read, not a second mechanism.
  const cityLimitsFact = await loadCityLimitsFactForServe(
    parcelNodeId,
    snapshot.queryPoint ?? null,
  );
  const root = asRecord(snapshot.facets);
  const bakedAt =
    typeof root?.bakedAt === "string" ? root.bakedAt : snapshot.snapshotAt;
  // P-445: one envelope decision. Compute the live outcome BEFORE the brief
  // so brief and draw cannot disagree. Same call that used to sit after brief.
  const envelopeOutcome = await dropDimensionsForPublicOwner(
    atomPathPending(snapshot.envelopeBriefRefusal)
    ? await tryComposeEnvelopeModelForDraw({
        parcelNodeId,
        jurisdictionCity: resolveSitusCity({
          rollSitusCity: rollSitusCityFromFacets(snapshot.facets),
          cityLimits: cityLimitsFact,
        }).city,
        jurisdictionState: null,
        queryPoint: snapshot.queryPoint ?? null,
      })
    : null,
    parcelNodeId,
  );
  const brief = buildR1Brief(snapshot.facets, snapshot.tier2, {
    floodHazardFact,
    parcelRecordFloodFact,
    envelopeBriefRefusal: snapshot.envelopeBriefRefusal,
    parcelRecordZoningFact,
    parcelRecordSetbacksFact,
    landUseFact,
    envelopeOutcome,
  });
  // PARCEL-B-SLATE2 dollar rails: merge the live overlay onto the offline-
  // baked baseFacts.cadRoll (item 3, A-104) — previously discarded here
  // entirely, unlike livingAreaSqft/yearBuilt above. yearBuilt is
  // deliberately NOT re-merged through this call: it already flows through
  // `structuralFactWithParcelRecordOverlay` above, and this call exists only
  // to carry the four dollar fields through to `draw` / `onRecord`.
  const facetsWithCadRollOverlay = attachCadRollOverlaysToFacets(
    (asRecord(snapshot.facets) as Record<string, unknown> | null) ?? {},
    {
      marketValue: cadRollOverlay.marketValue,
      assessedValue: cadRollOverlay.assessedValue,
      landValue: cadRollOverlay.landValue,
      improvementValue: cadRollOverlay.improvementValue,
      yearBuilt: null,
    },
  );
  const draw = tryAssembleParcelDrawFromReads({
    parcelNodeId,
    facets: facetsWithCadRollOverlay,
    bakedAt,
    envelopeBriefRefusal: snapshot.envelopeBriefRefusal,
    envelopeOutcome,
    queryPoint: snapshot.queryPoint ?? null,
    boundary: boundaryFact,
    flood: floodHazardFact,
    pipeline: pipelineFact,
    well: wellFact,
    specialDistrict: specialDistrictFact,
    structural: structuralFact,
    grantsCadRollValuation,
    buildingFootprint: buildingFootprintFact,
  });
  const zoningPresent = parcelRecordZoningFact?.state === "present";
  const envelopeRow = lookUpEnvelopeTableRow(
    parcelRecordZoningFact?.state === "present"
      ? parcelRecordZoningFact.jurisdictionKey
      : null,
    parcelRecordZoningFact?.state === "present"
      ? parcelRecordZoningFact.district
      : null,
  );
  const maxHeightFtFactOut = reconcileMaxHeightFtFact(
    maxHeightFtFact,
    zoningPresent,
    envelopeRow,
  );
  const maxLotCoveragePctFactOut = reconcileMaxLotCoveragePctFact(
    maxLotCoveragePctFact,
    zoningPresent,
    envelopeRow,
  );
  const maxFootprintSqFtFactOut = reconcileMaxFootprintSqFtFact(
    maxFootprintSqFtFact,
    zoningPresent,
    envelopeRow,
  );
  return applyExemptionTypesServeToResearchBriefBody(
    {
    runId: buildR1RunId(parcelNodeId, bakedAt),
    reportFamily: "R1",
    mode: "baked-facet-intel-v1",
    parcelNodeId,
    onRecord: serializeTwinOnRecord(
      facetsWithCadRollOverlay,
      parcelNodeId,
      grantsCadRollValuation,
    ),
    brief: {
      sections: brief.sections,
      disclosure: brief.disclosure,
    },
    citations: brief.citations,
    // OPS-16 A-103 item 6 / A-104: the web Brief/Inspect dock's remaining
    // fact rows this response did not previously carry at all -- structural
    // (living area, year built) was already read above for the draw's
    // yearBuilt attr but never attached to the response itself; the other
    // six are new reads (see the Promise.all above). Same typed FactRead
    // shape brokerageNodeFacets.ts's own node-facets route already puts on
    // the wire for these exact facts (present/absent/refused), so an
    // existing consumer of that shape needs no new parsing to read these.
    structuralFact,
    cityLimitsFact,
    utilityServiceFact,
    overlayDistrictsFact,
    agValuationFact,
    schoolDistrictFact,
    maxImperviousCoverPctFact,
    buildingFootprintFact,
    // PE/MCP-vs-facets parity audit (2026-09-07, D1): same loader
    // brokerageNodeFacets.ts's facets route already uses; this response
    // never fetched or carried it at all before.
    //
    // P-246 (2026-09-16): valueHistoryFact was carried onto the wire
    // unabridged here while the four CAD dollar rails just above it
    // (onRecord.cadRoll) were already gated by grantsCadRollValuation --
    // a Solo caller got a typed studio-gated refusal on cadRoll.marketValue
    // and the SAME dollar figure one field later on
    // valueHistoryFact.entries[0].marketValue. Gated with the identical
    // predicate this function already receives as its own parameter, never
    // a second independent tier check.
    valueHistoryFact: gateValueHistoryFactValuation(
      valueHistoryFact,
      grantsCadRollValuation,
    ),
    // OPS-21 S5 (P-148): same five loaders brokerageNodeFacets.ts's own
    // node-facets route now uses; this response never fetched or carried
    // them at all before. Only parcelAreaSqFt is slated; the other four
    // resolve to a typed not-cut-over refusal until a future lane slates
    // them.
    setbackRulesFact,
    parcelAreaSqFtFact:
      parcelAreaSqFtFact.state === "present"
        ? {
            ...parcelAreaSqFtFact,
            sourceLabel: "computed parcel geometry (txgio ST_Area)",
          }
        : parcelAreaSqFtFact,
    maxHeightFtFact: maxHeightFtFactOut,
    maxLotCoveragePctFact: maxLotCoveragePctFactOut,
    maxFootprintSqFtFact: maxFootprintSqFtFactOut,
    // PE/MCP-vs-facets parity audit (2026-09-07, D4): these four were
    // already being fetched above (Promise.all) to feed `draw` but were
    // never exposed as their own typed fields the way
    // brokerageNodeFacets.ts's facets route exposes all four directly -- a
    // caller of this route had no way to read them as structured data, and
    // got nothing at all when `draw` was absent. Same FactRead values,
    // additive only; `draw`'s own inputs are unchanged.
    specialDistrictFact,
    pipelineFact,
    wellFact,
    boundaryEdgeFact: boundaryFact,
    // PE/MCP-vs-facets parity audit (2026-09-07, D3): gated by the SAME
    // grantsCadRollValuation predicate as the CAD-roll dollar fields above
    // (grantsOwnerCoGatedFields) -- confirmed identical to
    // brokerageNodeFacets.ts's callerGrantsOwnerFact gate before adding this,
    // never a second independent tier check.
    ownerFact,
    // PE/MCP-vs-facets parity audit (2026-09-07, D2): same atom
    // brokerageNodeFacets.ts's facets route already reads and exposes; also
    // now feeds the brief's own "land-use" section (see buildR1Brief above),
    // taking priority over the retired baked baseFacts.landUse value.
    landUseFact,
    bakedAt,
    source: "baked-snapshot",
    ...(draw ? { draw } : {}),
  },
    exemptionDetailLevelForOwnerCoGate(grantsCadRollValuation),
  );
}

/**
 * ONE DOOR (WP-L): the node-depth brief through the per-county one-door mode.
 *
 * - `off`: exactly `assembleNodeBriefBody` (today's path, byte-identical).
 * - `shadow`: today's body is served unchanged; the reader's answer is diffed
 *   against it off the response path (`oneDoorShadowDiff.ts`).
 * - `on`: every fact is the reader's. No baked base facts (`onRecord`), no
 *   atom or store fact reads, no LDT slate, no local absence wording. The
 *   only other input is placement, which carries no fact: the reader's
 *   `parcelGeometry` (point + ring) when it has a value, else the bake
 *   coordinate and the boundary-edge geometry.
 *
 * `grantsCadRollValuation` is the END USER's `grantsOwnerCoGatedFields` grant
 * (#813/#814), which is exactly what the reader's entitlement header carries.
 */
type OneDoorBriefOutcome =
  | { kind: "body"; body: Record<string, unknown> | null; noStore: boolean }
  | { kind: "parcel-not-found" };

async function assembleNodeBriefOneDoor(
  parcelNodeId: string,
  grantsCadRollValuation: boolean,
): Promise<OneDoorBriefOutcome> {
  const read = await readOneDoorRecord(parcelNodeId, {
    entitlements: oneDoorEntitlementsFor(grantsCadRollValuation),
  });
  const mode = oneDoorModeOf(read);
  if (mode === "on") {
    if (read.kind === "parcel-not-found") return { kind: "parcel-not-found" };
    const record =
      read.kind === "record"
        ? read.record
        : transportFailedRecord(parcelNodeId, ONE_DOOR_SURFACE_RAILS);
    // Placement: the reader's parcelGeometry (point + outline) first; the
    // bake coordinate and boundary-edge atoms only when the reader has no
    // geometry value for this parcel (burnet_publish_without_bake item 3).
    const readerGeometry = oneDoorParcelGeometry(record);
    const [placement, boundary] = await Promise.all([
      resolveOneDoorPlacement(parcelNodeId, record),
      // Same record, no second read: the edges ride with the outline.
      loadBoundaryEdgeFactAtom(parcelNodeId, { record }),
    ]);
    const draw = tryAssembleGeometryOnlyParcelDraw({
      parcelNodeId,
      label: oneDoorSitusLabel(record),
      queryPoint: placement.queryPoint,
      boundary,
      readerGeometry,
    });
    const composed = composeOneDoorBriefBody({
      runId: buildR1RunId(parcelNodeId, record.readAt),
      parcelNodeId,
      record,
      draw: (draw as Record<string, unknown> | undefined) ?? null,
    });
    // Soil and climate are live-only on the record; the full read fills them from the reader's
    // separate /live-facts (USDA representative / NOAA nearest-station), keyed by the placement
    // point. Additive and isolated: a failure here changes only those two facts.
    const livePoint = placement.queryPoint;
    const live = livePoint ? await readOneDoorLiveFacts(livePoint) : ({ kind: "skip" } as const);
    return {
      kind: "body",
      body: mergeLiveFacts(composed, live),
      noStore: recordHasFailedFact(record) || (live.kind === "facts" && Object.values(live.facts).some((f) => f?.state === "failed")),
    };
  }
  // The legacy /record reads run as the END USER too (#525 withholds the
  // gated rails on the legacy wire unless X-Hauska-Entitlements grants them).
  const body = await withRecordEntitlements(
    oneDoorEntitlementsFor(grantsCadRollValuation),
    () => assembleNodeBriefBody(parcelNodeId, grantsCadRollValuation),
  );
  if (mode === "shadow" && read.kind === "record") {
    const record = read.record;
    setImmediate(() => {
      try {
        enqueueOneDoorShadowDiffs(
          oneDoorShadowDiffRows({
            surface: "cortex-brief",
            parcelNodeId,
            record,
            oldBody: body ?? {},
          }),
        );
      } catch {
        // shadow evidence is best-effort and never affects a response
      }
    });
  }
  return { kind: "body", body, noStore: false };
}

async function assembleStubBody(parcelNodeId: string, probe?: StubModeProbe) {
  // Stub rails carry no ownerFact or exemption codes; card/share policy needs
  // no extra serve pass here (P-453). One `probe` per request keeps an
  // `off` county at one reader call per request (smartSiteStubServe.ts).
  return assembleSmartSiteStubBody(parcelNodeId, probe);
}

/**
 * P-91 4.3. Rails on a create_screen / list_screens(screenId) response,
 * read through the same assembler the brief's stub depth serves. No paid
 * gate on this path by design: the board is the intake surface, and
 * GET /saved-properties already serves these rails to the same user under
 * requirePeAuthenticated. Nothing here is stored and updatedAt does not move.
 */
async function attachStubsForResponse(screen: Screen): Promise<Screen> {
  const probe = newStubModeProbe();
  return attachScreenStubs(screen, (parcelNodeId) => assembleStubBody(parcelNodeId, probe), {
    onReadError: (parcelNodeId, err) =>
      logger.warn(
        { err, parcelNodeId, screenId: screen.id },
        "pe_screen_stub_read_error",
      ),
  });
}

function manifestLayers(
  envelopeBriefRefusal: EnvelopeBriefRefusal,
  tier2: unknown,
): {
  layers: Array<Record<string, unknown>>;
  degraded: boolean;
  reason?: string;
} {
  // The loader nulls facets.envelope before this runs. Reading geojson off
  // the stripped snapshot is empty by construction and can never report a
  // missing layer. Refuse with the pre-strip envelope refusal.
  const floodRefusal = asRecord(asRecord(tier2)?.floodDisposition);
  const floodNote = floodRefusal
    ? " Tier-2 flood facet is refused: " +
      String(floodRefusal.reason ?? floodRefusal.code)
    : " No Tier-2 row exists for this node.";
  return {
    layers: [],
    degraded: true,
    reason:
      envelopeBriefRefusal.reason +
      " Envelope geometry is not served on this path." +
      floodNote,
  };
}

function ownerScope(req: Request): { tenantId: string; ownerUserId: string } | null {
  const ownerUserId = resolvePeOwnerUserId(req);
  if (!ownerUserId) return null;
  return {
    tenantId: req.session.tenantId ?? DEFAULT_TENANT_ID,
    ownerUserId,
  };
}

/**
 * Entitlement read (R1 pinned contract, LOCK 2026-07-29). With
 * `?parcelNodeId=` and an authenticated user, adds the property block the
 * PE BFF consults for per-property gating (site-plan export, locked-bubble
 * state, chat allowance). Anonymous callers keep today's shape.
 *
 * `parcelNodeId` is OPTIONAL (P-98). Settings is account-scoped and has no
 * parcel to pass; the route used to refuse without one, which is why
 * Settings showed Access as "Not read" for paying accounts. An
 * authenticated caller with no parcel now gets the ACCOUNT body — the same
 * fields plus `seatsPurchased` and `billingInterval`, and NO `property`
 * key at all.
 *
 * Exactly one path changed. The anonymous guard is evaluated FIRST and on
 * its own, so an anonymous caller's response is unchanged with or without a
 * parcel, and a malformed parcel from an anonymous caller still returns 200
 * with today's body rather than a 400. Every authenticated with-parcel
 * response is byte-identical to before.
 */
router.get("/property-explorer/v1/entitlement", async (req: Request, res: Response) => {
  const snap = await resolvePeEntitlement(req);
  if (!snap.authenticated || !snap.userId) {
    res.json(peEntitlementBaseBody(snap));
    return;
  }
  const parcelNodeIdRaw = req.query.parcelNodeId;
  const parcelNodeId = (
    Array.isArray(parcelNodeIdRaw) ? parcelNodeIdRaw[0] : parcelNodeIdRaw
  );
  if (typeof parcelNodeId !== "string" || !parcelNodeId.trim()) {
    res.json({
      ...peEntitlementAccountBody(snap),
      credits: (await ensureFreeGrant(snap.userId), await creditsBlock(snap.userId)),
    });
    return;
  }
  const trimmed = parcelNodeId.trim();
  if (!isValidParcelNodeId(trimmed)) {
    res.status(400).json({ error: "invalid_parcel_node_id" });
    return;
  }
  const unlocked = await isPePropertyEntitled(snap.userId, trimmed);
  res.json({
    ...peEntitlementBaseBody(snap),
    property: {
      parcelNodeId: trimmed,
      unlocked,
    },
  });
});

router.get(
  "/property-explorer/v1/saved-properties",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const rows = await db
      .select({
        id: peSavedProperties.id,
        parcelNodeId: peSavedProperties.parcelNodeId,
        label: peSavedProperties.label,
        snapshot: peSavedProperties.snapshot,
        crmStatus: peSavedProperties.crmStatus,
        note: peSavedProperties.note,
        updatedAt: peSavedProperties.updatedAt,
      })
      .from(peSavedProperties)
      .where(
        and(
          eq(peSavedProperties.tenantId, scope.tenantId),
          eq(peSavedProperties.ownerUserId, scope.ownerUserId),
        ),
      )
      .orderBy(desc(peSavedProperties.updatedAt));
    // `?view=list` is the web app's list: it needs the label, never the rails.
    // The MCP list_my_properties read (no view param) keeps every row's rails.
    const leanView = req.query.view === "list";
    const read = await readSavedPropertyStubs(rows, { needRails: !leanView });
    const stubs = read.map((stub) => ({
      label: typeof (stub as { label?: unknown } | null)?.label === "string" ? ((stub as { label: string }).label) : null,
      situs: stub?.situs ?? "unread",
      zoning: stub?.zoning ?? "unread",
      landUse: stub?.landUse ?? "unread",
      flood: stub?.flood ?? "unread",
      drainage: stub?.drainage ?? "unread",
      envelope: stub?.envelope ?? "unread",
    }));
    res.json(
      rows.map((row, i) => {
        const { label: stubLabel, ...stubRails } = stubs[i]!;
        const composed = projectSavedPropertyLabel(row.parcelNodeId, row.label, stubLabel);
        return {
          ...row,
          label: composed.label,
          situs: composed.situs,
          status: row.crmStatus,
          note: row.note,
          stub: stubRails,
        };
      }),
    );
  },
);

const SaveBodySchema = z.object({
  label: z.string().max(256).optional(),
  snapshot: z.record(z.string(), z.unknown()).optional(),
});

router.put(
  "/property-explorer/v1/saved-properties/:parcelNodeId",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parcelNodeIdRaw = req.params.parcelNodeId;
    const parcelNodeId = (Array.isArray(parcelNodeIdRaw)
      ? parcelNodeIdRaw[0]
      : parcelNodeIdRaw)?.trim();
    if (!parcelNodeId || parcelNodeId.length > 128) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    const parsed = SaveBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const snapshot = parsed.data.snapshot ?? {};
    const labelRaw = parsed.data.label ?? null;
    const label =
      labelRaw != null && isPunctuationOnlySitus(labelRaw) ? null : labelRaw;
    const now = new Date();
    await db
      .insert(peSavedProperties)
      .values({
        tenantId: scope.tenantId,
        ownerUserId: scope.ownerUserId,
        parcelNodeId,
        label,
        snapshot,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          peSavedProperties.tenantId,
          peSavedProperties.ownerUserId,
          peSavedProperties.parcelNodeId,
        ],
        set: {
          label,
          // The web app replaces the snapshot; a plan placement kept on this property stays unless it sends its own.
          snapshot: sql`CASE WHEN ${peSavedProperties.snapshot} -> 'planPlacement' IS NOT NULL
            THEN jsonb_build_object('planPlacement', ${peSavedProperties.snapshot} -> 'planPlacement') || ${JSON.stringify(snapshot)}::jsonb
            ELSE ${JSON.stringify(snapshot)}::jsonb END`,
          updatedAt: now,
        },
      });
    res.json({ ok: true, parcelNodeId });
  },
);

router.delete(
  "/property-explorer/v1/saved-properties/:parcelNodeId",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parcelNodeIdRaw = req.params.parcelNodeId;
    const parcelNodeId = (Array.isArray(parcelNodeIdRaw)
      ? parcelNodeIdRaw[0]
      : parcelNodeIdRaw)?.trim();
    if (!parcelNodeId) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    const deleted = await db
      .delete(peSavedProperties)
      .where(
        and(
          eq(peSavedProperties.tenantId, scope.tenantId),
          eq(peSavedProperties.ownerUserId, scope.ownerUserId),
          eq(peSavedProperties.parcelNodeId, parcelNodeId),
        ),
      )
      .returning({ id: peSavedProperties.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: "saved_property_not_found" });
      return;
    }
    res.json({ ok: true });
  },
);

function screenSaveHttpStatus(error: string): number {
  if (error === "not_found" || error === "saved_property_not_found") return 404;
  if (error === "authentication_required") return 401;
  // The parcel store did not answer an existence lookup. Nothing was
  // written and the caller retries. Never a 404, never a written absence.
  if (error === "lookup_unavailable") return 503;
  return 400;
}

/**
 * Screens write-path refuse. The wire body is the refuse's `error`; the
 * underlying throw behind a `lookup_unavailable` is recorded here and never
 * sent.
 */
function sendScreenSaveRefuse(
  req: Request,
  res: Response,
  refuse: ScreenSaveRefuse,
): void {
  const status = screenSaveHttpStatus(refuse.error.error);
  if (status === 503) {
    logger.warn(
      {
        err: refuse.cause,
        refuse: refuse.error,
        path: req.originalUrl?.split("?")[0],
      },
      "pe_screen_lookup_unavailable",
    );
  }
  res.status(status).json(refuse.error);
}

/**
 * A null assembler result is "no tier1 snapshot", which is two states: the
 * parcel is not in the store (`parcel_not_found`) or it is and no bake has
 * run (`baked_snapshot_not_found`). The existence probe splits them. A probe
 * that throws is a third state (`lookup_unavailable`, 503) and is never
 * collapsed into either 404.
 */
/**
 * Deadlines on the brief miss path (12-19). Prod: an off-county stub miss took 39-50 s and Harris ran
 * past the smartsite-mcp 30 s client abort, so the caller saw "took too long" instead of the decline.
 * Both budgets together sit well under that abort. A deadline is never an answer about the parcel: a
 * slow retirement read falls through exactly like a failed one, and a slow existence probe is the
 * existing 503 `lookup_unavailable`, never a 404.
 */
export const BRIEF_MISS_RETIREMENT_BUDGET_MS = 3_000;
export const BRIEF_MISS_PROBE_BUDGET_MS = 5_000;

export class BriefMissDeadlineError extends Error {
  constructor(step: string, ms: number) {
    super(`${step} exceeded ${ms} ms`);
    this.name = "BriefMissDeadlineError";
  }
}

export function withBriefMissDeadline<T>(work: Promise<T>, ms: number, step: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new BriefMissDeadlineError(step, ms)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

async function sendBriefMiss(res: Response, parcelNodeId: string): Promise<void> {
  // P-206 (2026-09-16). Before the existence probe, ask the store the one
  // question the probe cannot answer. Measured live on production 2026-09-16:
  // a node carrying an earned record retirement is declined at serve by
  // `retiredRecordAtServe` (lib/serveGuards.ts), and this function then
  // reported it as `parcel_not_found` -- which smartsite-mcp's
  // `mapGetSmartSiteNonOk` translates into
  // `{reason: "parcel_not_found", parcelExists: false}`, an affirmative claim
  // that no parcel was ever on file. The row's own example, 48209:84629,
  // answers exactly that, and a fabricated id answers it identically, so the
  // two states are indistinguishable to the customer.
  //
  // The retirement is a RECORD-level fact, so it is checked FIRST: it is true
  // whether or not a `txgio_parcel` row exists, and for the account-keyed
  // nodes this is about there is deliberately no such row -- which is exactly
  // why the existence probe below reads "not found" for them and why the
  // probe alone can never produce an honest answer here.
  try {
    const bakedRead = await withBriefMissDeadline(
      readBakedNodeFacetSnapshot(parcelNodeId),
      BRIEF_MISS_RETIREMENT_BUDGET_MS,
      "retirement read",
    );
    if (bakedRead.kind === "retired") {
      res.status(404).json({
        error: "record_retired",
        message:
          "This parcel node's record is retired: an earned, verified absence. The node was checked and no current record exists for it, so there is nothing to brief.",
        parcelNodeId,
        retirement: bakedRead.retirement,
      });
      return;
    }
  } catch (err) {
    // A store read that fails must not invent a retirement claim, and must not
    // become a new way for this route to fail: fall through to the probe,
    // which owns the 503 path.
    logger.warn({ err, parcelNodeId }, "pe_brief_retirement_probe_unavailable");
  }
  // Same existence seam add_to_screen uses (peScreenSaveResolve.cortexNodeLookup),
  // never a direct txgioAddressResolve import: that module reads @workspace/db
  // tables at load, and the route suites mock the seam, not the store.
  let probe: Awaited<ReturnType<NodeLookup>>;
  try {
    probe = await withBriefMissDeadline(
      cortexNodeLookup()(parcelNodeId),
      BRIEF_MISS_PROBE_BUDGET_MS,
      "existence probe",
    );
  } catch (err) {
    logger.warn({ err, parcelNodeId }, "pe_brief_existence_probe_unavailable");
    res.status(503).json({ error: "lookup_unavailable", parcelNodeId });
    return;
  }
  if (!probe) {
    res.status(404).json({
      error: "parcel_not_found",
      message: "No parcel with this node id exists in the parcel store.",
      parcelNodeId,
    });
    return;
  }
  res.status(404).json({
    error: "baked_snapshot_not_found",
    message:
      "The parcel exists but no baked facet snapshot exists for it yet.",
    parcelNodeId,
  });
}

const CreateScreenBodySchema = z.object({
  name: z.string().optional(),
  queries: z.array(z.string()),
  source: z.string(),
});

const AddScreenRowBodySchema = z.object({
  parcelNodeId: z.string(),
  source: z.string(),
});

const PlanPoint = z.tuple([z.number().finite(), z.number().finite()]);
const PlanPlacementSchema = z
  .object({
    label: z.string().max(80),
    widthFt: z.number().finite().positive().max(1000),
    depthFt: z.number().finite().positive().max(1000),
    outline: z.array(PlanPoint).max(201).nullable(),
    attachments: z
      .array(
        z
          .object({
            label: z.string().max(40),
            widthFt: z.number().finite().positive().max(1000),
            depthFt: z.number().finite().positive().max(1000),
            side: z.enum(["front", "back", "left", "right"]),
            offsetFt: z.number().finite().optional(),
          })
          .strict(),
      )
      .max(12),
    eastFt: z.number().finite().min(-20000).max(20000),
    northFt: z.number().finite().min(-20000).max(20000),
    turnDeg: z.number().finite().min(-360).max(360),
    anchor: z.object({ lat: z.number().min(-85).max(85), lon: z.number().min(-180).max(180) }).strict().nullable(),
    savedAt: z.string().max(40).optional(),
  })
  .strict();

const McpSaveBodySchema = z.object({
  status: z.string().optional(),
  note: z.string().optional(),
  /* place_my_plan: the job name, set only when the lot has no name yet (job rooms board D6). */
  labelIfUnset: z.string().max(120).optional(),
  /* place_my_plan: where the person's plan sits, kept in the saved row's snapshot.planPlacement. */
  planPlacement: PlanPlacementSchema.optional(),
});

const McpStatusBodySchema = z.object({
  status: z.string(),
});

/* Credits build: building a screen is charged 10 credits per parcel (no plan).
 * The charge is taken before the work and reversed if the work fails. The two
 * GET routes below are free reads. */
router.post(
  "/property-explorer/v1/screens",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parsed = CreateScreenBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const screenRef = `screen:${randomUUID()}`;
    const owner = resolvePeOwnerUserId(req);
    if (!owner) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const paid = parsed.data.queries.length > 0
      ? await chargeOrRefuse(
          res,
          { owner, action: "screen_parcel", quantity: parsed.data.queries.length, ref: screenRef },
          () => hasPeDevPaidBypass(owner),
        )
      : { ok: true as const, charged: false as const, reason: "free" as const, balanceAfter: 0 };
    if (!paid) return;
    const result = await createScreen(
      createDrizzleScreenSaveStore(),
      scope,
      parsed.data,
      cortexQueryResolver(),
    );
    if (!result.ok) {
      if (paid.charged) await reverseCharge(owner, screenRef, "screen not built");
      sendScreenSaveRefuse(req, res, result);
      return;
    }
    res.json({ screen: await attachStubsForResponse(result.screen) });
  },
);

/* NOT Studio-gated, deliberately (P-101 call 1). Reading a list you could
 * never have created gives nothing away, and `list_screens` is one of the
 * three APP_HOST_TOOLS that mount the connector panel: gating it would leave a
 * free user with no panel entry point at all, which is a larger consequence
 * than "screens move to Studio" conveys. Do not add requirePeStudioScreens
 * here without reversing that call. */
router.get(
  "/property-explorer/v1/screens",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const result = await listScreens(createDrizzleScreenSaveStore(), scope);
    if (!result.ok) {
      res.status(screenSaveHttpStatus(result.error.error)).json(result.error);
      return;
    }
    if ("screens" in result) {
      res.json({ screens: result.screens });
      return;
    }
    res.json({ screen: result.screen });
  },
);

router.get(
  "/property-explorer/v1/screens/:screenId",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const screenIdRaw = req.params.screenId;
    const screenId = Array.isArray(screenIdRaw) ? screenIdRaw[0] : screenIdRaw;
    const result = await listScreens(
      createDrizzleScreenSaveStore(),
      scope,
      screenId,
    );
    if (!result.ok) {
      res.status(screenSaveHttpStatus(result.error.error)).json(result.error);
      return;
    }
    if ("screen" in result) {
      res.json({ screen: await attachStubsForResponse(result.screen) });
      return;
    }
    res.json({ screens: result.screens });
  },
);

/* Adding to a screen is the same job as building one: 10 credits per parcel,
 * once per (screen, parcel). */
router.post(
  "/property-explorer/v1/screens/:screenId/rows",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const screenIdRaw = req.params.screenId;
    const screenId = Array.isArray(screenIdRaw) ? screenIdRaw[0] : screenIdRaw;
    const parsed = AddScreenRowBodySchema.safeParse(req.body ?? {});
    if (!parsed.success || !screenId) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const rowOwner = resolvePeOwnerUserId(req);
    if (!rowOwner) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    // Served-county gate (owner ruling 2026-12-19), before the 10c charge.
    if (await refuseUnservedNode(res, parsed.data.parcelNodeId, { node: parsed.data.parcelNodeId })) return;
    const rowRef = `screenrow:${screenId}:${parsed.data.parcelNodeId}`;
    const rowPaid = await chargeOrRefuse(
      res,
      { owner: rowOwner, action: "screen_parcel", parcelNodeId: parsed.data.parcelNodeId, ref: rowRef },
      () => hasPeDevPaidBypass(rowOwner),
    );
    if (!rowPaid) return;
    const result = await addToScreen(
      createDrizzleScreenSaveStore(),
      scope,
      {
        screenId,
        parcelNodeId: parsed.data.parcelNodeId,
        source: parsed.data.source,
      },
      cortexNodeLookup(),
    );
    if (!result.ok) {
      if (rowPaid.charged) await reverseCharge(rowOwner, rowRef, "row not added");
      sendScreenSaveRefuse(req, res, result);
      return;
    }
    res.json({ screenId: result.screenId, row: result.row });
  },
);

router.post(
  "/property-explorer/v1/saved-properties/:parcelNodeId/save",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parcelNodeIdRaw = req.params.parcelNodeId;
    const parcelNodeId = (Array.isArray(parcelNodeIdRaw)
      ? parcelNodeIdRaw[0]
      : parcelNodeIdRaw)?.trim();
    const parsed = McpSaveBodySchema.safeParse(req.body ?? {});
    if (!parsed.success || !parcelNodeId) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const result = await saveProperty(createDrizzleScreenSaveStore(), scope, {
      parcelNodeId,
      status: parsed.data.status,
      note: parsed.data.note,
      labelIfUnset: parsed.data.labelIfUnset,
      ...(parsed.data.planPlacement ? { planPlacement: { ...parsed.data.planPlacement, savedAt: new Date().toISOString() } } : {}),
    });
    if (!result.ok) {
      res.status(screenSaveHttpStatus(result.error.error)).json(result.error);
      return;
    }
    const lifecycleEventId = await emitLotSaved(scope.ownerUserId);
    res.json({
      parcelNodeId: result.parcelNodeId,
      status: result.status,
      note: result.note,
      label: result.label,
      ...(lifecycleEventId ? { [LIFECYCLE_EVENT_ID_FIELD]: lifecycleEventId } : {}),
    });
  },
);

router.post(
  "/property-explorer/v1/saved-properties/:parcelNodeId/status",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parcelNodeIdRaw = req.params.parcelNodeId;
    const parcelNodeId = (Array.isArray(parcelNodeIdRaw)
      ? parcelNodeIdRaw[0]
      : parcelNodeIdRaw)?.trim();
    const parsed = McpStatusBodySchema.safeParse(req.body ?? {});
    if (!parsed.success || !parcelNodeId) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const result = await setPropertyStatus(createDrizzleScreenSaveStore(), scope, {
      parcelNodeId,
      status: parsed.data.status,
    });
    if (!result.ok) {
      res.status(screenSaveHttpStatus(result.error.error)).json(result.error);
      return;
    }
    res.json({ parcelNodeId: result.parcelNodeId, status: result.status });
  },
);

const ClaimLocalSavedPropertySchema = z.object({
  parcelNodeId: z.string().min(1).max(128),
  label: z.string().max(256).optional(),
  snapshot: z.record(z.string(), z.unknown()).optional(),
});

const ClaimLocalStateBodySchema = z.object({
  savedProperties: z.array(ClaimLocalSavedPropertySchema).max(200).optional(),
  workbenchToolState: z.record(z.string(), z.unknown()).optional(),
});

const ClaimSessionBodySchema = z.object({
  installId: z.string().min(8).max(256).optional(),
});

/**
 * Anonymous claim, first half (WDLL 2026-08-05 item 6): attach this
 * browser's pre-auth install history to the signed-in PE user. Best-effort —
 * an install already claimed by another user is a silent no-op (sign-in still
 * succeeded). Header `X-Hauska-Install-Id` wins over body when both present.
 */
router.post(
  "/property-explorer/v1/claim-session",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req);
    if (!userId) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parsed = ClaimSessionBodySchema.safeParse(req.body ?? {});
    const installId =
      installIdFromRequest(req) ??
      (parsed.success ? parsed.data.installId?.trim() : undefined) ??
      null;
    if (!installId) {
      res.json({ ok: true, claimed: false, reason: "no_install_id" });
      return;
    }
    const claim = await claimInstallHistoryForUser(installId, userId);
    if (!claim.ok) {
      res.json({
        ok: true,
        claimed: false,
        reason: "install_already_claimed",
        claimedBy: claim.claimedBy,
      });
      return;
    }
    res.json({
      ok: true,
      claimed: claim.claimed,
      installId,
    });
  },
);

/**
 * Anonymous claim, second half (WDLL 2026-08-05 item 6): the client uploads
 * whatever it held locally pre-auth (saved-property hints + workbench UI
 * state) once it has a signed-in session, so nothing orphans on the auth
 * flip. Saved properties are MERGED, never overwritten or deleted — a
 * pre-existing server row wins on label/snapshot conflicts, since it is by
 * definition newer (it was written by an already-authenticated write).
 * Workbench state is UI convenience, not user content, so it is replaced
 * wholesale.
 */
router.post(
  "/property-explorer/v1/claim-local-state",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parsed = ClaimLocalStateBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const now = new Date();
    const claimedParcelNodeIds: string[] = [];

    for (const item of parsed.data.savedProperties ?? []) {
      const parcelNodeId = item.parcelNodeId.trim();
      if (!parcelNodeId || !isValidParcelNodeId(parcelNodeId)) continue;

      const [existing] = await db
        .select({
          label: peSavedProperties.label,
          snapshot: peSavedProperties.snapshot,
        })
        .from(peSavedProperties)
        .where(
          and(
            eq(peSavedProperties.tenantId, scope.tenantId),
            eq(peSavedProperties.ownerUserId, scope.ownerUserId),
            eq(peSavedProperties.parcelNodeId, parcelNodeId),
          ),
        )
        .limit(1);

      if (existing) {
        const mergedSnapshot = {
          ...(item.snapshot ?? {}),
          ...(asRecord(existing.snapshot) ?? {}),
        };
        await db
          .update(peSavedProperties)
          .set({
            label:
              existing.label ??
              (item.label != null && isPunctuationOnlySitus(item.label)
                ? null
                : item.label ?? null),
            snapshot: mergedSnapshot,
            updatedAt: now,
          })
          .where(
            and(
              eq(peSavedProperties.tenantId, scope.tenantId),
              eq(peSavedProperties.ownerUserId, scope.ownerUserId),
              eq(peSavedProperties.parcelNodeId, parcelNodeId),
            ),
          );
      } else {
        await db.insert(peSavedProperties).values({
          tenantId: scope.tenantId,
          ownerUserId: scope.ownerUserId,
          parcelNodeId,
          label:
            item.label != null && isPunctuationOnlySitus(item.label)
              ? null
              : item.label ?? null,
          snapshot: item.snapshot ?? {},
          updatedAt: now,
        });
      }
      claimedParcelNodeIds.push(parcelNodeId);
    }

    const workbenchToolStateSaved = parsed.data.workbenchToolState != null;
    if (workbenchToolStateSaved) {
      await db
        .insert(peWorkbenchState)
        .values({
          ownerUserId: scope.ownerUserId,
          tenantId: scope.tenantId,
          state: parsed.data.workbenchToolState!,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: peWorkbenchState.ownerUserId,
          set: {
            tenantId: scope.tenantId,
            state: parsed.data.workbenchToolState!,
            updatedAt: now,
          },
        });
    }

    res.json({ ok: true, claimedParcelNodeIds, workbenchToolStateSaved });
  },
);

/**
 * Service-key single-row dossier read for the anonymous share view.
 *
 * The PE BFF (holds CORTEX_SERVICE_API_KEY) validates an HMAC share token
 * minted by the sharer (single parcel, expiry- and entitlement-gated at
 * mint), then calls this route server-side to fetch the SHARER's saved
 * dossier (drawings GeoJSON, chat summary, notes in `snapshot`) for the
 * share view. The owner scope (tenantId + ownerUserId) comes from the
 * token minted at share time, never from a session.
 *
 * Guard: {@link requireServiceToken} — `Authorization: Bearer
 * <SERVICE_API_KEY>` only. Session auth is never accepted here; without a
 * valid service bearer the route 401s before any query runs. Exactly one
 * (tenantId, ownerUserId, parcelNodeId) row is addressable per call; there
 * is no list mode and no wildcarding (all three params are required and
 * shape-checked; duplicate query params are rejected by the string schema).
 * The body echoes only what was queried (parcelNodeId) plus the sharer's
 * own content for that parcel — no owner identifiers.
 */
const ShareDossierQuerySchema = z.object({
  tenantId: z.string().trim().min(1).max(128),
  ownerUserId: z.string().trim().min(1).max(128),
  parcelNodeId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine(isValidParcelNodeId, { message: "invalid parcelNodeId" }),
});

router.get(
  "/property-explorer/v1/internal/share-dossier",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const parsed = ShareDossierQuerySchema.safeParse({
      tenantId: req.query.tenantId,
      ownerUserId: req.query.ownerUserId,
      parcelNodeId: req.query.parcelNodeId,
    });
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const { tenantId, ownerUserId, parcelNodeId } = parsed.data;
    const rows = await db
      .select({
        label: peSavedProperties.label,
        snapshot: peSavedProperties.snapshot,
        updatedAt: peSavedProperties.updatedAt,
      })
      .from(peSavedProperties)
      .where(
        and(
          eq(peSavedProperties.tenantId, tenantId),
          eq(peSavedProperties.ownerUserId, ownerUserId),
          eq(peSavedProperties.parcelNodeId, parcelNodeId),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: "saved_property_not_found" });
      return;
    }
    res.json({
      parcelNodeId,
      label: row.label,
      updatedAt: row.updatedAt,
      snapshot: row.snapshot,
    });
  },
);

/**
 * R1 cited property intelligence from the existing baked node facets.
 * Paid OR property-unlocked (LOCK 2026-07-29) — the parcelNodeId in the
 * body scopes the unlock check. Terrain is NOT here: terrain export is
 * gated PE-BFF-side off `/entitlement` tier and stays Pro-only.
 */
/**
 * Spends the property lookup for a brief. Returns null after writing the 402 when the
 * ledger refuses (out of credit, or a card is needed after the free $10). Otherwise
 * `giveBack` reverses THIS charge only (nothing when the lookup was already paid inside
 * its 30 days, or the caller is the dev role), so a refresh never charges twice and a
 * brief that fails is never paid for.
 */
async function chargeBriefLookup(
  req: Request,
  res: Response,
  parcelNodeId: string,
  note = "research/brief",
): Promise<{ giveBack: () => Promise<void> } | null> {
  const owner = resolvePeOwnerUserId(req);
  if (!owner) {
    res.status(401).json({ error: "authentication_required" });
    return null;
  }
  const ref = `lookup:${parcelNodeId}:brief:${randomUUID()}`;
  const paid = await chargeOrRefuse(
    res,
    { owner, action: "lookup", parcelNodeId, ref, note },
    () => hasPeDevPaidBypass(owner),
  );
  if (!paid) return null;
  return {
    giveBack: async () => {
      if (paid.charged) await reverseCharge(owner, ref, "brief not served");
    },
  };
}

/**
 * site-facts/1 (the Hauska facts document): the property lookup, same price and same 30-day window as the full
 * read (`chargeBriefLookup`, one ledger), built only from the one-door record. A document that is not served
 * gives the charge back.
 */
router.post(
  "/property-explorer/v1/research/site-facts",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const parsed = z.object({ parcelNodeId: z.string().min(1) }).strict().safeParse(req.body ?? {});
    if (!parsed.success || !isValidParcelNodeId(parsed.data.parcelNodeId)) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    const parcelNodeId = parsed.data.parcelNodeId;
    if (await refuseUnservedNode(res, parcelNodeId, { parcelNodeId })) return;
    const lookup = await chargeBriefLookup(req, res, parcelNodeId, "research/site-facts");
    if (!lookup) return;
    let read: Awaited<ReturnType<typeof readSiteFacts>>;
    try {
      read = await readSiteFacts(parcelNodeId);
    } catch (err) {
      await lookup.giveBack();
      throw err;
    }
    if (read.kind === "parcel-not-found") {
      await lookup.giveBack();
      res.status(404).json({ error: "parcel_not_found", parcelNodeId, parcelExists: false });
      return;
    }
    if (read.kind === "unavailable") {
      await lookup.giveBack();
      res.setHeader("Cache-Control", "no-store");
      res.status(503).json({ error: "site_facts_unavailable", parcelNodeId, reason: read.reason });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(read.document);
  },
);

/**
 * What "see a plan on your lot" needs: setbacks, street front, existing buildings and this account's kept placement
 * (lib/planContext). Free (Nick 12-29): no lookup is charged, and no owner data is in it.
 */
router.post(
  "/property-explorer/v1/research/plan-context",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const parsed = z.object({ parcelNodeId: z.string().min(1) }).strict().safeParse(req.body ?? {});
    const scope = ownerScope(req);
    if (!parsed.success || !isValidParcelNodeId(parsed.data.parcelNodeId)) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parcelNodeId = parsed.data.parcelNodeId;
    if (await refuseUnservedNode(res, parcelNodeId, { parcelNodeId })) return;
    const [read, saved] = await Promise.all([
      readPlanContext(parcelNodeId),
      createDrizzleScreenSaveStore().findSave(scope, parcelNodeId).catch(() => null),
    ]);
    res.setHeader("Cache-Control", "no-store");
    if (read.kind === "parcel-not-found") {
      res.status(404).json({ error: "parcel_not_found", parcelNodeId });
      return;
    }
    if (read.kind === "unavailable") {
      res.status(503).json({ error: "plan_context_unavailable", parcelNodeId });
      return;
    }
    res.json({ ...read.context, propertySaved: saved !== null, savedPlan: saved?.snapshot?.planPlacement ?? null });
  },
);

router.post(
  "/property-explorer/v1/research/brief",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const parsed = parseSmartSiteBriefRequest(req.body ?? {});
    if (!parsed.ok) {
      if (parsed.error === "not_implemented") {
        res.status(400).json({
          error: "not_implemented",
          depth: parsed.depth,
        });
        return;
      }
      if (parsed.error === "parcel_batch_cap") {
        res.status(400).json({
          error: "parcel_batch_cap",
          cap: parsed.cap,
          received: parsed.received,
        });
        return;
      }
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }

    // CAD tax-assessed dollar rails co-gate with owner info (OPS-16 A-103
    // item 5 / A-104; co-gate widened 2026-09-05): Studio|Team OR an active
    // Property Unlock for THIS parcel — the exact same
    // `grantsOwnerCoGatedFields` predicate `callerGrantsOwnerFact` uses
    // elsewhere, never a second one. `requirePeAuthenticated` already
    // guarantees an identified caller ahead of this handler. UNLIKE the old
    // tier-only check, this cannot be hoisted to one boolean for the whole
    // request: Property Unlock is scoped to ONE parcel, so a batch request
    // covering several parcels can grant some and refuse others for the
    // very same user. `peSnap` (the tier half) is resolved once; the
    // Property Unlock lookup runs per parcel id below.
    const peSnap = await resolvePeEntitlement(req);
    async function grantsCadRollValuationFor(
      parcelNodeId: string,
    ): Promise<boolean> {
      if (parsed.depth !== "node") return false;
      // Defensive fallback (never null/undefined in production -- guards a
      // test double or a future entitlement-read failure from throwing here
      // instead of failing closed).
      return grantsOwnerCoGatedFields(
        peSnap?.userId ?? null,
        peSnap?.devRole === true,
        parcelNodeId,
      );
    }

    if (parsed.mode === "single") {
      const parcelNodeId = parsed.ids[0]!;
      if (!isValidParcelNodeId(parcelNodeId)) {
        res.status(400).json({ error: "invalid_parcel_node_id" });
        return;
      }
      // Served-county gate (owner ruling 2026-12-19), before any charge or store read.
      if (await refuseUnservedNode(res, parcelNodeId, { parcelNodeId })) return;
      if (parsed.depth === "stub") {
        const stubStarted = Date.now();
        const stubRead = await readSmartSiteStub(parcelNodeId);
        const stubReadMs = Date.now() - stubStarted;
        if (stubRead.kind === "parcel-not-found") {
          // ONE DOOR `on`: the reader's own distinct 404 (§2), not a bake miss.
          res.status(404).json({ error: "parcel_not_found", parcelNodeId, parcelExists: false });
          return;
        }
        if (stubRead.kind === "miss") {
          const missStarted = Date.now();
          await sendBriefMiss(res, parcelNodeId);
          // 12-19: an off-county stub miss took 39-50 s; this splits the time between the stub read and the
          // miss probes so the next measurement names the slow step.
          logger.info(
            { parcelNodeId, stubReadMs, missMs: Date.now() - missStarted, status: res.statusCode },
            "pe_brief_stub_miss_timing",
          );
          return;
        }
        if (stubRead.record && recordHasFailedFact(stubRead.record)) {
          res.setHeader("Cache-Control", "no-store");
        }
        // Free lookup outline (Nick 12-12): the ring and frame from the SAME reader record the
        // rails came from; no second read. Absent when the reader has no geometry value.
        let outline: Awaited<ReturnType<typeof legacyStubOutlineDraw>>;
        if (!stubRead.record) {
          // `off`/`shadow` county (Nick 12-12, "outline from master table"): the outline from the master-table
          // record this row already read for its mode (no new read); every fact stays on the old path. The
          // boundary-edge atoms remain the fallback when the reader has no geometry for the parcel.
          outline =
            oneDoorStubOutlineDraw(parcelNodeId, stubRead.stub.label, stubRead.outlineRecord ?? null) ??
            (await legacyStubOutlineDraw(parcelNodeId, stubRead.stub.label, stubRead.queryPoint));
        } else {
          outline = oneDoorStubOutlineDraw(parcelNodeId, stubRead.stub.label, stubRead.record);
          // ONE DOOR `on` with no reader geometry: the same fallback node depth takes there (the bake's
          // placement point plus the boundary-edge atoms). Not when the reader was unreachable.
          if (!outline && !stubRead.transportFailed) {
            const placement = await resolveOneDoorPlacement(parcelNodeId, stubRead.record);
            outline = await legacyStubOutlineDraw(parcelNodeId, stubRead.stub.label, placement.queryPoint);
          }
        }
        res.json(outline ? { ...stubRead.stub, draw: outline } : stubRead.stub);
        return;
      }
      // The full read spends the property lookup (100 credits, once per property per 30
      // days) from the caller's credit, here, server-side. Free credit pays for it; the
      // operator dev role pays nothing; a refusal is the 402 the screens turn into the
      // real out-of-credit message. A brief that is not served gives the charge back.
      const lookup = await chargeBriefLookup(req, res, parcelNodeId);
      if (!lookup) return;
      let outcome: Awaited<ReturnType<typeof assembleNodeBriefOneDoor>>;
      try {
        outcome = await assembleNodeBriefOneDoor(
          parcelNodeId,
          await grantsCadRollValuationFor(parcelNodeId),
        );
      } catch (err) {
        await lookup.giveBack();
        throw err;
      }
      if (outcome.kind === "parcel-not-found") {
        await lookup.giveBack();
        // ONE DOOR `on`: the reader's own distinct 404 (§2), not a bake miss.
        res.status(404).json({ error: "parcel_not_found", parcelNodeId, parcelExists: false });
        return;
      }
      if (!outcome.body) {
        await lookup.giveBack();
        await sendBriefMiss(res, parcelNodeId);
        return;
      }
      if (outcome.noStore) res.setHeader("Cache-Control", "no-store");
      res.json(outcome.body);
      return;
    }

    // Array path: per-id notFound inside a 200, unchanged. No existence
    // probe here: the ltrim arm of the probe reads a county's index entries
    // per id, so fifty misses on a large county is not a bounded cost.

    // Served-county gate (owner ruling 2026-12-19): one registry read for the batch; an unserved id
    // is never charged or read and is reported per id; an unreadable registry refuses the batch.
    const gateSnap = await readServedLookupSnapshot();
    const batchOutage = servedVerdictForFips("", gateSnap);
    if (batchOutage.kind === "unavailable") {
      const { status, body } = unservedRefusal(batchOutage);
      res.status(status).json(body);
      return;
    }
    const unservedIds = new Set(
      parsed.ids.filter(
        (id) =>
          isValidParcelNodeId(id) &&
          servedVerdictForFips(countyFipsOfNodeId(id) ?? "", gateSnap).kind !== "served",
      ),
    );

    const parcels: unknown[] = [];
    const notFound: string[] = [];
    const stubProbe = newStubModeProbe();
    // Node depth spends one lookup per property, in order; the first refusal is the 402 and
    // what was already charged stays paid for its 30 days. Stub depth is free.
    const charged = new Map<string, { giveBack: () => Promise<void> }>();
    if (parsed.depth === "node") {
      for (const id of parsed.ids) {
        if (!isValidParcelNodeId(id) || unservedIds.has(id)) continue;
        const lookup = await chargeBriefLookup(req, res, id);
        if (!lookup) return;
        charged.set(id, lookup);
      }
    }
    const results = await Promise.all(
      parsed.ids.map(async (id) => {
        if (!isValidParcelNodeId(id)) {
          return { id, row: null };
        }
        if (unservedIds.has(id)) {
          return { id, row: null, unserved: true };
        }
        if (parsed.depth === "node") {
          const outcome = await assembleNodeBriefOneDoor(id, await grantsCadRollValuationFor(id));
          return outcome.kind === "parcel-not-found"
            ? { id, row: null, readerNotFound: true, noStore: false }
            : { id, row: outcome.body, readerNotFound: false, noStore: outcome.noStore };
        }
        const stubRead = await readSmartSiteStub(id, stubProbe);
        return stubRead.kind === "stub"
          ? {
              id,
              row: withoutStubValues(stubRead.stub),
              readerNotFound: false,
              noStore: !!stubRead.record && recordHasFailedFact(stubRead.record),
            }
          : { id, row: null, readerNotFound: stubRead.kind === "parcel-not-found", noStore: false };
      }),
    );
    // Each miss carries its reason (fix register C6). No existence probe runs
    // here, so a well-formed id with no baked record says exactly that and
    // leaves whether the parcel exists unmeasured.
    const notFoundReasons: Record<string, { reason: string; parcelExists: boolean | "unmeasured" }> = {};
    for (const item of results) {
      if (item.row) parcels.push(item.row);
      else {
        await charged.get(item.id)?.giveBack();
        notFound.push(item.id);
        notFoundReasons[item.id] = !isValidParcelNodeId(item.id)
          ? { reason: "invalid_parcel_node_id", parcelExists: false }
          : "unserved" in item && item.unserved
            ? { reason: "county_out_of_coverage", parcelExists: "unmeasured" as const }
          : "readerNotFound" in item && item.readerNotFound
            ? { reason: "parcel_not_found", parcelExists: false }
            : { reason: "baked_snapshot_not_found", parcelExists: "unmeasured" };
      }
    }
    if (results.some((item) => "noStore" in item && item.noStore)) {
      res.setHeader("Cache-Control", "no-store");
    }
    res.json({ parcels, notFound, notFoundReasons });
  },
);

const NearestParcelsBodySchema = z
  .object({
    parcelNodeId: z.string().trim().min(1).max(128),
    cap: z.number().int().min(1).max(50).optional(),
  })
  .strict();

/**
 * N nearest parcels by boundary distance in the txgio parcel store, with stub
 * facts. Signed-in only: the 2 cent call price is charged by the caller (MCP
 * wrapper), and there is no $1 lookup gate on the subject because the result
 * never carries an owner or a dollar field (stub depth only).
 */
router.post(
  "/property-explorer/v1/research/nearest-parcels",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const parsed = NearestParcelsBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    // Served-county gate (owner ruling 2026-12-19) on the anchor; neighbours are already served-only.
    if (await refuseUnservedNode(res, parsed.data.parcelNodeId, { parcelNodeId: parsed.data.parcelNodeId })) {
      return;
    }
    const db = resolveNearestParcelsQueryable();
    const geom = await searchNearestParcels({
      parcelNodeId: parsed.data.parcelNodeId,
      cap: parsed.data.cap,
      db,
    });
    if ("refused" in geom) {
      const status =
        geom.code === "nearest_store_not_configured" ||
        geom.code === "nearest_registry_unavailable"
          ? 503
          : geom.code === "nearest_subject_not_in_store"
            ? 404
            : 422;
      res.status(status).json(gtmErrorBody("serve_refused", geom.code, geom.reason));
      return;
    }
    const parcels: unknown[] = [];
    const notFound: string[] = [];
    const stubProbe = newStubModeProbe();
    for (const hit of geom.neighbors) {
      const row = await loadNearestParcelFactRow({
        parcelNodeId: hit.parcelNodeId,
        distanceFt: hit.distanceFt,
        probe: stubProbe,
      });
      if (row) parcels.push(row);
      else notFound.push(hit.parcelNodeId);
    }
    res.json({
      subjectParcelNodeId: geom.subjectParcelNodeId,
      cap: geom.cap,
      received: parcels.length,
      truncated: geom.truncated,
      distanceMethod: geom.distanceMethod,
      spatialIndex: geom.spatialIndex,
      parcels,
      notFound,
    });
  },
);

/** R7/R10 honest degrade scaffold — no fake geometry. */
router.post(
  "/property-explorer/v1/research/hydrology",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    res.status(503).json({
      error: "spine_degraded",
      message: "Hydrology report not served honestly by spine yet (R7).",
      reportFamily: "R7",
      degraded: true,
    });
  },
);

router.post(
  "/property-explorer/v1/research/subsurface",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    res.status(503).json({
      error: "spine_degraded",
      message: "Subsurface suitability not served honestly by spine yet (R10).",
      reportFamily: "R10",
      degraded: true,
    });
  },
);

/**
 * Layer manifest projected from the same R1 baked snapshot. Same gate as
 * the brief it belongs to — the parcelNodeId is decoded from the runId so
 * an unlocked property's manifest never 402s behind its own brief.
 */
router.get(
  "/property-explorer/v1/research/layer-manifest/:runId",
  requirePeAuthenticated,
  requirePePaidOrPropertyUnlocked((req) => {
    const runIdRaw = req.params.runId;
    const runId = (Array.isArray(runIdRaw) ? runIdRaw[0] : runIdRaw)?.trim();
    return runId ? parcelNodeIdFromR1RunId(runId) : null;
  }),
  async (req: Request, res: Response) => {
    const runIdRaw = req.params.runId;
    const runId = (Array.isArray(runIdRaw) ? runIdRaw[0] : runIdRaw)?.trim();
    if (!runId) {
      res.status(400).json({ error: "invalid_run_id" });
      return;
    }
    const parcelNodeId = parcelNodeIdFromR1RunId(runId);
    if (!parcelNodeId) {
      res.status(400).json({ error: "invalid_run_id" });
      return;
    }
    const snapshot = await loadBakedNodeFacetSnapshot(parcelNodeId);
    if (!snapshot) {
      res.status(404).json({
        error: "baked_snapshot_not_found",
        message: "No baked facet snapshot exists for this report run.",
        parcelNodeId,
      });
      return;
    }
    const manifest = manifestLayers(
      snapshot.envelopeBriefRefusal,
      snapshot.tier2,
    );
    res.json({
      runId,
      contract: "layer-manifest-v1",
      parcelNodeId,
      layers: manifest.layers,
      degraded: manifest.degraded,
      ...(manifest.reason ? { reason: manifest.reason } : {}),
      source: "baked-snapshot",
    });
  },
);

// ---------------------------------------------------------------------------
// A-062 — THE STRIPE CUSTOMER PORTAL, USER SCOPED.
//
// `public/terms.html` promises every customer: "You can cancel a paid plan
// through the Stripe billing flow in the product." Before this route no such
// flow existed for a PE user. The terms are the document a customer is held to
// and holds us to, so the ruling was to keep the promise and build the
// capability rather than amend the sentence.
//
// THE CUSTOMER ID COMES FROM THE SESSION AND NOWHERE ELSE. Not the body, not a
// header, not the query string. A caller-supplied one is REFUSED with a named
// 400 rather than ignored: ignoring it is correct behaviour that produces no
// evidence, so an attempt to open somebody else's portal would look exactly
// like an ordinary request in every log we keep. A refusal is the same
// security outcome plus a record.
// ---------------------------------------------------------------------------

/**
 * Every spelling of "customer id" a caller might put on the wire. Checked
 * against the body, the query string and the headers — the three sources the
 * card names — because the point is not to reject one field name but to make
 * the whole class unreachable.
 *
 * Header spellings carry the `x-` forms an intermediary would add. Express
 * lowercases header names, so the comparison is done lowercased on both sides.
 */
const PE_PORTAL_REJECTED_CUSTOMER_KEYS: readonly string[] = [
  "customer",
  "customerid",
  "customer_id",
  "stripecustomerid",
  "stripe_customer_id",
  "stripecustomer",
  "stripe_customer",
];

const PE_PORTAL_REJECTED_CUSTOMER_HEADERS: readonly string[] = [
  "x-stripe-customer-id",
  "x-stripe-customer",
  "x-customer-id",
  "x-pe-stripe-customer-id",
];

/**
 * The first place a caller tried to supply a customer id, or null.
 *
 * Returns WHERE it was found rather than a boolean, so the 400 body can name
 * the source and the log line is diagnostic instead of a bare refusal count.
 */
function peSuppliedCustomerIdSource(req: Request): string | null {
  const body = req.body;
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    for (const key of Object.keys(body as Record<string, unknown>)) {
      if (PE_PORTAL_REJECTED_CUSTOMER_KEYS.includes(key.toLowerCase())) {
        return `body.${key}`;
      }
    }
  }
  for (const key of Object.keys(req.query ?? {})) {
    if (PE_PORTAL_REJECTED_CUSTOMER_KEYS.includes(key.toLowerCase())) {
      return `query.${key}`;
    }
  }
  for (const name of PE_PORTAL_REJECTED_CUSTOMER_HEADERS) {
    if (req.headers[name] !== undefined) return `header.${name}`;
  }
  return null;
}

/**
 * `returnUrl` is REQUIRED, which is the whole of acceptance item 4.
 *
 * The neighbouring checkout schemas make it optional and fall back to
 * `defaultPeCheckoutSuccessUrl()`, which resolves through `peWebAppBaseUrl()`
 * to the hardcoded `https://property-explorer-xi.vercel.app` whenever
 * `PE_WEB_APP_BASE_URL` is unset. That default would land a Smart Site
 * customer on a stale Vercel host after cancelling their plan. Making the
 * field required means the wrong destination is not reachable from this route
 * at all, rather than reachable-but-unlikely.
 *
 * `.strict()` refuses unknown keys. That is what turns the customer-id check
 * above from a blocklist of spellings into a closed set: a spelling nobody
 * thought of still fails here, it just fails as `invalid_request` rather than
 * with the named error.
 */
const PeBillingPortalBodySchema = z
  .object({
    returnUrl: z.string().url(),
  })
  .strict();

/**
 * Open the Stripe Customer Portal for the signed-in user (A-062).
 *
 * This route resolves `pe_user_entitlements
 * .stripe_customer_id` for the session's own user and NEVER creates one:
 * asking to manage billing is not a purchase, and a free user who clicks
 * "cancel subscription" to see what it says must not acquire a Stripe customer
 * record as a side effect of the click.
 *
 * Status codes, each a distinct state and none of them 500:
 *   401 authentication_required   no session (requirePeAuthenticated)
 *   400 customer_id_not_accepted  a caller tried to supply a customer id
 *   400 invalid_request           bad/absent returnUrl, or an unknown key
 *   400 return_url_not_allowed    a well-formed URL off the Smart Site hosts
 *   409 no_billing_account        signed in, never had a Stripe customer
 *   503 portal_unavailable        Stripe is not configured on this deployment
 *   502 portal_failed             Stripe answered with an error
 */
router.post(
  PE_BILLING_PORTAL_ROUTE,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req);
    if (!userId) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }

    const suppliedFrom = peSuppliedCustomerIdSource(req);
    if (suppliedFrom) {
      res.status(400).json({
        error: "customer_id_not_accepted",
        message:
          "The billing portal always opens on the signed-in account's own Stripe customer. A customer id on the request is refused, never honoured.",
        source: suppliedFrom,
      });
      return;
    }

    const parsed = PeBillingPortalBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "invalid_request",
        message:
          "returnUrl is required and must be an absolute URL. This route has no default return destination on purpose.",
      });
      return;
    }
    if (!isAllowedPeReturnUrl(parsed.data.returnUrl)) {
      // REFUSED, never rewritten to a host we prefer. A silently changed
      // destination is the same defect as the stale default, one layer down.
      res.status(400).json({
        error: "return_url_not_allowed",
        message:
          "returnUrl must point at a Smart Site host over https. It is refused rather than rewritten.",
      });
      return;
    }

    try {
      const result = await createPeBillingPortalSession({
        userId,
        returnUrl: parsed.data.returnUrl,
      });
      if (result.kind === "no-billing-account") {
        // DECLARED ABSENCE, not an error and not somebody else's portal.
        // The ordinary state of every free account. `hasBillingAccount` is
        // spelled out so the client renders the honest row rather than
        // inferring an account state from a status code.
        res.status(409).json({
          error: "no_billing_account",
          hasBillingAccount: false,
          message:
            "This account has no billing history, so there is no Stripe billing portal to open. A plan bought on this account will create one.",
        });
        return;
      }
      if (result.kind === "not-configured") {
        // NOT SIMULATED. A fake portal URL would make the terms sentence read
        // true while cancelling nothing, which is the defect this card exists
        // to close.
        res.status(503).json({
          error: "portal_unavailable",
          message:
            "Stripe is not configured on this deployment, so no billing portal can be opened. Nothing was changed.",
          stripeConfigured: false,
        });
        return;
      }
      res.json({
        ok: true,
        mode: result.mode,
        portalUrl: result.portalUrl,
        stripeConfigured: isStripeConfigured(),
      });
    } catch (err) {
      res.status(502).json({
        error: "portal_failed",
        message: String((err as Error).message || err),
        stripeConfigured: isStripeConfigured(),
      });
    }
  },
);

const DevRoleBodySchema = z.object({
  userId: z.string().min(1).max(128),
  devRole: z.boolean(),
});

/**
 * Internal service-key route (WDLL 2026-08-05 item 4): operator grant/revoke
 * of the server-side dev role, no deploy required. Service-token guarded
 * ({@link requireServiceToken}) — not reachable from a browser session, so
 * this is an operator/ops-tooling call, not a self-service one. Revocation
 * closes every gate on the very next entitlement read since
 * {@link hasPeDevPaidBypass} and `/entitlement` both read the row live.
 */
const ShareGrantIdSchema = z
  .string()
  .trim()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "grant id must be a UUID",
  );

const ShareGrantInsertSchema = z.object({
  id: ShareGrantIdSchema,
  grantorUserId: z.string().trim().min(1).max(128),
  grantorTenantId: z.string().trim().min(1).max(128),
  parcelNodeId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine(isValidParcelNodeId, { message: "invalid parcelNodeId" }),
  createdAt: z.string().trim().min(1),
  expiresAt: z.string().trim().min(1),
  revokedAt: z.string().trim().min(1).nullable().optional(),
});

function shareGrantJson(row: typeof peShareGrants.$inferSelect) {
  return {
    id: row.id,
    grantorUserId: row.grantorUserId,
    grantorTenantId: row.grantorTenantId,
    parcelNodeId: row.parcelNodeId,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}

/**
 * P-86 share grant registry. Service-key only. The PE BFF writes a row
 * before minting /s/{id}; the view BFF resolves that row. HMAC never stored.
 */
router.post(
  "/property-explorer/v1/internal/share-grants",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const parsed = ShareGrantInsertSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const createdAt = new Date(parsed.data.createdAt);
    const expiresAt = new Date(parsed.data.expiresAt);
    if (Number.isNaN(createdAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const inserted = await db
      .insert(peShareGrants)
      .values({
        id: parsed.data.id,
        grantorUserId: parsed.data.grantorUserId,
        grantorTenantId: parsed.data.grantorTenantId,
        parcelNodeId: parsed.data.parcelNodeId,
        createdAt,
        expiresAt,
        revokedAt: parsed.data.revokedAt ? new Date(parsed.data.revokedAt) : null,
      })
      .returning();
    const row = inserted[0];
    if (!row || row.id !== parsed.data.id) {
      res.status(503).json({ error: "grant_persist_failed" });
      return;
    }
    const lifecycleEventId = await emitShareSent(row.grantorUserId, row.id);
    res.status(200).json({
      ...shareGrantJson(row),
      ...(lifecycleEventId ? { [LIFECYCLE_EVENT_ID_FIELD]: lifecycleEventId } : {}),
    });
  },
);

router.get(
  "/property-explorer/v1/internal/share-grants/:id",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const parsed = ShareGrantIdSchema.safeParse(req.params.id);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const rows = await db
      .select()
      .from(peShareGrants)
      .where(eq(peShareGrants.id, parsed.data))
      .limit(1);
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: "share_grant_not_found" });
      return;
    }
    res.status(200).json(shareGrantJson(row));
  },
);

router.post(
  "/property-explorer/v1/internal/share-grants/:id/revoke",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const parsed = ShareGrantIdSchema.safeParse(req.params.id);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const revokedAtRaw =
      typeof req.body?.revokedAt === "string" ? req.body.revokedAt : "";
    const revokedAt = revokedAtRaw ? new Date(revokedAtRaw) : new Date();
    if (Number.isNaN(revokedAt.getTime())) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const updated = await db
      .update(peShareGrants)
      .set({ revokedAt })
      .where(eq(peShareGrants.id, parsed.data))
      .returning();
    const row = updated[0];
    if (!row) {
      res.status(404).json({ error: "share_grant_not_found" });
      return;
    }
    res.status(200).json(shareGrantJson(row));
  },
);

router.post(
  "/property-explorer/v1/internal/dev-role",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const parsed = DevRoleBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const { userId, devRole } = parsed.data;
    await setPeDevRole(userId, devRole);
    res.json({ ok: true, userId, devRole });
  },
);

const PeRecordsRequestPostSchema = z
  .object({
    parcelNodeId: z.string().min(1).max(128),
    countyFips: z.string().regex(/^\d{5}$/).optional(),
    placeKey: z.string().min(1).optional(),
  })
  .strict();

function peReqLog(req: Request): typeof logger {
  return (req as unknown as { log?: typeof logger }).log ?? logger;
}

/**
 * P-85 item 7+8 — service-token hook: vision read then classify/write instruments.
 */
router.post(
  "/property-explorer/v1/internal/records-request/vision-read",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const jobId =
      typeof req.body?.jobId === "string" ? req.body.jobId.trim() : "";
    if (!jobId) {
      res.status(400).json({ error: "missing_job_id" });
      return;
    }
    try {
      const { vision, classification } =
        await processRecordsRequestJobVisionReads(jobId);
      res.status(200).json({ jobId, results: vision, classification });
    } catch (err) {
      peReqLog(req).error({ err, jobId }, "records request vision-read failed");
      res.status(500).json({
        error: "vision_read_failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

/**
 * P-85 item 8 — classify/write only (when vision text already on artifact metadata).
 */
router.post(
  "/property-explorer/v1/internal/records-request/classify",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const jobId =
      typeof req.body?.jobId === "string" ? req.body.jobId.trim() : "";
    if (!jobId) {
      res.status(400).json({ error: "missing_job_id" });
      return;
    }
    try {
      const { processRecordsRequestJobClassification } = await import(
        "../lib/recordsRequestClassifyWrite"
      );
      const classification = await processRecordsRequestJobClassification(jobId);
      res.status(200).json({ jobId, classification });
    } catch (err) {
      peReqLog(req).error({ err, jobId }, "records request classify failed");
      res.status(500).json({
        error: "classify_failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

/**
 * P-85 item 9 — corridor geometry derivation for classified clauses.
 */
router.post(
  "/property-explorer/v1/internal/records-request/corridor-derive",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const jobId =
      typeof req.body?.jobId === "string" ? req.body.jobId.trim() : "";
    if (!jobId) {
      res.status(400).json({ error: "missing_job_id" });
      return;
    }
    try {
      const { processRecordsRequestCorridorDerivations } = await import(
        "../lib/recordsRequestCorridorWrite"
      );
      const corridors = await processRecordsRequestCorridorDerivations(jobId);
      res.status(200).json({ jobId, corridors });
    } catch (err) {
      peReqLog(req).error({ err, jobId }, "records request corridor derive failed");
      const message = err instanceof Error ? err.message : String(err);
      const status =
        message === "records_request_job_not_found" ||
        message === "records_request_job_missing_parcel_geometry"
          ? 422
          : 500;
      res.status(status).json({
        error: "corridor_derive_failed",
        detail: message,
      });
    }
  },
);

/**
 * P-85 item 11 — worker/service hook to send completion email via Resend.
 */
router.post(
  "/property-explorer/v1/internal/records-request/notify",
  requireServiceToken,
  async (req: Request, res: Response) => {
    const jobId =
      typeof req.body?.jobId === "string" ? req.body.jobId.trim() : "";
    if (!jobId) {
      res.status(400).json({ error: "missing_job_id" });
      return;
    }
    const kindRaw =
      typeof req.body?.kind === "string" ? req.body.kind.trim() : undefined;
    try {
      const event = await notifyRecordsRequestCompletion({
        jobId,
        ...(kindRaw
          ? { kind: kindRaw as Parameters<typeof notifyRecordsRequestCompletion>[0]["kind"] }
          : {}),
      });
      res.status(200).json({ jobId, event });
    } catch (err) {
      peReqLog(req).error({ err, jobId }, "records request notify failed");
      res.status(500).json({
        error: "notify_failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

/**
 * P-85 PE bridge — start Records Request by parcelNodeId (no engagementId
 * in the browser). Resolves or creates a PE-scoped engagement with briefing
 * geometry, then enqueues the same job worker as the engagement routes.
 */
router.post(
  "/property-explorer/v1/records-request",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }

    const parsed = PeRecordsRequestPostSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_body", issues: parsed.error.issues });
      return;
    }

    const parcelNodeId = parsed.data.parcelNodeId.trim();
    if (!isValidParcelNodeId(parcelNodeId)) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }

    const countyFips =
      parsed.data.countyFips?.trim() ??
      countyFipsFromParcelNodeId(parcelNodeId);
    if (!countyFips) {
      res.status(400).json({ error: "county_fips_required" });
      return;
    }
    if (!isP85CountyFips(countyFips)) {
      res.status(422).json({
        error: "county_out_of_scope",
        countyFips,
      });
      return;
    }

    const parcelKey = `apn:${parcelNodeId}`;
    const ensured = await ensurePeRecordsEngagement(
      scope.ownerUserId,
      scope.tenantId,
      parcelNodeId,
      parcelKey,
      countyFips,
    );
    if (!ensured.ok) {
      res.status(ensured.status).json(ensured.body);
      return;
    }

    const result = await createRecordsRequestJob({
      engagementId: ensured.engagementId,
      userId: scope.ownerUserId,
      parcelKey,
      countyFips,
      placeKey: parsed.data.placeKey ?? null,
      log: peReqLog(req),
    });
    res.status(result.status).json({
      ...result.body,
      parcelNodeId,
      peEngagementCreated: ensured.created,
    });
  },
);

router.get(
  "/property-explorer/v1/records-request",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }

    const parcelNodeIdRaw = req.query.parcelNodeId;
    const parcelNodeIdUntyped = Array.isArray(parcelNodeIdRaw)
      ? parcelNodeIdRaw[0]
      : parcelNodeIdRaw;
    if (typeof parcelNodeIdUntyped !== "string") {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    const parcelNodeId = parcelNodeIdUntyped.trim();
    if (!parcelNodeId || !isValidParcelNodeId(parcelNodeId)) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }

    const found = await findPeRecordsEngagement(
      scope.ownerUserId,
      scope.tenantId,
      parcelNodeId,
    );
    if (!found.ok) {
      res.status(200).json({
        parcelNodeId,
        engagementId: null,
        jobs: [],
      });
      return;
    }

    const body = await listRecordsRequestJobsWire(
      found.engagementId,
      scope.ownerUserId,
    );
    res.status(200).json({
      parcelNodeId,
      ...body,
    });
  },
);

const RecordsRequestArtifactIdParamsSchema = z.object({
  artifactId: z.string().uuid(),
});

router.get(
  "/property-explorer/v1/records-request/artifacts/:artifactId/document",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parsed = RecordsRequestArtifactIdParamsSchema.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_artifact_id" });
      return;
    }
    const result = await loadRecordsRequestArtifactDocumentForUser({
      artifactId: parsed.data.artifactId,
      userId: scope.ownerUserId,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.status(200).send(result.bytes);
  },
);

router.get(
  "/property-explorer/v1/records-request/inbox",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const body = await listRecordsRequestInboxWire(scope.ownerUserId);
    res.status(200).json(body);
  },
);

const RecordsRequestJobIdParamsSchema = z.object({
  jobId: z.string().uuid(),
});

router.post(
  "/property-explorer/v1/records-request/:jobId/approve-purchase",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parsed = RecordsRequestJobIdParamsSchema.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_job_id" });
      return;
    }
    const result = await approveRecordsRequestPurchase({
      jobId: parsed.data.jobId,
      userId: scope.ownerUserId,
    });
    res.status(result.status).json(result.body);
  },
);

router.post(
  "/property-explorer/v1/records-request/:jobId/decline-purchase",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const scope = ownerScope(req);
    if (!scope) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parsed = RecordsRequestJobIdParamsSchema.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_job_id" });
      return;
    }
    const result = await declineRecordsRequestPurchase({
      jobId: parsed.data.jobId,
      userId: scope.ownerUserId,
    });
    res.status(result.status).json(result.body);
  },
);

/**
 * P-87 Claude Sync — which AI clients have connected to this account.
 *
 * Written by the Smart Site MCP server on a naming `initialize`. The PE card
 * reads `claude` to decide between its setup state and its sync state, and an
 * account with no row reads as `claude: null`, which the card renders as
 * setup instructions. That is the fail-closed direction: an unread or empty
 * signal shows someone how to connect, never a Sync button for a connection
 * that was never made.
 *
 * Signed in only. There is no account-less answer to this question.
 */
router.get(
  "/property-explorer/v1/ai-connections",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const ownerUserId = resolvePeOwnerUserId(req);
    if (!ownerUserId) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    try {
      res.status(200).json(await readAiConnections(ownerUserId));
    } catch {
      res.status(500).json({ error: "ai_connections_unavailable" });
    }
  },
);

/**
 * P-98 — record one activation event (a ladder rung was shown, or acted on).
 *
 * Scoped to the signed-in PE user. `gtm_events` is keyed on `install_id` for
 * anonymous installs and cannot answer a question about an account.
 *
 * Body: `{ event_type: "shown" | "acted", action_id, surface? }`.
 *
 * REFUSES rather than defaults. An unknown `event_type` or `action_id` is a
 * 400 naming the allowed set, never a row written under a substituted value:
 * this table is the only activation measurement that will exist, and a
 * fabricated row is indistinguishable from a real one once written. The 400
 * body carries the vocabulary so a client/server drift explains itself the
 * first time anyone reads a response.
 *
 * The SERVER always declares its failures. The client is separately
 * instructed to drop failed events silently, which is an acceptable
 * degradation only because it is deliberate on that side and declared here.
 *
 * IMPORTANT, CLIENT SIDE: this path must be in `DEEP_POST_EXACT` in
 * hauska-map `apps/property-explorer/api/_lib/deep-allowlist.ts` or it
 * returns 403 and no activation event is ever recorded.
 */
router.post(
  "/property-explorer/v1/activation-events",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const ownerUserId = resolvePeOwnerUserId(req);
    if (!ownerUserId) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    const parsed = parseActivationEvent(req.body);
    if (!parsed.ok) {
      res.status(400).json(parsed.refusal);
      return;
    }
    try {
      const event = await recordActivationEvent(ownerUserId, parsed.value);
      res.status(201).json({ ok: true, event });
    } catch {
      res.status(500).json({ error: "activation_event_not_recorded" });
    }
  },
);

export default router;
