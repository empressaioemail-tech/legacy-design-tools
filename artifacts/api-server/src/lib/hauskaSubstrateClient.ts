/**
 * Hauska substrate client — reads the live Hauska code catalog so Cortex
 * surfaces (the Code Library, QA-17) can list every ingested jurisdiction
 * instead of only the two with a cortex-prod-local `code_atoms` corpus.
 *
 * Picks an implementation off `HAUSKA_SUBSTRATE_MODE`:
 *   - `mock` (default): returns a hermetic fixture catalog so dev/CI run
 *     without a live substrate or an authenticated key.
 *   - `retrieval`: reads `GET /jurisdictions` on the Hauska retrieval API,
 *     the same service and credentials the one-door readers in this package
 *     already use (`HAUSKA_RETRIEVAL_API_URL` / `RETRIEVAL_API_URL` /
 *     `BRIEF_RETRIEVAL_API_URL`, and `HAUSKA_RETRIEVAL_API_KEY` /
 *     `RETRIEVAL_API_KEY` / `BRIEF_RETRIEVAL_API_KEY`). Throws at boot if
 *     either is missing.
 *   - `mcp`: the retired name for `retrieval`. hauska-mcp-server is gone
 *     (Nick, 2026-12-23); the value is still accepted so a deploy that still
 *     sets it keeps reading the catalog, but it now reads the retrieval API
 *     and needs the retrieval URL and key, not `HAUSKA_MCP_URL` /
 *     `HAUSKA_MCP_KEY`.
 *
 * Why this is a faithful replacement: hauska-mcp-server's `list_jurisdictions`
 * tool was a pass-through to retrieval-api `GET /jurisdictions`
 * (`quality_bar_only: false` sent no `qualityBarOnly`; an authenticated key
 * sent no `accessPolicies` filter), then wrapped the rows in an envelope. The
 * ADR-017 `accessPolicy` partition is applied by retrieval-api itself: with
 * no `accessPolicies` parameter a bearer-authenticated caller sees every
 * jurisdiction, including the `platform-internal` ones (Bastrop County,
 * Elgin, Hutto). The rows have the same shape either way
 * (`JurisdictionStatusSnapshot`), so only the envelope unwrap went away.
 */

import { logger } from "./logger";
import { retrievalBaseUrlFromEnv, RETRIEVAL_BASE_URL_ENV_NAMES } from "./retrievalEndpoint";

/**
 * ADR-017 atom access tier, per `@empressaio/atom-contract@^1.1.0`. The
 * substrate stamps this on each `jurisdiction-corpus` atom; surfaces
 * that gate on visibility branch on it. A jurisdiction that omits the
 * field on the wire is treated as `"public-free"`.
 */
export type SubstrateAccessPolicy =
  | "public-free"
  | "public-paid"
  | "platform-internal"
  | "tenant-private";

const ACCESS_POLICIES: ReadonlySet<string> = new Set<SubstrateAccessPolicy>([
  "public-free",
  "public-paid",
  "platform-internal",
  "tenant-private",
]);

function isAccessPolicy(v: unknown): v is SubstrateAccessPolicy {
  return typeof v === "string" && ACCESS_POLICIES.has(v);
}

/** One jurisdiction as the Code Library renders it. */
export interface SubstrateJurisdiction {
  /** Stable jurisdiction tenant slug from the substrate, e.g. `bastrop-tx`. */
  key: string;
  /** Human display name. Falls back to `key` when the wire omits it. */
  displayName: string;
  /** Atom count in the substrate corpus for this jurisdiction. */
  atomCount: number;
  /** ADR-017 access tier. Absent on the wire ⇒ `"public-free"`. */
  accessPolicy: SubstrateAccessPolicy;
  /** Eval-harness quality bar (`passing`, `failing`, `not-evaluated`, …). */
  qualityBar: string;
  /** Corpus drift status (`clean`, `amendments-pending`, `stale`). */
  driftStatus: string;
  /** ISO timestamp the corpus was last refreshed; null when never. */
  lastRefreshedAt: string | null;
}

export interface SubstrateCatalog {
  /**
   * `retrieval` when the catalog came live from the Hauska retrieval API;
   * `mock` for the hermetic fixture. Surfaced so the UI (and an
   * operator verifying QA-17) can tell a real call from the fixture.
   */
  source: "retrieval" | "mock";
  jurisdictions: SubstrateJurisdiction[];
  /** Full catalog size before optional `states` / `keys` / `q` filter (v3). */
  total?: number;
  /** Rows returned after filter (v3). */
  filtered?: number;
}

