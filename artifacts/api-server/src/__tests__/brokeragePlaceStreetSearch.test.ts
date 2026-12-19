import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { brokeragePlaceStreetSearchRouter } from "../routes/brokeragePlaceStreetSearch";
import type { StreetSearchResult } from "../lib/txgioStreetSearch";

const { searchMock } = vi.hoisted(() => ({
  searchMock: vi.fn(
    async (_input?: unknown): Promise<StreetSearchResult> => ({
      hits: [],
      cap: 50,
      received: 0,
      truncated: false,
      match: "exact",
      streets: [],
    }),
  ),
}));

vi.mock("../lib/txgioStreetSearch", () => ({
  STREET_SEARCH_CAP: 50,
  searchParcelsByBareStreet: (input: unknown) => searchMock(input),
  declareStreetMatch: () => ({ match: "exact", streets: [] }),
}));

function buildApp() {
  const app = express();
  app.use("/api/brokerage/v1/place", brokeragePlaceStreetSearchRouter);
  return app;
}

describe("GET /api/brokerage/v1/place/street-search", () => {
  beforeEach(() => {
    searchMock.mockClear();
    searchMock.mockResolvedValue({
      hits: [
        {
          parcelNodeId: "48021:34137",
          situsAddress: "908 PINE , BASTROP, TX 78602",
          countyFips: "48021",
        },
      ],
      cap: 50,
      received: 1,
      truncated: false,
      match: "exact",
      streets: ["PINE"],
    });
  });

  it("returns hits with declared truncation fields", async () => {
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/street-search")
      .query({ q: "Pine St, Bastrop, TX" });

    expect(res.status).toBe(200);
    expect(res.body.truncated).toBe(false);
    expect(res.body.cap).toBe(50);
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Pine St, Bastrop, TX" }),
    );
  });

  it("422s an unbounded refuse", async () => {
    searchMock.mockResolvedValue({
      refused: true,
      code: "bare_street_unbounded",
      reason: "Bare street search requires a city, ZIP, or countyFips.",
    });
    const res = await request(buildApp())
      .get("/api/brokerage/v1/place/street-search")
      .query({ q: "Pine St" });

    expect(res.status).toBe(422);
    expect(res.body.error).toBe("bare_street_unbounded");
  });
});

describe("street-search served-county gate (owner ruling 2026-12-19)", () => {
  beforeEach(async () => {
    searchMock.mockResolvedValue({
      hits: [{ parcelNodeId: "48021:34137", situsAddress: "908 PINE , BASTROP, TX 78602", countyFips: "48021" }],
      cap: 50,
      received: 1,
      truncated: false,
      match: "exact",
      streets: ["PINE"],
    });
    const { seedCoverageRegistryForTests } = await import("../lib/coverage/coverageClient");
    const { servedGateProdRows, snapshotFromRows } = await import("../lib/coverage/testCoverageFixtures");
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
  });

  it("only unserved hits: 200 with no hits and the named county decline", async () => {
    searchMock.mockResolvedValue({
      hits: [{ parcelNodeId: "48201:1", situsAddress: "1 MAIN ST, HOUSTON, TX", countyFips: "48201" }],
      cap: 50,
      received: 1,
      truncated: false,
      match: "exact",
      streets: ["MAIN"],
    });
    const res = await request(buildApp()).get("/api/brokerage/v1/place/street-search").query({ q: "Main St, Houston, TX" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      hits: [],
      received: 0,
      missClass: "county_out_of_coverage",
      outOfCoverageCounty: { countyFips: "48201", countyName: "Harris", state: "TX" },
    });
  });

  it("a fully served answer is returned unchanged", async () => {
    const res = await request(buildApp()).get("/api/brokerage/v1/place/street-search").query({ q: "Pine St, Bastrop, TX" });
    expect(res.body).toEqual({
      hits: [{ parcelNodeId: "48021:34137", situsAddress: "908 PINE , BASTROP, TX 78602", countyFips: "48021" }],
      cap: 50,
      received: 1,
      truncated: false,
      match: "exact",
      streets: ["PINE"],
    });
  });

  it("an unreadable registry is a 503, never hits", async () => {
    const { seedCoverageRegistryForTests } = await import("../lib/coverage/coverageClient");
    const { snapshotFromRows } = await import("../lib/coverage/testCoverageFixtures");
    seedCoverageRegistryForTests(snapshotFromRows([], { ok: false, refusalCode: "coverage-fetch-failed", refusalReason: "down" }));
    const res = await request(buildApp()).get("/api/brokerage/v1/place/street-search").query({ q: "Pine St, Bastrop, TX" });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("coverage_check_unavailable");
  });
});
