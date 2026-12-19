/**
 * P-91 add_to_screen and create_screen through the real router with a fake
 * parcel lookup. Replaces the text-presence check that asserted the route
 * source "contains cortexNodeLookup()": here the lookup handed to the route
 * decides resolved, unresolved, and refused, so a route that stopped passing
 * it would fail on behaviour rather than on a substring.
 *
 * Mocked: db handle, entitlement gate, the drizzle store (memory store in
 * its place), the resolver factory, and the modules that reach
 * @workspace/cad-ingest subpaths this isolate cannot resolve.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";

const fakes = vi.hoisted(() => ({
  lookup: vi.fn<(id: string) => Promise<{ parcelNodeId: string; label: string } | null>>(),
  resolver: vi.fn<(q: string) => Promise<Array<{ parcelNodeId: string; label: string }>>>(),
}));

vi.mock("@workspace/db", () => ({
  db: {},
  peSavedProperties: {},
  peShareGrants: {},
  peWorkbenchState: {},
  peScreens: {},
  peScreenRows: {},
  // P-153: propertyExplorer.ts's draw-block orchestration now transitively
  // reaches the real parcel-fetch/setback-jurisdiction machinery
  // (brokerageGisLayers -> brokerageTxParcels/brokerageGisCache ->
  // txgioParcelStore; @workspace/codes -> orchestrator.ts) at MODULE LOAD,
  // even though none of it is ever queried by this test (the atom-pending
  // draw path this test never exercises is the only caller). Stub tables
  // only, never real Drizzle handles.
  txgioParcel: {},
  cadProperty: {},
  cotalitySpatialTileCache: {},
  cotalityPropertyAttrCache: {},
  cotalityGeocodeCache: {},
  txParcelTileCache: {},
  codeAtomSources: {},
  codeAtoms: {},
  codeAtomFetchQueue: {},
}));

/**
 * Credits build (Dec 6): screens are no longer a Studio job. No plan decides
 * access; the account below has NO plan (free tier, no subscription) and may
 * still build and read screens, paying 10 credits per parcel through the ledger
 * (mocked below). The entitlement snapshot is still read by the route for the
 * dev-role check, so it is stubbed, but nothing here depends on a tier.
 */
const entitlementState = vi.hoisted(() => ({
  snapshot: {
    tier: "free" as "free" | "paid",
    subscriptionTier: null as "solo" | "studio" | "team" | null,
    tenantId: "default",
    userId: "user-screens-lookup" as string | null,
    authenticated: true,
    devRole: false,
    entitlementSource: null as string | null,
    seatsPurchased: null as number | null,
    billingInterval: null as string | null,
  },
}));

vi.mock("../../lib/peEntitlement", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../lib/peEntitlement")>();
  return {
    ...actual,
    requirePeAuthenticated: (
      _req: Request,
      _res: Response,
      next: NextFunction,
    ) => next(),
    requirePePaidOrPropertyUnlocked:
      () => (_req: Request, _res: Response, next: NextFunction) => next(),
    resolvePeEntitlement: vi.fn(async () => entitlementState.snapshot),
    resolvePeOwnerUserId: () => "user-screens-lookup",
  };
});

/**
 * Credits build (Dec 6): screens are charged 10 credits per parcel by the
 * ledger, not gated by a plan. The charge is mocked here (the ledger has its own
 * db tests); this file asserts the ROUTE's behaviour: refused before any work,
 * charged once per row, reversed when the work fails.
 */
const credits = vi.hoisted(() => ({
  refuse: null as null | { error: string },
  charges: [] as Array<Record<string, unknown>>,
  reversals: [] as string[],
}));
vi.mock("../../lib/smartsiteCredits", () => ({
  chargeOrRefuse: vi.fn(async (res: import("express").Response, input: Record<string, unknown>) => {
    credits.charges.push(input);
    if (credits.refuse) {
      res.status(402).json({ error: credits.refuse.error, message: "m", button: "add_card" });
      return null;
    }
    return { ok: true, charged: true, credits: 10, balanceAfter: 0, owedAfter: 0, safetyLimitReached: false };
  }),
  reverseCharge: vi.fn(async (_o: string, ref: string) => {
    credits.reversals.push(ref);
    return { reversed: true, credits: 10 };
  }),
  creditsBlock: vi.fn(async () => ({})),
}));

