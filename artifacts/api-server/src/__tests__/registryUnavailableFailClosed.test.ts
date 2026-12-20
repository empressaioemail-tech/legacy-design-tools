/**
 * L07 fail-closed: when the county coverage registry (retrieval-api
 * GET /coverage) cannot be read, the parcel routes answer an explicit
 * "registry-unavailable" (503), never a 500 and never a 404 that reads as
 * "this county has no parcel source". When it IS readable and the county is
 * absent, the old 404 / 422 refusals stand (controls below).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";

vi.hoisted(() => {
  process.env.DATABASE_URL ||= "postgres://coverage-test:unused@127.0.0.1:1/unused";
});
vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return { ...actual, db: {} };
});

const disambiguateMock = vi.hoisted(() => vi.fn());
vi.mock("../lib/txgioAddressResolve", async () => {
  const actual = await vi.importActual<typeof import("../lib/txgioAddressResolve")>(
    "../lib/txgioAddressResolve",
  );
  return {
    ...actual,
    resolveParcelBySitusDisambiguated: disambiguateMock,
    resolveRooftopAcrossCounties: vi.fn(async () => null),
  };
});

import { createCoverageClient, seedCoverageRegistryForTests } from "../lib/coverage/coverageClient";
import { COVERAGE_CONTRACT } from "../lib/coverage/wire";
import {
  centralTexasLegacyRows,
  snapshotFromRows,
} from "../lib/coverage/testCoverageFixtures";
import {
  brokeragePlaceConstraintSearchRouter,
  resetConstraintSearchQueryableForTests,
  setConstraintSearchQueryableForTests,
} from "../routes/brokeragePlaceConstraintSearch";
import { searchNearestParcels } from "../lib/txgioNearestParcels";
import { searchPlaceByPrefix } from "../lib/txgioAddressResolve";
import { brokeragePlaceBuildableEnvelopeRouter } from "../routes/brokeragePlaceBuildableEnvelope";

const UNREADABLE = snapshotFromRows([], {
  ok: false,
  refusalCode: "coverage-fetch-failed",
  refusalReason: "coverage endpoint returned HTTP 503",
});

const FILTERS = JSON.stringify([{ rail: "acreage", op: "gte", number: 2 }]);

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/brokerage/v1/place", brokeragePlaceConstraintSearchRouter);
  a.use("/api/brokerage/v1/place", brokeragePlaceBuildableEnvelopeRouter);
  return a;
}

beforeEach(() => {
  setConstraintSearchQueryableForTests({
    query: async () => {
      throw new Error("queryable must not be reached when the registry is unreadable");
    },
  });
});
afterEach(() => {
  resetConstraintSearchQueryableForTests();
  seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
});

describe("constraint-search with an unreadable registry", () => {
  it("answers 503 constraint_registry_unavailable, not 422 out-of-scope and not 500", async () => {
    seedCoverageRegistryForTests(UNREADABLE);
    const res = await request(app())
      .get("/api/brokerage/v1/place/constraint-search")
      .query({ countyFips: "48021", filters: FILTERS });
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toContain("constraint_registry_unavailable");
    expect(JSON.stringify(res.body)).not.toContain("constraint_county_out_of_scope");
  });

  it("CONTROL: a readable registry without the county is still the 422 out-of-scope refusal", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const res = await request(app())
      .get("/api/brokerage/v1/place/constraint-search")
      .query({ countyFips: "48999", filters: FILTERS });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain("constraint_county_out_of_scope");
  });
});

describe("buildable-envelope identity path with an unreadable registry", () => {
  it("answers 503 registry-unavailable, not the 404 parcel-source-absent-in-county", async () => {
    seedCoverageRegistryForTests(UNREADABLE);
    const res = await request(app())
      .post("/api/brokerage/v1/place/buildable-envelope")
      .send({ parcel_node_id: "48453:1" });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("registry-unavailable");
    expect(res.body.declineReason).toBeUndefined();
  });

  it("CONTROL: a readable registry without the county keeps the honest 404", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const res = await request(app())
      .post("/api/brokerage/v1/place/buildable-envelope")
      .send({ parcel_node_id: "48999:1" });
    expect(res.status).toBe(404);
    expect(res.body.declineReason).toBe("parcel-source-absent-in-county");
  });
});

describe("an EMPTY registry (200 with zero counties) is unavailable, not 'nothing covered'", () => {
  const EMPTY_OK = snapshotFromRows([]);

  it("client: an empty /coverage body is a refresh failure (coverage-empty), never ok", async () => {
    const client = createCoverageClient({
      now: () => 1_000,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => ({
        status: 200,
        etag: null,
        body: {
          contract: COVERAGE_CONTRACT,
          readAt: "2026-01-01T00:00:00.000Z",
          stale: false,
          revision: "r0",
          counties: [],
        },
      }),
    });
    await client.warm();
    const snap = client.peek();
    expect(snap.ok).toBe(false);
    expect(snap.refusalCode).toBe("coverage-empty");
    expect(snap.counties).toEqual([]);
  });

  it("constraint-search: seeded-empty registry answers 503, not 422 out-of-scope", async () => {
    seedCoverageRegistryForTests(EMPTY_OK);
    const res = await request(app())
      .get("/api/brokerage/v1/place/constraint-search")
      .query({ countyFips: "48021", filters: FILTERS });
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toContain("constraint_registry_unavailable");
  });

  it("buildable-envelope: seeded-empty registry answers 503, not 404 for every parcel", async () => {
    seedCoverageRegistryForTests(EMPTY_OK);
    const res = await request(app())
      .post("/api/brokerage/v1/place/buildable-envelope")
      .send({ parcel_node_id: "48453:1" });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("registry-unavailable");
  });
});

/* ---- the three formerly silent-empty surfaces ---- */

