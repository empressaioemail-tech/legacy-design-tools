/**
 * plan-context/1 (place_my_plan, Nick 12-29): setbacks, street front, existing buildings and the kept placement, free.
 * No database: db reads are stubbed empty, the one-door reader and the footprint atoms through their own seams.
 * Synthetic values only.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";

vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.trim()) process.env.DATABASE_URL = "postgres://plan-test:unused@127.0.0.1:1/unused";
});

const charge = vi.fn();
vi.mock("../lib/smartsiteCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/smartsiteCredits")>()),
  chargeOrRefuse: charge,
}));
vi.mock("../lib/servedLookupGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/servedLookupGate")>()),
  refuseUnservedNode: async () => false,
}));
vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "where", "limit", "orderBy"]) chain[m] = () => chain;
  chain.then = (res: (v: unknown[]) => unknown) => Promise.resolve([]).then(res);
  return { ...actual, db: { select: () => chain } };
});
vi.mock("../lib/peEntitlement", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/peEntitlement")>()),
  requirePeAuthenticated: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const nearbyRoads = vi.fn(async (_input: { radiusMeters?: number }) => [] as unknown[]);
vi.mock("../lib/buildableEnvelope/roads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/buildableEnvelope/roads")>()),
  fetchNearbyRoads: nearbyRoads,
}));

const { default: propertyExplorerRouter } = await import("../routes/propertyExplorer");
const { setOneDoorFetcherForTests, resetOneDoorModeMemoryForTests } = await import("../lib/oneDoor/oneDoorReaderClient");
const { setBuildingFootprintFactAtomQueryableForTests, resetBuildingFootprintFactAtomQueryableForTests, memoryBuildingFootprintFactAtoms } =
  await import("../lib/buildingFootprintFactRead");
const { OD_PARCEL, odReaderBody, odValue } = await import("./oneDoorFixtures");
const { MemoryScreenSaveStore } = await import("../lib/peScreenSaveMemory");
const { saveProperty } = await import("../lib/peScreenSave");

const LON = -97.9;
const LAT = 30.05;
const ll = (x: number, y: number): [number, number] => [LON + x * 3e-6, LAT + y * 2.75e-6];
const rect = (x0: number, y0: number, x1: number, y1: number) => [ll(x0, y0), ll(x1, y0), ll(x1, y1), ll(x0, y1), ll(x0, y0)];
/** Edge atoms carry local metres in their own frame (hauska-engine `projectRing`), shifted from the record's placement point. */
const M_PER_DEG = (Math.PI / 180) * 6_378_137;
const enu = ([lo, la]: [number, number]): [number, number] => [(lo - LON) * M_PER_DEG * Math.cos((LAT * Math.PI) / 180) + 7, (la - LAT) * M_PER_DEG - 4];
const edge = (i: number, role: string, a: [number, number], b: [number, number]) => ({
  entityType: "property-boundary-edge",
  edgeIndex: i,
  role,
  adjacencyKind: role === "front" ? "ROW" : "neighbor-parcel",
  interior: { edgeEndpoints: [enu(a), enu(b)] },
  status: "active",
});
const facts = (over: Record<string, unknown> = {}) => ({
  parcelGeometry: odValue({ geometry: { type: "Polygon", coordinates: [rect(-50, -100, 50, 100)] }, placementPoint: { lng: LON, lat: LAT }, partCount: 1 }),
  envelopeBasis: odValue("whole_lot_no_setbacks_on_record"),
  boundaryEdges: odValue([
    edge(0, "front", ll(-50, -100), ll(50, -100)),
    edge(1, "side", ll(50, -100), ll(50, 100)),
    edge(2, "rear", ll(50, 100), ll(-50, 100)),
    edge(3, "side", ll(-50, 100), ll(-50, -100)),
  ]),
  ...over,
});