vi.mock("../../lib/peScreenSaveDb", async () => {
  const { MemoryScreenSaveStore } = await import("../../lib/peScreenSaveMemory");
  const store = new MemoryScreenSaveStore();
  return { createDrizzleScreenSaveStore: () => store, __memoryStore: store };
});

vi.mock("../../lib/peScreenSaveResolve", () => ({
  cortexNodeLookup: () => (id: string) => fakes.lookup(id),
  cortexQueryResolver: () => (q: string) => fakes.resolver(q),
}));

vi.mock("../brokerageNodeFacets", () => ({
  isValidParcelNodeId: (raw: string) =>
    /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw),
  loadBakedNodeFacetSnapshot: vi.fn(async () => null),
}));

vi.mock("../../lib/txgioAddressResolve", () => ({
  lookupParcelNodeForScreen: vi.fn(async () => null),
}));

vi.mock("../../lib/verdictLayerServe", () => ({
  countyFipsFromParcelNodeId: (id: string) => id.split(":")[0] ?? null,
}));

// The six fact reads are only reached on the brief path; mocked so this
// isolate does not resolve @workspace/instrument-registry through
// structuralFactResolve.
vi.mock("../../lib/floodHazardFactRead", () => ({
  loadFloodHazardFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/boundaryEdgeFactRead", () => ({
  loadBoundaryEdgeFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/pipelineFactRead", () => ({
  loadPipelineFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/wellFactRead", () => ({
  loadWellFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/structuralFactRead", () => ({
  loadStructuralFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/specialDistrictFactRead", () => ({
  loadSpecialDistrictFactAtom: vi.fn(async () => null),
}));

vi.mock("../../lib/peRecordsEngagement", () => ({
  ensurePeRecordsEngagement: vi.fn(),
  findPeRecordsEngagement: vi.fn(),
}));

vi.mock("../../lib/recordsRequestService", () => ({
  createRecordsRequestJob: vi.fn(),
  listRecordsRequestJobsWire: vi.fn(),
  listRecordsRequestInboxWire: vi.fn(),
}));

const propertyExplorerRouter = (await import("../propertyExplorer")).default;
const { __memoryStore: store } = (await import("../../lib/peScreenSaveDb")) as unknown as {
  __memoryStore: import("../../lib/peScreenSaveMemory").MemoryScreenSaveStore;
};

const HIT = "48021:34169";
const MISS = "48021:900099";
const DOWN = "48021:900098";

function buildApp(): Express {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { tenantId: "default" } as Express.Request["session"];
    next();
  });
  app.use("/api", propertyExplorerRouter);
  return app;
}

async function createEmptyScreen(app: Express): Promise<string> {
  const res = await request(app)
    .post("/api/property-explorer/v1/screens")
    .send({ name: "walk", queries: [], source: "pasted" });
  expect(res.status).toBe(200);
  return res.body.screen.id as string;
}

