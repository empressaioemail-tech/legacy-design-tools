import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { SMARTSITE_MCP_TOOLS, type SmartsiteToolName } from "./constants.js";
import {
  cortexFetch,
  loadCortexClientConfig,
  type CortexClientConfig,
} from "./cortex-client.js";
import { canSeePaidLookup, snapshotFromAuth } from "./entitlement.js";
import { customerBriefReason } from "./customer-brief-reason.js";
import { withZoningDate } from "./zoning-date.js";
import { attachHomeScore } from "./home-score/from-brief.js";
import type { HomeScore } from "./home-score/home-score.js";
import { landUseCustomerName } from "./card/panel-lib.js";
import {
  ANCHOR_TIMEOUT_MS,
  anchorFromFacetsBody,
  attachAnchorToResponseText,
  attachBatchAnchorsToResponseText,
  parcelFacetsPath,
  readParcelAnchor,
  readParcelAnchorsForBatch,
  skippedAnchorForStub,
  type AnchorOutcome,
  type BatchAnchorOutcome,
} from "./parcel-anchor.js";
import { hostSessionFromAuth, requireAuthContext } from "./request-context.js";
import {
  executeExportInstrument,
  LISTED_EXPORT_KINDS,
  normalizeExportKind,
  type ExportKind,
  exportFailedResult,
} from "./export-instrument.js";
import { resolveExportFormat } from "./export-formats.js";
import { executeFloodDrainageExport } from "./flood-drainage-export.js";
import { executeSiteContextExport } from "./site-context-export.js";
import { paidStudies } from "./property-card-v2/paid-studies.js";
import {
  checkProposedBuilding,
  PROPOSED_BUILDING_REFUSAL_MESSAGE,
  type ProposedBuildingInput,
} from "./proposed-building-input.js";
import { executeMyAccount } from "./my-account.js";
import { COMPARE_TOOL, ONE_CARD_TEXT_TOOLS, TEXT_ONLY_CARD_CONTRACT, textOnlyDescription, textOnlyResultText } from "./one-card.js";
import { propertyCardV2Enabled } from "./property-card-v2/flags.js";
import { attachListCard, compareAsTable, LIST_CARD_TOOLS, type ListCardTool } from "./property-card-v2/list.js";
import { executePlaceMyPlan, PLACE_ACTIONS, readPlacedBuilding, type PlaceMyPlanArgs, type PlaceResult } from "./place-my-plan.js";
import { ATTACHMENT_SIDES, FOOTPRINT_SOURCES } from "./plan-footprint.js";
import { existingBuildingsFor, lngLatToFrame, readPlanContext } from "./plan-fit.js";
import { parseSavedPlan, type SavedPlan } from "./plan-context.js";
import { viewParts } from "./plan-view.js";
import { PROPERTY_CARD_V2_URI } from "./property-card-v2/resource.js";
import { floodAreasNear } from "./property-card-v2/flood-areas.js";
import { frameToLngLat, placeRing } from "./placed-building.js";
import { B1, b1ConfigFromEnv } from "./naevus-b1.js";
import { saveSiteFactsFile } from "./site-facts-file.js";
import { siteFactsDownloadLink } from "./site-facts-link.js";
import { resolveExportDescriptor } from "./export-descriptor.js";
import { executeFeasibilityExport } from "./feasibility-export.js";
import { trimModelText } from "./model-record.js";
import { withExportHandoff, withReadId } from "./naevus-handoff.js";
import type { CardV2Payload } from "./property-card-v2-contract.js";
import { beginToolCharge, type BeginCharge, settleToolCharge } from "./credits.js";
import {
  COVERAGE_CHECK_UNAVAILABLE_DISPLAY,
  COVERAGE_CHECK_UNAVAILABLE_GUIDANCE,
  COUNTY_OUT_OF_COVERAGE_GUIDANCE,
  countyOutOfCoverageDisplayText,
  readOutOfCoverageCounty,
  declarePlaceSearchRefusal,
  declareUpstreamNonOk,
  mapGetSmartSiteNonOk,
  mapScreensCreditsNonOk,
  missClassDisplayText,
  normalizeGetSmartSiteResponseText,
  outOfCoverageAgentGuidance,
  stripSavedPropertiesForExternal,
  isPunctuationOnlySitusLabel,
} from "./tool-honesty.js";
import type { ToolResult } from "./tools-types.js";
import {
  appendCardContractProse,
  cardViewFromToolPayload,
  injectCardContract,
  type CardView,
} from "./card-contract.js";
import {
  appMetaFor,
  registerMcpApp,
  APP_MIME,
  APP_RESOURCE_URI,
} from "./mcp-app.js";
import {
  registerVocabularyResource,
  STANDING_VOCAB_CONTENT_PART,
} from "./vocabulary.js";
import { publicAcres } from "./card-host/public-card.js";
import { LIST_NODE_DEPTH_CAP } from "./map-reliability.js";
import {
  wireFindNearestParcelsForMap,
  wireFindParcelForMap,
  wireFindParcelsForMap,
} from "./map-tool-wire.js";
import type { McpRenderHostKey } from "./mcp-host-key.js";
import { hostKeyFromSession, isOpenAiHost } from "./host-ui-capability.js";
import { applyHostTierToResult, ensureStructuredContent } from "./host-tier-result.js";
import { applyCreditRefusalWording } from "./plan-refusal.js";
import { plainifyResult } from "./plain-codes.js";
import {
  recordMapRenderNoMap,
  recordMapRenderSent,
} from "./render-metrics.js";
import { mintMapRenderReportToken } from "./seat-metrics-auth.js";
import { registerPlanReviewPreview } from "./plan-review-preview.js";
import { registerSmartsitePrompts } from "./prompts.js";
import { slimBatchResponseText } from "./batch-slim.js";

const SMARTSITE_BATCH_CAP = 50;
/**
 * H2 (measured 2026-08-30 on p557): a node body averages 4,711 characters
 * (largest 5,549), and the host writes any tool result over roughly 150,000
 * characters to a file and hands the panel a pointer, so a 50-id node batch
 * (about 235,000) never reaches the panel. Node arrays cap at 25; stub keeps
 * 50. The JSON schema cannot express a depth-dependent cap, so the array
 * stays max(50) there and this rule is enforced here and published in the
 * description.
 */
const SMARTSITE_NODE_BATCH_CAP = 25;
const GET_SMART_SITE_DEPTHS = ["stub", "node", "hop1", "subgraph"] as const;
type ImplementedDepth = "stub" | "node";

function batchCapFor(depth: ImplementedDepth): number {
  return depth === "node" ? SMARTSITE_NODE_BATCH_CAP : SMARTSITE_BATCH_CAP;
}
const CRM_STATUSES = ["New", "Watching", "Chasing", "Passed"] as const;
const SCREEN_ROW_SOURCES = ["walk", "saved", "pasted"] as const;
/** P-436: map multi-select create_screen provenance (not used on add_to_screen). */
const CREATE_SCREEN_SOURCES = ["pasted", "map-selection"] as const;

/**
 * P-91 v3 Q1. Mirrors PARCEL_NODE_ID_RE in
 * artifacts/api-server/src/routes/brokeragePlaceSitusSearch.ts (read
 * 2026-08-31): county FIPS, colon, county-assigned parcel id. Used to pick
 * find_parcel's `near` centre-point path — a parcel node id reads the
 * anchor (node facets) route the same way M-1 does; anything else geocodes
 * as free text via place/resolve.
 */
const PARCEL_NODE_ID_RE = /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Mirror RADIUS_SEARCH_CAP / STREET_SEARCH_CAP in
 * artifacts/api-server/src/lib/txgioRadiusSearch.ts /
 * txgioStreetSearch.ts (both 50, read 2026-08-31). Bounds the LOCAL `cap`
 * argument at the MCP schema so a caller mistake on cap fails at the tool
 * boundary instead of a round trip. Deliberately NOT applied to
 * `near.radiusFt`: that bound is exactly what radius_exceeds_max exists to
 * refuse, and pre-validating it here would make that refusal code
 * unreachable through this tool.
 */
const FIND_PARCEL_NEAR_CAP_MAX = 50;
const FIND_PARCEL_STREET_CAP_MAX = 50;

/**
 * P-106. Mirrors CONSTRAINT_SEARCH_MAX_CAP in
 * artifacts/api-server/src/lib/parcelConstraintSearch.ts (200, read
 * 2026-09-02). Bounds the LOCAL `cap` so a caller mistake fails at the tool
 * boundary rather than a round trip. The county list and the unmeasured
 * ceiling are deliberately NOT mirrored here: the first would go stale the
 * day a county is added, and the second is an operator ruling that lives with
 * the measurement, not in a package that cannot verify it.
 */
const FIND_PARCELS_CAP_MAX = 200;
/** Matches NEAREST_PARCELS_MAX_CAP in api-server txgioNearestParcels.ts. */
const FIND_NEAREST_CAP_MAX = 50;

/**
 * The filter grammar, closed at the tool boundary. Every member is strict, so
 * an extra key is a rejection rather than a silently ignored field, and an
 * unrecognised op never reaches the SQL builder.
 */
const FIND_PARCELS_FILTER = z.union([
  z
    .object({
      rail: z.string().min(1),
      op: z.enum(["gte", "lte"]),
      number: z.number(),
    })
    .strict(),
  z
    .object({ rail: z.string().min(1), op: z.literal("eq"), number: z.number() })
    .strict(),
  z
    .object({ rail: z.string().min(1), op: z.literal("eq"), text: z.string().min(1) })
    .strict(),
  z
    .object({
      rail: z.string().min(1),
      op: z.literal("in"),
      texts: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z.object({ rail: z.string().min(1), op: z.literal("absent") }).strict(),
  z
    .object({ rail: z.string().min(1), op: z.enum(["is_true", "is_false"]) })
    .strict(),
]);

const ASK_THE_MAP_REFUSAL = "ask_the_map accepts parcelNodeId and message.";
const ASK_THE_MAP_STRICT = z
  .object({
    parcelNodeId: z.string().min(1),
    message: z.string().min(1),
  })
  .strict();

/**
 * export_instrument publishes only the listed kinds (flood, terrain,
 * feasibility, siteplan). Any other kind, including the removed "xray" and its
 * old name "dossier", is refused by the enum.
 */
/** The checked building on an export call's args, or undefined. The charge step has already refused a bad one. */
function buildingArg(args: Record<string, unknown>): ProposedBuildingInput | undefined {
  if (args.proposedBuilding === undefined) return undefined;
  const c = checkProposedBuilding(args.proposedBuilding);
  return c.ok ? c.value : undefined;
}

/**
 * with_building: the building the person placed on this lot with place_my_plan, read from the property's room (placed-building.json)
 * before anything is charged. Nothing placed, rooms off, or a kind that cannot draw a building: a plain refusal, no charge.
 */
async function placedBuildingForExport(
  kind: ExportKind | null,
  parcelNodeId: string,
  userId: string,
  job?: string,
): Promise<{ ok: true; building: ProposedBuildingInput } | { ok: false; result: ToolResult }> {
  const refuse = (reason: string, message: string) => ({ ok: false as const, result: declaredRefusalResult(reason, message) });
  if (kind !== "siteplan" && kind !== "flood") return refuse("with_building_kind", "Only the site plan and the flood study can be made with your building.");
  const none = () => refuse("with_building_none", "No building is kept on this lot yet. Put your plan on the lot (place_my_plan) and save the property, then ask again. Nothing was charged.");
  // The placement kept on the saved property (main walls only). A failed read is the same as none kept.
  const cortex = loadCortexClientConfig();
  const saved = cortex ? ((await readPlanContext(cortex, userId, parcelNodeId).catch(() => null))?.savedPlan ?? null) : null;
  const fromSaved = (p: SavedPlan) => {
    const ringFt = placeRing(viewParts(p)[0]!.ringFt, { x: p.eastFt, y: p.northFt }, p.turnDeg);
    return { ok: true as const, building: { ring: frameToLngLat(p.anchor!, ringFt), label: p.label } };
  };
  const cfg = b1ConfigFromEnv();
  if (!cfg) return saved?.anchor ? fromSaved(saved) : none();
  let rec: Awaited<ReturnType<typeof readPlacedBuilding>>;
  try {
    rec = await readPlacedBuilding(new B1(cfg), userId, parcelNodeId, job);
  } catch {
    if (saved?.anchor) return fromSaved(saved);
    return refuse("with_building_unreachable", "Smart Site could not read your building from the property's room just now. Nothing was charged. Try again in a minute.");
  }
  // Two jobs on the lot (or a view-only room): the same plain question place_my_plan asks, before any charge.
  if (!rec.ok) {
    const body = JSON.parse(rec.result.content[0]?.type === "text" ? rec.result.content[0].text : "{}") as { reason?: string; message?: string };
    return refuse(`with_building_${String(body.reason ?? "room").replace(/^plan_/, "")}`.slice(0, 64), `${body.message ?? ""} Nothing was charged.`.trim());
  }
  // The newer of the room's placement and the one kept on the property.
  if (saved?.anchor && (!rec.record || (saved.savedAt ?? "") > rec.record.placedAt)) return fromSaved(saved);
  if (!rec.record) return none();
  return { ok: true, building: { ring: rec.record.ringLngLat, label: rec.record.label } };
}

/** Refuses, before any charge, a building on a kind that cannot draw it or an outline that cannot be used. */
export function refuseUnusableBuilding(kind: ExportKind | null, building: unknown): ToolResult | null {
  if (building === undefined) return null;
  const ok = (kind === "siteplan" || kind === "flood") && checkProposedBuilding(building).ok;
  if (ok) return null;
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          status: "error",
          tool: "export_instrument",
          reason: "building_not_supported",
          message:
            kind === "siteplan" || kind === "flood"
              ? PROPOSED_BUILDING_REFUSAL_MESSAGE
              : "Only the site plan and the Flood and Drainage study can show your building. Nothing was charged.",
        }),
      },
    ],
    isError: true,
  };
}

