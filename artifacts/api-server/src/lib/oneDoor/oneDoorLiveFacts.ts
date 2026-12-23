/**
 * LIVE FACTS (soil + climate) for the full read (`get_smart_site`, depth `node`).
 *
 * The one-door record carries `soil` as a live-only `not-loaded` fact: the
 * reader's record is cached and DB-only. The full read fills `soil` and adds
 * `climate` from the reader's separate `GET /live-facts?lat&lng` (hauska-engine
 * retrieval-api), keyed by the parcel's placement point. USDA values are the
 * map unit's representative values (SSURGO); climate is the nearest NOAA
 * station's 1991-2020 normals. Nothing is estimated here: the facts arrive in
 * the one-door Fact shape and are merged unchanged.
 *
 * Isolation: this call never throws and never touches the rest of the body.
 * - reader not armed, route not deployed yet (404/405), or a malformed answer:
 *   the record's own `soil: not-loaded (live-only)` stays, and no `climate` is added.
 * - network failure, timeout, or a 5xx: `soil` and `climate` become `failed`
 *   facts ("Couldn't load this just now - retry"), never silently dropped.
 */
import { oneDoorReaderEndpoint } from "./oneDoorReaderClient";

export const LIVE_FACT_KEYS = ["soil", "climate"] as const;
type LiveFactKey = (typeof LIVE_FACT_KEYS)[number];

type JsonRecord = Record<string, unknown>;

export type OneDoorLiveFactsResult =
  | { kind: "facts"; facts: Partial<Record<LiveFactKey, JsonRecord>> }
  | { kind: "skip" };

export type OneDoorLiveFetcher = (args: {
  latitude: number;
  longitude: number;
  timeoutMs: number;
}) => Promise<
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "not-configured" }
  | { kind: "timeout" }
  | { kind: "network" }
>;

const FAILED_WORDS = "Couldn't load this just now \u2014 retry";

const defaultLiveFetcher: OneDoorLiveFetcher = async ({ latitude, longitude, timeoutMs }) => {
  const endpoint = oneDoorReaderEndpoint();
  if (!endpoint) return { kind: "not-configured" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(
      `${endpoint.baseUrl}/live-facts?lat=${encodeURIComponent(String(latitude))}&lng=${encodeURIComponent(String(longitude))}`,
      { method: "GET", headers: { Authorization: `Bearer ${endpoint.key}`, Accept: "application/json" }, signal: controller.signal },
    );
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { kind: "ok", status: res.status, body };
  } catch (err) {
    return (err as { name?: string })?.name === "AbortError" ? { kind: "timeout" } : { kind: "network" };
  } finally {
    clearTimeout(timer);
  }
};

let fetcher: OneDoorLiveFetcher = defaultLiveFetcher;

/** Test seam. */
export function setOneDoorLiveFetcherForTests(next: OneDoorLiveFetcher | null): void {
  fetcher = next ?? defaultLiveFetcher;
}

/** The reader allows 8 s per upstream; the full read waits a little longer than that, never longer than the user can bear. */
export function oneDoorLiveFactsTimeoutMs(): number {
  const raw = Number(process.env.ONE_DOOR_LIVE_FACTS_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 10000;
}

/**
 * Concurrency cap on /live-facts calls (default 4, `ONE_DOOR_LIVE_FACTS_CONCURRENCY`). A 25-parcel node batch
 * assembles its briefs with Promise.all; without a cap that is 25 live USDA/NOAA lookups at once and SDA resets
 * TLS under load. Process-wide, so it also bounds concurrent batches. A lone read finds a free slot and waits
 * for nothing; the fetch timeout starts after the slot is taken.
 */
export function oneDoorLiveFactsConcurrency(): number {
  const raw = Math.floor(Number(process.env.ONE_DOOR_LIVE_FACTS_CONCURRENCY));
  return Number.isFinite(raw) && raw > 0 ? raw : 4;
}
let inFlight = 0;
const waiters: Array<() => void> = [];
async function withLiveSlot<T>(run: () => Promise<T>): Promise<T> {
  if (inFlight >= oneDoorLiveFactsConcurrency()) await new Promise<void>((resolve) => waiters.push(resolve));
  else inFlight += 1;
  try {
    return await run();
  } finally {
    const next = waiters.shift();
    if (next) next(); // hand the slot straight to the next waiter
    else inFlight -= 1;
  }
}

function failedFact(): JsonRecord {
  return {
    state: "failed",
    words: FAILED_WORDS,
    source: { adapter: null, vintage: null, asOf: null },
    detail: { errorClass: "live-facts-unreachable" },
  };
}

function asRecord(v: unknown): JsonRecord | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as JsonRecord) : null;
}

/** A fact the merge accepts: an object with a string `state` and string `words`. */
function isFact(v: unknown): v is JsonRecord {
  const r = asRecord(v);
  return !!r && typeof r.state === "string" && typeof r.words === "string";
}

/** Never throws. */
export async function readOneDoorLiveFacts(point: { latitude: number; longitude: number }): Promise<OneDoorLiveFactsResult> {
  let result: Awaited<ReturnType<OneDoorLiveFetcher>>;
  try {
    result = await withLiveSlot(() => fetcher({ ...point, timeoutMs: oneDoorLiveFactsTimeoutMs() }));
  } catch {
    result = { kind: "network" };
  }
  if (result.kind === "not-configured") return { kind: "skip" };
  if (result.kind !== "ok") return { kind: "facts", facts: { soil: failedFact(), climate: failedFact() } };
  // The route is not on this reader yet: keep the record's own live-only soil, add nothing.
  if (result.status === 404 || result.status === 405) return { kind: "skip" };
  if (result.status >= 500) return { kind: "facts", facts: { soil: failedFact(), climate: failedFact() } };
  if (result.status < 200 || result.status >= 300) return { kind: "skip" };
  const facts = asRecord(asRecord(result.body)?.facts);
  if (!facts) return { kind: "skip" };
  const out: Partial<Record<LiveFactKey, JsonRecord>> = {};
  for (const key of LIVE_FACT_KEYS) {
    const f = facts[key];
    // A missing or malformed single fact is that fact's own failure, not the other's.
    out[key] = isFact(f) ? f : failedFact();
  }
  return { kind: "facts", facts: out };
}

/** Merge the live facts into a one-door body's `facts` map, additive: every other key is untouched. */
export function mergeLiveFacts(body: JsonRecord, live: OneDoorLiveFactsResult): JsonRecord {
  if (live.kind !== "facts") return body;
  const facts = asRecord(body.facts);
  if (!facts) return body;
  return { ...body, facts: { ...facts, ...live.facts } };
}
