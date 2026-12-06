/**
 * P-91 4.3 rails at first paint through the real router. create_screen
 * (POST /screens) and list_screens(screenId) (GET /screens/:id) attach a
 * five-state stub plus stubRead to every resolved row, read from the same
 * assembler the brief's stub depth uses. The fake sits at the store-read
 * seam (baked snapshot, flood atom) so the real assembler and composer run.
 *
 * Mocked: db handle, entitlement gate, the drizzle store (memory store in
 * its place), the resolver factory, the two stub reads, and the modules that
 * reach @workspace/cad-ingest subpaths this isolate cannot resolve.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";

type FakeSnapshot = {
  parcelNodeId: string;
  facets: unknown;
  snapshotAt: string | null;
  tier2: null;
  envelopeBriefRefusal: null;
  queryPoint: null;
};

const fakes = vi.hoisted(() => ({
  lookup: vi.fn<(id: string) => Promise<{ parcelNodeId: string; label: string } | null>>(),
  resolver: vi.fn<(q: string) => Promise<Array<{ parcelNodeId: string; label: string }>>>(),
  snapshot: vi.fn<(id: string) => Promise<unknown>>(),
  flood: vi.fn<(id: string) => Promise<unknown>>(),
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
 * INVERTED 2026-09-02 (P-101), not deleted.
 *
 * This mock previously declared that "the paid gate must never be consulted on
 * the screens routes; a call here is a defect", and made a call fail loudly.
 * The operator ruling of 2026-08-31 reverses that premise for the WRITE side:
 * building a screen is the Studio job, and the two POST routes now carry
 * `requirePeStudioScreens`. The old assertion is rewritten to assert the new
 * behaviour rather than removed, so the file still says what the routes are
 * required to do.
 *
 * The `requirePePaidOrPropertyUnlocked` trap stays exactly as it was. That gate
 * is still wrong on these routes: screens are a Studio question, not a
 * per-property unlock question, and a call to it here is still a defect.
 *
 * The mock spreads the REAL module rather than hand-writing its exports.
 * `peStudioGate` imports `subscriptionTierGrantsStudio` from here, and a
 * hand-written copy in this factory would be a test that satisfies both sides
 * of its own predicate — the internal-consistency shape the 2026-08-31
 * amendment named when it found three copies of that function. Only the three
 * request-scoped seams are overridden.
 */
const entitlementState = vi.hoisted(() => ({
  snapshot: {
    tier: "paid" as "free" | "paid",
    subscriptionTier: "studio" as "solo" | "studio" | "team" | null,
    tenantId: "default",
    userId: "user-screens-stubs" as string | null,
    authenticated: true,
    devRole: false,
    entitlementSource: "stripe_sub" as string | null,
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
    // Still a defect on these routes: a per-property unlock cannot answer a
    // Studio question. Unchanged by P-101.
    requirePePaidOrPropertyUnlocked: () =>
      (_req: Request, res: Response, _next: NextFunction) => {
        res.status(402).json({ error: "paid_gate_reached_on_screens_route" });
      },
    resolvePeEntitlement: vi.fn(async () => entitlementState.snapshot),
    resolvePeOwnerUserId: () => "user-screens-stubs",
  };
});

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
  loadBakedNodeFacetSnapshot: (id: string) => fakes.snapshot(id),
}));

vi.mock("../../lib/txgioAddressResolve", () => ({
  lookupParcelNodeForScreen: vi.fn(async () => null),
}));

vi.mock("../../lib/verdictLayerServe", () => ({
  countyFipsFromParcelNodeId: (id: string) => id.split(":")[0] ?? null,
}));

