/**
 * Route test for GET /api/brokerage/v1/place/situs-search (router only).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { brokeragePlaceSitusSearchRouter } from "../routes/brokeragePlaceSitusSearch";
import type {
  PlaceSearchResult,
  SitusSearchHit,
} from "../lib/txgioAddressResolve";

const { searchMock, lookupMock } = vi.hoisted(() => ({
  searchMock: vi.fn(
    async (_input: { query: string; limit?: number }): Promise<PlaceSearchResult> => ({
      hits: [
        {
          parcelNodeId: "48209:193340",
          situsAddress: "6026 MARSH LN, BUDA, TX 78610",
          countyFips: "48209",
          source: "parcel-situs",
        },
      ],
    }),
  ),
  lookupMock: vi.fn(
    async (_input: { parcelNodeId: string }): Promise<SitusSearchHit | null> =>
      null,
  ),
}));

vi.mock("../lib/txgioAddressResolve", () => ({
  searchPlaceByPrefix: (input: { query: string; limit?: number }) =>
    searchMock(input),
  lookupSitusByParcelNodeId: (input: { parcelNodeId: string }) =>
    lookupMock(input),
}));

// The real table imports the database client; the route only needs name -> FIPS.
vi.mock("../lib/brokerageTxParcels", () => {
  const hand = [
    { name: "Burnet", fips: "48053" },
    { name: "Travis", fips: "48453" },
    { name: "Williamson", fips: "48491" },
  ];
  return {
    servedTxParcelCounties: () => hand,
  };
});

function buildApp() {
  const app = express();
  app.use("/api/brokerage/v1/place", brokeragePlaceSitusSearchRouter);
  return app;
}

describe("GET /api/brokerage/v1/place/situs-search", () => {
  beforeEach(() => {
    searchMock.mockClear();
    lookupMock.mockClear();
    lookupMock.mockResolvedValue(null);
  });

  it("returns situs hits", async () => {
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "6026 Marsh", limit: 5 });

    expect(res.status).toBe(200);
    expect(res.body.hits).toHaveLength(1);
    expect(res.body.hits[0].parcelNodeId).toBe("48209:193340");
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: "6026 Marsh", limit: 5 }),
    );
  });

  it("400s when q is missing", async () => {
    const res = await request(buildApp()).get(
      "/api/brokerage/v1/place/situs-search",
    );

    expect(res.status).toBe(400);
  });

  it("400s when limit is out of range", async () => {
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "6026 Marsh", limit: 99 });

    expect(res.status).toBe(400);
  });

  it("returns situs when q is a parcel node id with a store row", async () => {
    lookupMock.mockResolvedValueOnce({
      parcelNodeId: "48021:34137",
      situsAddress: "123 MAIN ST, BASTROP, TX 78602",
      countyFips: "48021",
    });

    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "48021:34137" });

    expect(res.status).toBe(200);
    expect(res.body.hits).toEqual([
      {
        parcelNodeId: "48021:34137",
        situsAddress: "123 MAIN ST, BASTROP, TX 78602",
        countyFips: "48021",
        source: "parcel-node-id",
      },
    ]);
    expect(lookupMock).toHaveBeenCalledWith({ parcelNodeId: "48021:34137" });
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("returns node id only when q is a parcel node id without situs", async () => {
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "48021:34137" });

    expect(res.status).toBe(200);
    expect(res.body.hits).toEqual([
      { parcelNodeId: "48021:34137", source: "parcel-node-id" },
    ]);
    expect(lookupMock).toHaveBeenCalledWith({ parcelNodeId: "48021:34137" });
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("completed empty carries missClass no-hit", async () => {
    searchMock.mockResolvedValueOnce({ hits: [], missClass: "no-hit" });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "zzzz-not-a-situs-99999" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hits: [], missClass: "no-hit" });
  });

  it("budget empty carries missClass situs-search-budget-exceeded", async () => {
    searchMock.mockResolvedValueOnce({
      hits: [],
      missClass: "situs-search-budget-exceeded",
    });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "908 Pine, Bastrop TX" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hits: [],
      missClass: "situs-search-budget-exceeded",
    });
    expect(res.body.missClass).not.toBe("no-hit");
  });

  it("out-of-coverage empty carries missClass out_of_coverage plus outOfCoverageState (P-107 / OPS-16 A-072)", async () => {
    searchMock.mockResolvedValueOnce({
      hits: [],
      missClass: "out_of_coverage",
      outOfCoverageState: "AZ",
    });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "1600 E Camelback Rd, Phoenix, AZ" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hits: [],
      missClass: "out_of_coverage",
      outOfCoverageState: "AZ",
    });
    expect(res.body.missClass).not.toBe("no-hit");
  });

  it("does not attach outOfCoverageState to a plain no-hit (no cross-contamination)", async () => {
    searchMock.mockResolvedValueOnce({ hits: [], missClass: "no-hit" });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "zzzz-not-a-situs-99999" });

    expect(res.body).toEqual({ hits: [], missClass: "no-hit" });
    expect(res.body).not.toHaveProperty("outOfCoverageState");
  });

  it("county-out-of-coverage empty carries missClass county_out_of_coverage plus outOfCoverageCounty (P-205 / P-210)", async () => {
    searchMock.mockResolvedValueOnce({
      hits: [],
      missClass: "county_out_of_coverage",
      outOfCoverageCounty: { countyFips: "48027", countyName: "Bell", state: "TX" },
    });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "301 W Avenue B, Killeen, TX 76541" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hits: [],
      missClass: "county_out_of_coverage",
      outOfCoverageCounty: { countyFips: "48027", countyName: "Bell", state: "TX" },
    });
    expect(res.body.missClass).not.toBe("no-hit");
  });

  it("county-unconfirmed empty carries missClass county_unconfirmed and the confirm-the-county sentence, never the outage class", async () => {
    searchMock.mockResolvedValueOnce({
      hits: [],
      missClass: "county_unconfirmed",
      missClassDisplayText: "We can't confirm the county for this ZIP; add the full address",
    });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "Georgetown, TX 78633" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hits: [],
      missClass: "county_unconfirmed",
      missClassDisplayText: "We can't confirm the county for this ZIP; add the full address",
    });
    expect(res.body.missClass).not.toBe("coverage_check_unavailable");
    expect(JSON.stringify(res.body)).not.toMatch(/couldn't check coverage/i);
  });

  it("coverage-check-unavailable empty carries missClass coverage_check_unavailable plus coverageCheckUnavailableReason (P-205 / P-210)", async () => {
    searchMock.mockResolvedValueOnce({
      hits: [],
      missClass: "coverage_check_unavailable",
      coverageCheckUnavailableReason: "retrieval-api key not configured",
    });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "301 W Avenue B, Killeen, TX 76541" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hits: [],
      missClass: "coverage_check_unavailable",
      coverageCheckUnavailableReason: "retrieval-api key not configured",
    });
    expect(res.body.missClass).not.toBe("no-hit");
  });

  it("does not attach outOfCoverageCounty or coverageCheckUnavailableReason to a plain no-hit (no cross-contamination)", async () => {
    searchMock.mockResolvedValueOnce({ hits: [], missClass: "no-hit" });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "zzzz-not-a-situs-99999" });

    expect(res.body).toEqual({ hits: [], missClass: "no-hit" });
    expect(res.body).not.toHaveProperty("outOfCoverageCounty");
    expect(res.body).not.toHaveProperty("coverageCheckUnavailableReason");
  });
});

describe("county + parcel number queries", () => {
  beforeEach(() => {
    searchMock.mockClear();
    lookupMock.mockClear();
    lookupMock.mockResolvedValue(null);
  });

  it.each([
    "Burnet County parcel 49296",
    "burnet county, TX parcel 49296",
    "Burnet County parcel #49296",
    "Burnet County prop id 49296",
    "Burnet County APN: 49296",
  ])("FALSIFIER: %s resolves as the node id 48053:49296 and never reaches the address search", async (q) => {
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q });
    expect(res.status).toBe(200);
    expect(res.body.hits[0].parcelNodeId).toBe("48053:49296");
    expect(lookupMock).toHaveBeenCalledWith({ parcelNodeId: "48053:49296" });
    expect(searchMock).not.toHaveBeenCalled();
  });

  it.each([
    "49296 Burnet County",
    "49296 Burnet County, TX",
    "49296, Burnet County, TX",
    "49296 burnet county texas",
  ])("FALSIFIER (round 3): the id-first form %s resolves as 48053:49296 and never reaches the address search or the ZIP coverage check", async (q) => {
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q });
    expect(res.status).toBe(200);
    expect(res.body.hits[0].parcelNodeId).toBe("48053:49296");
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("a letter-prefixed id resolves too (Williamson R012163)", async () => {
    const res = await request(buildApp()).get("/api/brokerage/v1/place/situs-search").query({ q: "R012163 Williamson County, TX" });
    expect(res.body.hits[0].parcelNodeId).toBe("48491:R012163");
  });

  it.each([
    "1200 Burnet County Road 4",
    "1200 Main St, Burnet County, TX",
    "1200 Main Burnet County",
    "123 Burnet County",
    "49296 Nowhere County, TX",
    "49296 Burnet County 78611",
    "Burnet County 49296",
  ])("control (round 3): %s is not read as an id-first parcel query", async (q) => {
    await request(buildApp()).get("/api/brokerage/v1/place/situs-search").query({ q });
    expect(searchMock).toHaveBeenCalled();
  });

  it.each([
    "Travis County 1200 Main St",
    "Burnet County parcel",
    "Nowhere County parcel 49296",
    "Burnet County parcel ABCDE",
  ])("control: %s is still searched as an address", async (q) => {
    await request(buildApp()).get("/api/brokerage/v1/place/situs-search").query({ q });
    expect(searchMock).toHaveBeenCalled();
  });
});

describe("GET situs-search with a node id: served-county gate (owner ruling 2026-12-19)", () => {
  beforeEach(async () => {
    lookupMock.mockClear();
    const { seedCoverageRegistryForTests } = await import("../lib/coverage/coverageClient");
    const { servedGateProdRows, snapshotFromRows } = await import("../lib/coverage/testCoverageFixtures");
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
  });

  it("an id in an unserved county is the named county decline and never reads the store", async () => {
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/situs-search")
      .query({ q: "48339:100004" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hits: [],
      missClass: "county_out_of_coverage",
      outOfCoverageCounty: { countyFips: "48339", countyName: "Montgomery", state: "TX" },
    });
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("a served id (Burnet on, Bexar legacy) still reads the store", async () => {
    for (const q of ["48053:10001", "48029:101165"]) {
      const res = await request(buildApp()).get("/api/brokerage/v1/place/situs-search").query({ q });
      expect(res.body.hits[0].parcelNodeId).toBe(q);
    }
    expect(lookupMock).toHaveBeenCalledTimes(2);
  });

  it("an unreadable registry is coverage_check_unavailable, never a hit", async () => {
    const { seedCoverageRegistryForTests } = await import("../lib/coverage/coverageClient");
    const { snapshotFromRows } = await import("../lib/coverage/testCoverageFixtures");
    seedCoverageRegistryForTests(snapshotFromRows([], { ok: false, refusalCode: "coverage-fetch-failed", refusalReason: "down" }));
    const res = await request(buildApp()).get("/api/brokerage/v1/place/situs-search").query({ q: "48053:10001" });
    expect(res.body).toMatchObject({ hits: [], missClass: "coverage_check_unavailable" });
    expect(lookupMock).not.toHaveBeenCalled();
  });
});
