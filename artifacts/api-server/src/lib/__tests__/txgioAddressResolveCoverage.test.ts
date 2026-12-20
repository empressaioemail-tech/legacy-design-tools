/**
 * P-107 / OPS-16 A-072. `find_parcel` collapsed two honest opposites into
 * the same `no-hit`: an address genuinely outside Smart Site's coverage
 * (e.g. Phoenix, AZ) and an address inside coverage with no matching
 * parcel (e.g. a real Bastrop address). Measured live: the Phoenix query
 * returned `{"hits":[],"missClass":"no-hit"}`, indistinguishable from a
 * typo or a nonexistent address.
 *
 * These tests prove `searchPlaceByPrefix` fires `out_of_coverage` BEFORE
 * touching the store OR the coverage source for an out-of-state query (both
 * mocks below throw if invoked, proving the short-circuit), and that an
 * in-coverage query with nothing on file is unaffected when a coverage
 * source CONFIRMS coverage.
 *
 * P-205 / P-210 (2026-09-14) extend this file. The ORIGINAL bug this repo
 * still has: a Texas county absent from the six-county serving ledger
 * (measured example: Bell County / Killeen 76541) returns the same bare
 * `no-hit` an in-coverage genuine miss gets — `out_of_coverage` above is
 * STATE-scoped only and never fires for an unonboarded Texas county.
 * P-210 then found that no source reachable from this repo can DERIVE
 * county-level serving-ledger membership without either a hand-maintained
 * list (the exact anti-pattern P-205 exists to prevent) or a new
 * `hauska-engine` endpoint this lane does not own — so the real fix is
 * blocked pending that follow-on lane and an operator ruling on which of
 * three disagreeing coverage sets is canonical (P-210).
 *
 * Operator ruling (2026-09-14), unblocking the SAFE half of this work: the
 * coverage decision must be injected via `CoverageSource`
 * (`placeCoverageSource.ts`), and with no coverage source able to answer,
 * `searchPlaceByPrefix` MUST FAIL CLOSED — decline
 * (`coverage_check_unavailable`), never fall through to the positive claim
 * `no-hit`, and never assume covered. This changes the ORIGINAL "genuine
 * in-coverage no-match still returns plain no-hit — no regression" test
 * below: that guarantee now holds only when a coverage source actually
 * CONFIRMS coverage (tested explicitly with an injected fake), not
 * implicitly by default. A new describe block below tests the fail-closed
 * default itself — today's real production behavior, since no real
 * coverage source exists server-side yet.
 */

import { describe, it, expect, vi } from "vitest";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";
import { servedGateProdRows, snapshotFromRows } from "../coverage/testCoverageFixtures";
import type { CoverageSource } from "../placeCoverageSource";

vi.mock("@workspace/db", () => ({
  db: {},
  txgioParcel: {
    countyFips: "county_fips",
    propId: "prop_id",
    situsAddress: "situs_address",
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

/** A DB that fails the test if ANY query reaches it. */
function unreachableDb() {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            throw new Error(
              "searchPlaceByPrefix must not query the store for an out-of-coverage address",
            );
          },
        }),
      }),
    }),
  };
}

/** A DB that always returns empty rows (genuine in-coverage no-match). */
function emptyDb() {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
  };
}

/** Fails the test if the coverage source is invoked at all — proves a path short-circuits before ever needing a coverage answer (a real hit, an out-of-state query, or a budget exhaustion). */
function unreachableCoverageSource(): CoverageSource {
  return {
    checkCoverage: async () => {
      throw new Error(
        "searchPlaceByPrefix must not invoke the coverage source on this path",
      );
    },
  };
}

describe("searchPlaceByPrefix out-of-coverage vs in-coverage no-match (P-107 / OPS-16 A-072)", () => {
  it("an out-of-coverage address (Phoenix, AZ) returns out_of_coverage without touching the store or the coverage source", async () => {
    const result = await searchPlaceByPrefix({
      query: "1600 E Camelback Rd, Phoenix, AZ",
      database: unreachableDb() as never,
      coverageSource: unreachableCoverageSource(),
    });
    expect(result).toEqual({
      hits: [],
      missClass: "out_of_coverage",
      outOfCoverageState: "AZ",
    });
    // The exact defect measured: this must never collapse to the bare
    // no-hit an out-of-coverage query used to get.
    expect(result.missClass).not.toBe("no-hit");
  });

  it("an out-of-coverage address with a ZIP still resolves the state, not the ZIP", async () => {
    const result = await searchPlaceByPrefix({
      query: "1600 E Camelback Rd, Phoenix, AZ 85016",
      database: unreachableDb() as never,
      coverageSource: unreachableCoverageSource(),
    });
    expect(result).toEqual({
      hits: [],
      missClass: "out_of_coverage",
      outOfCoverageState: "AZ",
    });
  });

  it("a genuine in-coverage no-match still returns plain no-hit (local registry + city county)", async () => {
    const result = await searchPlaceByPrefix({
      query: "147 Kahana Ln, Bastrop, TX",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveCityCounties: async () => ["48021"],
    });
    expect(result).toEqual({ hits: [], missClass: "no-hit" });
  });

  it("an in-coverage query naming TX explicitly is not treated as out of coverage", async () => {
    const result = await searchPlaceByPrefix({
      query: "908 Pine St, Bastrop, TX 78602",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveZipCounties: async () => ["48021"],
    });
    expect(result.missClass).toBe("no-hit");
    expect(result).not.toHaveProperty("outOfCoverageState");
  });

  it("a query with no parsed state at all still runs the ordinary search (no false positive)", async () => {
    const result = await searchPlaceByPrefix({
      query: "147 Kahana Ln, Bastrop",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveCityCounties: async () => ["48021"],
    });
    expect(result).toEqual({ hits: [], missClass: "no-hit" });
  });

  it("a real hit short-circuits before the coverage source is ever invoked", async () => {
    const hitDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                countyFips: "48021",
                propId: "31358",
                situsAddress: "147 KAHANA LN, BASTROP, TX, 78602",
              },
            ],
          }),
        }),
      }),
    };
    const result = await searchPlaceByPrefix({
      query: "147 Kahana Ln, Bastrop, TX",
      database: hitDb as never,
      coverageSource: unreachableCoverageSource(),
    });
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.missClass).toBeUndefined();
  });
});