vi.mock("../../lib/floodHazardFactRead", async (importOriginal) => ({
  // P-297 (2026-09-16, operator ruling A-193): a slated rail serves the
  // parcel's OWN cell now, so these routes reach the `*FactFromParcelRecord`
  // adapters, which import source constants from these read modules. Stubbing
  // a hand-picked subset made those imports throw out of the handler (a 500);
  // keep the real surface and stub only the atom reads this suite fakes.
  ...(await importOriginal<typeof import("../../lib/floodHazardFactRead")>()),
  loadFloodHazardFactAtom: (id: string) => fakes.flood(id),
}));
vi.mock("../../lib/boundaryEdgeFactRead", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/boundaryEdgeFactRead")>()),
  loadBoundaryEdgeFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/pipelineFactRead", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/pipelineFactRead")>()),
  loadPipelineFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/wellFactRead", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/wellFactRead")>()),
  loadWellFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/structuralFactRead", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/structuralFactRead")>()),
  loadStructuralFactAtom: vi.fn(async () => null),
}));
vi.mock("../../lib/specialDistrictFactRead", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/specialDistrictFactRead")>()),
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

const OK = "48021:34137";
const OK2 = "48021:34169";
const MISS = "48021:900099";
const DOWN = "48021:900098";
const UNRESOLVED = "no-such-situs-zzz-99999";
const AMBIGUOUS = "111 Rainmaker Cv, Bastrop TX";

const RAILS = ["situs", "zoning", "landUse", "flood", "drainage", "envelope"] as const;
const VOCAB = ["present", "absent-verified", "unknown", "refused", "unread"];

function allRails(state: string): Record<(typeof RAILS)[number], string> {
  return {
    situs: state,
    zoning: state,
    landUse: state,
    flood: state,
    drainage: state,
    envelope: state,
  };
}

function bakedSnapshot(parcelNodeId: string): FakeSnapshot {
  return {
    parcelNodeId,
    facets: {
      bakedAt: "2026-08-20T00:00:00.000Z",
      zoning: { district: "R-1" },
      baseFacts: {
        situsAddress: "910 PINE",
        situsCity: "BASTROP",
        situsState: "TX",
        situsZip: "78602",
        landUse: "A1",
      },
      envelope: null,
    },
    snapshotAt: "2026-08-20T00:00:00.000Z",
    tier2: null,
    envelopeBriefRefusal: null,
    queryPoint: null,
  };
}

/** The flood atom is not baked for this parcel: an atom-miss, which is unknown. */
function floodAtomMiss(parcelNodeId: string) {
  return {
    state: "refused",
    code: "atom-miss",
    source: "flood-hazard-fact",
    tried: [parcelNodeId],
    reason: "no flood-hazard-fact atom for this parcel",
  };
}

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

function resetFakes(): void {
  store.screens = [];
  store.rows = [];
  store.saves = [];
  fakes.lookup.mockReset();
  fakes.resolver.mockReset();
  fakes.snapshot.mockReset();
  fakes.flood.mockReset();
  fakes.resolver.mockImplementation(async (q) => {
    if (q === UNRESOLVED) return [];
    if (q === AMBIGUOUS) {
      return [
        { parcelNodeId: "48021:c1", label: "111 Rainmaker Cv" },
        { parcelNodeId: "48021:c2", label: "111 Rainmaker Cove" },
      ];
    }
    return [{ parcelNodeId: q, label: q }];
  });
  fakes.snapshot.mockImplementation(async (id) => {
    if (id === OK || id === OK2) return bakedSnapshot(id);
    if (id === DOWN) throw new Error("pool exhausted");
    return null;
  });
  fakes.flood.mockImplementation(async (id) => floodAtomMiss(id));
}

type WireRow = {
  query: string;
  resolution: string;
  stub?: Record<string, string>;
  stubRead?: string;
};

function assertMixedRows(rows: WireRow[]): void {
  const byQuery = new Map(rows.map((r) => [r.query, r]));

  const ok = byQuery.get(OK)!;
  expect(ok.resolution).toBe("resolved");
  expect(ok.stubRead).toBe("ok");
  /**
   * P-297 (2026-09-16, operator ruling A-193) moved these three rails from the
   * bake to the parcel's own cell. This suite configures no parcel-record
   * store, and 48021 is slated for `zoningDistrict`, `flood` and
   * `setbackFrontFt`, so the ruled answer for the OK row is a DECLARED
   * REFUSAL naming the unreadable store -- before the ruling these three fell
   * through to the bake-derived computation and read `present`/`unknown`.
   * `landUse` and `drainage` are not cell-served rails and are unchanged. The
   * measured-miss row below still reads `unknown` everywhere because it never
   * reaches the store: unknown means "not read", refused means "read,
   * declined" -- the same distinction `stubRead` carries.
   */
  expect(ok.stub).toMatchObject({
    zoning: "refused",
    landUse: "present",
    flood: "refused",
    drainage: "unread",
    envelope: "refused",
    label: "910 PINE, BASTROP, TX 78602",
  });
  expect(Object.keys(ok.stub!).sort()).toEqual([...RAILS, "label"].sort());
  for (const rail of RAILS) expect(VOCAB).toContain(ok.stub![rail]);

  const miss = byQuery.get(MISS)!;
  expect(miss.resolution).toBe("resolved");
  expect(miss.stubRead).toBe("ok");
  expect(miss.stub).toEqual(allRails("unknown"));

  const down = byQuery.get(DOWN)!;
  expect(down.resolution).toBe("resolved");
  expect(down.stubRead).toBe("error");
  expect(down.stub).toEqual(allRails("unread"));

  const unresolved = byQuery.get(UNRESOLVED)!;
  expect(unresolved.resolution).toBe("unresolved");
  expect(unresolved).not.toHaveProperty("stub");
  expect(unresolved).not.toHaveProperty("stubRead");

  const ambiguous = byQuery.get(AMBIGUOUS)!;
  expect(ambiguous.resolution).toBe("ambiguous");
  expect(ambiguous).not.toHaveProperty("stub");
  expect(ambiguous).not.toHaveProperty("stubRead");
}

function assertNothingPersisted(): void {
  for (const row of store.rows) {
    expect(row).not.toHaveProperty("stub");
    expect(row).not.toHaveProperty("stubRead");
  }
  for (const screen of store.screens) {
    expect(screen).not.toHaveProperty("stubsDegraded");
  }
}

describe("POST /property-explorer/v1/screens attaches rails to resolved rows", () => {
  beforeEach(resetFakes);

  it("ok body, measured miss, throw, unresolved, ambiguous: five rows, three stub states, stubsDegraded declared, nothing stored", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({
        name: "walk",
        queries: [OK, MISS, DOWN, UNRESOLVED, AMBIGUOUS],
        source: "pasted",
      });
    expect(res.status).toBe(200);
    expect(res.body.screen.rows).toHaveLength(5);
    assertMixedRows(res.body.screen.rows);
    expect(res.body.screen.stubsDegraded).toBe(true);
    expect(res.body.screen).not.toHaveProperty("degraded");

    // One assembler read per resolved row, none for unresolved or ambiguous.
    expect(fakes.snapshot.mock.calls.map((c) => c[0]).sort()).toEqual(
      [OK, MISS, DOWN].sort(),
    );
    assertNothingPersisted();
    expect(store.screens[0]!.updatedAt.toISOString()).toBe(res.body.screen.updatedAt);
  });

  it("all resolved rows ok omits stubsDegraded", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [OK, OK2, MISS], source: "pasted" });
    expect(res.status).toBe(200);
    expect(res.body.screen.rows.map((r: WireRow) => r.stubRead)).toEqual([
      "ok",
      "ok",
      "ok",
    ]);
    expect(res.body.screen).not.toHaveProperty("stubsDegraded");
    assertNothingPersisted();
  });
});

