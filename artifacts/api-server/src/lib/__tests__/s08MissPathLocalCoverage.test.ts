/**
 * Lane S08: empty search results use local ZIP/city → county + the served registry;
 * never `coverage_check_unavailable` from a hung remote coverage check.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";
import {
  centralTexasLegacyRows,
  servedGateProdRows,
  snapshotFromRows,
} from "../coverage/testCoverageFixtures";
import type { CoverageSource, CoverageVerdict } from "../placeCoverageSource";
import {
  placeSearchLocalityMatches,
  localityFromStoredAddress,
  parsePlaceSearchLocality,
} from "../txgioAddressNormalize";

vi.mock("@workspace/db", () => ({
  db: { execute: async () => ({ rows: [] }) },
  txgioParcel: {
    countyFips: "county_fips",
    propId: "prop_id",
    situsAddress: "situs_address",
    situsCity: "situs_city",
    situsState: "situs_state",
    situsZip: "situs_zip",
  },
  txgioAddress: {
    countyFips: "county_fips",
    fullAddr: "full_addr",
    postComm: "post_comm",
    state: "state",
    postCode: "post_code",
    latitude: "latitude",
    longitude: "longitude",
  },
}));

vi.mock("../brokerageTxParcels", () => ({
  allStoreCounties: () => [],
}));

const { searchPlaceByPrefix } = await import("../txgioAddressResolve");

function emptyDb() {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
    execute: async () => ({ rows: [] }),
  };
}

function hangingCoverageSource(): CoverageSource {
  return {
    checkCoverage: () => new Promise<CoverageVerdict>(() => {}),
  };
}

beforeEach(() => {
  seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
});

describe("S08 local miss path (falsifier: main invokes remote coverage)", () => {
  it("served ZIP + hanging coverage source → no-hit without calling the source", async () => {
    const result = await searchPlaceByPrefix({
      query: "3939 S IH 35, San Marcos, TX 78666",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveZipCounties: async () => ["48209"],
    });
    expect(result).toEqual({ hits: [], missClass: "no-hit" });
  });

  it("city-only in a served county → no-hit", async () => {
    const result = await searchPlaceByPrefix({
      query: "147 Kahana Ln, Bastrop",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveCityCounties: async () => ["48021"],
    });
    expect(result).toEqual({ hits: [], missClass: "no-hit" });
  });

  it("unserved ZIP (Bell) → county_out_of_coverage", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const result = await searchPlaceByPrefix({
      query: "301 W Avenue B, Killeen, TX 76541",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveZipCounties: async () => ["48027"],
    });
    expect(result).toMatchObject({
      hits: [],
      missClass: "county_out_of_coverage",
      outOfCoverageCounty: { countyFips: "48027", countyName: "Bell", state: "TX" },
    });
  });

  it("ZIP spanning two served counties → no-hit", async () => {
    const result = await searchPlaceByPrefix({
      query: "1 Main St, Leander, TX 78641",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveZipCounties: async () => ["48491", "48453"],
    });
    expect(result).toEqual({ hits: [], missClass: "no-hit" });
  });

  it("ZIP spanning served and unserved counties → county_unconfirmed", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const result = await searchPlaceByPrefix({
      query: "1 Main St, Leander, TX 78641",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveZipCounties: async () => ["48453", "48027"],
    });
    expect(result).toMatchObject({
      hits: [],
      missClass: "county_unconfirmed",
    });
  });

  it("Bexar ZIP with no situs match → no-hit (legacy served), not county_out_of_coverage", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const result = await searchPlaceByPrefix({
      query: "1 Fake Address, San Antonio, TX 78205",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveZipCounties: async () => ["48029"],
    });
    expect(result).toEqual({ hits: [], missClass: "no-hit" });
    expect(result.missClass).not.toBe("county_out_of_coverage");
  });

  it("unreadable registry → coverage_check_unavailable", async () => {
    seedCoverageRegistryForTests(
      snapshotFromRows([], {
        ok: false,
        refusalCode: "coverage-fetch-failed",
        refusalReason: "coverage endpoint returned HTTP 503",
      }),
    );
    const result = await searchPlaceByPrefix({
      query: "100 Main St, Palestine, TX 75801",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveZipCounties: async () => ["48001"],
    });
    expect(result.missClass).toBe("coverage_check_unavailable");
  });
});

describe("Manor / Travis blank-city situs (78653)", () => {
  it("ZIP match accepts stored situs with no city when query names Manor", () => {
    const stored = localityFromStoredAddress("9900 US HIGHWAY 290 E , TX 78653");
    const query = parsePlaceSearchLocality("9900 US Highway 290 E, Manor, TX 78653");
    expect(placeSearchLocalityMatches(stored, query)).toBe(true);
  });

  it("finds 48453:526064 by query even though roll situs omits city", async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                countyFips: "48453",
                propId: "526064",
                situsAddress: "9900 US HIGHWAY 290 E , TX 78653",
                situsCity: null,
                situsState: "TX",
                situsZip: "78653",
              },
            ],
          }),
        }),
      }),
      execute: async () => ({ rows: [] }),
    };
    const result = await searchPlaceByPrefix({
      query: "9900 US Highway 290 E, Manor, TX 78653",
      database: db as never,
    });
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.parcelNodeId).toBe("48453:526064");
    expect(result.missClass).toBeUndefined();
  });
});

describe("origin/main falsifier shape", () => {
  it("DOCUMENT: pre-S08 declined on miss; branch returns no-hit for served ZIP without remote coverage", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const branch = await searchPlaceByPrefix({
      query: "908 Pine St, Bastrop, TX 78602",
      database: emptyDb() as never,
      coverageSource: hangingCoverageSource(),
      resolveZipCounties: async () => ["48021"],
    });
    expect(branch.missClass).toBe("no-hit");
    // Pre-S08: retrievalApiCoverageSource → coverage_check_unavailable (txgioAddressResolveCoverage P-205).
  });
});