/** A building by its dimensions (place_my_plan footprint, and each of its ideas). */
/** A kept plan placement (save_property `plan`): checked again by parseSavedPlan before it is sent. */
const SAVED_PLAN_SCHEMA = z
  .object({
    label: z.string().max(80),
    widthFt: z.number(),
    depthFt: z.number(),
    outline: z.array(z.array(z.number()).length(2)).max(201).nullable().optional(),
    attachments: z.array(z.record(z.string(), z.unknown())).max(12).optional(),
    eastFt: z.number().finite(),
    northFt: z.number().finite(),
    turnDeg: z.number().finite(),
    anchor: z.object({ lat: z.number(), lon: z.number() }).nullable().optional(),
    savedAt: z.string().optional(),
  })
  .strict();

const PLAN_FOOTPRINT_SCHEMA = z
  .object({
    widthFt: z.number().describe("Overall width of the main walls, feet, along the front."),
    depthFt: z.number().describe("Overall depth of the main walls, feet, front to back."),
    outline: z
      .array(z.array(z.number()).length(2))
      .max(201)
      .optional()
      .describe("Corners [x, y] in feet when the walls are not a plain rectangle; x to the right, y to the back. Default: width by depth."),
    attachments: z
      .array(
        z
          .object({
            label: z.string().max(40).describe("For example front porch, patio."),
            widthFt: z.number().describe("Along the wall it is attached to, feet."),
            depthFt: z.number().describe("Out from that wall, feet."),
            side: z.enum(ATTACHMENT_SIDES),
            offsetFt: z.number().optional().describe("Along that wall from its left end (front and back) or front end (left and right). Default: centred."),
          })
          .strict(),
      )
      .max(12)
      .optional(),
    source: z.enum(FOOTPRINT_SOURCES).optional().describe("image when you read the sizes off a plan image or PDF; dimensions when the user said them."),
  })
  .strict();

const EXPORT_INSTRUMENT_SCHEMA = z.object({
  parcelNodeId: z.string().min(1),
  kind: z.enum(LISTED_EXPORT_KINDS),
  format: z
    .string()
    .max(40)
    .optional()
    .describe(
      "The file format, in plain words. Site plan: pdf (default), dxf, ifc. Terrain: glb (default), dxf-contour, dxf-surface, ifc, pdf (the contour sheet). Flood: pdf (default), csv, geojson, flood-study (the versioned JSON document for a drafting app). Feasibility: pdf. Site context (kind sitecontext): site-context, the versioned document for a 3D window with its terrain, mesh and aerial files, the existing buildings on and next to the lot, and storm ponding depths when the Flood and Drainage study has been run. One run covers every format of that study for 30 days.",
    ),
  address: z
    .string()
    .max(200)
    .optional()
    .describe("The street address the user asked about, as they gave it, so it prints on the file when the county record has none."),
  with_building: z
    .boolean()
    .optional()
    .describe("Site plan and flood only: true draws the user's own building, as placed on the lot with place_my_plan, into the file. Same price as the study without it."),
  job: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe("with_building only: the job name when the lot has more than one job (same as place_my_plan's job)."),
});

/**
 * Strict at the type: tools/list publishes additionalProperties false and
 * the SDK refuses extra keys before the handler runs. The SDK prints every
 * zod issue verbatim, and a strict object's unrecognized_keys issue names
 * the extra keys, which is the P-91 item 10 leak on the MCP error path.
 * This instance keeps the strict schema (same shape, same published JSON
 * schema) and replaces only that issue with a fixed sentence.
 */
function askTheMapInputSchema(): typeof ASK_THE_MAP_STRICT {
  const guarded: typeof ASK_THE_MAP_STRICT = Object.create(ASK_THE_MAP_STRICT);
  guarded.safeParseAsync = async (data: unknown) => {
    const result = await ASK_THE_MAP_STRICT.safeParseAsync(data);
    if (
      result.success ||
      !result.error.issues.some((issue) => issue.code === "unrecognized_keys")
    ) {
      return result;
    }
    return {
      success: false,
      error: new z.ZodError([
        { code: z.ZodIssueCode.custom, path: [], message: ASK_THE_MAP_REFUSAL },
      ]),
    };
  };
  return guarded;
}

/**
 * P-91 QA 2026-08-30 D1. Cortex situs-search merges parcel hits with
 * address-point rows (`parcelNodeId: null`, lat/lon) that exist for the web
 * typeahead. To a third-party agent a null id inside `hits` is a trap. Here
 * `hits` carries parcel hits only; when there is no parcel hit, the address
 * points move to `located` (typed, never a hit) so a caller can say "address
 * exists, parcel not bound" instead of "no match". Non-JSON bodies pass through.
 *
 * P-107 (OPS-16 A-072). Cortex may also carry `missClass: "out_of_coverage"`
 * (plus `outOfCoverageState`) straight through from searchPlaceByPrefix —
 * the query resolved to a state Smart Site's store has not reached, fired
 * BEFORE the store was ever searched, so there is no `located` row to move
 * here either. That token is enriched with `missClassDisplayText` and
 * `agentGuidance` (read from the shared VOCABULARY / mirrored coverage
 * constant in tool-honesty.ts) so a caller reads a served answer — what IS
 * covered today — rather than a bare, unexplained machine token. `no-hit`
 * and `located-unbound` are left exactly as they were: unenriched.
 */
export function splitFindParcelHits(bodyText: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return bodyText;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bodyText;
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.hits)) return bodyText;
  const parcelHits: unknown[] = [];
  const located: unknown[] = [];
  for (const raw of record.hits) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const hit = raw as Record<string, unknown>;
    if (typeof hit.parcelNodeId === "string" && hit.parcelNodeId.length > 0) {
      parcelHits.push(hit);
    } else if (hit.source === "address-point") {
      const { parcelNodeId: _null, ...point } = hit;
      located.push(point);
    }
  }
  const out: Record<string, unknown> = { ...record, hits: parcelHits };
  if (parcelHits.length === 0 && located.length > 0) {
    out.located = located;
    if (out.missClass === undefined) out.missClass = "located-unbound";
  }
  if (out.missClass === "out_of_coverage") {
    out.missClassDisplayText = missClassDisplayText("out_of_coverage");
    out.agentGuidance = outOfCoverageAgentGuidance(
      typeof record.outOfCoverageState === "string"
        ? record.outOfCoverageState
        : undefined,
    );
  }
  if (out.missClass === "county_out_of_coverage" && parcelHits.length === 0) {
    const county = readOutOfCoverageCounty(record.outOfCoverageCounty);
    out.missClassDisplayText = countyOutOfCoverageDisplayText(county?.countyName);
    out.agentGuidance = COUNTY_OUT_OF_COVERAGE_GUIDANCE;
  }
  if (out.missClass === "coverage_check_unavailable" && parcelHits.length === 0) {
    out.missClassDisplayText = COVERAGE_CHECK_UNAVAILABLE_DISPLAY;
    out.agentGuidance = COVERAGE_CHECK_UNAVAILABLE_GUIDANCE;
  }
  return JSON.stringify(out);
}

/** The one parcel a lookup found, when its hit carries no acreage of its own. */
function soleHitWithoutAcres(bodyText: string): string | null {
  try {
    const hits = (JSON.parse(bodyText) as { hits?: Array<Record<string, unknown>> }).hits;
    if (!Array.isArray(hits) || hits.length !== 1) return null;
    const { parcelNodeId, acres } = hits[0]!;
    return typeof parcelNodeId === "string" && typeof acres !== "number" ? parcelNodeId : null;
  } catch {
    return null;
  }
}

/** Puts the public card's acreage on that parcel's hit; open_property reads it from there. */
function withHitAcres(bodyText: string, parcelNodeId: string | null, acres: number | null): string {
  if (!parcelNodeId || acres === null) return bodyText;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    return bodyText;
  }
  for (const list of [body.hits, body.findParcelHits]) {
    if (!Array.isArray(list)) continue;
    for (const hit of list as Array<Record<string, unknown>>) {
      if (hit?.parcelNodeId === parcelNodeId) hit.acres = acres;
    }
  }
  return JSON.stringify(body);
}

/** Carries the user's query into map wiring so address vs id miss copy is correct. */
function findParcelBodyWithLookupContext(bodyText: string, lookupQuery: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return bodyText;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bodyText;
  return JSON.stringify({ ...(parsed as Record<string, unknown>), lookupQuery });
}

function hostKeyFromAuth(): McpRenderHostKey {
  const auth = requireAuthContext();
  return hostKeyFromSession(
    hostSessionFromAuth(auth),
    auth.userId,
  ) as McpRenderHostKey;
}

function injectMapRenderReportFields(
  text: string,
  correlationId: string | null,
): string {
  if (!correlationId) return text;
  const reportToken = mintMapRenderReportToken(correlationId);
  if (!reportToken) return text;
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    data.mapRenderReport = { correlationId, reportToken };
    return JSON.stringify(data);
  } catch {
    return text;
  }
}

function attachMapRenderReportToStructuredContent(
  structuredContent: Record<string, unknown> | undefined,
  correlationId: string | null,
): void {
  if (!structuredContent || !correlationId) return;
  const reportToken = mintMapRenderReportToken(correlationId);
  if (!reportToken) return;
  structuredContent.mapRenderReport = { correlationId, reportToken };
}

function recordToolMapIntent(
  host: McpRenderHostKey,
  tool: SmartsiteToolName,
  view: CardView,
  reasonCode: string,
): string | null {
  if (view === "none") {
    recordMapRenderNoMap(host, tool, reasonCode);
    return null;
  }
  return recordMapRenderSent(host, tool, reasonCode);
}

function notReadyMessage(tool: string, reason: string): string {
  return JSON.stringify({
    status: "not_ready",
    tool,
    reason,
    message: `${tool} is not available on Smart Site MCP yet.`,
  });
}

function degradedResult(reason: string, message: string): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ status: "degraded", reason, message }),
      },
    ],
    isError: true,
  };
}

/** Customer names for each export kind, as the word list gives them (Words C3). */
const EXPORT_FEATURE_NAMES: Record<ExportKind, string> = {
  flood: "The Flood and Drainage study",
  terrain: "The Terrain export",
  feasibility: "The Feasibility study",
  siteplan: "The Site plan export",
  sitecontext: "The Site context",
};

/** Unreachable while the schema only admits listed kinds; declared rather than silent. */
function upstreamExportKindUnknown(): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "error",
          tool: "export_instrument",
          reason: "export_kind_unknown",
          message: "That report is not available as a file.",
        }),
      },
    ],
    isError: true,
  };
}