/**
 * S08: miss path uses local ZIP/city + served registry. Remote coverage is not
 * invoked; registry unreadable remains the only `coverage_check_unavailable` on
 * this path. See `s08MissPathLocalCoverage.test.ts` for the lane falsifier.
 */
describe("S08: local miss-path coverage (replaces P-205 remote decline)", () => {
  it("served county ZIP returns no-hit without calling the coverage source", async () => {
    const result = await searchPlaceByPrefix({
      query: "908 Pine St, Bastrop, TX 78602",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveZipCounties: async () => ["48021"],
    });
    expect(result.hits).toEqual([]);
    expect(result.missClass).toBe("no-hit");
    expect(result.missClass).not.toBe("coverage_check_unavailable");
  });

  it("ambiguous ZIP maps to county_unconfirmed, not outage", async () => {
    const result = await searchPlaceByPrefix({
      query: "1 Main St, 75001",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveZipCounties: async () => ["48085", "48113"],
    });
    expect(result.missClass).toBe("county_unconfirmed");
    expect(result.missClass).not.toBe("coverage_check_unavailable");
  });

  it("a throwing coverage source is never invoked on the miss path", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const throwingSource: CoverageSource = {
      checkCoverage: async () => {
        throw new Error("simulated coverage source outage");
      },
    };
    const result = await searchPlaceByPrefix({
      query: "301 W Avenue B, Killeen, TX 76541",
      database: emptyDb() as never,
      coverageSource: throwingSource,
      resolveZipCounties: async () => ["48027"],
    });
    expect(result.missClass).toBe("county_out_of_coverage");
  });

  it("two served counties in the ZIP → no-hit on empty search", async () => {
    const result = await searchPlaceByPrefix({
      query: "1 Main St, Georgetown, TX 78633",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveZipCounties: async () => ["48453", "48491"],
    });
    expect(result.missClass).toBe("no-hit");
    expect(result.missClass).not.toBe("coverage_check_unavailable");
  });

  it("mixed served and unserved ZIP counties → county_unconfirmed", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const result = await searchPlaceByPrefix({
      query: "1 Main St, Georgetown, TX 78633",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveZipCounties: async () => ["48453", "48027"],
    });
    expect(result.missClass).toBe("county_unconfirmed");
    expect(result.missClass).not.toBe("no-hit");
  });

  it("unserved county in registry names the county", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const result = await searchPlaceByPrefix({
      query: "301 W Avenue B, Killeen, TX 76541",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveZipCounties: async () => ["48027"],
    });
    expect(result).toEqual({
      hits: [],
      missClass: "county_out_of_coverage",
      outOfCoverageCounty: { countyFips: "48027", countyName: "Bell", state: "TX" },
    });
    expect(result.missClass).not.toBe("no-hit");
  });

  it("budget exhaustion still short-circuits before the coverage source is ever invoked", async () => {
    const neverResolvingDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => new Promise(() => {}), // never resolves
          }),
        }),
      }),
    };
    const result = await searchPlaceByPrefix({
      query: "908 Pine St, Bastrop, TX 78602",
      database: neverResolvingDb as never,
      budgetMs: 1,
      coverageSource: unreachableCoverageSource(),
    });
    expect(result.missClass).not.toBe("coverage_check_unavailable");
  });
});

describe("city-first query local miss path (QA 2026-12-11)", () => {
  it("Jarrell city-first no-match resolves via local city_county_counts seam", async () => {
    const result = await searchPlaceByPrefix({
      query: "Jarrell TX 76537 Williamson County 100 W FM 487",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveCityCounties: async () => ["48491"],
    });
    expect(result.missClass).toBe("no-hit");
    expect(result.coverageCheckUnavailableReason).toBeUndefined();
  });
});

/**
 * 2026-12-12 Wichita Falls / Clay. A Wichita Falls address (76309, Wichita County 48485) was
 * answered "Clay County (48077) is not covered" because the county came from the city name.
 * The ZIP's Census county set must veto a named county that it does not contain.
 */
describe("local ZIP evidence gates county naming (Wichita Falls shape)", () => {
  const run = (zipCounties: string[]) =>
    searchPlaceByPrefix({
      query: "3302 Seymour Hwy, Wichita Falls, TX 76309",
      database: emptyDb() as never,
      coverageSource: unreachableCoverageSource(),
      resolveZipCounties: async () => zipCounties,
    });

  it("single unserved ZIP county names that county", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(servedGateProdRows()));
    const result = await run(["48485"]);
    expect(result.missClass).toBe("county_out_of_coverage");
    expect(result.outOfCoverageCounty?.countyFips).toBe("48485");
  });

  it("a split ZIP is never decided from the ZIP alone", async () => {
    const result = await run(["48485", "48077"]);
    expect(result.missClass).toBe("county_unconfirmed");
  });

  it("no ZIP evidence → county_unconfirmed (city fallback not injected here)", async () => {
    const result = await run([]);
    expect(result.missClass).toBe("county_unconfirmed");
  });
});