function seed(over: Record<string, unknown> = {}, footprints = true) {
  setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: odReaderBody("on", facts(over)) }));
  setBuildingFootprintFactAtomQueryableForTests(
    memoryBuildingFootprintFactAtoms(
      footprints
        ? [{ entityId: `${OD_PARCEL}:footprint:primary`, body: { footprintId: "primary", structureRole: "primary", footprintGeometry: { type: "Polygon", coordinates: [rect(-20, -60, 20, -20)] } } }]
        : [],
    ),
  );
}

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as unknown as { session: unknown }).session = { tenantId: "default", requestor: { kind: "user", id: "user-plan" } };
  (req as unknown as { brokerageAuth: unknown }).brokerageAuth = { tier: "user" };
  next();
});
app.use("/api", propertyExplorerRouter);
const post = () => request(app).post("/api/property-explorer/v1/research/plan-context").send({ parcelNodeId: OD_PARCEL });

afterEach(() => {
  setOneDoorFetcherForTests(null);
  resetOneDoorModeMemoryForTests();
  resetBuildingFootprintFactAtomQueryableForTests();
  charge.mockClear();
  nearbyRoads.mockReset();
  nearbyRoads.mockImplementation(async () => []);
});

describe("POST research/plan-context", () => {
  it("is free: nothing is charged; no setbacks on record gives the whole lot, with the front edge and the building", async () => {
    seed();
    const res = await post();
    expect(res.status).toBe(200);
    expect(charge).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({ schema: "plan-context/1", buildingsState: "present", propertySaved: false, savedPlan: null });
    expect(res.body.envelope.state).toBe("whole_lot");
    expect(res.body.envelope.ring).toEqual(res.body.lot);
    expect(res.body.frontEdges).toEqual([[ll(-50, -100), ll(50, -100)]]);
    expect(res.body.frontEdgesSource).toBe("record");
    expect(res.body.buildings.map((b: { id: string }) => b.id)).toEqual(["primary"]);
    expect(JSON.stringify(res.body)).not.toMatch(/owner|value/i);
  });

  it("falsifier: front edges are [lng, lat] inside the lot's box, never the atoms' local metres", async () => {
    seed();
    const res = await post();
    const xs = res.body.lot.map((p: number[]) => p[0]);
    const ys = res.body.lot.map((p: number[]) => p[1]);
    expect(res.body.frontEdges.length).toBeGreaterThan(0);
    for (const [x, y] of res.body.frontEdges.flat()) {
      expect(x).toBeGreaterThanOrEqual(Math.min(...xs));
      expect(x).toBeLessThanOrEqual(Math.max(...xs));
      expect(y).toBeGreaterThanOrEqual(Math.min(...ys));
      expect(y).toBeLessThanOrEqual(Math.max(...ys));
    }
  });

  it("carries the record's footprint source, easements and pipeline distance in feet; no setbacks stay null", async () => {
    seed({ pipelines: odValue([{ nearPipeline: true, nearestPipelineDistanceMeters: 8.6, bufferMeters: 152.4 }]), easements: odValue([{ kind: "utility" }]) });
    const res = await post();
    expect(res.body).toMatchObject({
      buildingsSource: "building-footprint",
      buildingsVintage: null,
      setbacks: null,
      easements: { state: "on_record", count: 1 },
      pipeline: { state: "near", nearestFt: 28.2, searchFt: 500 },
    });
  });

  it("a record with no pipeline or easement word says unknown, never none", async () => {
    seed();
    const res = await post();
    expect(res.body.pipeline).toEqual({ state: "unknown", nearestFt: null, searchFt: null });
    expect(res.body.easements).toEqual({ state: "unknown", count: 0 });
  });

  it("no footprint atom: buildings are unknown, never an asserted none", async () => {
    seed({}, false);
    const res = await post();
    expect(res.body.buildings).toEqual([]);
    expect(res.body.buildingsState).toBe("unknown");
  });
});