/**
 * Surfaced verbatim by the route as `code`. `substrate_unreachable` is
 * operator-actionable (URL wrong, server down, timeout); `substrate_rejected`
 * means the retrieval API answered with a non-2xx status (key rejected,
 * upstream 5xx); `substrate_invalid_response` means a 200 came back in a
 * shape we don't trust.
 */
export class SubstrateError extends Error {
  constructor(
    public readonly code:
      | "substrate_unreachable"
      | "substrate_rejected"
      | "substrate_invalid_response"
      | "substrate_unknown",
    message: string,
  ) {
    super(message);
    this.name = "SubstrateError";
    Object.setPrototypeOf(this, SubstrateError.prototype);
  }
}

export interface HauskaSubstrateClient {
  listJurisdictions(): Promise<SubstrateCatalog>;
}

// ---------------------------------------------------------------------------
// Mock client
// ---------------------------------------------------------------------------

/**
 * Hermetic fixture catalog: the five jurisdictions QA-17 expects the
 * Code Library to list once cortex-api is wired to the substrate — two
 * `public-free`, three `platform-internal`. Atom counts are illustrative
 * fixtures (Hutto's 1716 matches the QA-10 UDC ingest; the rest are
 * representative). REAL counts come from `retrieval` mode against the live
 * substrate — `mock` mode exists to prove the wiring and the UI without
 * a minted product key.
 */
export const MOCK_SUBSTRATE_JURISDICTIONS: ReadonlyArray<SubstrateJurisdiction> =
  [
    {
      key: "grand-county-ut",
      displayName: "Grand County, UT",
      atomCount: 290,
      accessPolicy: "public-free",
      qualityBar: "passing",
      driftStatus: "clean",
      lastRefreshedAt: "2026-05-19T00:00:00.000Z",
    },
    {
      key: "bastrop-tx",
      displayName: "Bastrop, TX",
      atomCount: 412,
      accessPolicy: "public-free",
      qualityBar: "passing",
      driftStatus: "clean",
      lastRefreshedAt: "2026-05-19T00:00:00.000Z",
    },
    {
      key: "bastrop-county-tx",
      displayName: "Bastrop County, TX",
      atomCount: 357,
      accessPolicy: "platform-internal",
      qualityBar: "passing",
      driftStatus: "clean",
      lastRefreshedAt: "2026-05-19T00:00:00.000Z",
    },
    {
      key: "elgin-tx",
      displayName: "Elgin, TX",
      atomCount: 268,
      accessPolicy: "platform-internal",
      qualityBar: "passing",
      driftStatus: "clean",
      lastRefreshedAt: "2026-05-19T00:00:00.000Z",
    },
    {
      key: "hutto-tx",
      displayName: "Hutto, TX",
      atomCount: 1716,
      accessPolicy: "platform-internal",
      qualityBar: "passing",
      driftStatus: "clean",
      lastRefreshedAt: "2026-05-19T00:00:00.000Z",
    },
  ];

export interface MockHauskaSubstrateClientOptions {
  /** When set, `listJurisdictions` throws this instead of returning. */
  failWith?: SubstrateError;
  /** Override the fixture set (tests pin specific shapes). */
  jurisdictions?: ReadonlyArray<SubstrateJurisdiction>;
}

export class MockHauskaSubstrateClient implements HauskaSubstrateClient {
  constructor(private readonly opts: MockHauskaSubstrateClientOptions = {}) {}

  async listJurisdictions(): Promise<SubstrateCatalog> {
    if (this.opts.failWith) throw this.opts.failWith;
    return {
      source: "mock",
      jurisdictions: [
        ...(this.opts.jurisdictions ?? MOCK_SUBSTRATE_JURISDICTIONS),
      ],
    };
  }
}

// ---------------------------------------------------------------------------
// Retrieval client
// ---------------------------------------------------------------------------

/** One row of `GET /jurisdictions` — a `JurisdictionStatusSnapshot`. */
interface RawSnapshot {
  jurisdictionTenant?: unknown;
  jurisdictionName?: unknown;
  atomCount?: unknown;
  accessPolicy?: unknown;
  qualityBar?: unknown;
  driftStatus?: unknown;
  lastRefreshedAt?: unknown;
}

