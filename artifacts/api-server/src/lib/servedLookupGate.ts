/**
 * Served-county gate for every lookup that can hand back a parcel (owner ruling, 2026-12-19).
 *
 * Served = the county registry's `oneDoorMode === "on"` rows plus the owner-named legacy set
 * (Bexar 48029, Comal 48091; `LEGACY_SERVED_FIPS`, retired when those counties go through the one
 * door). Every other county answers a fast `county_out_of_coverage` naming the county, before any
 * brief, card or store read. "Loaded" is not "served": Montgomery (off), Wichita (shadow), and the
 * counties that only have situs rows (Bell, Guadalupe, Collin, Harris...) all decline here.
 *
 * Fail closed: an unreadable or empty registry is `unavailable` everywhere, never "served" and never
 * "out of coverage" (we do not know).
 */

import { stateForCounty } from "@workspace/cad-ingest/states";
import type { Response } from "express";
import { LEGACY_SERVED_FIPS } from "./coverage/legacyServedFips";
import type { CoverageSnapshot } from "./coverage/coverageClient";
import {
  coverageUnavailable,
  peekCoverageRegistry,
  servedFipsFromSnapshot,
  warmCoverageRegistry,
} from "./coverage/countyRegistryServe";

export type ServedLookupVerdict =
  | { kind: "served"; countyFips: string }
  | { kind: "unserved"; countyFips: string; countyName: string }
  | { kind: "unavailable"; reason: string; refusalCode: string | null }
  /** Not a county-scoped `fips:propId` id: refused, never passed (fail closed by construction). */
  | { kind: "invalid"; parcelNodeId: string };

/** The served set: registry `on` rows plus the legacy set. Empty when the registry is unreadable. */
export function servedLookupFips(snapshot: CoverageSnapshot): ReadonlySet<string> {
  if (coverageUnavailable(snapshot)) return new Set();
  const out = new Set(servedFipsFromSnapshot(snapshot));
  for (const f of LEGACY_SERVED_FIPS) out.add(f);
  return out;
}

function countyNameOf(snapshot: CoverageSnapshot, fips: string): string {
  if (!snapshot.ok) return fips;
  const row = snapshot.counties.find((c) => c.countyFips === fips);
  return row?.name ?? fips;
}

/** The verdict for one county against a snapshot already in hand. */
export function servedVerdictForFips(fips: string, snapshot: CoverageSnapshot): ServedLookupVerdict {
  if (coverageUnavailable(snapshot)) {
    return {
      kind: "unavailable",
      reason: snapshot.refusalReason ?? "county registry unreadable or empty",
      refusalCode: snapshot.refusalCode ?? null,
    };
  }
  const f = fips.trim();
  if (servedLookupFips(snapshot).has(f)) return { kind: "served", countyFips: f };
  return { kind: "unserved", countyFips: f, countyName: countyNameOf(snapshot, f) };
}

/** Node id `fips:propId` → its 5-digit county, or null when it does not carry one. */
export function countyFipsOfNodeId(parcelNodeId: string): string | null {
  const m = /^(\d{5}):/.exec(parcelNodeId.trim());
  return m ? m[1]! : null;
}

/** The registry snapshot, refreshed when due (bounded by the coverage fetch timeout). */
export async function readServedLookupSnapshot(): Promise<CoverageSnapshot> {
  await warmCoverageRegistry();
  return peekCoverageRegistry();
}

/** Refreshes the registry when due, then gives the verdict for a node id's county. */
export async function servedVerdictForNodeId(parcelNodeId: string): Promise<ServedLookupVerdict> {
  const snapshot = await readServedLookupSnapshot();
  const fips = countyFipsOfNodeId(parcelNodeId);
  // An id the gate cannot place in a county is refused, never passed: if a parser ever accepts
  // another id form, this gate still fails closed (review nit on #955).
  if (fips === null) return { kind: "invalid", parcelNodeId: parcelNodeId.trim() };
  return servedVerdictForFips(fips, snapshot);
}