describe("GET /property-explorer/v1/screens/:screenId attaches rails the same way", () => {
  beforeEach(resetFakes);

  it("reads rails at list time and does not move updatedAt", async () => {
    const app = buildApp();
    const created = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({
        name: "walk",
        queries: [OK, MISS, DOWN, UNRESOLVED, AMBIGUOUS],
        source: "pasted",
      });
    expect(created.status).toBe(200);
    const screenId = created.body.screen.id as string;
    const storedUpdatedAt = store.screens[0]!.updatedAt.getTime();
    fakes.snapshot.mockClear();

    const res = await request(app).get(
      `/api/property-explorer/v1/screens/${screenId}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.screen.id).toBe(screenId);
    assertMixedRows(res.body.screen.rows);
    expect(res.body.screen.stubsDegraded).toBe(true);
    expect(fakes.snapshot.mock.calls.map((c) => c[0]).sort()).toEqual(
      [OK, MISS, DOWN].sort(),
    );

    expect(store.screens[0]!.updatedAt.getTime()).toBe(storedUpdatedAt);
    expect(res.body.screen.updatedAt).toBe(created.body.screen.updatedAt);
    expect(res.body.screen.updatedAt).toBe(
      new Date(storedUpdatedAt).toISOString(),
    );
    assertNothingPersisted();
  });

  it("a screen whose rows all read ok omits stubsDegraded on the read too", async () => {
    const app = buildApp();
    const created = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [OK, MISS], source: "pasted" });
    const res = await request(app).get(
      `/api/property-explorer/v1/screens/${created.body.screen.id}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.screen).not.toHaveProperty("stubsDegraded");
    expect(res.body.screen.rows.map((r: WireRow) => r.stubRead)).toEqual(["ok", "ok"]);
  });
});