/** H1: a cortex non-OK travels as a declared error body, never raw. */
function upstreamErrorResult(httpStatus: number, bodyText: string): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(declareUpstreamNonOk(httpStatus, bodyText)),
      },
    ],
    isError: true,
  };
}

/**
 * A refusal this server itself makes (as opposed to one it relays from an
 * upstream serve_refused body — see declarePlaceSearchRefusal in
 * tool-honesty.ts for that case, which carries its own shape). `reason` is
 * a machine token, matching this file's own convention (parcel_batch_cap,
 * screen_id_not_accepted); `extra` carries any additional declared fields
 * (e.g. the parcelNodeId and anchorRead a near centre-point miss names).
 */
/**
 * P-452 serve_refused bodies from research/nearest-parcels (codes not in the
 * place-search vocabulary table).
 */
function declareNearestParcelsServeRefusal(
  bodyText: string,
): { status: "refused"; reason: string; message: string; reasonDisplayText: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const body = parsed as Record<string, unknown>;
  if (body.errorClass !== "serve_refused") return null;
  const code = body.error;
  if (typeof code !== "string" || !code.startsWith("nearest_")) return null;
  if (typeof body.message !== "string" || body.message.length === 0) return null;
  return {
    status: "refused",
    reason: code,
    message: body.message,
    reasonDisplayText: body.message,
  };
}

async function resolveNearestSubjectFromQuery(
  config: CortexClientConfig,
  userId: string,
  query: string,
): Promise<
  | { ok: true; parcelNodeId: string }
  | { ok: false; result: ToolResult }
> {
  const res = await cortexFetch(
    config,
    `/api/brokerage/v1/place/situs-search?q=${encodeURIComponent(query)}`,
    { userId },
  );
  const body = await res.text();
  if (!res.ok) return { ok: false, result: upstreamErrorResult(res.status, body) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(splitFindParcelHits(body));
  } catch {
    return { ok: false, result: upstreamErrorResult(res.status, body) };
  }
  const rec =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const hits = Array.isArray(rec?.hits) ? rec.hits : [];
  const ids: string[] = [];
  for (const raw of hits) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const id = (raw as Record<string, unknown>).parcelNodeId;
    if (typeof id === "string" && id.length > 0) ids.push(id);
  }
  if (ids.length === 1) return { ok: true, parcelNodeId: ids[0]! };
  if (ids.length === 0) {
    const miss =
      typeof rec?.missClass === "string" ? rec.missClass : "no-hit";
    return {
      ok: false,
      result: declaredRefusalResult(
        "nearest_subject_not_found",
        "That address did not bind to one parcel. Use find_parcel, then call this tool with the parcelNodeId.",
        { missClass: miss, query },
      ),
    };
  }
  return {
    ok: false,
    result: declaredRefusalResult(
      "nearest_subject_ambiguous",
      "That address hit more than one parcel. Pick one parcelNodeId and call again; do not search the web.",
      { query, hits: ids },
    ),
  };
}

function declaredRefusalResult(
  reason: string,
  message: string,
  extra?: Record<string, unknown>,
): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ status: "refused", reason, message, ...extra }),
      },
    ],
    isError: true,
  };
}

function isDeclaredErrorText(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    const rec = parsed as Record<string, unknown>;
    return (
      typeof rec.status === "string" &&
      rec.status.length > 0 &&
      typeof rec.reason === "string" &&
      rec.reason.length > 0
    );
  } catch {
    return false;
  }
}

/**
 * H1 for a result built outside this file (the export proxy): an error
 * result whose text is not already a declared body is wrapped here. The
 * upstream HTTP status did not travel with it, so it is `"unmeasured"`,
 * never a guessed number.
 */
function ensureDeclaredError(result: ToolResult): ToolResult {
  if (!result.isError) return result;
  const first = result.content[0];
  const text = first && first.type === "text" ? first.text : undefined;
  if (typeof text !== "string" || isDeclaredErrorText(text)) return result;
  return {
    ...result,
    content: [
      {
        type: "text",
        text: JSON.stringify(declareUpstreamNonOk("unmeasured", text)),
      },
    ],
  };
}

/** A cortex read that answers text or nothing: no config, a timeout or an unreachable backend is null. */
async function withCortexText(fn: (config: CortexClientConfig) => Promise<string | null>): Promise<string | null> {
  const config = loadCortexClientConfig();
  if (!config) return null;
  try {
    return await fn(config);
  } catch {
    return null;
  }
}

async function withCortex(
  fn: (config: CortexClientConfig) => Promise<ToolResult>,
): Promise<ToolResult> {
  const config = loadCortexClientConfig();
  if (!config) {
    return degradedResult(
      "cortex_not_configured",
      "Smart Site MCP cannot reach the workbench backend.",
    );
  }
  try {
    return await fn(config);
  } catch (err) {
    // A slow or unreachable backend is a declared answer, never a raw
    // "This operation was aborted" (QA 2026-09-29, fix register B1).
    const name = (err as { name?: string } | null)?.name;
    if (name === "AbortError" || name === "TimeoutError") {
      return degradedResult("upstream_timeout", "Smart Site took too long to answer. Try again, or narrow the request.");
    }
    if (err instanceof TypeError) {
      return degradedResult("upstream_unreachable", "Smart Site could not reach its data service. Try again shortly.");
    }
    throw err;
  }
}

type CenterPointOutcome =
  | { ok: true; lat: number; lng: number }
  | { ok: false; result: ToolResult };

/**
 * P-91 v3 Q1. find_parcel's `near` needs one absolute point to search a
 * radius around. Three ways to get one exist on cortex today: situs-search
 * address-point hits carry latitude/longitude; POST place/resolve geocodes
 * any address; the node facets route serves cityLimitsFact.queryPoint per
 * parcel (parcel-anchor.ts's M-1 anchor).
 *
 * situs-search is not used here. Its parcel-situs hits — the common case
 * when `query` already names a known parcel — carry no coordinate at all
 * (SitusSearchHit in txgioAddressResolve.ts has no lat/lng field; only the
 * rarer address-point hits do), so routing through it would still need a
 * second lookup for the common case and buys nothing over calling the
 * right one of the other two directly.
 *
 * A parcel node id reads the same facets route M-1's anchor already reads,
 * reusing anchorFromFacetsBody's own honesty rules verbatim: no 0,0
 * sentinel, no centroid guess, a miss is declared rather than defaulted. A
 * free-text query geocodes through place/resolve.
 */
async function resolveNearCenterPoint(
  config: CortexClientConfig,
  query: string,
  userId: string | undefined,
): Promise<CenterPointOutcome> {
  if (PARCEL_NODE_ID_RE.test(query)) {
    const res = await cortexFetch(config, parcelFacetsPath(query), {
      userId,
      timeoutMs: ANCHOR_TIMEOUT_MS,
    });
    const body = await res.text();
    if (!res.ok) {
      return { ok: false, result: upstreamErrorResult(res.status, body) };
    }
    const outcome = anchorFromFacetsBody(body);
    if (!outcome.anchor) {
      return {
        ok: false,
        result: declaredRefusalResult(
          "near_center_absent",
          "No centre point on file for that parcel to search a radius around.",
          { parcelNodeId: query, anchorRead: outcome.anchorRead },
        ),
      };
    }
    return { ok: true, lat: outcome.anchor.lat, lng: outcome.anchor.lon };
  }

  const res = await cortexFetch(config, "/api/brokerage/v1/place/resolve", {
    method: "POST",
    userId,
    body: JSON.stringify({ address: query }),
  });
  const body = await res.text();
  if (!res.ok) {
    return { ok: false, result: upstreamErrorResult(res.status, body) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, result: upstreamErrorResult(res.status, body) };
  }
  const geocode =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>).geocode
      : undefined;
  const point =
    geocode && typeof geocode === "object" && !Array.isArray(geocode)
      ? (geocode as Record<string, unknown>)
      : undefined;
  const lat = point?.lat;
  const lng = point?.lng;
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    // place/resolve answered 200 with a body this tool cannot read as a
    // coordinate. Declared as an upstream problem (H1), not fabricated as
    // a near-specific refusal: resolve itself made no refusal claim here.
    return { ok: false, result: upstreamErrorResult(res.status, body) };
  }
  return { ok: true, lat, lng };
}

function inputSchemaFor(name: SmartsiteToolName) {
  switch (name) {
    case "find_nearest_parcels":
      return z
        .object({
          parcelNodeId: z.string().min(1).optional(),
          query: z.string().min(1).optional(),
          cap: z.number().int().min(1).max(FIND_NEAREST_CAP_MAX).optional(),
        })
        .strict();
    case "find_parcels":
      // P-106. countyFips and filters are OPTIONAL at the schema and required
      // in the handler, on purpose and for the same reason find_parcel's three
      // modes are: a caller that omits the bound gets a DECLARED refusal naming
      // the problem, not a raw zod validation error. "No geographic bound is
      // refused" is an acceptance item, and a schema-level rejection would make
      // constraint_bound_missing unreachable through this tool.
      return z
        .object({
          countyFips: z
            .string()
            .regex(/^\d{5}$/)
            .optional(),
          filters: z.array(FIND_PARCELS_FILTER).optional(),
          cap: z.number().int().min(1).max(FIND_PARCELS_CAP_MAX).optional(),
          query: z.string().min(1).optional(),
        })
        .strict();
    case "find_parcel":
      // P-91 v3 Q1. query, near, and street are three alternate modes on
      // one tool; exactly one is required, enforced in the handler (not
      // here via .refine()) so a caller gets a declared refusal naming the
      // problem instead of a raw zod validation error. radiusFt carries no
      // local bound: that ceiling is exactly what radius_exceeds_max
      // exists to refuse, and pre-validating it here would make that
      // refusal code unreachable through this tool.
      return z
        .object({
          query: z.string().min(1).optional(),
          near: z
            .object({
              query: z.string().min(1),
              radiusFt: z.number(),
              cap: z.number().int().min(1).max(FIND_PARCEL_NEAR_CAP_MAX).optional(),
            })
            .strict()
            .optional(),
          street: z
            .object({
              query: z.string().min(1),
              cap: z.number().int().min(1).max(FIND_PARCEL_STREET_CAP_MAX).optional(),
              countyFips: z
                .string()
                .regex(/^\d{5}$/)
                .optional(),
            })
            .strict()
            .optional(),
        })
        .strict();
    case "list_my_properties":
      return z.object({}).passthrough();
    case "create_screen":
      return z
        .object({
          name: z.string().optional(),
          queries: z.array(z.string()),
          source: z.enum(CREATE_SCREEN_SOURCES),
        })
        .strict();
    case "add_to_screen":
      return z
        .object({
          screenId: z.string().min(1),
          parcelNodeId: z.string().min(1),
          source: z.enum(SCREEN_ROW_SOURCES),
        })
        .strict();
    case "list_screens":
      return z
        .object({
          screenId: z.string().min(1).optional(),
        })
        .strict();
    case "save_property":
      return z
        .object({
          parcelNodeId: z.string().min(1),
          status: z.enum(CRM_STATUSES).optional(),
          note: z.string().optional(),
          plan: SAVED_PLAN_SCHEMA.optional().describe("The plan placement to keep on the property: keepPlan from place_my_plan, as it was given."),
        })
        .strict();
    case "set_property_status":
      return z
        .object({
          parcelNodeId: z.string().min(1),
          status: z.enum(CRM_STATUSES),
        })
        .strict();
    case "ask_the_map":
      return askTheMapInputSchema();
    case "export_instrument":
      return EXPORT_INSTRUMENT_SCHEMA;
    case "my_account":
      return z.object({}).strict();
    case "place_my_plan":
      return z
        .object({
          parcelNodeId: z.string().min(1).max(60),
          job: z.string().min(1).max(120).optional(),
          file: z.string().min(1).max(200).optional(),
          action: z.enum(PLACE_ACTIONS).optional(),
          label: z.string().max(80).optional(),
          eastFt: z.number().finite().optional(),
          northFt: z.number().finite().optional(),
          turnDeg: z.number().finite().optional(),
          intent: z.string().max(200).optional().describe('Where on the lot, in the user\'s words: "between the existing buildings", "near the road", "behind the house".'),
          // Bounds are checked in executePlaceMyPlan, so a bad size is refused in plain words.
          footprint: PLAN_FOOTPRINT_SCHEMA.optional(),
          ideas: z.array(PLAN_FOOTPRINT_SCHEMA.extend({ label: z.string().max(80) })).max(50).optional().describe("Up to 20 buildings to check against this lot at once; nothing is saved or placed."),
        })
        .strict();
    case "get_site_facts":
      return z
        .object({
          parcelNodeId: z.string().min(1).max(60),
          saveToRoom: z.boolean().optional(),
          job: z.string().min(1).max(120).optional(),
        })
        .strict();
    case "get_smart_site":
      return z.object({
        parcelNodeId: z.union([
          z.string().min(1),
          z.array(z.string().min(1)).min(1).max(SMARTSITE_BATCH_CAP),
        ]),
        depth: z.enum(GET_SMART_SITE_DEPTHS).optional(),
      });
    default:
      return z.object({ parcelNodeId: z.string().min(1) });
  }
}

