/**
 * L07: registry-driven addressSearchContextCounties must not change find_parcel /
 * situs-search answers for the legacy central-TX counties (fixtures only).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  centralTexasLegacyRows,
  installFakeCoverageClient,
} from "../coverage/testCoverageFixtures";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";

vi.mock("@workspace/db", () => ({
  db: {},
  txgioParcel: {},
  txgioAddress: {},
}));

vi.mock("../brokerageTxParcels", () => ({
  allStoreCounties: () => [],
}));

const { searchPlaceByPrefix } = await import("../txgioAddressResolve");

const COVERED = { checkCoverage: async () => ({ status: "covered" as const }) };

type Row = {
  countyFips: string;
  propId: string;
  situsAddress: string;
  situsCity?: string | null;
};

function planDb(plan: unknown[][]) {
  const calls: { fields: string[] }[] = [];
  const db = {
    select: (fields: Record<string, unknown>) => {
      calls.push({ fields: Object.keys(fields) });
      const n = calls.length;
      return {
        from: () => ({
          where: () => ({
            limit: async () => plan[n - 1] ?? [],
          }),
        }),
      };
    },
  };
  return { db: db as never, calls };
}

beforeEach(() => {
  seedCoverageRegistryForTests(null);
  installFakeCoverageClient(centralTexasLegacyRows());
});

describe("generalized address context: legacy counties unchanged", () => {
  it("Bastrop: 908 Pine St, Bastrop TX 78602 -> 48021:34137", async () => {
    const { db } = planDb([
      [
        { countyFips: "48491", propId: "999999", situsAddress: "908 PINE ST, GEORGETOWN, TX 78626" },
        { countyFips: "48021", propId: "34137", situsAddress: "908 PINE , BASTROP, TX 78602" },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "908 Pine St, Bastrop TX 78602",
      database: db,
      coverageSource: COVERED,
    });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48021:34137"]);
  });

  it("Bastrop: blank-city row is not rescued by county context", async () => {
    const { db, calls } = planDb([
      [
        { countyFips: "48021", propId: "1", situsAddress: "1302 OAK ST , , TX" },
        { countyFips: "48019", propId: "2", situsAddress: "1302 OAK ST , , TX" },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "1302 Oak St Bastrop TX",
      database: db,
      resolveCityCounties: async () => ["48021"],
    });
    expect(r.hits).toEqual([]);
    expect(r.missClass).toBe("no-hit");
    expect(calls.some((c) => c.fields.length === 1 && c.fields[0] === "countyFips")).toBe(false);
  });

  it("Travis S04b: 4904 N Interstate 35 Austin TX 78751 matches INTERSTATE HY 35 situs 48453:459882", async () => {
    const { db } = planDb([
      [
        {
          countyFips: "48453",
          propId: "459882",
          situsAddress: "4904 N INTERSTATE HY 35 , AUSTIN, TX 78751",
          situsCity: "AUSTIN",
        },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "4904 N Interstate 35 Austin TX 78751",
      database: db,
      coverageSource: COVERED,
    });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48453:459882"]);
  });

  it("Travis: homonym with blank-city row is not rescued", async () => {
    const { db, calls } = planDb([
      [
        { countyFips: "48453", propId: "113408", situsAddress: "414 SPILLER LN", situsCity: null },
        { countyFips: "48491", propId: "7", situsAddress: "414 SPILLER LN, GEORGETOWN, TX 78626", situsCity: "GEORGETOWN" },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "414 Spiller Ln Austin TX",
      database: db,
      coverageSource: COVERED,
    });
    expect(r.hits).toEqual([]);
    expect(calls.some((c) => c.fields.length === 1 && c.fields[0] === "countyFips")).toBe(false);
  });

  it("Williamson: locality filter still picks the in-county homonym", async () => {
    const { db } = planDb([
      [
        { countyFips: "48453", propId: "1", situsAddress: "100 MAIN ST, AUSTIN, TX 78701" },
        { countyFips: "48491", propId: "2", situsAddress: "100 MAIN ST, ROUND ROCK, TX 78664" },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "100 Main St, Round Rock TX 78664",
      database: db,
      coverageSource: COVERED,
    });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48491:2"]);
  });

  it("Hays: locality filter picks Hays over a Travis homonym", async () => {
    const { db } = planDb([
      [
        { countyFips: "48453", propId: "1", situsAddress: "6026 MARSH LN, AUSTIN, TX 78739" },
        { countyFips: "48209", propId: "193340", situsAddress: "6026 MARSH LN, BUDA, TX 78610" },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "6026 Marsh Ln, Buda TX 78610",
      database: db,
      coverageSource: COVERED,
    });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48209:193340"]);
  });

  it("McLennan: Waco locality wins over out-of-county homonym", async () => {
    const { db } = planDb([
      [
        { countyFips: "48309", propId: "10", situsAddress: "400 CLINTON DR, WACO, TX 76705" },
        { countyFips: "48027", propId: "20", situsAddress: "400 CLINTON DR, KILLEEN, TX 76541" },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "400 Clinton Dr, Waco TX 76705",
      database: db,
      coverageSource: COVERED,
    });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48309:10"]);
  });

  it("Caldwell: Lockhart locality wins over Hays homonym on the county line", async () => {
    const { db } = planDb([
      [
        { countyFips: "48209", propId: "1", situsAddress: "100 E MARKET ST, SAN MARCOS, TX 78666" },
        { countyFips: "48055", propId: "40428", situsAddress: "100 E MARKET ST, LOCKHART, TX 78644" },
      ],
    ]);
    const r = await searchPlaceByPrefix({
      query: "100 E Market St, Lockhart TX 78644",
      database: db,
      coverageSource: COVERED,
    });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48055:40428"]);
  });
});