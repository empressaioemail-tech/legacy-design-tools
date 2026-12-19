/**
 * P-446. Wire find_parcel / find_parcels bodies for the MCP App map panel.
 */

function mapWireEnabled(): boolean {
  return process.env.SMARTSITE_MAP_WIRE !== "0";
}

import type { CortexClientConfig } from "./cortex-client.js";
import { cortexFetch } from "./cortex-client.js";
import { cardViewFromToolPayload, injectCardContract } from "./card-contract.js";
import {
  lookupReadsAsParcelNodeId,
  mapGroundReasonWords,
  mapNoParcelHitsDisplayText,
  mapParcelNotFoundDisplayText,
} from "./map-reason-words.js";
import { freeLookupAllowList } from "./free-lookup-allow-list.js";
import { LIST_NODE_DEPTH_CAP } from "./map-reliability.js";
import {
  attachAnchorToResponseText,
  attachBatchAnchorsToResponseText,
  readParcelAnchor,
  readParcelAnchorsForBatch,
} from "./parcel-anchor.js";
import { isCreditRefusalToken, normalizeGetSmartSiteResponseText } from "./tool-honesty.js";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parcelIdsFromHits(hits: unknown): string[] {
  if (!Array.isArray(hits)) return [];
  const out: string[] = [];
  for (const raw of hits) {
    const hit = asRecord(raw);
    const id = hit && typeof hit.parcelNodeId === "string" ? hit.parcelNodeId : "";
    if (id.length > 0) out.push(id);
  }
  return out;
}

/**
 * find_parcels sends `matched` as either a bare array of parcel rows or, as the
 * tool description says, an object { count, cap, received, truncated, parcels[] }.
 * Both name the same parcels; reading only the array shape made a real match
 * paint "No parcel matched".
 */
export function parcelIdsFromMatched(matched: unknown): string[] {
  const rows = Array.isArray(matched) ? matched : asRecord(matched)?.parcels;
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  for (const raw of rows) {
    const row = asRecord(raw);
    const id = row && typeof row.parcelNodeId === "string" ? row.parcelNodeId : "";
    if (id.length > 0) out.push(id);
  }
  return out;
}

function findParcelLookupWasAddress(rec: Record<string, unknown>): boolean {
  const q = typeof rec.lookupQuery === "string" ? rec.lookupQuery.trim() : "";
  if (q.length > 0) return !lookupReadsAsParcelNodeId(q);
  const hits = Array.isArray(rec.hits) ? rec.hits : [];
  for (const raw of hits) {
    const hit = asRecord(raw);
    if (!hit) continue;
    if (hit.source === "parcel-node-id") return false;
    if (typeof hit.parcelNodeId === "string" && hit.parcelNodeId.length > 0) return true;
  }
  return false;
}

function withMapNote(
  body: Record<string, unknown>,
  reason: string,
  httpStatus?: number,
): Record<string, unknown> {
  return {
    ...body,
    mapPanelNote: mapGroundReasonWords(reason),
    mapPanelReason: reason,
    ...(httpStatus !== undefined ? { mapPanelHttpStatus: httpStatus } : {}),
  };
}

type BriefWire =
  | { ok: true; text: string }
  | { ok: false; reason: string; httpStatus?: number };

/**
 * The brief route is gated (requirePePaidOrPropertyUnlocked). Its 402
 * A credit refusal (lookup not paid, add a card, out of credit) is a declared refusal, not a load failure, and the
 * panel must say so instead of "could not be loaded".
 */
function isUpgradeRequired(status: number, bodyText: string): boolean {
  if (status !== 402) return false;
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown } | null;
    return parsed !== null && typeof parsed === "object" && isCreditRefusalToken(parsed.error);
  } catch {
    return false;
  }
}

