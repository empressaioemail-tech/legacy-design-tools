/**
 * find_nearest_parcels is priced 2 cents (charged by the MCP wrapper) and its
 * result never carries an owner or a dollar field, so the route behind it must
 * NOT demand the $1 property lookup on the subject. Hydrology and subsurface
 * only return a degraded stub and are not lookup-gated either. Auth stays.
 *
 * No database: the lookup check is stubbed to "not paid" and the real
 * `requirePePaidOrPropertyUnlocked` is left in place elsewhere, so a regression
 * that re-adds the gate answers 402 here.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://nearest-test:unused@127.0.0.1:1/unused";
  }
});

vi.mock("@workspace/db/smartsite-credits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/db/smartsite-credits")>()),
  isLookupPaid: vi.fn(async () => false),
  readState: vi.fn(async () => ({ hasPaid: false, paused: false, balance: 1000 })),
}));

vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  const empty = (): Record<string, unknown> => {
    const chain: Record<string, unknown> = {};
    for (const m of ["from", "where", "limit", "orderBy", "innerJoin", "leftJoin", "groupBy", "offset"]) {
      chain[m] = () => chain;
    }
    chain.then = (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve([]).then(res, rej);
    return chain;
  };
  return {
    ...actual,
    db: { select: () => empty(), selectDistinct: () => empty(), execute: async () => ({ rows: [] }) },
  };
});

const { default: propertyExplorerRouter } = await import("../routes/propertyExplorer");

function app(signedIn: boolean) {
  const a = express();
  a.use(express.json());
  a.use((req: Request, _res: Response, next: NextFunction) => {
    if (signedIn) {
      (req as unknown as { session: unknown }).session = {
        tenantId: "default",
        requestor: { kind: "user", id: "user-credits-only" },
      };
    } else {
      (req as unknown as { session: unknown }).session = { tenantId: "default" };
    }
    next();
  });
  a.use("/api", propertyExplorerRouter);
  return a;
}

describe("research routes that are priced per call, not lookup-gated", () => {
  let routeSrc = "";
  beforeAll(() => {
    routeSrc = readFileSync(fileURLToPath(new URL("../routes/propertyExplorer.ts", import.meta.url)), "utf8");
  });

  it("a signed-in credits user with NO paid lookup is not refused with lookup_not_paid on nearest-parcels", async () => {
    const res = await request(app(true))
      .post("/api/property-explorer/v1/research/nearest-parcels")
      .send({ parcelNodeId: "48021:32342" });
    expect(res.status).not.toBe(402);
    expect(JSON.stringify(res.body)).not.toContain("lookup_not_paid");
  });

  it("hydrology and subsurface answer their degraded stub, not a lookup refusal", async () => {
    for (const path of ["hydrology", "subsurface"]) {
      const res = await request(app(true))
        .post(`/api/property-explorer/v1/research/${path}`)
        .send({ parcelNodeId: "48021:32342" });
      expect(res.status).toBe(503);
      expect(res.body.error).toBe("spine_degraded");
    }
  });

  it("auth is kept: an anonymous caller is still 401", async () => {
    const res = await request(app(false))
      .post("/api/property-explorer/v1/research/nearest-parcels")
      .send({ parcelNodeId: "48021:32342" });
    expect(res.status).toBe(401);
  });

  it("the nearest-parcels route block does not use the lookup gate (the layer manifest still does)", () => {
    const start = routeSrc.indexOf('"/property-explorer/v1/research/nearest-parcels"');
    const end = routeSrc.indexOf("async (req: Request, res: Response)", start);
    expect(start).toBeGreaterThan(0);
    expect(routeSrc.slice(start, end)).not.toContain("requirePePaidOrPropertyUnlocked");
    expect(routeSrc).toContain("research/layer-manifest/:runId");
  });
});

describe("nearest-parcels served-county gate on the anchor (owner ruling 2026-12-19)", () => {
  it("an anchor in an unserved county is 404 county_out_of_coverage; unreadable registry is 503", async () => {
    const { seedCoverageRegistryForTests } = await import("../lib/coverage/coverageClient");
    const { servedGateProdRows, snapshotFromRows } = await import("../lib/coverage/testCoverageFixtures");
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const res = await request(app(true))
      .post("/api/property-explorer/v1/research/nearest-parcels")
      .send({ parcelNodeId: "48339:100004" });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      error: "county_out_of_coverage",
      outOfCoverageCounty: { countyFips: "48339", countyName: "Montgomery" },
    });
    seedCoverageRegistryForTests(snapshotFromRows([], { ok: false, refusalCode: "coverage-fetch-failed", refusalReason: "down" }));
    const down = await request(app(true))
      .post("/api/property-explorer/v1/research/nearest-parcels")
      .send({ parcelNodeId: "48053:10001" });
    expect(down.status).toBe(503);
    expect(down.body.error).toBe("coverage_check_unavailable");
  });
});
