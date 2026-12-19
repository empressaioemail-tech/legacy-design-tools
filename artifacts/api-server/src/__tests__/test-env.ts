import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installZoningLayersFromApprovedRows } from "@workspace/cad-ingest/zoning-layers";

/**
 * Vitest setupFile: provision env vars BEFORE any test module's imports
 * resolve. Vitest evaluates setupFiles ahead of the test-file module graph,
 * so anything we set here is visible to top-level singletons (e.g. the
 * `anthropic` SDK client and lib/db's Pool) when they initialize on import.
 *
 * Pin NODE_ENV=test — some CI images export production, which would flip
 * sessionMiddleware into fail-closed mode and break route suites that rely
 * on dev overrides or unsigned test tokens.
 */
process.env.NODE_ENV = "test";

// Briefing engine: BRIEFING_LLM_MODE is now required (fail-loud when
// unset — no implicit mock default). Tests want the deterministic mock
// generator, so request it explicitly here.
if (!process.env.BRIEFING_LLM_MODE?.trim()) {
  process.env.BRIEFING_LLM_MODE = "mock";
}

// C3 BFF: spine client requires a configured engine-api URL at runtime.
// Integration tests delegate spine routing to local engines via
// engine-spine-test-setup.ts; this dummy URL satisfies any direct client use.
if (!process.env.ENGINE_API_URL?.trim()) {
  process.env.ENGINE_API_URL = "http://engine.test.invalid";
}

/**
 *
 * We deliberately:
 *   - point Anthropic at a bogus base URL so the singleton initializes
 *     without errors but any real outbound call fails fast (tests that
 *     exercise the route mock the module entirely);
 *   - clear OPENAI_API_KEY so the embeddings module's "no_api_key" branch
 *     is taken — keeps codes tests fully deterministic and offline;
 *   - keep DATABASE_URL untouched (the test schema lifecycle in setup.ts
 *     reads it via @workspace/db/testing).
 */

if (!process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL) {
  process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL = "http://anthropic.test.invalid";
}
if (!process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY) {
  process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY = "test-key-not-real";
}

// Force the embeddings module's no-key branch in every test. We stash the
// original (if any) into SMOKE_OPENAI_API_KEY first so the Land Use smoke
// test can opt back in to real embeddings without other tests' offline
// invariants drifting. Without the stash, an operator running `pnpm test`
// with OPENAI_API_KEY in their env would silently take the vector path in
// every test that asserts the lexical-fallback shape.
if (process.env.OPENAI_API_KEY && !process.env.SMOKE_OPENAI_API_KEY) {
  process.env.SMOKE_OPENAI_API_KEY = process.env.OPENAI_API_KEY;
}
delete process.env.OPENAI_API_KEY;

// Disable the queue worker's first-tick setTimeout in case any test imports
// app.ts directly. Tests that mount routes use buildTestApp() (which doesn't
// call startQueueWorker) so this is belt-and-suspenders.
process.env.CODE_ATOM_QUEUE_TICK_MS = "999999999";

// P-492: the lifecycle drain's tests call runLifecycleDrainTick directly; a
// background tick from an imported app.ts must not race them.
process.env.SS_LIFECYCLE_DRAIN_INTERVAL_MS = "0";

// A04.7: pin the snapshot secret so tests can send the right header.
// snapshotSecret.ts caches the first value it sees at module load; without
// this, dev mode would generate a random per-process value that the test
// has no way to read.
process.env.SNAPSHOT_SECRET = "test-snapshot-secret";

// Task #29 — signed session tokens (Bearer + pr_session cookie). Route
// integration tests mint/verify HMAC tokens; pin a stable secret here so
// CI and local runs agree without per-file env setup.
if (!process.env.SESSION_SECRET?.trim()) {
  process.env.SESSION_SECRET = "test-session-secret";
}

// Offline by default. The api-server suite is meant to run with no network,
// but a route that reaches a live county GIS or civic host through an
// un-mocked `fetch` (e.g. captureParcelKey -> resolveCountyApnByPoint, or
// resolvePointCountyByPip -> countyArcGisContainsPoint against
// maps.co.bastrop.tx.us) silently depends on that host answering. When the
// host stops answering quickly (blackholed instead of refused), every such
// call waits out its own 10s upstream timeout, per retry, and the brokerage
// route tests blow their 20s testTimeout (2026-12-11, no code change).
//
// Reject any non-loopback request immediately, the way a refused connection
// would look, so adapters take their real degrade path in milliseconds.
// Loopback is untouched (supertest servers, local fakes). Tests that stub
// `fetch` themselves (vi.stubGlobal / vi.spyOn) replace this wrapper and are
// unaffected. Opt out with TEST_ALLOW_NETWORK=1 (live smoke runs) — the Land
// Use smoke already sets SMOKE_OPENAI_API_KEY, which also opts out.
if (
  process.env.TEST_ALLOW_NETWORK !== "1" &&
  !process.env.SMOKE_OPENAI_API_KEY &&
  typeof globalThis.fetch === "function"
) {
  const realFetch = globalThis.fetch.bind(globalThis);
  const isLoopback = (host: string): boolean =>
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1" ||
    host.endsWith(".localhost");
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let host = "";
    let url = "";
    try {
      url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      host = new URL(url).hostname;
    } catch {
      return realFetch(input, init);
    }
    if (isLoopback(host)) return realFetch(input, init);
    const err = new TypeError("fetch failed");
    (err as TypeError & { cause?: unknown }).cause = Object.assign(
      new Error(`connect ECONNREFUSED ${host} (api-server tests are offline)`),
      { code: "ECONNREFUSED" },
    );
    return Promise.reject(err);
  }) as typeof fetch;
}

const _testEnvDir = dirname(fileURLToPath(import.meta.url));
installZoningLayersFromApprovedRows(
  JSON.parse(
    readFileSync(
      join(
        _testEnvDir,
        "../../../../lib/cad-ingest/src/__tests__/__fixtures__/zoning-source-seed-rows.json",
      ),
      "utf8",
    ),
  ),
);