describe("POST /property-explorer/v1/screens/:screenId/rows with the parcel lookup", () => {
  beforeEach(() => {
    store.screens = [];
    store.rows = [];
    store.saves = [];
    fakes.lookup.mockReset();
    fakes.resolver.mockReset();
    fakes.lookup.mockImplementation(async (id) => {
      if (id === HIT) return { parcelNodeId: HIT, label: "910 PINE , BASTROP, TX 78602" };
      if (id === DOWN) throw new Error("pool exhausted");
      return null;
    });
    fakes.resolver.mockImplementation(async () => []);
  });

  it("a lookup hit writes a resolved row and a lookup miss writes an unresolved row", async () => {
    const app = buildApp();
    const screenId = await createEmptyScreen(app);

    const hit = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: HIT, source: "walk" });
    expect(hit.status).toBe(200);
    expect(hit.body.row).toMatchObject({
      parcelNodeId: HIT,
      query: HIT,
      resolution: "resolved",
      source: "walk",
    });

    const miss = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: MISS, source: "walk" });
    expect(miss.status).toBe(200);
    expect(miss.body.row).toMatchObject({
      parcelNodeId: null,
      query: MISS,
      resolution: "unresolved",
      source: "walk",
    });

    expect(fakes.lookup).toHaveBeenCalledWith(HIT);
    expect(fakes.lookup).toHaveBeenCalledWith(MISS);
    expect(store.rows.map((r) => [r.query, r.resolution])).toEqual([
      [HIT, "resolved"],
      [MISS, "unresolved"],
    ]);
  });

  it("a lookup throw answers 503 lookup_unavailable JSON and writes no row", async () => {
    const app = buildApp();
    const screenId = await createEmptyScreen(app);

    const res = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: DOWN, source: "walk" });
    expect(res.status).toBe(503);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({ error: "lookup_unavailable", node: DOWN });
    expect(store.rows).toHaveLength(0);
  });
});

describe("POST /property-explorer/v1/screens with a node-id query", () => {
  beforeEach(() => {
    store.screens = [];
    store.rows = [];
    store.saves = [];
    fakes.lookup.mockReset();
    fakes.resolver.mockReset();
  });

  it("a resolver throw on a node-id query answers 503 lookup_unavailable and writes no screen", async () => {
    fakes.resolver.mockImplementation(async (q) => {
      if (q === DOWN) throw new Error("statement timeout");
      return [{ parcelNodeId: "48021:r1", label: q }];
    });
    const app = buildApp();
    const res = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: ["908 Pine, Bastrop TX", DOWN], source: "pasted" });
    expect(res.status).toBe(503);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({ error: "lookup_unavailable", query: DOWN });
    expect(store.screens).toHaveLength(0);
    expect(store.rows).toHaveLength(0);
  });

  it("a measured miss on a node-id query is written unresolved inside a 200", async () => {
    fakes.resolver.mockImplementation(async () => []);
    const app = buildApp();
    const res = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [MISS], source: "pasted" });
    expect(res.status).toBe(200);
    expect(res.body.screen.rows).toHaveLength(1);
    expect(res.body.screen.rows[0]).toMatchObject({
      query: MISS,
      resolution: "unresolved",
      parcelNodeId: null,
    });
    expect(res.body.screen).not.toHaveProperty("degraded");
  });
});

/**
 * B2 (2026-08-30 v2 card, triage Cv/Cove row). Listing-derived pastes carry
 * two spellings of one parcel. The screen is a set of parcel references, so
 * the second spelling is the same row: it is not written, it is declared,
 * and nothing is refused.
 */
describe("POST /property-explorer/v1/screens with two spellings of one parcel (B2)", () => {
  const CV = "111 Rainmaker Cv, Bastrop TX";
  const COVE = "111 Rainmaker Cove, Bastrop TX 78602";
  const NODE = "48021:c1";

  beforeEach(() => {
    store.screens = [];
    store.rows = [];
    store.saves = [];
    fakes.lookup.mockReset();
    fakes.resolver.mockReset();
    fakes.resolver.mockImplementation(async (q) =>
      /rainmaker/i.test(q)
        ? [{ parcelNodeId: NODE, label: "111 RAINMAKER CV, BASTROP, TX 78602" }]
        : [],
    );
  });

  it("Cv and Cove resolve to one node: 200, one row, one declared duplicate, nothing refused", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "listing paste", queries: [CV, COVE], source: "pasted" });
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("error");
    expect(res.body.screen.rows).toHaveLength(1);
    expect(res.body.screen.rows[0]).toMatchObject({
      ordinal: 0,
      query: CV,
      parcelNodeId: NODE,
      resolution: "resolved",
    });
    expect(res.body.screen.degraded).toEqual({
      duplicates: [{ ordinal: 1, query: COVE, parcelNodeId: NODE, keptQuery: CV }],
    });
    expect(JSON.stringify(res.body)).not.toContain("duplicate_resolved_node");
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.query).toBe(CV);
    expect(fakes.resolver).toHaveBeenCalledWith(CV);
    expect(fakes.resolver).toHaveBeenCalledWith(COVE);
  });
});