/** P-91 item 1 plus Wave B writes. Reads keep readOnlyHint true. */
function annotationsFor(name: SmartsiteToolName) {
  if (name === "list_screens") {
    return { readOnlyHint: true };
  }
  if (
    name === "export_instrument" ||
    name === "create_screen" ||
    name === "add_to_screen" ||
    name === "save_property" ||
    name === "set_property_status" ||
    name === "place_my_plan"
  ) {
    return { readOnlyHint: false, destructiveHint: false };
  }
  return { readOnlyHint: true };
}

const APP_BOARD_LINK = {
  type: "resource_link" as const,
  uri: APP_RESOURCE_URI,
  name: "Smart Site board",
  mimeType: APP_MIME,
  description: "Inline Smart Site MCP App (map, screening board, or parcel panel).",
};

function cardViewFromResultContent(content: HandlerResult["content"]): CardView | null {
  const first = content[0];
  if (!first || first.type !== "text") return null;
  try {
    const data = JSON.parse(first.text) as Record<string, unknown>;
    if (typeof data.cardContract === "string") return data.cardContract as CardView;
  } catch {
    return null;
  }
  return null;
}

function enrichAppToolJsonText(
  toolName: SmartsiteToolName,
  text: string,
  host?: McpRenderHostKey,
  drawsCard = false,
): HandlerResult {
  let view: CardView = "none";
  try {
    view = cardViewFromToolPayload(toolName, JSON.parse(text) as Record<string, unknown>);
  } catch {
    view = toolName === "create_screen" || toolName === "list_screens" ? "screen-board" : "none";
  }
  // One card: a text-only tool opens no panel, so there is no map intent to record.
  if (!drawsCard && propertyCardV2Enabled() && ONE_CARD_TEXT_TOOLS.includes(toolName)) {
    return { content: [{ type: "text" as const, text: textOnlyResultText(text) }], isError: false };
  }
  const correlationId = host
    ? recordToolMapIntent(
        host,
        toolName,
        view,
        view === "none" ? "card_contract_none" : "ok",
      )
    : null;
  const withReport = injectMapRenderReportFields(text, correlationId);
  const { text: enriched } = injectCardContract(withReport, view);
  return { content: [{ type: "text" as const, text: enriched }], isError: false };
}

type HandlerResult = ToolResult & {
  /**
   * P-243: set only by a handler branch that has already composed its own
   * prose from the vocabulary (never raw tokens a model would need this
   * glossary to translate). Internal to this module -- stripped below,
   * never reaches the wire. Every OTHER tool, and every other branch of
   * get_smart_site (stub, batch, error, not-implemented, refused), is
   * unaffected: this flag is opt-in per result, not per tool.
   */
  skipStandingVocab?: boolean;
};
type ToolHandler = (args: Record<string, unknown>) => Promise<HandlerResult>;

/**
 * The ~10,000-character vocabulary block goes only on the property reads whose results carry raw state and refusal
 * tokens. Every other tool leaves it off; it stays readable at any time as the vocabulary resource.
 */
const STANDING_VOCAB_TOOLS: readonly SmartsiteToolName[] = ["get_smart_site", "find_parcels", "find_nearest_parcels"];
/** File and data-document results open no board. */
const NO_BOARD_TOOLS: readonly SmartsiteToolName[] = ["export_instrument", "get_site_facts"];
/**
 * Tools whose content[0] is a document that carries a sha256 of itself (site-facts/1). Nothing after the handler may
 * touch it: the host-tier shaping and the customer-wording pass rewrote and dropped fields (source, method, reason)
 * after the hash was made, so no copy an AI received could pass the check (Hauska, 12-27).
 */
const VERBATIM_DOCUMENT_TOOLS: readonly SmartsiteToolName[] = ["get_site_facts"];