describe("no front on the record: the street is read from road centrelines", () => {
  /** Acreage, about 175 by 460 m: the street runs past the north end, far from the middle of the lot. */
  const acreage = rect(-300, -900, 300, 600);
  const street = (name: string | null, highway: string, a: [number, number], b: [number, number]) => ({ name, highway, classification: "local", polyline: [ll(...a), ll(...b)] });
  const north = street("Synth Road", "tertiary", [-900, 640], [900, 640]);
  const westUnnamed = street(null, "residential", [-320, -900], [-320, 600]);
  const driveway = street(null, "service", [-300, -915], [300, -915]);
  const northEdge = [[ll(300, 600), ll(-300, 600)]];
  const unincorporated = (over: Record<string, unknown> = {}) => ({
    parcelGeometry: odValue({ geometry: { type: "Polygon", coordinates: [acreage] }, placementPoint: { lng: LON, lat: LAT }, partCount: 1 }),
    boundaryEdges: undefined,
    situsAddress: odValue("100 SYNTH RD"),
    ...over,
  });

  it("falsifier: the situs street is the front, searched out to the lot's far corners", async () => {
    seed(unincorporated());
    nearbyRoads.mockImplementation(async () => [driveway, westUnnamed, north]);
    const res = await post();
    expect(res.body.frontEdges).toEqual(northEdge);
    expect(res.body.frontEdgesSource).toBe("osm_road");
    expect(nearbyRoads.mock.calls[0]![0].radiusMeters).toBeGreaterThan(250);
  });

  it("the same with the outline wound the other way", async () => {
    seed(unincorporated({ parcelGeometry: odValue({ geometry: { type: "Polygon", coordinates: [[...acreage].reverse()] }, placementPoint: { lng: LON, lat: LAT }, partCount: 1 }) }));
    nearbyRoads.mockImplementation(async () => [north]);
    const res = await post();
    expect(res.body.frontEdges).toHaveLength(1);
    expect(new Set(res.body.frontEdges[0].map(String))).toEqual(new Set(northEdge[0]!.map(String)));
  });

  it("a driveway or no road at all is no front: nothing is guessed from the lot's shape", async () => {
    seed(unincorporated());
    nearbyRoads.mockImplementation(async () => [driveway]);
    expect((await post()).body).toMatchObject({ frontEdges: [], frontEdgesSource: null });
    nearbyRoads.mockImplementation(async () => []);
    expect((await post()).body.frontEdges).toEqual([]);
  });

  it("a front on the record is kept and no road is looked up", async () => {
    seed();
    await post();
    expect(nearbyRoads).not.toHaveBeenCalled();
  });
});

describe("save keeps a plan placement", () => {
  const scope = { tenantId: "default", ownerUserId: "user-plan" };
  const plan = { label: "House", widthFt: 32, depthFt: 28, outline: null, attachments: [], eastFt: 1, northFt: 2, turnDeg: 0, anchor: null };

  it("on a new save and on an existing one, leaving the rest of the snapshot", async () => {
    const store = new MemoryScreenSaveStore();
    await saveProperty(store, scope, { parcelNodeId: OD_PARCEL, planPlacement: plan });
    expect((await store.findSave(scope, OD_PARCEL))!.snapshot).toEqual({ planPlacement: plan });
    store.saves[0]!.snapshot = { facets: 1, planPlacement: plan };
    await saveProperty(store, scope, { parcelNodeId: OD_PARCEL, planPlacement: { ...plan, eastFt: 9 } });
    expect((await store.findSave(scope, OD_PARCEL))!.snapshot).toEqual({ facets: 1, planPlacement: { ...plan, eastFt: 9 } });
    await saveProperty(store, scope, { parcelNodeId: OD_PARCEL, note: "n" });
    expect((await store.findSave(scope, OD_PARCEL))!.snapshot.planPlacement).toMatchObject({ eastFt: 9 });
  });
});
