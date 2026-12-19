/**
 * L07: read retrieval-api `GET /coverage` with a 60 s cache. Fail closed for serving:
 * if the registry cannot be read and there is no prior good snapshot, consumers see
 * an empty county set and a named refusal — never a hand-maintained FIPS list.
 */

import { retrievalBaseUrlFromEnv, retrievalBaseUrlUnsetReason } from "../retrievalEndpoint";
import {
  COVERAGE_CONTRACT,
  type CoverageCountyWire,
  type CoverageResponseBody,
} from "./wire";

export const COVERAGE_TTL_MS = 60_000;
export const COVERAGE_FAILURE_RETRY_MS = 15_000;
export const COVERAGE_MAX_STALE_MS = 10 * 60_000;

export type CoverageRefusalCode =
  | "coverage-unconfigured"
  | "coverage-fetch-failed"
  | "coverage-malformed"
  | "coverage-refused";

export interface CoverageSnapshot {
  readonly ok: boolean;
  readonly stale: boolean;
  readonly readAt: string | null;
  readonly revision: string | null;
  readonly refusalCode: CoverageRefusalCode | null;
  readonly refusalReason: string | null;
  readonly counties: readonly CoverageCountyWire[];
}

function resolveApiKey(): string | undefined {
  return (
    process.env.HAUSKA_RETRIEVAL_API_KEY?.trim() ||
    process.env.RETRIEVAL_API_KEY?.trim() ||
    process.env.BRIEF_RETRIEVAL_API_KEY?.trim()
  );
}

function isCoverageBody(body: unknown): body is CoverageResponseBody {
  if (!body || typeof body !== "object") return false;
  const o = body as CoverageResponseBody;
  return o.contract === COVERAGE_CONTRACT && Array.isArray(o.counties);
}

function emptySnapshot(
  partial: Pick<CoverageSnapshot, "refusalCode" | "refusalReason"> &
    Partial<Pick<CoverageSnapshot, "stale" | "readAt" | "counties" | "revision">>,
): CoverageSnapshot {
  return {
    ok: false,
    stale: partial.stale ?? false,
    readAt: partial.readAt ?? null,
    revision: partial.revision ?? null,
    refusalCode: partial.refusalCode,
    refusalReason: partial.refusalReason,
    counties: partial.counties ?? [],
  };
}

export type CoverageFetcher = (input: {
  baseUrl: string;
  apiKey: string;
  etag: string | null;
}) => Promise<{ status: number; body: unknown; etag: string | null }>;