/** The JSON body and status for a non-served verdict. */
export function unservedRefusal(
  verdict: Exclude<ServedLookupVerdict, { kind: "served" }>,
): { status: number; body: Record<string, unknown> } {
  if (verdict.kind === "invalid") {
    return {
      status: 400,
      body: {
        error: "invalid_parcel_node_id",
        message: "parcelNodeId must be '{fips}:{propId}' (e.g. 48055:10068)",
      },
    };
  }
  if (verdict.kind === "unavailable") {
    return {
      status: 503,
      body: {
        error: "coverage_check_unavailable",
        reason: verdict.reason,
        refusalCode: verdict.refusalCode,
      },
    };
  }
  return {
    status: 404,
    body: {
      error: "county_out_of_coverage",
      message: `Smart Site does not serve ${verdict.countyName} County yet.`,
      outOfCoverageCounty: { countyFips: verdict.countyFips, countyName: verdict.countyName, state: stateForCounty(verdict.countyFips, "TX") },
    },
  };
}

/**
 * Route guard for a single node id. Returns true when it has answered (the caller must return);
 * false when the county is served and the route goes on.
 */
export async function refuseUnservedNode(
  res: Response,
  parcelNodeId: string,
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  const verdict = await servedVerdictForNodeId(parcelNodeId);
  if (verdict.kind === "served") return false;
  const { status, body } = unservedRefusal(verdict);
  res.status(status).json({ ...body, ...extra });
  return true;
}

/**
 * Splits search hits into served and dropped against one snapshot. `firstUnserved` names the county
 * of the first dropped hit, so an all-unserved answer can be the named county decline.
 */
export function partitionHitsToServed<T extends { countyFips?: string | null }>(
  hits: readonly T[],
  snapshot: CoverageSnapshot,
): { served: T[]; firstUnserved: { countyFips: string; countyName: string } | null } {
  const servedSet = servedLookupFips(snapshot);
  const served: T[] = [];
  let firstUnserved: { countyFips: string; countyName: string } | null = null;
  for (const h of hits) {
    const fips = String(h.countyFips ?? "").trim();
    if (servedSet.has(fips)) {
      served.push(h);
    } else if (!firstUnserved) {
      firstUnserved = { countyFips: fips, countyName: countyNameOf(snapshot, fips) };
    }
  }
  return { served, firstUnserved };
}

/**
 * Gate for list answers (street search, radius search): unserved hits are dropped and `received`
 * is recounted; when every hit was unserved the body carries the named county decline in the same
 * 200 shape. An unreadable registry is a 503, never a list.
 */
export async function gateHitListAnswer<
  T extends { hits: Array<{ countyFips?: string | null }>; received: number },
>(
  result: T,
): Promise<
  | { kind: "ok"; body: T & { missClass?: "county_out_of_coverage"; outOfCoverageCounty?: { countyFips: string; countyName: string; state: string } } }
  | { kind: "refused"; status: number; body: Record<string, unknown> }
> {
  const snapshot = await readServedLookupSnapshot();
  const outage = servedVerdictForFips("", snapshot);
  if (outage.kind === "unavailable") {
    const { status, body } = unservedRefusal(outage);
    return { kind: "refused", status, body: { ...body, errorClass: "upstream_timeout", message: outage.reason } };
  }
  if (result.hits.length === 0) return { kind: "ok", body: result };
  const { served, firstUnserved } = partitionHitsToServed(result.hits, snapshot);
  const body = { ...result, hits: served, received: served.length } as T & {
    missClass?: "county_out_of_coverage";
    outOfCoverageCounty?: { countyFips: string; countyName: string; state: string };
  };
  if (served.length === 0 && firstUnserved) {
    body.missClass = "county_out_of_coverage";
    body.outOfCoverageCounty = { ...firstUnserved, state: stateForCounty(firstUnserved.countyFips, "TX") };
  }
  return { kind: "ok", body };
}