/** content[0] is a site-facts/1 document (a declared miss or credit notice is not, and keeps its plain wording). */
function isSelfHashedDocument(result: ToolResult): boolean {
  const first = result.content[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") return false;
  try {
    const doc = JSON.parse(first.text) as { schema?: unknown; sha256?: unknown };
    return doc.schema === "site-facts/1" && typeof doc.sha256 === "string";
  } catch {
    return false;
  }
}

/**
 * V2 (P-91 v3), payload half, standing-block leg. Every tool result gets
 * one extra content entry: the vocabulary lookup block, byte-identical on
 * every call. content[0] — the tool's own JSON — is never touched or
 * reordered, so every existing caller that reads content[0] sees exactly
 * what it saw before this wrapper existed; this is purely additive.
 *
 * P-243 amendment: a result may opt out via skipStandingVocab when its own
 * content[0] is already composed prose, not raw tokens.
 */
function attachStandingVocabBlock(
  toolName: SmartsiteToolName,
  handler: ToolHandler,
  textOnly = false,
): ToolHandler {
  return async (args) => {
    const auth = requireAuthContext();
    const hostSession = hostSessionFromAuth(auth);
    const { skipStandingVocab: composed, ...handled } = await handler(args);
    const skipBoard = composed || NO_BOARD_TOOLS.includes(toolName);
    const result = applyCreditRefusalWording(handled);
    if (VERBATIM_DOCUMENT_TOOLS.includes(toolName) && !result.isError && isSelfHashedDocument(result)) {
      // The document goes out as the handler built it; structuredContent is only read from it, never written back.
      return ensureStructuredContent(result);
    }
    let shaped = result;
    // The vocabulary block explains result tokens; an error result has none (fix register B4).
    if (!skipBoard && !result.isError) {
      const withVocab = STANDING_VOCAB_TOOLS.includes(toolName)
        ? { ...shaped, content: [...shaped.content, STANDING_VOCAB_CONTENT_PART] }
        : shaped;
      const view = cardViewFromResultContent(withVocab.content);
      if (!textOnly && view && view !== "none" && hostSession.uiCapable) {
        shaped = { ...withVocab, content: [...withVocab.content, APP_BOARD_LINK] };
      } else {
        shaped = withVocab;
      }
    }
    // ChatGPT would ask the user to approve "materializing" a resource_link as a file attachment.
    // It binds the card from the tool's openai/outputTemplate, so it gets no link in the result.
    const tiered = applyHostTierToResult(toolName, shaped, hostSession, auth.userId);
    const forHost = isOpenAiHost(hostSession) || auth.openAiRequest === true
      ? { ...tiered, content: tiered.content.filter((part) => part.type !== "resource_link") }
      : tiered;
    // Codes stay in structuredContent; the text the assistant reads carries one plain sentence.
    const finished = plainifyResult(ensureStructuredContent(forHost, [STANDING_VOCAB_CONTENT_PART.text]));
    // The AI's text drops boundary shapes; structuredContent, which the cards draw from, keeps them.
    return toolName === "get_smart_site" ? trimModelText(withReadId(finished), hostSession.clientName) : finished;
  };
}

type BriefSection = {
  id?: string;
  title?: string;
  data?: Record<string, unknown> | null;
  citations?: Array<{ url?: string }>;
  citationsDegraded?: boolean;
  disposition?: string;
  dispositionDisplayText?: string;
  reason?: string;
  agentGuidance?: string;
};

function mono(value: unknown): string {
  return "`" + String(value) + "`";
}

/** Citation column: never invents a link where citationsDegraded is true (falsifier 3). */
function citationText(section: BriefSection): string {
  if (section.citationsDegraded) return "No citation link on this read";
  const url = section.citations?.[0]?.url;
  return url ? url : "no citation on record";
}

function briefSectionRow(section: BriefSection): string {
  const value = briefSectionValue(section);
  const disposition = section.dispositionDisplayText ?? section.disposition ?? "unknown";
  const note =
    section.disposition === "present"
      ? citationText(section)
      : (customerBriefReason(section.reason ?? null) ?? disposition);
  return `| ${section.title ?? section.id ?? "?"} | ${value} | ${disposition} | ${note} |`;
}

function briefSectionValue(section: BriefSection): string {
  if (section.disposition !== "present" || !section.data) return "—";
  const d = section.data;
  switch (section.id) {
    case "zoning":
      return withZoningDate(mono(d.district ?? "?"), d);
    case "setbacks-envelope":
      /* Nick 12-23: no setbacks on record. Say so plainly; never print empty dashes as if a table existed. */
      if (d.envelopeBasis === "whole_lot_no_setbacks_on_record") {
        return "Whole lot: no setbacks on record. Setback check: not judged. " + (typeof d.envelopeNote === "string" && d.envelopeNote ? d.envelopeNote : "No setbacks are on record for this parcel; the envelope is the whole lot.");
      }
      return mono(`${d.frontFt ?? "-"}/${d.sideFt ?? "-"}/${d.rearFt ?? "-"}/${d.cornerFt ?? "-"} ft (F/S/R/C)`);
    case "flood":
      return mono(`${d.floodZone ?? "?"}${d.floodway ? " (floodway)" : ""}`);
    case "land-use":
      return mono(landUseCustomerName(d) ?? "Not on record");
    default:
      return mono(JSON.stringify(d));
  }
}

/**
 * P-243. Replaces get_smart_site's single-node content[0] -- previously the
 * entire raw JSON record (measured 2026-09-16 on 48021:34137: 31,826 bytes
 * across two content parts) -- with a short plain-language paragraph plus a
 * compact cited-value table, per the Claude-view design of record. The FULL
 * record moves to structuredContent, unchanged, so nothing the panel needs
 * (geometry, edges, footprint, every *Fact rail) is dropped -- it is
 * relocated, not deleted. **P-399 amendment (2026-09-21):** "moved to
 * structuredContent" turned out to be the defect, not the design. Measured on
 * the wire, the record existed ONLY in structuredContent while content[0]
 * asserted it was attached; a consumer that renders content parts and does not
 * read structuredContent got the claim and no record. structuredContent is
 * unchanged and still carries it, but the record is now ALSO emitted as
 * content[1] -- see the note at the return.
 * A resource_link to the app board tells any
 * spec-compliant client that a panel exists for this result, which is the
 * literal gap the dispatch measured (no content-array reference to
 * ui://smartsite/app-p562.html anywhere). skipStandingVocab is set because
 * this content[0] is now server-composed prose, not raw tokens a model
 * needs the glossary to translate -- the vocabulary resource remains
 * registered and fetchable, and every other tool keeps inlining it.
 *
 * Deliberately NOT rendered in the table (see CP1 _inbox/2026-09-16_p243-*
 * and the close): ownerFact (P-220 is a separate gated concern, out of
 * scope here) and valueHistoryFact's dollar figures (the same call's own
 * cadRoll refuses those dollar categories as lookup-gated for this caller;
 * rendering valueHistoryFact's unrestricted figures in the new shaped
 * surface would launder that inconsistency rather than report it). Both
 * remain fully present in structuredContent, untouched.
 */
type ExistingBuildings = ReturnType<typeof existingBuildingsFor>;

/** How long a full read waits for the building outlines before it goes without them. */
const BUILDINGS_WAIT_MS = 4_000;

/** The plan-context read, bounded: a slow or failed one never holds up or breaks the full read. */
async function buildingsRead(config: Parameters<typeof readPlanContext>[0], userId: string, parcelNodeId: string) {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), BUILDINGS_WAIT_MS)));
  try {
    return await Promise.race([readPlanContext(config, userId, parcelNodeId).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

function framedRingOf(data: Record<string, unknown>): { lat: number; lon: number } | null {
  const draw = data.draw as { frame?: { anchor?: { lat?: unknown; lon?: unknown } }; ring?: unknown } | undefined;
  const at = draw?.frame?.anchor ?? (data.anchor as { lat?: unknown; lon?: unknown } | undefined);
  return Array.isArray(draw?.ring) && typeof at?.lat === "number" && typeof at?.lon === "number" ? { lat: at.lat, lon: at.lon } : null;
}

function hasFramedRing(text: string): boolean {
  try {
    return framedRingOf(JSON.parse(text) as Record<string, unknown>) !== null;
  } catch {
    return false;
  }
}

/**
 * Adds the existing building outlines to a single full read, in the frame of its own lot ring. The record's own footprint word
 * is replaced only where it says there is none and the footprint map, which plan fit checks against, has outlines.
 */
export function attachExistingBuildings(text: string, context: Awaited<ReturnType<typeof readPlanContext>>): string {
  if (!context) return text;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return text;
  }
  const at = framedRingOf(data);
  if (!at) return text;
  const found = existingBuildingsFor(context, at);
  data.existingBuildings = found;
  const facts = data.facts as Record<string, { state?: unknown }> | undefined;
  if (facts?.buildingFootprint && found.state === "present" && facts.buildingFootprint.state !== "value") {
    facts.buildingFootprint = {
      state: "value",
      value: { count: found.count },
      words: `${found.count} building outline${found.count === 1 ? "" : "s"} in the building footprint map; see existingBuildings.`,
      source: { adapter: found.source, vintage: found.vintage },
    } as { state: string };
  }
  return JSON.stringify(data);
}

export function shapeSmartSiteNodeResult(rawText: string, opts: { textOnly?: boolean } = {}): HandlerResult {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    // Defensive only: normalizeGetSmartSiteResponseText/attachAnchorToResponseText
    // are expected to always hand back valid JSON. Fail closed to the raw
    // text rather than throwing, and skip shaping rather than guess.
    return { content: [{ type: "text" as const, text: rawText }], isError: false };
  }

  const draw = (data.draw ?? {}) as Record<string, unknown>;
  const onRecord = (data.onRecord ?? {}) as Record<string, unknown>;
  const cityLimits = data.cityLimitsFact as Record<string, unknown> | undefined;
  const structural = data.structuralFact as Record<string, unknown> | undefined;
  const pipeline = data.pipelineFact as Record<string, unknown> | undefined;
  const overlays = (draw.overlays ?? []) as Array<Record<string, unknown>>;
  const pipelineOverlay = overlays.find((o) => o.id === "pipeline");
  const sections = ((data.brief as Record<string, unknown> | undefined)?.sections ??
    []) as BriefSection[];

  const label =
    (typeof draw.label === "string" ? draw.label.replace(/\s+,/, ",").trim() : null) ??
    (onRecord.apn ? `parcel APN ${onRecord.apn}` : "this parcel");
  const acreage = (onRecord.acreage as Record<string, unknown> | undefined)?.value;
  const countyName = onRecord.countyName;
  const zoningSection = sections.find((s) => s.id === "zoning");
  const zoningDistrict =
    zoningSection?.disposition === "present" && zoningSection.data?.district
      ? withZoningDate(zoningSection.data.district as string, zoningSection.data)
      : null;

  const proseParts: string[] = [];
  proseParts.push(
    `${label}${countyName ? `, ${countyName} County` : ""}${
      typeof acreage === "number" ? `, ${acreage} acres` : ""
    }${zoningDistrict ? `, zoned ${zoningDistrict}` : ""}.`,
  );
  if (cityLimits?.status) {
    proseParts.push(
      `${cityLimits.status === "incorporated" ? "Inside" : "Outside"} city limits${
        cityLimits.cityName ? ` (${cityLimits.cityName})` : ""
      }.`,
    );
  }
  if (structural?.yearBuilt) {
    proseParts.push(`Structure on record from ${structural.yearBuilt}.`);
  }
  const home = data.homeScore as HomeScore | undefined;
  const existing = data.existingBuildings as ExistingBuildings | undefined;
  if (existing?.state === "present") {
    proseParts.push(
      `${existing.count} existing building outline${existing.count === 1 ? "" : "s"} on record (${existing.source ?? "building footprint map"}${existing.vintage ? `, ${existing.vintage}` : ""}), in existingBuildings, in feet on the same frame as the lot outline.`,
    );
  }
  if (home) {
    proseParts.push(`${home.headline ? `${home.headline}.` : home.reasons[0]} ${home.disclaimer}`);
  }
  const degradedCount = sections.filter((s) => s.citationsDegraded).length;
  const unreadCount = sections.filter((s) => s.disposition && s.disposition !== "present").length;
  if (degradedCount || unreadCount) {
    proseParts.push(
      `${degradedCount ? `${degradedCount} section(s) below carry a degraded citation (source exists, no verifiable link).` : ""} ${
        unreadCount ? `${unreadCount} section(s) were not read or are absent on this call.` : ""
      }`.trim(),
    );
  }

  const rows: string[] = [
    "| Rail | Value | Disposition | Citation / note |",
    "| --- | --- | --- | --- |",
    ...sections.map(briefSectionRow),
  ];
  if (cityLimits) {
    rows.push(
      `| City limits | ${mono(cityLimits.status ?? "unknown")} | ${cityLimits.status ? "Present" : "unknown"} | ${cityLimits.basis ?? "no citation on record"} |`,
    );
  }
  if (structural?.yearBuilt) {
    rows.push(`| Year built | ${mono(structural.yearBuilt)} | Present | ${structural.source ?? "cad_property"} |`);
  }
  if (pipeline) {
    // P-217, not fixed here: the structured fact and its own map overlay
    // disagree on confidence. Both halves render; neither is collapsed into
    // the other (dispatch known trap, reproduced live 2026-09-16).
    rows.push(
      `| Pipeline (staged RRC data) | ${mono(pipeline.nearPipeline === false ? "no pipeline within ~500 ft" : "present nearby")} | ${pipeline.state ?? "unknown"} | source vintage ${pipeline.sourceVintage ?? "unknown"} |`,
    );
    if (pipelineOverlay) {
      rows.push(
        `| Pipeline (map confidence) | ${mono(pipelineOverlay.state ?? "unknown")} | ${pipelineOverlay.state === "unknown" ? "Not a finding either way" : String(pipelineOverlay.state)} | ${pipelineOverlay.reason ?? pipelineOverlay.reasonDisplayText ?? "-"} |`,
      );
    }
  }

  const summary = `${proseParts.join(" ")}\n\n${rows.join("\n")}\n\nThe full record and geometry summarised above follow in this same result, so this summary stands in for nothing.`;
  const notRepeated = " Owner data and county tax-assessed dollar figures are not repeated in this table (see the record for entitled callers).";
  const text = opts.textOnly
    ? `${summary}${notRepeated}\n\n${TEXT_ONLY_CARD_CONTRACT}`
    : appendCardContractProse(
        `${summary} The interactive Smart Site panel is referenced by a resource link when the host renders MCP Apps.${notRepeated}`,
        "single-parcel",
      );

  // P-399. The record, in the channel every client reads.
  //
  // Measured on the wire 2026-09-21 (_inbox/2026-09-21_p399_wireread_surface_probe.json,
  // 7 get_smart_site calls at depth node, all identical in shape): content was
  // exactly ["text", "resource_link"] and the record existed ONLY in
  // structuredContent. A consumer that surfaces content parts without reading
  // structuredContent -- the widget-capable path -- therefore received the
  // summary above and no record, while that summary asserted the record was
  // attached. `structuredContent` is a field a host may simply not read; `content`
  // is the part every MCP client renders. So the record travels in both: it is
  // relocated nowhere, duplicated, and the sentence above describes only what is
  // actually present in this array.
  //
  // Appended as content[1], not content[0]: content[0] is the Claude-view prose
  // P-243 designed and callers/tests read the first text part, so the record is
  // added after it and no existing reader of content[0] changes behaviour.
  const recordPart = { type: "text" as const, text: rawText };

  return {
    content: [
      { type: "text" as const, text },
      recordPart,
      ...(opts.textOnly
        ? []
        : [
            {
              type: "resource_link" as const,
              uri: APP_RESOURCE_URI,
              name: "Smart Site board",
              mimeType: APP_MIME,
              description: "Interactive parcel panel: map, boundary, and buildable envelope for this read.",
            },
          ]),
    ],
    structuredContent: data,
    isError: false,
    skipStandingVocab: true,
  };
}

/** How long placement waits on a terrain model that is still being built. */
const PLAN_TERRAIN_WAIT_MS = 8_000;

/** The parcel's address from the free lookup (find_parcel's own path), or null. Never blocks a save. */
async function lookupParcelAddress(config: CortexClientConfig, userId: string, parcelNodeId: string): Promise<string | null> {
  try {
    const res = await cortexFetch(config, `/api/brokerage/v1/place/situs-search?q=${encodeURIComponent(parcelNodeId)}`, { userId });
    if (!res.ok) return null;
    const { hits } = JSON.parse(await res.text()) as { hits?: Array<Record<string, unknown>> };
    const hit = hits?.find((h) => h?.parcelNodeId === parcelNodeId);
    for (const value of [hit?.situsAddress, hit?.label]) {
      if (typeof value !== "string") continue;
      const address = value.replace(/\s+,/g, ",").replace(/\s+/g, " ").trim().slice(0, 120);
      if (address && address !== parcelNodeId && !isPunctuationOnlySitusLabel(address)) return address;
    }
    return null;
  } catch {
    return null;
  }
}

/** save_property's answer: the saved row, its name, and the plan that was kept with it. */
function savedPropertyText(text: string, address: string | null, plan: SavedPlan | undefined): string {
  let saved: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
    saved = parsed as Record<string, unknown>;
  } catch {
    return text;
  }
  const { label: planLabel, widthFt, depthFt, eastFt, northFt, turnDeg } = plan ?? {};
  return JSON.stringify({
    ...saved,
    label: saved.label ?? address,
    ...(plan ? { planKept: true, plan: { label: planLabel, widthFt, depthFt, eastFt, northFt, turnDeg } } : {}),
  });
}

export type PlanCardPayload = (lookup: Record<string, unknown>, parcelId: string) => Promise<object>;

export function registerTools(server: McpServer, opts: { planCardPayload?: PlanCardPayload } = {}): void {
  registerMcpApp(server);
  registerVocabularyResource(server);
  registerSmartsitePrompts(server as unknown as Parameters<typeof registerSmartsitePrompts>[0]);
  // Demo card for the ICC plan review preview; registers nothing unless the
  // caller's email is in PLAN_REVIEW_PREVIEW_EMAILS.
  registerPlanReviewPreview(server as unknown as Parameters<typeof registerPlanReviewPreview>[0]);
  const oneCard = propertyCardV2Enabled();
  for (const tool of SMARTSITE_MCP_TOOLS) {
    // Parked tools are not listed (operator, 2026-10-05). See LISTED_TOOLS.
    if (tool.readiness === "blocked") continue;
    if (oneCard && tool.name === "place_my_plan" && opts.planCardPayload) {
      registerPlanCardTool(server, tool, opts.planCardPayload);
      continue;
    }
    const textOnly = oneCard && ONE_CARD_TEXT_TOOLS.includes(tool.name);
    const listTool = oneCard ? LIST_CARD_TOOLS.find((n) => n === tool.name) : undefined;
    const uiMeta = textOnly ? undefined : listTool ? LIST_CARD_META : appMetaFor(tool.name);
    const handler = attachStandingVocabBlock(tool.name, (args: Record<string, unknown>) => runSmartsiteTool(tool.name, args), textOnly);
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: textOnly ? textOnlyDescription(tool.name, tool.description) : listTool ? listDescription(tool.description) : tool.description,
        inputSchema: inputSchemaFor(tool.name),
        annotations: annotationsFor(tool.name),
        ...(uiMeta ? { _meta: uiMeta } : {}),
      },
      listTool ? withListCard(listTool, handler) : handler,
    );
  }
  if (oneCard) registerCompareTool(server);
}