function snapshotToJurisdiction(raw: RawSnapshot): SubstrateJurisdiction | null {
  const key =
    typeof raw.jurisdictionTenant === "string" && raw.jurisdictionTenant
      ? raw.jurisdictionTenant
      : null;
  if (!key) return null;
  return {
    key,
    displayName:
      typeof raw.jurisdictionName === "string" && raw.jurisdictionName
        ? raw.jurisdictionName
        : key,
    atomCount: typeof raw.atomCount === "number" ? raw.atomCount : 0,
    // ADR-017: an absent accessPolicy is treated as public-free, matching
    // the engine docstring and `@empressaio/atom-contract` semantics.
    accessPolicy: isAccessPolicy(raw.accessPolicy)
      ? raw.accessPolicy
      : "public-free",
    qualityBar:
      typeof raw.qualityBar === "string" ? raw.qualityBar : "not-evaluated",
    driftStatus:
      typeof raw.driftStatus === "string" ? raw.driftStatus : "clean",
    lastRefreshedAt:
      typeof raw.lastRefreshedAt === "string" ? raw.lastRefreshedAt : null,
  };
}

/**
 * Parse a retrieval-api `GET /jurisdictions` body (`{ jurisdictions: [...] }`)
 * into substrate jurisdictions. Exported for direct unit testing without a
 * live server.
 */
export function parseJurisdictionsBody(body: unknown): SubstrateJurisdiction[] {
  const rows = (body as { jurisdictions?: unknown } | null)?.jurisdictions;
  if (!Array.isArray(rows)) {
    throw new SubstrateError(
      "substrate_invalid_response",
      "GET /jurisdictions body is missing jurisdictions[]",
    );
  }
  const out: SubstrateJurisdiction[] = [];
  for (const row of rows) {
    const j = snapshotToJurisdiction((row ?? {}) as RawSnapshot);
    if (j) out.push(j);
  }
  return out;
}

/** The retrieval API key, by the same names the one-door readers accept. */
export function retrievalApiKeyFromEnv(): string | undefined {
  return (
    process.env.HAUSKA_RETRIEVAL_API_KEY?.trim() ||
    process.env.RETRIEVAL_API_KEY?.trim() ||
    process.env.BRIEF_RETRIEVAL_API_KEY?.trim() ||
    undefined
  );
}

export interface RetrievalHauskaSubstrateClientOptions {
  /** Retrieval API origin (no trailing slash needed). */
  baseUrl: string;
  /** Retrieval API key, sent as `Authorization: Bearer`. */
  key: string;
  /** Overall request budget. Default 15 s. */
  timeoutMs?: number;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
}

/**
 * Production client: `GET {retrieval}/jurisdictions` with a bearer key.
 * No `accessPolicies` filter is sent, so the caller sees every tier — what
 * the Cortex product key saw through hauska-mcp-server.
 */
export class RetrievalHauskaSubstrateClient implements HauskaSubstrateClient {
  private readonly timeoutMs: number;

