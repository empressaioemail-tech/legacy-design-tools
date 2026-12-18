/**
 * L07: exposure for roster-derived Texas parcel counties follows the retrieval-api
 * county registry (`GET /coverage`), not per-county one-door probes.
 *
 * A county routes only while `oneDoorMode === "on"` in a fresh registry snapshot.
 * Fail closed: unreadable coverage exposes nothing new.
 */

import texasCountyRoster from "../../data/texas_county_roster_v1.json";
import txCountyGeometry from "../../data/tx_county_geometry_v1.json";
import {
  isCountyOneDoorOnInSnapshot,
  warmCoverageRegistry,
  peekCoverageRegistry,
} from "./coverage/countyRegistryServe";

export const MODE_TTL_MS = 60_000;
export const FAILURE_TTL_MS = 15_000;

/** @deprecated L07 uses the coverage registry cache TTL; kept for test imports. */
export type CountyModeAnswer = "on" | "off" | "shadow" | "unreadable";
export type CountyModeSource = (countyFips: string) => Promise<CountyModeAnswer>;

export function setTxParcelCountyModeSourceForTests(_next: CountyModeSource | null): void {
  // No-op: modes come from the coverage client in L07. Tests inject via setCoverageClientForTests.
}

export async function warmTxParcelCountyModes(_fipsList: Iterable<string>): Promise<void> {
  await warmCoverageRegistry();
}

const ROSTER_FIPS: readonly string[] = (
  texasCountyRoster.counties as { fips: string }[]
).map((c) => c.fips);

const GEOMETRY = txCountyGeometry.counties as Record<
  string,
  { bbox: { westLng: number; southLat: number; eastLng: number; northLat: number } }
>;

export async function warmTxParcelCountyModesAt(latitude: number, longitude: number): Promise<void> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
  await warmCoverageRegistry();
}

export async function warmAllTxParcelCountyModes(): Promise<void> {
  await warmCoverageRegistry();
}

export function isCountyOneDoorOn(fips: string): boolean {
  return isCountyOneDoorOnInSnapshot(peekCoverageRegistry(), fips);
}

export function resetTxParcelCountyExposureForTests(): void {
  setTxParcelCountyModeSourceForTests(null);
}

/** Warm counties whose Census bbox contains the point (geometry file used only to bound refresh work). */
export function rosterFipsNearPoint(latitude: number, longitude: number): string[] {
  return ROSTER_FIPS.filter((f) => {
    const b = GEOMETRY[f]?.bbox;
    return (
      !!b &&
      longitude >= b.westLng &&
      longitude <= b.eastLng &&
      latitude >= b.southLat &&
      latitude <= b.northLat
    );
  });
}