/** The keys of place_my_plan's answer the AI reads; the rest of it (the lot drawing) goes to the card. */
const PLAN_MODEL_KEYS = ["planFitNote", "fit", "spot", "buildingCount", "existingBuildings", "nearestBuildingFt", "nearestLotLineFt", "candidates", "buildingsFrom", "keepPlan", "saveOffer", "placed", "kept", "planIdeas", "answerGuidance"] as const;

export function planModelText(out: Record<string, unknown>, parcelId: string, card?: object): string {
  const shown = card as Partial<CardV2Payload> | undefined;
  const property = shown?.parcel
    ? { address: shown.parcel.address, acres: shown.parcel.acres, zoning: shown.parcel.zoning, floodZone: shown.flood?.zone ?? null, summary: shown.summary }
    : null;
  const building = out.proposedBuilding as Record<string, unknown> | undefined;
  const { ringFt: _r, attachments, ...words } = building ?? {};
  return JSON.stringify({
    status: "ok",
    parcelId,
    ...(property ? { property } : {}),
    ...(building
      ? { proposedBuilding: { ...words, ...(Array.isArray(attachments) ? { attachments: attachments.map((a: { label?: unknown }) => ({ label: a.label })) } : {}) } }
      : {}),
    ...Object.fromEntries(PLAN_MODEL_KEYS.filter((k) => out[k] !== undefined).map((k) => [k, out[k]])),
  });
}

/** place_my_plan on the one property card: the card open_property draws, with the plan on it. Same run, same (no) charge. */
function registerPlanCardTool(server: McpServer, tool: (typeof SMARTSITE_MCP_TOOLS)[number], payload: PlanCardPayload): void {
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: inputSchemaFor(tool.name),
      annotations: annotationsFor(tool.name),
      _meta: { ui: { resourceUri: PROPERTY_CARD_V2_URI }, "openai/outputTemplate": PROPERTY_CARD_V2_URI },
    },
    async (args: Record<string, unknown>) => {
      // webFree: placing is free, and on the web the card calls it itself.
      const result = (await runSmartsiteTool(tool.name, args, { drawsPlan: true, webFree: true })) as PlaceResult;
      const { planCard, ...plain } = result;
      // A refusal: its plain sentence, which the card shows and the AI reads.
      if (!planCard) return ensureStructuredContent(applyCreditRefusalWording(plain));
      const out = JSON.parse(plain.content[0]?.type === "text" ? plain.content[0].text : "{}") as Record<string, unknown>;
      const card = await payload(planCard.lookup, planCard.view.parcelId);
      return {
        content: [{ type: "text" as const, text: planModelText(out, planCard.view.parcelId, card) }],
        structuredContent: { ...card, plan: planCard.view } as Record<string, unknown>,
        isError: false,
      };
    },
  );
}

/** The list tools draw on card v2 (the list view), which may call open_property and list_screens from inside ChatGPT. */
const LIST_CARD_META = {
  ui: { resourceUri: PROPERTY_CARD_V2_URI },
  "openai/outputTemplate": PROPERTY_CARD_V2_URI,
  "openai/widgetAccessible": true,
};

function listDescription(description: string): string {
  return description.replace("the card shows them as a grid", "the card lists them");
}

function withListCard(tool: ListCardTool, handler: ToolHandler): ToolHandler {
  return async (args) => attachListCard(tool, await handler(args), PROPERTY_CARD_V2_URI);
}

/**
 * compare_parcels IS get_smart_site on a list: the same run, so the same charge, 30-day re-read, give-back and result
 * shaping (hence the "get_smart_site" name below). It keeps the compare grid, and its text is a short table (property-card-v2/list.ts).
 */
function registerCompareTool(server: McpServer): void {
  const run = withListCard(
    "compare_parcels",
    attachStandingVocabBlock("get_smart_site", (args: Record<string, unknown>) =>
      runSmartsiteTool(
        "get_smart_site",
        // Never the paid full read by default (QA 12-30): a short list would otherwise get it from get_smart_site's own default.
        { parcelNodeId: args.parcelNodeIds, depth: args.depth ?? "stub" },
        { drawsCard: true },
      ),
    ),
  );
  server.registerTool(
    COMPARE_TOOL.name,
    {
      title: COMPARE_TOOL.title,
      description: COMPARE_TOOL.description,
      inputSchema: z
        .object({
          parcelNodeIds: z.array(z.string().min(1)).min(2).max(SMARTSITE_BATCH_CAP),
          depth: z.enum(["stub", "node"]).optional(),
        })
        .strict(),
      annotations: annotationsFor("get_smart_site"),
      _meta: LIST_CARD_META,
    },
    async (args: Record<string, unknown>) => compareAsTable(await run(args)),
  );
}

/**
 * One tool call: format checks, the charge, the run, the give-back on failure. Exported so the property card v2
 * tools (property-card-v2/live.ts) run the SAME path, with the same charge, as the tool of the same name.
 * Needs the request's auth context.
 */