async function defaultFetcher(input: {
  baseUrl: string;
  apiKey: string;
  etag: string | null;
}): Promise<{ status: number; body: unknown; etag: string | null }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.apiKey}`,
    Accept: "application/json",
  };
  if (input.etag) headers["If-None-Match"] = input.etag;
  const res = await fetch(`${input.baseUrl}/coverage`, { method: "GET", headers });
  const etag = res.headers.get("etag");
  if (res.status === 304) {
    return { status: 304, body: null, etag };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body, etag };
}

export interface CoverageClientOptions {
  ttlMs?: number;
  failureRetryMs?: number;
  maxStaleMs?: number;
  now?: () => number;
  baseUrl?: () => string | null;
  apiKey?: () => string | undefined;
  fetchCoverage?: CoverageFetcher;
}

export interface CoverageClient {
  warm(): Promise<void>;
  peek(): CoverageSnapshot;
  resetForTests(): void;
}

export function createCoverageClient(options: CoverageClientOptions = {}): CoverageClient {
  const ttl = options.ttlMs ?? COVERAGE_TTL_MS;
  const failureRetry = options.failureRetryMs ?? COVERAGE_FAILURE_RETRY_MS;
  const now = options.now ?? Date.now;
  const baseUrl = options.baseUrl ?? retrievalBaseUrlFromEnv;
  const apiKey = options.apiKey ?? resolveApiKey;
  const fetchCoverage = options.fetchCoverage ?? defaultFetcher;

  let counties: readonly CoverageCountyWire[] = [];
  let readAtMs: number | null = null;
  let revision: string | null = null;
  let stale = false;
  let everGood = false;
  let etag: string | null = null;
  let nextAttemptAt = 0;
  let inflight: Promise<void> | null = null;
  let lastRefusal: Pick<CoverageSnapshot, "refusalCode" | "refusalReason"> = {
    refusalCode: null,
    refusalReason: null,
  };

  function snapshot(ok: boolean): CoverageSnapshot {
    return {
      ok,
      stale,
      readAt: readAtMs === null ? null : new Date(readAtMs).toISOString(),
      revision,
      refusalCode: ok ? null : lastRefusal.refusalCode,
      refusalReason: ok ? null : lastRefusal.refusalReason,
      counties,
    };
  }

  async function refresh(): Promise<void> {
    const url = baseUrl();
    if (!url) {
      stale = true;
      lastRefusal = {
        refusalCode: "coverage-unconfigured",
        refusalReason: retrievalBaseUrlUnsetReason(),
      };
      nextAttemptAt = now() + failureRetry;
      return;
    }
    const key = apiKey();
    if (!key) {
      stale = true;
      lastRefusal = {
        refusalCode: "coverage-unconfigured",
        refusalReason: "retrieval-api key not configured",
      };
      nextAttemptAt = now() + failureRetry;
      return;
    }
    try {
      const res = await fetchCoverage({ baseUrl: url, apiKey: key, etag });
      if (res.status === 304 && everGood) {
        readAtMs = now();
        stale = false;
        lastRefusal = { refusalCode: null, refusalReason: null };
        nextAttemptAt = readAtMs + ttl;
        return;
      }
      if (res.status < 200 || res.status >= 300 || res.body === null) {
        stale = true;
        lastRefusal = {
          refusalCode: "coverage-fetch-failed",
          refusalReason: `coverage endpoint returned HTTP ${res.status}`,
        };
        nextAttemptAt = now() + failureRetry;
        return;
      }
      if (!isCoverageBody(res.body)) {
        stale = true;
        lastRefusal = {
          refusalCode: "coverage-malformed",
          refusalReason: "coverage endpoint returned a malformed body",
        };
        nextAttemptAt = now() + failureRetry;
        return;
      }
      if (res.body.refusal?.code) {
        stale = true;
        lastRefusal = {
          refusalCode: "coverage-refused",
          refusalReason: res.body.refusal.reason ?? res.body.refusal.code,
        };
        nextAttemptAt = now() + failureRetry;
        return;
      }
      counties = res.body.counties;
      readAtMs = now();
      revision = res.body.revision;
      stale = Boolean(res.body.stale);
      everGood = true;
      etag = res.etag ?? etag;
      lastRefusal = { refusalCode: null, refusalReason: null };
      nextAttemptAt = readAtMs + ttl;
    } catch (err) {
      stale = true;
      lastRefusal = {
        refusalCode: "coverage-fetch-failed",
        refusalReason: `coverage fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      };
      nextAttemptAt = now() + failureRetry;
    }
  }

  return {
    async warm() {
      if (now() < nextAttemptAt && everGood) return;
      inflight ??= refresh().finally(() => {
        inflight = null;
      });
      await inflight;
    },
    peek() {
      const maxStale = options.maxStaleMs ?? COVERAGE_MAX_STALE_MS;
      if (readAtMs !== null && everGood && now() - readAtMs > maxStale) {
        stale = true;
        lastRefusal = {
          refusalCode: "coverage-fetch-failed",
          refusalReason: "coverage registry cache exceeded max age",
        };
        return emptySnapshot({
          stale: true,
          readAt: new Date(readAtMs).toISOString(),
          revision,
          refusalCode: lastRefusal.refusalCode,
          refusalReason: lastRefusal.refusalReason,
          counties: [],
        });
      }
      const ok = everGood && counties.length > 0 && !stale;
      return snapshot(ok);
    },
    resetForTests() {
      counties = [];
      readAtMs = null;
      revision = null;
      stale = false;
      everGood = false;
      etag = null;
      nextAttemptAt = 0;
      inflight = null;
      lastRefusal = { refusalCode: null, refusalReason: null };
    },
  };
}

let defaultClient: CoverageClient | null = null;
let testSeedSnapshot: CoverageSnapshot | null = null;

export function seedCoverageRegistryForTests(snapshot: CoverageSnapshot | null): void {
  testSeedSnapshot = snapshot;
  defaultClient = null;
}

export function getCoverageClient(): CoverageClient {
  if (testSeedSnapshot) {
    return {
      async warm() {},
      peek: () => testSeedSnapshot!,
      resetForTests() {
        testSeedSnapshot = null;
        defaultClient = null;
      },
    };
  }
  defaultClient ??= createCoverageClient();
  return defaultClient;
}

export function setCoverageClientForTests(next: CoverageClient | null): void {
  testSeedSnapshot = null;
  defaultClient = next;
}