const UNAVAILABLE_STATES = [
  ["unreadable", UNREADABLE],
  ["empty", snapshotFromRows([])],
] as const;

function nearestDb(rows: Array<{ county_fips: string; prop_id: string; distance_ft: number }>) {
  return {
    query: async () => ({ rows }),
  } as never;
}

describe("nearest-parcels", () => {
  for (const [label, snap] of UNAVAILABLE_STATES) {
    it(`${label} registry: typed nearest_registry_unavailable, never an empty list or out_of_scope`, async () => {
      seedCoverageRegistryForTests(snap);
      const result = await searchNearestParcels({
        parcelNodeId: "48453:100",
        db: nearestDb([]),
        admitCounty: async () => true,
      });
      expect(result).toMatchObject({ refused: true, code: "nearest_registry_unavailable" });
    });
  }

  it("CONTROL: readable registry answers neighbors for a loaded county", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const result = await searchNearestParcels({
      parcelNodeId: "48453:100",
      db: nearestDb([
        { county_fips: "48453", prop_id: "100", distance_ft: 0 },
        { county_fips: "48453", prop_id: "101", distance_ft: 40 },
      ]),
    });
    expect("refused" in result).toBe(false);
    expect((result as { neighbors: unknown[] }).neighbors).toHaveLength(1);
  });

  it("CONTROL: readable registry, county absent keeps nearest_county_out_of_scope", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const result = await searchNearestParcels({
      parcelNodeId: "48999:100",
      db: nearestDb([]),
      admitCounty: async () => false,
    });
    expect(result).toMatchObject({ refused: true, code: "nearest_county_out_of_scope" });
  });
});

describe("address-context (searchPlaceByPrefix)", () => {
  const emptyDb = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
  } as never;
  const covered = { checkCoverage: async () => ({ status: "covered" as const }) };

  for (const [label, snap] of UNAVAILABLE_STATES) {
    it(`${label} registry: coverage_check_unavailable, never no-hit`, async () => {
      seedCoverageRegistryForTests(snap);
      const result = await searchPlaceByPrefix({
        query: "100 Main St, Palestine, TX 75801",
        database: emptyDb,
        coverageSource: covered,
      });
      expect(result.missClass).toBe("coverage_check_unavailable");
      expect(result.hits).toEqual([]);
    });
  }

  it("CONTROL: readable registry with confirmed coverage and no match is the honest no-hit", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const result = await searchPlaceByPrefix({
      query: "908 Pine St, Bastrop, TX 78602",
      database: emptyDb,
      resolveZipCounties: async () => ["48021"],
    });
    expect(result.missClass).toBe("no-hit");
  });
});

describe("buildable-envelope situs path", () => {
  const prevMode = process.env.TX_PARCEL_PROVIDER;
  beforeEach(() => {
    disambiguateMock.mockReset();
    process.env.TX_PARCEL_PROVIDER = "county-gis";
  });
  afterEach(() => {
    if (prevMode === undefined) delete process.env.TX_PARCEL_PROVIDER;
    else process.env.TX_PARCEL_PROVIDER = prevMode;
  });

  for (const [label, snap] of UNAVAILABLE_STATES) {
    it(`${label} registry: 503 registry-unavailable, not a silent fall-through`, async () => {
      seedCoverageRegistryForTests(snap);
      const res = await request(app())
        .post("/api/brokerage/v1/place/buildable-envelope")
        .send({ address: "100 Main St, Austin, TX 78701", lat: 30.2672, lng: -97.7431 });
      expect(res.status).toBe(503);
      expect(res.body.error).toBe("registry-unavailable");
    });
  }

  it("CONTROL: a readable registry reaches the situs resolver (ambiguity stays the honest 404)", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    disambiguateMock.mockResolvedValueOnce({
      hit: null,
      reason: "ambiguous-situs",
      ambiguousCandidateCount: 2,
    });
    const res = await request(app())
      .post("/api/brokerage/v1/place/buildable-envelope")
      .send({ address: "100 Main St, Austin, TX 78701", lat: 30.2672, lng: -97.7431 });
    expect(disambiguateMock).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(404);
    expect(res.body.error).not.toBe("registry-unavailable");
  });
});