describe("GET /property-explorer/v1/screens (bare list) is unchanged", () => {
  beforeEach(resetFakes);

  it("summaries carry no rows, no stub, and the assembler is not called", async () => {
    const app = buildApp();
    await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [OK, DOWN], source: "pasted" });
    fakes.snapshot.mockClear();
    const res = await request(app).get("/api/property-explorer/v1/screens");
    expect(res.status).toBe(200);
    expect(res.body.screens).toHaveLength(1);
    expect(res.body.screens[0]).toEqual({
      id: expect.any(String),
      name: "walk",
      rowCount: 2,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(fakes.snapshot).not.toHaveBeenCalled();
  });
});

/**
 * Credits build (Dec 6): building a screen is charged 10 credits per parcel by
 * the ledger, not gated by a plan; READING one is free. Remove the charge from
 * either POST and this block fails.
 */
describe("building a screen is charged per parcel, reading one is free", () => {
  beforeEach(() => {
    resetFakes();
    credits.refuse = null;
    credits.charges = [];
    credits.reversals = [];
  });

  it("out of credit is refused on POST /screens with a named reason, and nothing is stored", async () => {
    credits.refuse = { error: "add_card" };
    const app = buildApp();
    const res = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [OK], source: "pasted" });

    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ error: "add_card", button: "add_card" });
    // Refused BEFORE the work: no resolver call, no row, no screen.
    expect(fakes.resolver).not.toHaveBeenCalled();
    expect(store.screens).toHaveLength(0);
    expect(store.rows).toHaveLength(0);
  });

  it("a built screen is charged one screen_parcel per query", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [OK, OK2], source: "pasted" });
    expect(res.status).toBe(200);
    expect(credits.charges).toHaveLength(1);
    expect(credits.charges[0]).toMatchObject({ action: "screen_parcel", quantity: 2 });
    expect(credits.reversals).toEqual([]);
  });

  it("an out-of-credit caller is refused on POST /screens/:id/rows", async () => {
    const app = buildApp();
    const created = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [OK], source: "pasted" });
    expect(created.status).toBe(200);
    const screenId = created.body.screen.id as string;
    const rowsBefore = store.rows.length;

    credits.refuse = { error: "payment_failed" };
    const res = await request(app)
      .post(`/api/property-explorer/v1/screens/${screenId}/rows`)
      .send({ parcelNodeId: OK2, source: "map" });

    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ error: "payment_failed" });
    expect(store.rows).toHaveLength(rowsBefore);
  });

  it("an out-of-credit caller is still SERVED on both GET routes", async () => {
    const app = buildApp();
    const created = await request(app)
      .post("/api/property-explorer/v1/screens")
      .send({ name: "walk", queries: [OK], source: "pasted" });
    expect(created.status).toBe(200);
    const screenId = created.body.screen.id as string;

    credits.refuse = { error: "add_card" };
    const bare = await request(app).get("/api/property-explorer/v1/screens");
    expect(bare.status).toBe(200);
    expect(Array.isArray(bare.body.screens)).toBe(true);

    const one = await request(app).get(
      `/api/property-explorer/v1/screens/${screenId}`,
    );
    expect(one.status).toBe(200);
    expect(one.body.screen.id).toBe(screenId);
  });
});
