/**
 * Free lookup outline (Nick 12-12) for `off` / `shadow` counties: the single stub carries the ring and frame from the
 * SAME source node depth uses there (boundary-edge atoms placed about the bake's query point), nothing else. The
 * batch stub stays flat.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";

vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://one-door-test:unused@127.0.0.1:1/unused";
  }
});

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
  return { ...actual, db: { select: () => empty(), selectDistinct: () => empty(), execute: async () => ({ rows: [] }) } };
});

vi.mock("../lib/peEntitlement", async () => {
  const actual = await vi.importActual<typeof import("../lib/peEntitlement")>("../lib/peEntitlement");
  return {
    ...actual,
    resolvePeEntitlement: vi.fn(async () => ({ userId: "u", subscriptionTier: "studio", accessTier: "paid" })),
    grantsOwnerCoGatedFields: vi.fn(async () => true),
    requirePeAuthenticated: (_req: Request, _res: Response, next: NextFunction) => next(),
    requirePePaidOrPropertyUnlocked: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  };
});

const OFF_PARCEL = "48491:990001";
const QUERY_POINT = { latitude: 30.8, longitude: -97.6 };

function edge(i: number, a: [number, number], b: [number, number]) {
  return {
    entityId: `${OFF_PARCEL}:${i}`, edgeIndex: i, role: null, adjacencyKind: null, parcelNeighborPropId: null,
    facingRoad: null, frontBasis: null, setback: {}, propertyLineTags: null, status: null, sourceAdapter: "fixture",
    interior: { ringCcw: true, centroidInside: true, inwardNormal: null, edgeEndpoints: [a, b] },
  };
}
const S = 30.48;
const SQUARE_EDGES = [
  edge(0, [-S / 2, -S / 2], [S / 2, -S / 2]),
  edge(1, [S / 2, -S / 2], [S / 2, S / 2]),
  edge(2, [S / 2, S / 2], [-S / 2, S / 2]),
  edge(3, [-S / 2, S / 2], [-S / 2, -S / 2]),
];

vi.mock("../lib/boundaryEdgeFactRead", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/boundaryEdgeFactRead")>()),
  loadBoundaryEdgeFactAtom: vi.fn(async () => ({
    state: "present", source: "property-boundary-edge", boundAs: OFF_PARCEL, tried: [], entityId: OFF_PARCEL,
    edgeIndex: 0, role: null, adjacencyKind: null, parcelNeighborPropId: null, facingRoad: null, frontBasis: null,
    setback: {}, interior: null, propertyLineTags: null, edges: SQUARE_EDGES, sourceAdapter: "fixture", extractedAt: null,
  })),
}));

vi.mock("../routes/brokerageNodeFacets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../routes/brokerageNodeFacets")>()),
  loadBakedNodeFacetSnapshot: vi.fn(async () => ({
    facets: { baseFacts: { situsAddress: "100 SYNTHETIC ST" } },
    queryPoint: QUERY_POINT,
    bakedAt: "2026-01-01T00:00:00.000Z",
    envelopeBriefRefusal: null,
  })),
}));

const { setOneDoorPlacementReaderForTests } = await import("../routes/brokerageNodeFacets");
const { loadBoundaryEdgeFactAtom } = await import("../lib/boundaryEdgeFactRead");
const { burnetFacts, BURNET_POINT } = await import("./oneDoorBurnetFixtures");
const { default: propertyExplorerRouter } = await import("../routes/propertyExplorer");
const { setOneDoorFetcherForTests, resetOneDoorModeMemoryForTests } = await import("../lib/oneDoor/oneDoorReaderClient");

function app() {
  const a = express();
  a.use(express.json());
  a.use((req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { session: unknown }).session = { tenantId: "default", requestor: { kind: "user", id: "u" } };
    (req as unknown as { brokerageAuth: unknown }).brokerageAuth = { tier: "user" };
    next();
  });
  a.use("/api", propertyExplorerRouter);
  return a;
}
const brief = (parcelNodeId: string | string[]) =>
  request(app()).post("/api/property-explorer/v1/research/brief").send({ parcelNodeId, depth: "stub" });

afterEach(() => {
  setOneDoorPlacementReaderForTests(null);
  vi.mocked(loadBoundaryEdgeFactAtom).mockClear();
  setOneDoorFetcherForTests(null);
  resetOneDoorModeMemoryForTests();
});

describe.each(["off", "shadow"] as const)("`%s` county free lookup outline", (mode) => {
  const readerOn = () =>
    setOneDoorFetcherForTests(async () => ({
      kind: "ok",
      status: 200,
      body: { parcelNodeId: OFF_PARCEL, countyFips: "48491", contract: "one-door-v1", mode, readAt: "2026-10-15T12:00:00.000Z", facts: {} },
    }));

  it("single stub carries draw.ring and frame only (no edges, attrs or overlays)", async () => {
    readerOn();
    const res = await brief(OFF_PARCEL);
    expect(res.status).toBe(200);
    const draw = res.body.draw;
    expect(draw.ring.length).toBeGreaterThanOrEqual(3);
    expect(draw.frame.anchor).toEqual({ lat: QUERY_POINT.latitude, lng: QUERY_POINT.longitude });
    expect(draw.attrs).toEqual({});
    expect(draw.overlays).toEqual([]);
    expect(draw).not.toHaveProperty("edges");
    expect(res.body.situs).toBeDefined();
  });

  it("master-table geometry present: the outline is the reader ring (Nick 12-12), the old-path atoms are never read, the rails stay old-path", async () => {
    setOneDoorFetcherForTests(async () => ({
      kind: "ok",
      status: 200,
      body: { parcelNodeId: OFF_PARCEL, countyFips: "48491", contract: "one-door-v1", mode, readAt: "2026-10-15T12:00:00.000Z", facts: burnetFacts() },
    }));
    const res = await brief(OFF_PARCEL);
    expect(res.status).toBe(200);
    expect(res.body.draw.ring).toHaveLength(4);
    expect(res.body.draw.frame.anchor).toEqual({ lat: BURNET_POINT.lat, lng: BURNET_POINT.lng });
    expect(res.body.draw.attrs).toEqual({});
    expect(res.body.draw.overlays).toEqual([]);
    expect(loadBoundaryEdgeFactAtom).not.toHaveBeenCalled();
    expect(res.body.situs).toBeDefined();
  });

  it("the batch stub carries no draw", async () => {
    readerOn();
    const res = await brief([OFF_PARCEL]);
    expect(res.status).toBe(200);
    expect(res.body.parcels).toHaveLength(1);
    expect(res.body.parcels[0]).not.toHaveProperty("draw");
  });
});

describe("`on` county free lookup outline", () => {
  const readerOn = (facts: Record<string, unknown>) =>
    setOneDoorFetcherForTests(async () => ({
      kind: "ok",
      status: 200,
      body: { parcelNodeId: OFF_PARCEL, countyFips: "48491", contract: "one-door-v1", mode: "on", readAt: "2026-10-15T12:00:00.000Z", facts },
    }));

  it("no reader geometry: falls back to the bake point + boundary-edge atoms, ring and frame only", async () => {
    setOneDoorPlacementReaderForTests(async () => ({ longitude: QUERY_POINT.longitude, latitude: QUERY_POINT.latitude }));
    readerOn(burnetFacts({ parcelGeometry: undefined }));
    const res = await brief(OFF_PARCEL);
    expect(res.status).toBe(200);
    const draw = res.body.draw;
    expect(draw.ring.length).toBeGreaterThanOrEqual(3);
    expect(draw.frame.anchor).toEqual({ lat: QUERY_POINT.latitude, lng: QUERY_POINT.longitude });
    expect(draw.attrs).toEqual({});
    expect(draw.overlays).toEqual([]);
    expect(draw).not.toHaveProperty("edges");
    expect(loadBoundaryEdgeFactAtom).toHaveBeenCalledTimes(1);
  });

  it("no reader geometry and no bake point: no draw", async () => {
    setOneDoorPlacementReaderForTests(async () => null);
    readerOn(burnetFacts({ parcelGeometry: undefined }));
    const res = await brief(OFF_PARCEL);
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("draw");
  });

  it("with reader geometry: still the reader's ring and placement; the atoms and bake are never read", async () => {
    const bake = vi.fn(async () => QUERY_POINT);
    setOneDoorPlacementReaderForTests(bake);
    readerOn(burnetFacts());
    const res = await brief(OFF_PARCEL);
    expect(res.status).toBe(200);
    expect(res.body.draw.ring).toHaveLength(4);
    expect(res.body.draw.frame.anchor).toEqual({ lat: BURNET_POINT.lat, lng: BURNET_POINT.lng });
    expect(loadBoundaryEdgeFactAtom).not.toHaveBeenCalled();
    expect(bake).not.toHaveBeenCalled();
  });

  it("the batch stub carries no draw", async () => {
    setOneDoorPlacementReaderForTests(async () => QUERY_POINT);
    readerOn(burnetFacts({ parcelGeometry: undefined }));
    const res = await brief([OFF_PARCEL]);
    expect(res.status).toBe(200);
    expect(res.body.parcels[0]).not.toHaveProperty("draw");
  });
});