/** The brief route's 404 for an id the parcel store does not hold: a plain not-found, not a load failure. */
function isParcelNotFound(status: number, bodyText: string): boolean {
  if (status !== 404) return false;
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown } | null;
    return parsed !== null && typeof parsed === "object" && (parsed.error === "parcel_not_found" || parsed.error === "parcel-not-found");
  } catch {
    return false;
  }
}

/** mapWiring for a failed wire: "refused" for a declared plan refusal, "failed" otherwise. */
function wiringState(reason: string): "refused" | "failed" {
  return reason === "map_credit_required" ? "refused" : "failed";
}

async function fetchNodeBriefWire(
  config: CortexClientConfig,
  userId: string,
  ids: string[],
  canSeeOwner: boolean,
  freeLookup = false,
): Promise<BriefWire> {
  if (ids.length === 0) return { ok: false, reason: "map_no_parcel_hits" };
  const capIds = ids.slice(0, LIST_NODE_DEPTH_CAP);
  // Multi-hit find_parcel (street/radius) map wiring reads stub depth so the
  // panel gets rail dispositions without the full node brief + anchor burst,
  // which exceeded the connector's wall clock on bare-street searches (P-496).
  // The full (node) read is the paid lookup: find_parcel is candidates only (2c), so the
  // panel reads the node brief only when this caller's lookup is already paid.
  // find_parcel (freeLookup) NEVER reads node depth, whoever calls: operator accounts are "paid" too, and the node
  // read carries owner, dollar values and year built, which belong to the $1 get_smart_site read only.
  const briefDepth = !freeLookup && capIds.length === 1 && canSeeOwner ? "node" : "stub";
  const res = await cortexFetch(config, `/api/property-explorer/v1/research/brief`, {
    method: "POST",
    userId,
    body: JSON.stringify({
      parcelNodeId: capIds.length === 1 ? capIds[0] : capIds,
      depth: briefDepth,
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    if (isUpgradeRequired(res.status, body)) return { ok: false, reason: "map_credit_required" };
    if (isParcelNotFound(res.status, body)) return { ok: false, reason: "map_parcel_not_found", httpStatus: res.status };
    return { ok: false, reason: "map_wiring_failed", httpStatus: res.status };
  }
  const normalized = normalizeGetSmartSiteResponseText(
    body,
    capIds.length === 1 && !freeLookup ? "single-node" : "stub-or-batch",
    freeLookup ? false : canSeeOwner,
  );
  if (capIds.length === 1) {
    const anchorOutcome = await readParcelAnchor(config, capIds[0]!);
    const text = attachAnchorToResponseText(normalized, anchorOutcome);
    return { ok: true, text };
  }
  const batchOutcome = await readParcelAnchorsForBatch(config, capIds);
  const text = attachBatchAnchorsToResponseText(normalized, batchOutcome);
  return { ok: true, text };
}

/** Merge find_parcel JSON with node-depth draw wire when hits exist. */
export async function wireFindParcelForMap(
  config: CortexClientConfig,
  userId: string,
  bodyText: string,
  _canSeeOwner: boolean,
): Promise<string> {
  if (!mapWireEnabled()) return bodyText;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return bodyText;
  }
  const rec = asRecord(parsed);
  if (!rec) return bodyText;

  const ids = parcelIdsFromHits(rec.hits);
  if (ids.length === 0) {
    const missClass = typeof rec.missClass === "string" ? rec.missClass : "no-hit";
    const fromAddress = findParcelLookupWasAddress(rec);
    const reason =
      missClass === "located-unbound" || (Array.isArray(rec.located) && rec.located.length > 0)
        ? "map_located_unbound"
        : fromAddress
          ? "map_no_parcel_hits_address"
          : "map_no_parcel_hits";
    const missBody =
      fromAddress && missClass === "no-hit"
        ? {
            ...rec,
            missClassDisplayText: mapNoParcelHitsDisplayText(true),
          }
        : rec;
    const view = cardViewFromToolPayload("find_parcel", withMapNote(missBody, reason));
    return injectCardContract(JSON.stringify(withMapNote(missBody, reason)), view).text;
  }

  const wired = await fetchNodeBriefWire(config, userId, ids, false, true);
  if (!wired.ok && wired.reason === "map_parcel_not_found" && ids.length === 1) {
    // The id looked well formed so situs-search echoed it, but the store has no such parcel.
    // Say so: no hit, a not-found miss, never a load error and never "on record".
    const fromAddress = findParcelLookupWasAddress(rec);
    const mapReason = fromAddress ? "map_parcel_not_found_address" : "map_parcel_not_found";
    const { hits: _hits, ...rest } = rec;
    const merged = withMapNote(
      {
        ...rest,
        hits: [],
        missClass: "parcel_not_found",
        missClassDisplayText: mapParcelNotFoundDisplayText(fromAddress),
      },
      mapReason,
      wired.httpStatus,
    );
    const view = cardViewFromToolPayload("find_parcel", merged);
    return injectCardContract(JSON.stringify(merged), view).text;
  }
  if (!wired.ok) {
    const merged = withMapNote({ ...rec, mapWiring: wiringState(wired.reason) }, wired.reason, wired.httpStatus);
    const view = cardViewFromToolPayload("find_parcel", merged);
    return injectCardContract(JSON.stringify(merged), view).text;
  }

  let briefRec: Record<string, unknown>;
  try {
    briefRec = JSON.parse(wired.text) as Record<string, unknown>;
  } catch {
    const merged = withMapNote({ ...rec, mapWiring: "failed" }, "map_wiring_failed");
    return injectCardContract(JSON.stringify(merged), "none").text;
  }
  // Free lookup boundary: only the allow-listed brief fields join the result.
  const merged = { ...rec, ...freeLookupAllowList(briefRec), findParcelHits: rec.hits };
  const view = cardViewFromToolPayload("find_parcel", merged);
  return injectCardContract(JSON.stringify(merged), view).text;
}

/** Merge find_parcels JSON with node-depth draw for matched parcels (capped). */
export async function wireFindParcelsForMap(
  config: CortexClientConfig,
  userId: string,
  bodyText: string,
  _canSeeOwner: boolean,
): Promise<string> {
  if (!mapWireEnabled()) return bodyText;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return bodyText;
  }
  const rec = asRecord(parsed);
  if (!rec) return bodyText;

  const ids = parcelIdsFromMatched(rec.matched);
  if (ids.length === 0) {
    const merged = withMapNote(rec, "map_no_parcel_hits");
    const view = cardViewFromToolPayload("find_parcels", merged);
    return injectCardContract(JSON.stringify(merged), view).text;
  }

  const wired = await fetchNodeBriefWire(config, userId, ids, false, true);
  if (!wired.ok) {
    const merged = withMapNote({ ...rec, mapWiring: wiringState(wired.reason) }, wired.reason, wired.httpStatus);
    const view = cardViewFromToolPayload("find_parcels", merged);
    return injectCardContract(JSON.stringify(merged), view).text;
  }

  let briefRec: Record<string, unknown>;
  try {
    briefRec = JSON.parse(wired.text) as Record<string, unknown>;
  } catch {
    const merged = withMapNote({ ...rec, mapWiring: "failed" }, "map_wiring_failed");
    return injectCardContract(JSON.stringify(merged), "none").text;
  }
  const merged = {
    ...rec,
    ...freeLookupAllowList(briefRec),
    constraintMatched: rec.matched,
    constraintExcluded: rec.excluded,
    constraintNotEvaluated: rec.notEvaluated,
  };
  const view = cardViewFromToolPayload("find_parcels", merged);
  return injectCardContract(JSON.stringify(merged), view).text;
}

function parcelIdsFromNearestParcels(parcels: unknown): string[] {
  if (!Array.isArray(parcels)) return [];
  const out: string[] = [];
  for (const raw of parcels) {
    const row = asRecord(raw);
    const id = row && typeof row.parcelNodeId === "string" ? row.parcelNodeId : "";
    if (id.length > 0) out.push(id);
  }
  return out;
}

/** Merge nearest-parcels JSON with node-depth draw for map panel (capped). */
export async function wireFindNearestParcelsForMap(
  config: CortexClientConfig,
  userId: string,
  bodyText: string,
  canSeeOwner: boolean,
): Promise<string> {
  if (!mapWireEnabled()) {
    try {
      const raw = asRecord(JSON.parse(bodyText));
      const stamped = raw
        ? {
            ...raw,
            nearestNeighbors: raw.parcels,
            nearestSubjectParcelNodeId: raw.subjectParcelNodeId,
          }
        : JSON.parse(bodyText);
      return JSON.stringify(stripNearestOwnerAndDollars(stamped));
    } catch {
      return bodyText;
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return bodyText;
  }
  const rec = asRecord(parsed);
  if (!rec) return bodyText;

  const ids = parcelIdsFromNearestParcels(rec.parcels);
  if (ids.length === 0) {
    const merged = stripNearestOwnerAndDollars(
      withMapNote(
        {
          ...rec,
          nearestNeighbors: rec.parcels,
          nearestSubjectParcelNodeId: rec.subjectParcelNodeId,
        },
        "map_no_parcel_hits",
      ),
    ) as Record<string, unknown>;
    const view = cardViewFromToolPayload("find_nearest_parcels", merged);
    return injectCardContract(JSON.stringify(merged), view).text;
  }

  const wired = await fetchNodeBriefWire(config, userId, ids, false);
  if (!wired.ok) {
    const merged = stripNearestOwnerAndDollars(
      withMapNote(
        {
          ...rec,
          mapWiring: wiringState(wired.reason),
          nearestNeighbors: rec.parcels,
          nearestSubjectParcelNodeId: rec.subjectParcelNodeId,
        },
        wired.reason,
        wired.httpStatus,
      ),
    ) as Record<string, unknown>;
    const view = cardViewFromToolPayload("find_nearest_parcels", merged);
    return injectCardContract(JSON.stringify(merged), view).text;
  }

  let briefRec: Record<string, unknown>;
  try {
    briefRec = JSON.parse(wired.text) as Record<string, unknown>;
  } catch {
    const merged = stripNearestOwnerAndDollars(
      withMapNote(
        {
          ...rec,
          mapWiring: "failed",
          nearestNeighbors: rec.parcels,
          nearestSubjectParcelNodeId: rec.subjectParcelNodeId,
        },
        "map_wiring_failed",
      ),
    ) as Record<string, unknown>;
    return injectCardContract(JSON.stringify(merged), "none").text;
  }
  const nearestList = rec.parcels;
  const merged = stripNearestOwnerAndDollars({
    ...briefRec,
    ...rec,
    parcels: Array.isArray(briefRec.parcels) ? briefRec.parcels : nearestList,
    nearestSubjectParcelNodeId: rec.subjectParcelNodeId,
    nearestNeighbors: nearestList,
    mapParcels: briefRec.parcels,
  });
  const view = cardViewFromToolPayload(
    "find_nearest_parcels",
    merged as Record<string, unknown>,
  );
  return injectCardContract(JSON.stringify(merged), view).text;
}

const NEAREST_DOLLAR_KEYS = new Set([
  "marketValue",
  "assessedValue",
  "landValue",
  "improvementValue",
  "cadRoll",
]);

/** Catalog contract: this tool returns no owner or dollar field at any tier. */
export function stripNearestOwnerAndDollars(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNearestOwnerAndDollars);
  const rec = asRecord(value);
  if (!rec) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(rec)) {
    if (key === "ownerFact" || key === "ownerName" || key === "ownerMailingAddress") {
      continue;
    }
    if (NEAREST_DOLLAR_KEYS.has(key)) continue;
    out[key] = stripNearestOwnerAndDollars(child);
  }
  return out;
}