export async function runSmartsiteTool(
  toolName: SmartsiteToolName,
  args: Record<string, unknown>,
  opts: { drawsCard?: boolean; drawsPlan?: boolean; webFree?: boolean } = {},
): Promise<HandlerResult> {
  const tool = { name: toolName };
  const auth = requireAuthContext();
  // Credits: charge the priced action BEFORE it runs (one ledger, one
  // catalog with the web). A refusal is the out-of-credit / add-a-card
  // message and nothing runs; a call that fails is given back below.
  // A format the kind does not have is refused before anything is charged.
  if (tool.name === "export_instrument") {
    const askedKind = normalizeExportKind((args as { kind?: unknown }).kind);
    if (askedKind) {
      const asked = resolveExportFormat(askedKind, (args as { format?: unknown }).format);
      if (!asked.ok) return asked.result;
    }
    // A building (set by the with-building path, never by the public schema) is checked before anything is charged:
    // only a site plan and a flood study can draw one, and it must be a usable outline.
    if ((args as { with_building?: unknown }).with_building === true) {
      const job = (args as { job?: unknown }).job;
      const placed = await placedBuildingForExport(
        askedKind,
        String((args as { parcelNodeId?: unknown }).parcelNodeId ?? "").trim(),
        auth.userId,
        typeof job === "string" ? job : undefined,
      );
      if (!placed.ok) return placed.result;
      (args as { proposedBuilding?: unknown }).proposedBuilding = placed.building;
    }
    delete (args as { with_building?: unknown }).with_building;
    delete (args as { job?: unknown }).job;
    const refused = refuseUnusableBuilding(askedKind, (args as { proposedBuilding?: unknown }).proposedBuilding);
    if (refused) return refused;
  }
  // On the web, browsing is free and studies are paid (Nick). The card's browsing handlers pass webFree; it means
  // nothing for any other caller.
  const charged: BeginCharge =
    opts.webFree && auth.authVia === "web-assertion"
      ? { ok: true, charge: { refs: [], lookupPaid: false, paidParcels: [] } }
      : await beginToolCharge({ userId: auth.userId, devRole: auth.devRole === true, tool: tool.name, args });
  if (!charged.ok) return charged.result;
  const entitlement = snapshotFromAuth(auth, charged.charge.lookupPaid);

  const run = async (): Promise<ToolResult | undefined> => {
  switch (tool.name) {
    case "find_nearest_parcels": {
      const { parcelNodeId, query, cap } = args as {
        parcelNodeId?: string;
        query?: string;
        cap?: number;
      };
      const givenId = parcelNodeId?.trim() ?? "";
      const givenQuery = query?.trim() ?? "";
      if (!givenId && !givenQuery) {
        return declaredRefusalResult(
          "nearest_invalid_node",
          "Give parcelNodeId or query (the subject address or parcel you want neighbours for).",
        );
      }
      return withCortex(async (config) => {
        let subject = givenId;
        if (!subject && givenQuery) {
          if (/^\d{5}:\S+/.test(givenQuery)) {
            subject = givenQuery;
          } else {
            const resolved = await resolveNearestSubjectFromQuery(
              config,
              auth.userId,
              givenQuery,
            );
            if (!resolved.ok) return resolved.result;
            subject = resolved.parcelNodeId;
          }
        }
        const payload: { parcelNodeId: string; cap?: number } = {
          parcelNodeId: subject,
        };
        // Default 8 keeps the result well under the host's size cap (UX review 2026-10-05).
        payload.cap = cap ?? 8;
        const res = await cortexFetch(
          config,
          `/api/property-explorer/v1/research/nearest-parcels`,
          {
            method: "POST",
            userId: auth.userId,
            body: JSON.stringify(payload),
          },
        );
        const body = await res.text();
        if (!res.ok) {
          if (res.status === 422 || res.status === 404) {
            const refusal =
              declarePlaceSearchRefusal(body) ??
              declareNearestParcelsServeRefusal(body);
            if (refusal) {
              return {
                content: [{ type: "text" as const, text: JSON.stringify(refusal) }],
                isError: true,
              };
            }
          }
          const declared = mapGetSmartSiteNonOk(res.status, body, [subject]);
          if (declared !== null) {
            return {
              content: [{ type: "text" as const, text: declared }],
              isError: false,
            };
          }
          return upstreamErrorResult(res.status, body);
        }
        const host = hostKeyFromAuth();
        const wired = await wireFindNearestParcelsForMap(
          config,
          auth.userId,
          body,
          false,
        );
        return enrichAppToolJsonText("find_nearest_parcels", wired, host);
      });
    }
    case "find_parcels": {
      const { countyFips, filters, cap, query } = args as {
        countyFips?: string;
        filters?: unknown[];
        cap?: number;
        query?: string;
      };
      // Both bound checks are DECLARED refusals rather than schema
      // rejections, so a caller that omits either gets a reason token
      // and a sentence instead of a zod dump. Refusing here also keeps
      // a bound-less call off the wire entirely.
      if (!countyFips) {
        return declaredRefusalResult(
          "constraint_bound_missing",
          "A county is required. Give countyFips; there is no statewide constraint search.",
        );
      }
      if (!filters || filters.length === 0) {
        return declaredRefusalResult(
          "constraint_filters_missing",
          "At least one filter is required. A county with no filter is not a search.",
        );
      }
      return withCortex(async (config) => {
        const qs = new URLSearchParams({
          countyFips,
          filters: JSON.stringify(filters),
        });
        if (cap !== undefined) qs.set("cap", String(cap));
        if (query !== undefined) qs.set("q", query);
        const res = await cortexFetch(
          config,
          `/api/brokerage/v1/place/constraint-search?${qs.toString()}`,
          { userId: auth.userId },
        );
        const body = await res.text();
        if (!res.ok) {
          if (res.status === 422) {
            const refusal = declarePlaceSearchRefusal(body);
            if (refusal) {
              return {
                content: [
                  { type: "text" as const, text: JSON.stringify(refusal) },
                ],
                isError: true,
              };
            }
          }
          return upstreamErrorResult(res.status, body);
        }
        // 200: matched, excluded, notEvaluated, countingRule,
        // unmeasuredPctByRail and projection pass through VERBATIM. All
        // three sets are fields cortex already put on the wire, and this
        // tool must not strip, merge, or reorder any of them: a response
        // carrying only `matched` is the defect this card exists to
        // prevent.
        const host = hostKeyFromAuth();
        const canSeeOwner = canSeePaidLookup(entitlement);
        const wired = await wireFindParcelsForMap(config, auth.userId, body, canSeeOwner);
        let view: CardView = "single-parcel";
        try {
          view = cardViewFromToolPayload(
            "find_parcels",
            JSON.parse(wired) as Record<string, unknown>,
          );
        } catch {
          view = "none";
        }
        return enrichAppToolJsonText("find_parcels", wired, host);
      });
    }
    case "find_parcel": {
      const { query, near, street } = args as {
        query?: string;
        near?: { query: string; radiusFt: number; cap?: number };
        street?: { query: string; cap?: number; countyFips?: string };
      };
      const modesGiven = [query, near, street].filter(
        (v) => v !== undefined,
      ).length;
      if (modesGiven === 0) {
        return declaredRefusalResult(
          "find_parcel_mode_missing",
          "Provide one of query, near, or street.",
        );
      }
      if (modesGiven > 1) {
        return declaredRefusalResult(
          "find_parcel_mode_ambiguous",
          "Provide exactly one of query, near, or street, not more than one.",
        );
      }

      if (near !== undefined) {
        return withCortex(async (config) => {
          const center = await resolveNearCenterPoint(
            config,
            near.query,
            auth.userId,
          );
          if (!center.ok) return center.result;
          const qs = new URLSearchParams({
            lat: String(center.lat),
            lng: String(center.lng),
            radiusFt: String(near.radiusFt),
          });
          if (near.cap !== undefined) qs.set("cap", String(near.cap));
          const res = await cortexFetch(
            config,
            `/api/brokerage/v1/place/radius-search?${qs.toString()}`,
            { userId: auth.userId },
          );
          const body = await res.text();
          if (!res.ok) {
            if (res.status === 422) {
              const refusal = declarePlaceSearchRefusal(body);
              if (refusal) {
                return {
                  content: [
                    { type: "text" as const, text: JSON.stringify(refusal) },
                  ],
                  isError: true,
                };
              }
            }
            return upstreamErrorResult(res.status, body);
          }
          // 200: cap, received, truncated, radiusFt, hits pass through
          // verbatim. Truncation is a field cortex already puts on
          // the wire; this tool must not strip it.
          const host = hostKeyFromAuth();
          const canSeeOwner = canSeePaidLookup(entitlement);
          const wired = await wireFindParcelForMap(config, auth.userId, body, canSeeOwner);
          let view: CardView = "single-parcel";
          try {
            view = cardViewFromToolPayload(
              "find_parcel",
              JSON.parse(wired) as Record<string, unknown>,
            );
          } catch {
            view = "none";
          }
          return enrichAppToolJsonText("find_parcel", wired, host);
        });
      }

      if (street !== undefined) {
        return withCortex(async (config) => {
          const qs = new URLSearchParams({ q: street.query });
          if (street.cap !== undefined) qs.set("cap", String(street.cap));
          if (street.countyFips !== undefined) {
            qs.set("countyFips", street.countyFips);
          }
          const res = await cortexFetch(
            config,
            `/api/brokerage/v1/place/street-search?${qs.toString()}`,
            { userId: auth.userId, timeoutMs: 45_000 },
          );
          const body = await res.text();
          if (!res.ok) {
            if (res.status === 422) {
              const refusal = declarePlaceSearchRefusal(body);
              if (refusal) {
                return {
                  content: [
                    { type: "text" as const, text: JSON.stringify(refusal) },
                  ],
                  isError: true,
                };
              }
            }
            return upstreamErrorResult(res.status, body);
          }
          // 200: cap, received, truncated, hits pass through verbatim.
          const host = hostKeyFromAuth();
          const canSeeOwner = canSeePaidLookup(entitlement);
          const wired = await wireFindParcelForMap(config, auth.userId, body, canSeeOwner);
          let view: CardView = "single-parcel";
          try {
            view = cardViewFromToolPayload(
              "find_parcel",
              JSON.parse(wired) as Record<string, unknown>,
            );
          } catch {
            view = "none";
          }
          return enrichAppToolJsonText("find_parcel", wired, host);
        });
      }

      if (typeof query !== "string") {
        // Unreachable given the modesGiven checks above (near and
        // street are both undefined on this path), kept so `query`
        // is narrowed to `string` below without a non-null assertion.
        return declaredRefusalResult(
          "find_parcel_mode_missing",
          "Provide one of query, near, or street.",
        );
      }
      return withCortex(async (config) => {
        const res = await cortexFetch(
          config,
          `/api/brokerage/v1/place/situs-search?q=${encodeURIComponent(query)}`,
          { userId: auth.userId },
        );
        const body = await res.text();
        if (!res.ok) return upstreamErrorResult(res.status, body);
        const split = findParcelBodyWithLookupContext(splitFindParcelHits(body), query);
        const host = hostKeyFromAuth();
        const canSeeOwner = canSeePaidLookup(entitlement);
        // The free lookup carries no acreage; the public card does. Read beside the map wire.
        const sole = soleHitWithoutAcres(split);
        const [mapped, acres] = await Promise.all([
          wireFindParcelForMap(config, auth.userId, split, canSeeOwner),
          sole ? publicAcres(sole) : null,
        ]);
        const wired = withHitAcres(mapped, sole, acres);
        let view: CardView = "single-parcel";
        try {
          view = cardViewFromToolPayload(
            "find_parcel",
            JSON.parse(wired) as Record<string, unknown>,
          );
        } catch {
          view = "none";
        }
        return enrichAppToolJsonText("find_parcel", wired, host);
      });
    }
    case "get_smart_site": {
      const { parcelNodeId, depth } = args as {
        parcelNodeId: string | string[];
        depth?: (typeof GET_SMART_SITE_DEPTHS)[number];
      };
      if (depth === "hop1" || depth === "subgraph") {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                status: "not_implemented",
                reason: "depth_not_implemented",
                depth,
              }),
            },
          ],
          isError: true,
        };
      }
      const ids = Array.isArray(parcelNodeId)
        ? parcelNodeId
        : [parcelNodeId];
      // P-446: small lists default to node depth so the map canvas can draw.
      const effectiveDepth: ImplementedDepth =
        depth ??
        (Array.isArray(parcelNodeId) &&
        parcelNodeId.length > 0 &&
        parcelNodeId.length <= LIST_NODE_DEPTH_CAP
          ? "node"
          : Array.isArray(parcelNodeId)
            ? "stub"
            : "node");
      const cap = batchCapFor(effectiveDepth);
      if (Array.isArray(parcelNodeId) && ids.length > cap) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                status: "refused",
                reason: "parcel_batch_cap",
                cap,
                received: ids.length,
                depth: effectiveDepth,
              }),
            },
          ],
          isError: true,
        };
      }
      const briefBody: Record<string, unknown> = { parcelNodeId };
      if (depth) briefBody.depth = depth;
      // M-1: a single-id node read carries one anchor. M-4: a node-depth
      // ARRAY carries one anchor per parcel, bounded by
      // ANCHOR_BATCH_READ_CAP and declared when it truncates, because a
      // shared canvas cannot place two rings without two coordinates.
      // A stub row still has no draw for an anchor to hold, at any arity.
      const readsAnchor =
        !Array.isArray(parcelNodeId) && effectiveDepth === "node";
      const readsAnchorBatch =
        Array.isArray(parcelNodeId) && effectiveDepth === "node";
      // Owner of record is part of the paid lookup: the lookup for every id
      // in this read was charged (or already paid) before this ran, so the
      // owner fields are open exactly when the lookup is paid.
      const canSeeOwner = canSeePaidLookup(entitlement);
      return withCortex(async (config) => {
        const briefPromise = cortexFetch(
          config,
          `/api/property-explorer/v1/research/brief`,
          {
            method: "POST",
            userId: auth.userId,
            body: JSON.stringify(briefBody),
          },
        );
        // Both anchor reads are issued WITH the brief, never after it, and
        // joined once the brief has landed, so the panel waits
        // max(brief, anchors) and the batch's twelve run concurrently
        // rather than in series. Neither rejects, so both are safe to
        // leave unawaited on the non-OK returns below.
        //
        // The single top-level outcome: a stub row carries no draw at any
        // arity, so a stub read declares that and reads nothing. A node
        // ARRAY never reaches this value, because the batch branch below
        // is taken instead and attaches per parcel.
        const anchorPromise: Promise<AnchorOutcome> = readsAnchor
          ? readParcelAnchor(config, parcelNodeId as string)
          : Promise.resolve(skippedAnchorForStub());
        const batchPromise: Promise<BatchAnchorOutcome | null> =
          readsAnchorBatch
            ? readParcelAnchorsForBatch(config, ids)
            : Promise.resolve(null);
        const res = await briefPromise;
        const body = await res.text();
        if (!res.ok) {
          // Wire contract 4.1: a declared miss or refusal is a result
          // the host forwards to the panel; anything else is an error.
          const declared = mapGetSmartSiteNonOk(res.status, body, ids);
          if (declared === null) {
            return upstreamErrorResult(res.status, body);
          }
          return {
            content: [{ type: "text" as const, text: declared }],
            isError: false,
          };
        }
        const mode =
          Array.isArray(parcelNodeId) || depth === "stub"
            ? "stub-or-batch"
            : "single-node";
        const normalized = normalizeGetSmartSiteResponseText(
          body,
          mode,
          canSeeOwner,
        );
        const batchOutcome = await batchPromise;
        const anchoredFull = batchOutcome
          ? attachBatchAnchorsToResponseText(normalized, batchOutcome)
          : attachAnchorToResponseText(normalized, await anchorPromise);
        // F13: a multi-parcel node read drops per-parcel duplicates (batch-slim.ts).
        const slimmed = readsAnchorBatch ? slimBatchResponseText(anchoredFull) : anchoredFull;
        // Behind SS_HOME_SCORE: read from the untrimmed record; unchanged when the switch is off.
        const scored = attachHomeScore(slimmed, body);
        // The existing building outlines, from the same free read place_my_plan checks against, so the two never disagree.
        // Only for one property whose read drew an outline: there is no frame to give them in otherwise.
        const anchored =
          mode === "single-node" && hasFramedRing(scored)
            ? attachExistingBuildings(scored, await buildingsRead(config, auth.userId, parcelNodeId as string))
            : scored;
        const host = hostKeyFromAuth();
        if (mode === "single-node") {
          const correlationId = recordToolMapIntent(
            host,
            "get_smart_site",
            "single-parcel",
            "ok",
          );
          const shaped = shapeSmartSiteNodeResult(anchored, { textOnly: propertyCardV2Enabled() });
          if (shaped.structuredContent) {
            attachMapRenderReportToStructuredContent(
              shaped.structuredContent as Record<string, unknown>,
              correlationId,
            );
          }
          return shaped;
        }
        if (Array.isArray(parcelNodeId)) {
          return enrichAppToolJsonText("get_smart_site", anchored, host, opts.drawsCard);
        }
        return {
          content: [{ type: "text" as const, text: anchored }],
          isError: false,
        };
      });
    }
    case "get_site_facts": {
      const { parcelNodeId, saveToRoom, job } = args as { parcelNodeId: string; saveToRoom?: boolean; job?: string };
      const id = parcelNodeId.trim();
      // The lookup for this property was charged (or already paid inside its 30 days) before this ran; the
      // server-side route charges the same ledger entry, so it never charges twice.
      return withCortex(async (config) => {
        const res = await cortexFetch(config, `/api/property-explorer/v1/research/site-facts`, {
          method: "POST",
          userId: auth.userId,
          body: JSON.stringify({ parcelNodeId: id }),
        });
        const body = await res.text();
        if (!res.ok) {
          const declared = mapGetSmartSiteNonOk(res.status, body, [id]);
          if (declared === null) return upstreamErrorResult(res.status, body);
          return { content: [{ type: "text" as const, text: declared }], isError: false };
        }
        // The document stays the first content item, byte for byte (its sha256 still checks). Second: a download link to
        // those same bytes with their sha256, or why there is none. Third, only when asked: the bytes filed in the lot's
        // room, free, re-readable with no new lookup.
        const link = { type: "text" as const, text: JSON.stringify(await siteFactsDownloadLink(body)) };
        if (saveToRoom === true) {
          const cfg = b1ConfigFromEnv();
          const file = await saveSiteFactsFile({ documentText: body, userId: auth.userId, ...(job ? { job } : {}) }, { b1: cfg ? new B1(cfg) : null });
          return {
            content: [
              { type: "text" as const, text: body },
              link,
              { type: "text" as const, text: JSON.stringify({ siteFactsFile: file }) },
            ],
            isError: false,
            skipStandingVocab: true,
          };
        }
        return { content: [{ type: "text" as const, text: body }, link], isError: false, skipStandingVocab: true };
      });
    }
    case "list_my_properties": {
      const raw = args as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(raw, "screenId")) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                status: "refused",
                reason: "screen_id_not_accepted",
                error: "screen_id_not_accepted",
              }),
            },
          ],
          isError: true,
        };
      }
      return withCortex(async (config) => {
        const res = await cortexFetch(
          config,
          `/api/property-explorer/v1/saved-properties`,
          { userId: auth.userId },
        );
        const body = await res.text();
        if (!res.ok) return upstreamErrorResult(res.status, body);
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          // A 200 that is not JSON is still an error this server
          // declares (H1), carrying the status it actually saw.
          return upstreamErrorResult(res.status, body);
        }
        const summary = stripSavedPropertiesForExternal(parsed);
        return {
          content: [
            { type: "text" as const, text: JSON.stringify({ properties: summary, count: summary.length }) },
          ],
          isError: false,
        };
      });
    }
    // export_instrument: site plan and terrain call engine-api directly, the
    // same way flood and feasibility do (export-instrument.ts). There is no
    // hauska-mcp-server hop. There is no "brief" export kind.
    //
    // Reports (dossier, site plan, terrain) clear on this report's own credit
    // charge, which also opens that parcel's lookup. No plan tier or
    // account-level predicate is involved.
    case "place_my_plan": {
      const cfg = b1ConfigFromEnv();
      const result = await executePlaceMyPlan(args as PlaceMyPlanArgs, {
        b1: cfg ? new B1(cfg) : null,
        userId: auth.userId,
        // The parcel and its outline come from the free lookup (find_parcel's own path), never the paid read.
        parcelCard: (id) =>
          withCortexText(async (config) => {
            const res = await cortexFetch(config, `/api/brokerage/v1/place/situs-search?q=${encodeURIComponent(id)}`, { userId: auth.userId });
            if (!res.ok) return null;
            const split = splitFindParcelHits(await res.text());
            return wireFindParcelForMap(config, auth.userId, split, false);
          }),
        // Board D6: placing in a job room saves the lot under the job name. Free (no save_property charge).
        saveJobLot: (id, label) =>
          withCortexText(async (config) => {
            const res = await cortexFetch(config, `/api/property-explorer/v1/saved-properties/${encodeURIComponent(id)}/save`, {
              method: "POST",
              userId: auth.userId,
              body: JSON.stringify({ labelIfUnset: label }),
            });
            if (!res.ok) return null;
            const j = (await res.json().catch(() => ({}))) as { label?: unknown };
            return typeof j.label === "string" ? j.label : null;
          }),
        // Terrain for slope and FEMA areas where the record shows flood hazard. Both free; missing is said in the answer.
        terrain: async (id, anchor, lot) => {
          const { terrainGlbForPlan } = await import("./property-card-v2/live.js");
          const glb = await terrainGlbForPlan(id, PLAN_TERRAIN_WAIT_MS);
          return glb ? (await import("./plan-terrain.js")).groundFromGlb(glb, anchor, lot) : null;
        },
        floodRings: async (anchor) => {
          const areas = await floodAreasNear([anchor.lon, anchor.lat]);
          return areas
            .filter((a) => a.kind !== "moderate")
            .flatMap((a) => (a.geometry.type === "Polygon" ? [a.geometry.coordinates] : a.geometry.coordinates))
            .map((poly) => lngLatToFrame(anchor, poly[0] as Array<[number, number]>));
        },
        // Setbacks, street front, existing buildings and the kept placement. Free: never the paid read.
        planContext: async (id) => {
          const config = loadCortexClientConfig();
          return config ? readPlanContext(config, auth.userId, id) : null;
        },
        keepPlan: async (id, plan) => {
          const config = loadCortexClientConfig();
          if (!config) return false;
          const res = await cortexFetch(config, `/api/property-explorer/v1/saved-properties/${encodeURIComponent(id)}/save`, {
            method: "POST",
            userId: auth.userId,
            body: JSON.stringify({ planPlacement: plan }),
          });
          return res.ok;
        },
      });
      if (opts.drawsPlan) return result;
      const { planCard: _card, ...plain } = result;
      const text = plain.content[0]?.type === "text" ? plain.content[0].text : "";
      if (plain.isError || !/"(proposedBuilding|planIdeas)"/.test(text)) return plain;
      return enrichAppToolJsonText("place_my_plan", text, hostKeyFromAuth());
    }
    case "my_account": {
      return executeMyAccount({
        userId: auth.userId,
        email: auth.email ?? auth.accountEmail ?? null,
        entitlement,
      });
    }
    case "export_instrument": {
      const { parcelNodeId } = args as { parcelNodeId: string };
      // The schema guard already refuses unknown kinds (including the
      // removed xray); this keeps direct callers safe too.
      const parsedKind = normalizeExportKind((args as { kind?: unknown }).kind);
      // Fails closed: an unknown kind is refused.
      if (parsedKind === null) return ensureDeclaredError(upstreamExportKindUnknown());
      const kind: ExportKind = parsedKind;
      const resolveDescriptor = (timeoutMs: number) =>
        resolveExportDescriptor(parcelNodeId, auth.userId, timeoutMs, {}, (args as { address?: unknown }).address);
      // The report's price was charged before this ran (credits.ts); a failed
      // run is given back by the wrapper. The X-ray is retired: it has no price
      // and is not available as a file.
      if (kind === "feasibility") {
        return ensureDeclaredError(withExportHandoff(
          await executeFeasibilityExport({
            parcelNodeId,
            callerTier: "public-paid",
            lookupPaidParcel: charged.charge.paidParcels.includes(parcelNodeId) || auth.devRole ? parcelNodeId : undefined,
            entitlement,
            newRunPaid: charged.charge.refs.length > 0,
            resolveDescriptor,
          }),
        ));
      }
      if (kind === "flood") {
        return ensureDeclaredError(withExportHandoff(
          await executeFloodDrainageExport({
            parcelNodeId,
            callerTier: "public-paid",
            lookupPaidParcel: charged.charge.paidParcels.includes(parcelNodeId) || auth.devRole ? parcelNodeId : undefined,
            // No ledger reference = this call cost nothing: the run is already paid for, so it is reused.
            newRunPaid: charged.charge.refs.length > 0,
            format: (args as { format?: string }).format,
            resolveDescriptor,
            proposedBuilding: buildingArg(args),
          }),
        ));
      }
      if (kind === "sitecontext") {
        // The same read as get_site_facts (one lookup, charged by the server route once per property per 30 days).
        return ensureDeclaredError(withExportHandoff(
          await executeSiteContextExport({
            parcelNodeId,
            floodStudyPaid: async () => {
              const paid = await paidStudies(auth.userId, auth.devRole === true, parcelNodeId.trim());
              return paid ? paid.has("flood") : null;
            },
            readSiteFacts: async () => {
              const got = await withCortex(async (config) => {
                const res = await cortexFetch(config, `/api/property-explorer/v1/research/site-facts`, {
                  method: "POST",
                  userId: auth.userId,
                  body: JSON.stringify({ parcelNodeId: parcelNodeId.trim() }),
                });
                const body = await res.text();
                if (!res.ok) {
                  const declared = mapGetSmartSiteNonOk(res.status, body, [parcelNodeId.trim()]);
                  if (declared === null) return upstreamErrorResult(res.status, body);
                  return { content: [{ type: "text" as const, text: declared }], isError: true };
                }
                return { content: [{ type: "text" as const, text: body }], isError: false };
              });
              const first = got.content[0];
              return got.isError || first?.type !== "text" ? { ok: false as const, result: got } : { ok: true as const, text: first.text };
            },
          }),
        ));
      }
      if (kind === "siteplan" || kind === "terrain") {
        return ensureDeclaredError(withExportHandoff(
          await executeExportInstrument(
            {
              parcelNodeId,
              kind,
              callerTier: "public-paid",
              format: (args as { format?: string }).format,
              proposedBuilding: buildingArg(args),
              newRunPaid: charged.charge.refs.length > 0,
            },
            // a terrain build that fails after "being prepared" was answered gives this call's charge back
            { onLateFailure: () => void settleToolCharge({ userId: auth.userId, charge: charged.charge, result: exportFailedResult(kind, "drawing_failed") }) },
          ),
        ));
      }
      return ensureDeclaredError(upstreamExportKindUnknown());
    }
    case "create_screen": {
      const body = args as {
        name?: string;
        queries: string[];
        source: string;
      };
      return withCortex(async (config) => {
        const res = await cortexFetch(
          config,
          `/api/property-explorer/v1/screens`,
          {
            method: "POST",
            userId: auth.userId,
            body: JSON.stringify(body),
          },
        );
        const text = await res.text();
        if (!res.ok) {
          // Screens are charged 10 cents per parcel by the ledger. A 402 from
          // it is reshaped into the declared credit_required envelope;
          // anything else stays the generic upstream error.
          const refusal = mapScreensCreditsNonOk(res.status, text);
          if (refusal) return refusal;
          return upstreamErrorResult(res.status, text);
        }
        return enrichAppToolJsonText("create_screen", text, hostKeyFromAuth());
      });
    }
    case "add_to_screen": {
      const { screenId, parcelNodeId, source } = args as {
        screenId: string;
        parcelNodeId: string;
        source: string;
      };
      return withCortex(async (config) => {
        const res = await cortexFetch(
          config,
          `/api/property-explorer/v1/screens/${encodeURIComponent(screenId)}/rows`,
          {
            method: "POST",
            userId: auth.userId,
            body: JSON.stringify({ parcelNodeId, source }),
          },
        );
        const text = await res.text();
        if (!res.ok) {
          // Same reshape as create_screen; see the comment there.
          const refusal = mapScreensCreditsNonOk(res.status, text);
          if (refusal) return refusal;
          return upstreamErrorResult(res.status, text);
        }
        return {
          content: [{ type: "text" as const, text }],
          isError: false,
        };
      });
    }
    case "list_screens": {
      const { screenId } = args as { screenId?: string };
      const path = screenId
        ? `/api/property-explorer/v1/screens/${encodeURIComponent(screenId)}`
        : `/api/property-explorer/v1/screens`;
      return withCortex(async (config) => {
        const res = await cortexFetch(config, path, {
          userId: auth.userId,
        });
        const text = await res.text();
        if (!res.ok) return upstreamErrorResult(res.status, text);
        return enrichAppToolJsonText("list_screens", text, hostKeyFromAuth());
      });
    }
    case "save_property": {
      const { parcelNodeId, status, note, plan } = args as {
        parcelNodeId: string;
        status?: string;
        note?: string;
        plan?: unknown;
      };
      const body: Record<string, unknown> = {};
      if (status !== undefined) body.status = status;
      if (note !== undefined) body.note = note;
      if (plan !== undefined) {
        const placement = parseSavedPlan(plan);
        const unread = "plan_placement_invalid";
        if (!placement) return declaredRefusalResult(unread, "That plan placement could not be read, so nothing was saved. Place the plan again, then save.");
        body.planPlacement = placement;
      }
      return withCortex(async (config) => {
        // Names the saved lot with its address when the person has not named it (labelIfUnset never overwrites).
        const address = await lookupParcelAddress(config, auth.userId, parcelNodeId);
        if (address) body.labelIfUnset = address;
        const res = await cortexFetch(
          config,
          `/api/property-explorer/v1/saved-properties/${encodeURIComponent(parcelNodeId)}/save`,
          {
            method: "POST",
            userId: auth.userId,
            body: JSON.stringify(body),
          },
        );
        const text = await res.text();
        if (!res.ok) return upstreamErrorResult(res.status, text);
        return {
          content: [{ type: "text" as const, text: savedPropertyText(text, address, body.planPlacement as SavedPlan | undefined) }],
          isError: false,
        };
      });
    }
    case "set_property_status": {
      const { parcelNodeId, status } = args as {
        parcelNodeId: string;
        status: string;
      };
      return withCortex(async (config) => {
        const res = await cortexFetch(
          config,
          `/api/property-explorer/v1/saved-properties/${encodeURIComponent(parcelNodeId)}/status`,
          {
            method: "POST",
            userId: auth.userId,
            body: JSON.stringify({ status }),
          },
        );
        const text = await res.text();
        if (!res.ok) return upstreamErrorResult(res.status, text);
        return {
          content: [{ type: "text" as const, text }],
          isError: false,
        };
      });
    }
    // ask_the_map has no handler while readiness is "blocked" (P-91
    // item 34): the blocked branch above answers not_ready before the
    // switch, the same as the records pair. Re-arming it means a case
    // here that builds the chat subject from the bake and keeps
    // sanitizeAskTheMapErrorBody on the cortex error path.
  }
  return undefined;
  };
  let result: ToolResult | undefined;
  try {
    result = await run();
  } catch (err) {
    await settleToolCharge({ userId: auth.userId, charge: charged.charge, result: undefined });
    throw err;
  }
  await settleToolCharge({ userId: auth.userId, charge: charged.charge, result });
  return result as ToolResult;
}