/**
 * Credits build: adding a row is charged 10 credits per parcel, and the refusal
 * precedes the lookup. Delete the charge from the rows route and this block fails.
 */
describe("adding a row is charged, and a refusal precedes the lookup", () => {
  beforeEach(() => {
    store.screens = [];
    store.rows = [];
    store.saves = [];
    credits.refuse = null;
    credits.charges = [];
    credits.reversals = [];
    fakes.lookup.mockReset();
    fakes.resolver.mockReset();
    fakes.lookup.mockImplementation(async (id) =>
      id === HIT ? { parcelNodeId: HIT, label: "910 PINE" } : null,
    );
    fakes.resolver.mockImplementation(async () => []);
  });

  it("out of credit is refused 402 with a named reason and the parcel lookup is never called", async () => {
    const app = buildApp();
    const screenId = await createEmptyScreen(app);
    fakes.lookup.mockClear();
    credits.refuse = { error: "add_card" };

    const res = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: HIT, source: "walk" });

    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ error: "add_card", button: "add_card" });
    expect(fakes.lookup).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });

  it("a served row is charged one screen_parcel for that screen and parcel", async () => {
    const app = buildApp();
    const screenId = await createEmptyScreen(app);
    credits.charges = [];
    const served = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: HIT, source: "walk" });
    expect(served.status).toBe(200);
    expect(served.body.row).toMatchObject({ parcelNodeId: HIT, resolution: "resolved" });
    expect(store.rows).toHaveLength(1);
    expect(credits.charges).toHaveLength(1);
    expect(credits.charges[0]).toMatchObject({
      action: "screen_parcel",
      parcelNodeId: HIT,
      ref: `screenrow:${screenId}:${HIT}`,
    });
    expect(credits.reversals).toEqual([]);
  });

  it("a row that cannot be added gives the charge back", async () => {
    const app = buildApp();
    const screenId = await createEmptyScreen(app);
    credits.reversals = [];
    const res = await request(app)
      .post("/api/property-explorer/v1/screens/not-a-screen/rows")
      .send({ parcelNodeId: HIT, source: "walk" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(screenId).toBeTruthy();
    expect(credits.reversals).toEqual([`screenrow:not-a-screen:${HIT}`]);
  });
});

describe("add_to_screen served-county gate (owner ruling 2026-12-19)", () => {
  beforeEach(async () => {
    store.screens = [];
    store.rows = [];
    credits.refuse = null;
    credits.charges = [];
    fakes.lookup.mockReset();
    fakes.resolver.mockReset();
    fakes.resolver.mockImplementation(async () => []);
    const { seedCoverageRegistryForTests } = await import("../../lib/coverage/coverageClient");
    const { servedGateProdRows, snapshotFromRows } = await import("../../lib/coverage/testCoverageFixtures");
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
  });

  it("an unserved id is 404 county_out_of_coverage: never charged, never looked up, no row", async () => {
    const app = buildApp();
    const screenId = await createEmptyScreen(app);
    credits.charges = [];
    const res = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: "48201:780990020040", source: "walk" });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      error: "county_out_of_coverage",
      outOfCoverageCounty: { countyName: "Harris" },
    });
    expect(credits.charges).toHaveLength(0);
    expect(fakes.lookup).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });
});

describe("add_to_screen refuses an id it cannot place in a county (review nit on #955)", () => {
  it("400 invalid_parcel_node_id: never charged, never looked up, no row", async () => {
    store.screens = [];
    store.rows = [];
    credits.refuse = null;
    fakes.lookup.mockReset();
    const app = buildApp();
    const screenId = await createEmptyScreen(app);
    credits.charges = [];
    const res = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: "R609663", source: "walk" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_parcel_node_id");
    expect(credits.charges).toHaveLength(0);
    expect(fakes.lookup).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });
});
