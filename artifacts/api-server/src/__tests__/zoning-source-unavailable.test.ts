/**
 * Boot hardening for #952: with the factory `zoning_source` unavailable the
 * server stays up, but every consumer of the zoning layers refuses with
 * 503 `zoning-source-unavailable` (Cache-Control: no-store, error-level log),
 * unrelated routes keep answering 200, and /healthz makes the state countable.
 *
 * The real app.ts (JSON error boundary included) is exercised; only the
 * router is replaced by the real county-score + health routers and one probe
 * route that calls a registry consumer directly (wiredZoningCityKeys) with no
 * route-level guard, to prove the app-level backstop.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextFunction, Request, Response } from "express";
import {
  clearZoningLayersRegistryForTests,
  installZoningLayersFromApprovedRows,
  wiredZoningCityKeys,
  ZoningSourceUnavailableError,
} from "@workspace/cad-ingest/zoning-layers";

vi.hoisted(() => {
  process.env.SERVICE_API_KEY = "test-service-key";
  // @workspace/db only builds a lazy pool from this; no connection is made.
  process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/test";
});

const log = vi.hoisted(() => ({
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
}));
const scorer = vi.hoisted(() => ({ run: vi.fn() }));

vi.mock("@workspace/codes", () => ({ startQueueWorker: () => {} }));
vi.mock("../lib/briefingGenerationJobsSweep", () => ({
  startBriefingGenerationJobsSweep: () => {},
}));
vi.mock("../lib/findingRunsSweep", () => ({ startFindingRunsSweep: () => {} }));
vi.mock("../lib/terrainGenerationJobsSweep", () => ({
  startTerrainJobsSweep: () => {},
}));
vi.mock("../lib/adapterCache", () => ({
  startAdapterCacheSweepWorker: () => {},
}));
vi.mock("../middlewares/session", () => ({
  DEFAULT_TENANT_ID: "default",
  sessionMiddleware: (_req: Request, _res: Response, next: NextFunction) =>
    next(),
}));
vi.mock("../middlewares/userRateLimit", () => ({
  userRateLimitMiddleware: (
    _req: Request,
    _res: Response,
    next: NextFunction,
  ) => next(),
}));
vi.mock("../middlewares/spaStatic", () => ({ mountSpaStatic: () => {} }));
vi.mock("../routes/brokerageBilling", () => ({
  stripeWebhookHandler: async () => {},
}));
vi.mock("pino-http", () => ({
  default: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock("../lib/logger", () => ({ logger: log }));
vi.mock("@workspace/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withClusterSweepLock: async (
    _db: unknown,
    _name: string,
    fn: (tx: unknown) => Promise<unknown>,
  ) => ({ acquired: true, result: await fn({ execute: async () => [] }) }),
}));
vi.mock("../lib/railScoring", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The real scorer reaches the registry through wiredZoningCityKeys; the fake
  // does the same read so a loaded registry is genuinely consumed.
  runRailScore: (...args: unknown[]) => scorer.run(...args),
}));
vi.mock("../routes", async () => {
  const { Router } = await import("express");
  const { countyRailScoreRouter } = await import("../routes/countyRailScore");
  const { default: healthRouter } = await import("../routes/health");
  const router = Router();
  router.use(healthRouter);
  router.use("/county-ledger", countyRailScoreRouter);
  router.get("/zoning-test/unguarded-consumer", (_req, res) => {
    res.json({ wired: [...wiredZoningCityKeys("48491")].sort() });
  });
  return { default: router };
});

const { default: app } = await import("../app");

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_ROWS = JSON.parse(
  readFileSync(
    join(
      HERE,
      "../../../../lib/cad-ingest/src/__tests__/__fixtures__/zoning-source-seed-rows.json",
    ),
    "utf8",
  ),
);
const AUTH = { Authorization: "Bearer test-service-key" };

beforeEach(() => {
  log.error.mockClear();
  scorer.run.mockReset();
  scorer.run.mockImplementation(async () => ({
    totals: { cellsWritten: 0 },
    wiredAt48491: wiredZoningCityKeys("48491").size,
  }));
});

afterEach(() => {
  delete process.env.ZONING_SOURCE_BOOT_STRICT;
  installZoningLayersFromApprovedRows(SEED_ROWS);
});

describe("zoning source UNAVAILABLE (empty rows)", () => {
  beforeEach(() => clearZoningLayersRegistryForTests());

  it("zoning route refuses 503 zoning-source-unavailable, no-store, logged at error", async () => {
    const res = await request(app)
      .post("/api/county-ledger/score?dryRun=1")
      .set(AUTH);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("zoning-source-unavailable");
    expect(typeof res.body.reason).toBe("string");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(scorer.run).not.toHaveBeenCalled();
    const logged = log.error.mock.calls.find(([, msg]) =>
      String(msg).includes("zoning_source_unavailable"),
    );
    expect(logged).toBeDefined();
  });

  it("every refusal is logged (two refusals, two error logs)", async () => {
    await request(app).post("/api/county-ledger/score").set(AUTH);
    await request(app).post("/api/county-ledger/score").set(AUTH);
    const n = log.error.mock.calls.filter(([, msg]) =>
      String(msg).includes("zoning_source_unavailable"),
    ).length;
    expect(n).toBe(2);
  });

  it("an unrelated route still answers 200", async () => {
    const res = await request(app).get("/api/county-ledger/score/registry");
    expect(res.status).toBe(200);
    expect(res.body.scoreable).toBeDefined();
  });

  it("a consumer with no route guard still gets the named 503 (app backstop)", async () => {
    const res = await request(app).get("/api/zoning-test/unguarded-consumer");
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("zoning-source-unavailable");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("/healthz reports unavailable, HTTP status unchanged (200)", async () => {
    const res = await request(app).get("/api/healthz");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.zoningSource.state).toBe("unavailable");
    expect(res.body.zoningSource.count).toBe(0);
    expect(typeof res.body.zoningSource.reason).toBe("string");
  });

  it("/healthz goes 503 only with ZONING_SOURCE_BOOT_STRICT=1", async () => {
    process.env.ZONING_SOURCE_BOOT_STRICT = "1";
    const res = await request(app).get("/api/healthz");
    expect(res.status).toBe(503);
    expect(res.body.zoningSource.state).toBe("unavailable");
  });
});

describe("zoning source LOADED (control)", () => {
  beforeEach(() => installZoningLayersFromApprovedRows(SEED_ROWS));

  it("zoning route serves and actually reads the registry", async () => {
    const res = await request(app)
      .post("/api/county-ledger/score?dryRun=1")
      .set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.wiredAt48491).toBeGreaterThan(0);
    expect(scorer.run).toHaveBeenCalledTimes(1);
  });

  it("an unguarded consumer serves its data", async () => {
    const res = await request(app).get("/api/zoning-test/unguarded-consumer");
    expect(res.status).toBe(200);
    expect(res.body.wired).toContain("georgetown-tx");
  });

  it("/healthz reports loaded with the count", async () => {
    const res = await request(app).get("/api/healthz");
    expect(res.status).toBe(200);
    expect(res.body.zoningSource).toEqual({
      state: "loaded",
      count: SEED_ROWS.length,
      reason: null,
    });
  });

  it("a mid-run unavailable error maps to the 503, not the generic rail_score_failed 500", async () => {
    scorer.run.mockRejectedValueOnce(
      new ZoningSourceUnavailableError("registry cleared mid-run"),
    );
    const res = await request(app).post("/api/county-ledger/score").set(AUTH);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("zoning-source-unavailable");
  });
});