  constructor(private readonly opts: RetrievalHauskaSubstrateClientOptions) {
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async listJurisdictions(): Promise<SubstrateCatalog> {
    const doFetch = this.opts.fetchImpl ?? fetch;
    const url = `${this.opts.baseUrl.replace(/\/+$/, "")}/jurisdictions`;
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.opts.key}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // Server down, bad URL, timeout, transport error: the
      // operator-actionable bucket.
      throw new SubstrateError(
        "substrate_unreachable",
        `Hauska retrieval request failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new SubstrateError(
        "substrate_rejected",
        `GET /jurisdictions answered ${res.status}: ${text.slice(0, 300)}`,
      );
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new SubstrateError(
        "substrate_invalid_response",
        "GET /jurisdictions returned a non-JSON body",
      );
    }
    const jurisdictions = parseJurisdictionsBody(body);
    logger.info(
      { mode: "retrieval", count: jurisdictions.length },
      "hauska substrate: GET /jurisdictions ok",
    );
    return { source: "retrieval", jurisdictions };
  }
}

// ---------------------------------------------------------------------------
// Env factory + process-wide singleton
// ---------------------------------------------------------------------------

/** Lazily-resolved process-wide singleton; tests override via setHauskaSubstrateClient. */
let cached: HauskaSubstrateClient | null = null;
let cachedFromEnv = true;

let catalogCache: { fetchedAt: number; catalog: SubstrateCatalog } | null =
  null;

function catalogCacheTtlMs(): number {
  const raw = process.env.SUBSTRATE_CATALOG_CACHE_TTL_MS;
  const n = raw ? Number(raw) : 600_000;
  return Number.isFinite(n) && n > 0 ? n : 600_000;
}

class CachedHauskaSubstrateClient implements HauskaSubstrateClient {
  constructor(private readonly inner: HauskaSubstrateClient) {}

  async listJurisdictions(): Promise<SubstrateCatalog> {
    const ttl = catalogCacheTtlMs();
    if (catalogCache && Date.now() - catalogCache.fetchedAt < ttl) {
      logger.info(
        { mode: catalogCache.catalog.source, count: catalogCache.catalog.jurisdictions.length },
        "hauska substrate: cache hit",
      );
      return catalogCache.catalog;
    }
    const catalog = await this.inner.listJurisdictions();
    catalogCache = { fetchedAt: Date.now(), catalog };
    logger.info(
      { mode: catalog.source, count: catalog.jurisdictions.length },
      "hauska substrate: cache miss",
    );
    return catalog;
  }
}

export function clearHauskaSubstrateCatalogCache(): void {
  catalogCache = null;
}

/** Operator QA — substrate mode + cache snapshot (no retrieval round-trip). */
export function getSubstrateHealthSnapshot(): {
  mode: string;
  retrievalUrlConfigured: boolean;
  retrievalKeyConfigured: boolean;
  cacheAgeMs: number | null;
  cachedJurisdictionCount: number | null;
  cachedSource: SubstrateCatalog["source"] | null;
} {
  const mode = (process.env.HAUSKA_SUBSTRATE_MODE ?? "mock").toLowerCase();
  return {
    mode,
    retrievalUrlConfigured: Boolean(retrievalBaseUrlFromEnv()),
    retrievalKeyConfigured: Boolean(retrievalApiKeyFromEnv()),
    cacheAgeMs: catalogCache
      ? Date.now() - catalogCache.fetchedAt
      : null,
    cachedJurisdictionCount: catalogCache?.catalog.jurisdictions.length ?? null,
    cachedSource: catalogCache?.catalog.source ?? null,
  };
}

export function getHauskaSubstrateClient(): HauskaSubstrateClient {
  if (cached) return cached;
  cached = new CachedHauskaSubstrateClient(buildFromEnv());
  cachedFromEnv = true;
  return cached;
}

export function setHauskaSubstrateClient(
  client: HauskaSubstrateClient | null,
): void {
  catalogCache = null;
  cached = client ? new CachedHauskaSubstrateClient(client) : null;
  cachedFromEnv = client === null;
}

/** `retrieval`, or its retired alias `mcp`. */
function isRetrievalMode(mode: string): boolean {
  return mode === "retrieval" || mode === "mcp";
}

function requireRetrievalEnv(mode: string): { baseUrl: string; key: string } {
  const baseUrl = retrievalBaseUrlFromEnv();
  const key = retrievalApiKeyFromEnv();
  if (!baseUrl || !key) {
    throw new Error(
      `HAUSKA_SUBSTRATE_MODE=${mode} requires a retrieval URL (one of ${RETRIEVAL_BASE_URL_ENV_NAMES.join(", ")}) ` +
        "and a retrieval key (HAUSKA_RETRIEVAL_API_KEY or RETRIEVAL_API_KEY) to be set",
    );
  }
  return { baseUrl, key };
}

function buildFromEnv(): HauskaSubstrateClient {
  const mode = (process.env.HAUSKA_SUBSTRATE_MODE ?? "mock").toLowerCase();
  if (isRetrievalMode(mode)) {
    const { baseUrl, key } = requireRetrievalEnv(mode);
    if (mode === "mcp") {
      logger.warn(
        { mode },
        "HAUSKA_SUBSTRATE_MODE=mcp is retired (hauska-mcp-server is gone); reading the retrieval API. Set HAUSKA_SUBSTRATE_MODE=retrieval.",
      );
    }
    logger.info({ mode: "retrieval" }, "Hauska substrate client wired in retrieval mode");
    return new RetrievalHauskaSubstrateClient({ baseUrl, key });
  }
  if (mode !== "mock") {
    logger.warn(
      { mode },
      "HAUSKA_SUBSTRATE_MODE is not 'retrieval' or 'mock' — falling back to mock client",
    );
  }
  logger.info({ mode: "mock" }, "Hauska substrate client wired in mock mode");
  return new MockHauskaSubstrateClient();
}

/**
 * Boot-time fail-fast: when HAUSKA_SUBSTRATE_MODE=retrieval (or the retired
 * alias `mcp`), refuse to start unless the retrieval URL and key are both
 * set. Called from the server entrypoint so a misconfigured deploy surfaces
 * at boot rather than at the first Code Library request. Mock mode (the
 * default) boots clean with no env config.
 */
export function validateHauskaSubstrateEnvAtBoot(): void {
  const mode = (process.env.HAUSKA_SUBSTRATE_MODE ?? "mock").toLowerCase();
  if (!isRetrievalMode(mode)) return;
  requireRetrievalEnv(mode);
}

/** Test-only: tells you whether the cached client came from the env factory. */
export function __hauskaSubstrateClientIsFromEnvForTests(): boolean {
  return cachedFromEnv;
}
