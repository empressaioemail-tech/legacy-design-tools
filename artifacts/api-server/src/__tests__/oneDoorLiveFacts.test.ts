/**
 * LIVE FACTS (soil + climate) on the full read (research/brief, depth node, one-door `on`),
 * through the real router with the reader injected through both client seams.
 *
 * No database: `@workspace/db`'s `db` is a stub whose reads return no rows
 * (so the old path behaves as it does today for a parcel with no bake: the
 * honest `not_baked` / brief miss), and the PE entitlement module is stubbed
 * to a header-chosen plan. The reader is injected through the client's own
 * seam. Synthetic values only.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";

vi.hoisted(() => {
  // @workspace/db refuses to load without a URL; no query is ever issued.
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://one-door-test:unused@127.0.0.1:1/unused";
  }
});

// research/brief now spends the property lookup from the caller's credit. This suite is not about
// credits: the charge is stubbed as already paid (the ledger is covered in smartsite-brief-lookup-charge.test.ts).
vi.mock("../lib/smartsiteCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/smartsiteCredits")>()),
  chargeOrRefuse: async () => ({ ok: true, charged: false, reason: "already_paid", balanceAfter: 0 }),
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
    db: {
      select: () => empty(),
      selectDistinct: () => empty(),
      execute: async () => ({ rows: [] }),
    },
  };
});

type Tier = "anonymous" | "solo" | "studio";
function tierOf(req: Request): Tier {
  const t = req.header("x-test-tier");
  return t === "solo" || t === "studio" ? t : "anonymous";
}

vi.mock("../lib/peEntitlement", async () => {
  const actual = await vi.importActual<typeof import("../lib/peEntitlement")>("../lib/peEntitlement");
  return {
    ...actual,
    resolvePeEntitlement: vi.fn(async (req: Request) => {
      const tier = tierOf(req);
      return {
        userId: tier === "anonymous" ? null : `user-od-${tier}`,
        devRole: tier === "studio", // "studio" is a test label for the operator dev role
        accessTier: tier === "anonymous" ? "free" : "paid",
      };
    }),
    grantsOwnerCoGatedFields: vi.fn(
      async (_userId: string | null, devRole: boolean) => devRole === true,
    ),
    requirePeAuthenticated: (_req: Request, _res: Response, next: NextFunction) => next(),
    requirePePaidOrPropertyUnlocked: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  };
});

const { setOneDoorPlacementReaderForTests } = await import("../routes/brokerageNodeFacets");
const { default: propertyExplorerRouter } = await import("../routes/propertyExplorer");
const { setOneDoorFetcherForTests, resetOneDoorModeMemoryForTests } = await import("../lib/oneDoor/oneDoorReaderClient");
const { setOneDoorLiveFetcherForTests, readOneDoorLiveFacts, readOneDoorGroundElevation, mergeLiveFacts } = await import("../lib/oneDoor/oneDoorLiveFacts");
const { setParcelRecordFetcherForTests } = await import("../lib/parcelRecordReaderClient");
const { OD_PARCEL, odDefaultFacts, odReaderBody } = await import("./oneDoorFixtures");

function app() {
  const a = express();
  a.use(express.json());
  a.use((req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { session: unknown }).session = { tenantId: "default", requestor: { kind: "user", id: "user-od-studio" } };
    (req as unknown as { brokerageAuth: unknown }).brokerageAuth = { tier: "user" };
    next();
  });
  a.use("/api", propertyExplorerRouter);
  return a;
}

const brief = () =>
  request(app())
    .post("/api/property-explorer/v1/research/brief")
    .set("x-test-tier", "studio")
    .send({ parcelNodeId: OD_PARCEL, depth: "node" });

const SOIL_VALUE = {
  state: "value",
  words: "",
  source: { adapter: "usda:ssurgo-soils", vintage: null, asOf: "2026-12-23T00:00:00.000Z" },
  value: {
    drainageClass: "Well drained",
    hydrologicSoilGroup: "B",
    saturatedHydraulicConductivitySurfaceUmPerS: 9.17,
    saturatedHydraulicConductivityMinTop150cmUmPerS: 4.2,
    bulkDensitySurfaceGPerCm3: 1.35,
    bulkDensityWeightedTop150cmGPerCm3: 1.48,
  },
  detail: { sourceLabel: "USDA representative values (SSURGO map unit), not a site-specific test" },
};
const CLIMATE_VALUE = {
  state: "value",
  words: "",
  source: { adapter: "noaa:climate-normals", vintage: "1991-2020", asOf: "2026-12-23T00:00:00.000Z" },
  value: {
    normalsPeriod: "1991-2020",
    station: { id: "USW00013904", name: "AUSTIN BERGSTROM INTL AP, TX US", distanceKm: 31.2 },
    annual: { heatingDegreeDaysBase65F: 1650, coolingDegreeDaysBase65F: 3000, precipitationInches: 34.5, meanTempF: 68.1 },
    monthly: [{ month: 1, meanTempF: 49.5 }],
  },
  detail: { sourceLabel: "NOAA nearest-station climate normals 1991-2020, not interpolated to the site" },
};
const NOT_ON_RECORD = {
  state: "not-on-record",
  words: "No NOAA climate-normals station is in range of this location",
  source: { adapter: "noaa:climate-normals", vintage: null, asOf: null },
};

function live(status: number, body: unknown) {
  const seen: Array<{ latitude: number; longitude: number }> = [];
  setOneDoorLiveFetcherForTests(async (args) => {
    seen.push({ latitude: args.latitude, longitude: args.longitude });
    return { kind: "ok", status, body };
  });
  return seen;
}

beforeAll(() => {
  setParcelRecordFetcherForTests(null);
  setOneDoorPlacementReaderForTests(async () => ({ longitude: -97.9, latitude: 30.05 }));
});

afterEach(() => {
  setOneDoorFetcherForTests(null);
  setOneDoorLiveFetcherForTests(null);
  resetOneDoorModeMemoryForTests();
});

describe("full read: soil and climate facts", () => {
  it("present: soil carries the four new values and climate carries station/annual/monthly, keyed by the placement point", async () => {
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", odDefaultFacts()) }));
    const seen = live(200, { facts: { soil: SOIL_VALUE, climate: CLIMATE_VALUE } });
    const res = await brief();
    expect(res.status).toBe(200);
    expect(seen).toEqual([{ latitude: 30.05, longitude: -97.9 }]);
    expect(res.body.facts.soil.value.saturatedHydraulicConductivityMinTop150cmUmPerS).toBe(4.2);
    expect(res.body.facts.soil.value.bulkDensityWeightedTop150cmGPerCm3).toBe(1.48);
    expect(res.body.facts.soil.detail.sourceLabel).toMatch(/USDA representative/);
    expect(res.body.facts.climate.value.station.name).toBe("AUSTIN BERGSTROM INTL AP, TX US");
    expect(res.body.facts.climate.value.annual.heatingDegreeDaysBase65F).toBe(1650);
    // Backward compatible: every fact the read already carried is still there.
    expect(res.body.facts.owner).toBeDefined();
    expect(res.body.brief.sections.length).toBeGreaterThan(0);
  });

  it("absent: a not-on-record answer is passed through as stated, with no value", async () => {
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", odDefaultFacts()) }));
    live(200, { facts: { soil: SOIL_VALUE, climate: NOT_ON_RECORD } });
    const res = await brief();
    expect(res.body.facts.soil.state).toBe("value");
    expect(res.body.facts.climate.state).toBe("not-on-record");
    expect(res.body.facts.climate).not.toHaveProperty("value");
  });

  it("upstream failure is isolated: live-facts down -> soil and climate failed, the rest of the read intact and not cached", async () => {
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", odDefaultFacts()) }));
    setOneDoorLiveFetcherForTests(async () => ({ kind: "timeout" }));
    const res = await brief();
    expect(res.status).toBe(200);
    expect(res.body.facts.soil.state).toBe("failed");
    expect(res.body.facts.climate.state).toBe("failed");
    expect(res.body.facts.owner).toBeDefined();
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("a thrown fetcher is the same isolated failure", async () => {
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", odDefaultFacts()) }));
    setOneDoorLiveFetcherForTests(async () => {
      throw new Error("boom");
    });
    const res = await brief();
    expect(res.status).toBe(200);
    expect(res.body.facts.soil.state).toBe("failed");
  });

  it("one malformed fact fails alone: soil kept, climate failed", async () => {
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", odDefaultFacts()) }));
    live(200, { facts: { soil: SOIL_VALUE, climate: { nonsense: true } } });
    const res = await brief();
    expect(res.body.facts.soil.state).toBe("value");
    expect(res.body.facts.climate.state).toBe("failed");
  });

  it("reader without /live-facts yet (404): the record's own live-only soil is left as it was, no climate added", async () => {
    const facts = odDefaultFacts();
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", facts) }));
    live(404, { error: "not found" });
    const res = await brief();
    expect(res.status).toBe(200);
    expect(res.body.facts.climate).toBeUndefined();
    expect(res.body.facts.soil?.state ?? "not-loaded").toBe("not-loaded");
  });

  it("not armed (no endpoint): no live call result, body unchanged", async () => {
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", odDefaultFacts()) }));
    setOneDoorLiveFetcherForTests(async () => ({ kind: "not-configured" }));
    const res = await brief();
    expect(res.status).toBe(200);
    expect(res.body.facts.climate).toBeUndefined();
  });
});

describe("readOneDoorLiveFacts / mergeLiveFacts", () => {
  it("5xx -> both failed; 2xx without a facts map -> skip; merge is additive", async () => {
    live(503, {});
    const a = await readOneDoorLiveFacts({ latitude: 30, longitude: -97 });
    expect(a.kind === "facts" && a.facts.soil?.state).toBe("failed");
    live(200, { nope: 1 });
    expect(await readOneDoorLiveFacts({ latitude: 30, longitude: -97 })).toEqual({ kind: "skip" });
    const merged = mergeLiveFacts({ keep: 1, facts: { owner: { state: "value" }, soil: { state: "not-loaded" } } }, {
      kind: "facts",
      facts: { soil: SOIL_VALUE, climate: CLIMATE_VALUE },
    });
    expect(merged).toMatchObject({ keep: 1, facts: { owner: { state: "value" }, soil: { state: "value" }, climate: { state: "value" } } });
    expect(mergeLiveFacts({ facts: { a: 1 } }, { kind: "skip" })).toEqual({ facts: { a: 1 } });
  });
});

describe("readOneDoorGroundElevation", () => {
  const P = { latitude: 30, longitude: -97 };
  const GE = { state: "value", value: { lot: { minFt: 1, maxFt: 2, meanFt: 1.5 } }, words: "" };
  it("asks with parcelId and only=groundElevation and returns the fact", async () => {
    let seen: Record<string, unknown> | null = null;
    setOneDoorLiveFetcherForTests((async (a: Record<string, unknown>) => { seen = a; return { kind: "ok", status: 200, body: { facts: { groundElevation: GE } } }; }) as never);
    const r = await readOneDoorGroundElevation(P, "48021:90001");
    expect(r).toEqual({ kind: "fact", fact: GE });
    expect(seen).toMatchObject({ latitude: 30, longitude: -97, parcelId: "48021:90001", only: "groundElevation" });
  });
  it("an older reader (404/405/400) or a body without the fact is a skip, never a failure", async () => {
    for (const status of [400, 404, 405]) {
      live(status, {});
      expect((await readOneDoorGroundElevation(P, "x")).kind).toBe("skip");
    }
    live(200, { facts: {} });
    expect((await readOneDoorGroundElevation(P, "x")).kind).toBe("skip");
  });
  it("5xx, a network error and a thrown fetcher are failed, and never throw", async () => {
    live(503, {});
    expect(await readOneDoorGroundElevation(P, "x")).toEqual({ kind: "failed" });
    setOneDoorLiveFetcherForTests((async () => ({ kind: "network" })) as never);
    expect(await readOneDoorGroundElevation(P, "x")).toEqual({ kind: "failed" });
    setOneDoorLiveFetcherForTests((async () => { throw new Error("boom"); }) as never);
    expect(await readOneDoorGroundElevation(P, "x")).toEqual({ kind: "failed" });
  });
  it("the soil/climate call does not carry parcelId or only", async () => {
    let seen: Record<string, unknown> | null = null;
    setOneDoorLiveFetcherForTests((async (a: Record<string, unknown>) => { seen = a; return { kind: "ok", status: 200, body: { facts: {} } }; }) as never);
    await readOneDoorLiveFacts(P);
    expect(seen).not.toHaveProperty("parcelId");
    expect(seen).not.toHaveProperty("only");
  });
});

describe("batch: concurrent live-facts calls are capped", () => {
  it("25 parcels in one node batch never have more than the cap in flight, and all get their facts", async () => {
    process.env.ONE_DOOR_LIVE_FACTS_CONCURRENCY = "4";
    try {
      let active = 0;
      let peak = 0;
      let calls = 0;
      setOneDoorLiveFetcherForTests(async () => {
        calls += 1;
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        return { kind: "ok", status: 200, body: { facts: { soil: SOIL_VALUE, climate: CLIMATE_VALUE } } };
      });
      const results = await Promise.all(
        Array.from({ length: 25 }, (_, i) => readOneDoorLiveFacts({ latitude: 30 + i / 100, longitude: -97 })),
      );
      expect(calls).toBe(25);
      expect(peak).toBeLessThanOrEqual(4);
      expect(peak).toBeGreaterThan(1);
      expect(results.every((r) => r.kind === "facts" && r.facts.soil?.state === "value")).toBe(true);
    } finally {
      delete process.env.ONE_DOOR_LIVE_FACTS_CONCURRENCY;
    }
  });

  it("a failure or throw releases its slot (no leak)", async () => {
    process.env.ONE_DOOR_LIVE_FACTS_CONCURRENCY = "1";
    try {
      setOneDoorLiveFetcherForTests(async () => {
        throw new Error("boom");
      });
      await Promise.all([1, 2, 3].map(() => readOneDoorLiveFacts({ latitude: 30, longitude: -97 })));
      live(200, { facts: { soil: SOIL_VALUE, climate: CLIMATE_VALUE } });
      const r = await readOneDoorLiveFacts({ latitude: 30, longitude: -97 });
      expect(r.kind).toBe("facts");
    } finally {
      delete process.env.ONE_DOOR_LIVE_FACTS_CONCURRENCY;
    }
  });
});
