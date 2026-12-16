/**
 * The ONE server-side source of truth for which derived Texas counties the
 * envelope / Property Explorer draw / store-county situs paths may serve.
 *
 * A derived (roster-generated) county is exposed only while the retrieval-api
 * reports its one-door mode as `on` (`off | shadow | on` lives only in the
 * reader: hauska-engine retrieval-api, `GET /property-nodes/:id/record`, read
 * through `oneDoor/oneDoorReaderClient`). `shadow` is NOT exposure: shadow is
 * the comparison period before the cutover.
 *
 * HOW THE MODE IS READ. There is no per-county slate call in this repo's
 * reader client; the mode rides on every record and on the reader's
 * `parcel-not-found` 404. So a county is probed with one sentinel node id
 * (`{fips}:0`) via `readOneDoorRecord`, and the answer (record.mode or the 404
 * mode) is cached per county for MODE_TTL_MS. Concurrent probes share one
 * request.
 *
 * FAIL CLOSED. Anything other than a fresh, successful `on` answer exposes
 * nothing new: an unreadable reader (not configured, timeout, network, HTTP
 * error, malformed) is cached as `unreadable` for FAILURE_TTL_MS and the
 * county is not served, even if this process saw `on` earlier (the reader
 * client's own last-seen-mode memory is deliberately NOT used here). The
 * hand-listed legacy counties stay routable regardless, exactly as before.
 *
 * Routing helpers are synchronous, so they read this cache only; async entry
 * points call `warmTxParcelCountyModes` first (a no-op when fresh).
 */

import texasCountyRoster from "../../data/texas_county_roster_v1.json";
import txCountyGeometry from "../../data/tx_county_geometry_v1.json";
import { oneDoorModeOf, readOneDoorRecord, type OneDoorMode } from "./oneDoor/oneDoorReaderClient";

export const MODE_TTL_MS = 60_000;
export const FAILURE_TTL_MS = 15_000;
/** A cached answer older than this is never served, even if nobody refreshed it. */
const MAX_SERVE_AGE_MS = 5 * 60_000;
const PROBE_CONCURRENCY = 12;

export type CountyModeAnswer = OneDoorMode | "unreadable";
export type CountyModeSource = (countyFips: string) => Promise<CountyModeAnswer>;

/** Default source: the one-door reader, probed with a sentinel node id. */
export const readerCountyModeSource: CountyModeSource = async (countyFips) => {
  try {
    const read = await readOneDoorRecord(`${countyFips}:0`, { entitlements: [] });
    if (read.kind === "unavailable") return "unreadable";
    return oneDoorModeOf(read);
  } catch {
    return "unreadable";
  }
};

/** Hand-listed counties: served regardless of mode, so never probed. Set by brokerageTxParcels. */
let alwaysServed: ReadonlySet<string> = new Set();
export function registerAlwaysServedTxParcelFips(fips: ReadonlySet<string>): void {
  alwaysServed = fips;
}

let source: CountyModeSource = readerCountyModeSource;
const cache = new Map<string, { answer: CountyModeAnswer; at: number }>();
const inflight = new Map<string, Promise<void>>();

/** Test seam: replace the mode source (null restores the reader) and clear the cache. */
export function setTxParcelCountyModeSourceForTests(next: CountyModeSource | null): void {
  source = next ?? readerCountyModeSource;
  cache.clear();
  inflight.clear();
}

function freshEnough(entry: { answer: CountyModeAnswer; at: number }): boolean {
  const ttl = entry.answer === "unreadable" ? FAILURE_TTL_MS : MODE_TTL_MS;
  return Date.now() - entry.at < ttl;
}

function probe(fips: string): Promise<void> {
  const existing = inflight.get(fips);
  if (existing) return existing;
  const p = (async () => {
    let answer: CountyModeAnswer;
    try {
      answer = await source(fips);
    } catch {
      answer = "unreadable";
    }
    cache.set(fips, { answer, at: Date.now() });
  })().finally(() => inflight.delete(fips));
  inflight.set(fips, p);
  return p;
}

/**
 * Refresh the mode of the given counties. Never throws. Probes run with
 * bounded concurrency; counties with a fresh answer are skipped.
 */
export async function warmTxParcelCountyModes(fipsList: Iterable<string>): Promise<void> {
  const stale = [...new Set(fipsList)].filter((f) => {
    if (alwaysServed.has(f)) return false;
    const hit = cache.get(f);
    return !hit || !freshEnough(hit);
  });
  for (let i = 0; i < stale.length; i += PROBE_CONCURRENCY) {
    await Promise.all(stale.slice(i, i + PROBE_CONCURRENCY).map(probe));
  }
}

const ROSTER_FIPS: readonly string[] = (
  texasCountyRoster.counties as { fips: string }[]
).map((c) => c.fips);

const GEOMETRY = txCountyGeometry.counties as Record<
  string,
  { bbox: { westLng: number; southLat: number; eastLng: number; northLat: number } }
>;

/**
 * Warm every roster county whose (Census, padded) box contains the point: the
 * only counties a point/bbox route could newly expose. Hand-listed counties
 * are probed too, which is harmless (they are served regardless).
 */
export async function warmTxParcelCountyModesAt(latitude: number, longitude: number): Promise<void> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
  await warmTxParcelCountyModes(
    ROSTER_FIPS.filter((f) => {
      const b = GEOMETRY[f]?.bbox;
      return (
        !!b &&
        longitude >= b.westLng &&
        longitude <= b.eastLng &&
        latitude >= b.southLat &&
        latitude <= b.northLat
      );
    }),
  );
}

/** Warm every roster county (the no-point fallbacks). Bounded and cached like any warm. */
export async function warmAllTxParcelCountyModes(): Promise<void> {
  await warmTxParcelCountyModes(ROSTER_FIPS);
}

/** Sync read: true only for a recent successful `on` answer. */
export function isCountyOneDoorOn(fips: string): boolean {
  const hit = cache.get(fips);
  return !!hit && hit.answer === "on" && Date.now() - hit.at < MAX_SERVE_AGE_MS;
}

export function resetTxParcelCountyExposureForTests(): void {
  setTxParcelCountyModeSourceForTests(null);
}
