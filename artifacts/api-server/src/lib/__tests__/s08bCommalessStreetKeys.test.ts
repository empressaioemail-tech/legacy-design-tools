/**
 * S08b: comma-less situs street keys must peel city/state like address-point prefix (#960).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";
import { centralTexasLegacyRows, snapshotFromRows } from "../coverage/testCoverageFixtures";
import { situsSearchStreetKeys } from "../txgioAddressNormalize";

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

const COMMA = "3939 S IH 35, San Marcos, TX 78666";
const COMMALESS = "3939 S IH 35 San Marcos TX";

const SAN_MARCOS_ROWS = [
  {
    countyFips: "48209",
    propId: "13066",
    situsAddress: "3939 S IH 35, SAN MARCOS, TX 78666",
    situsCity: "SAN MARCOS",
    situsState: "TX",
    situsZip: "78666",
  },
  {
    countyFips: "48209",
    propId: "27248",
    situsAddress: "3939 S IH 35, SAN MARCOS, TX 78666",
    situsCity: "SAN MARCOS",
    situsState: "TX",
    situsZip: "78666",
  },
  {
    countyFips: "48209",
    propId: "70144",
    situsAddress: "3939 S IH 35, SAN MARCOS, TX 78666",
    situsCity: "SAN MARCOS",
    situsState: "TX",
    situsZip: "78666",
  },
  {
    countyFips: "48209",
    propId: "27244",
    situsAddress: "3939 S IH 35, SAN MARCOS, TX 78666",
    situsCity: "SAN MARCOS",
    situsState: "TX",
    situsZip: "78666",
  },
];

function situsDb(rows: typeof SAN_MARCOS_ROWS) {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    }),
    execute: async () => ({ rows: [] }),
  };
}

beforeEach(() => {
  seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
});

describe("S08b comma-less street keys", () => {
  it("San Marcos comma-less keys include 3939 S IH 35 (not the city tail)", () => {
    expect(situsSearchStreetKeys(COMMALESS)).toContain("3939 S IH 35");
    expect(situsSearchStreetKeys(COMMALESS).join(" ")).not.toMatch(/SAN MARCOS/);
  });

  it("comma-less San Marcos returns the same four parcels as the comma form", async () => {
    const db = situsDb(SAN_MARCOS_ROWS) as never;
    const comma = await searchPlaceByPrefix({ query: COMMA, database: db, limit: 10 });
    const commaless = await searchPlaceByPrefix({ query: COMMALESS, database: db, limit: 10 });
    const ids = (h: { parcelNodeId: string }[]) =>
      h.map((x) => x.parcelNodeId).sort();
    expect(ids(comma.hits)).toEqual([
      "48209:13066",
      "48209:27244",
      "48209:27248",
      "48209:70144",
    ]);
    expect(ids(commaless.hits)).toEqual(ids(comma.hits));
  });

  it("comma-less street keeps a trailing word that looks like a city but is not (Horseshoe Bay)", () => {
    expect(situsSearchStreetKeys("1504 Mountain Dew Horseshoe Bay TX").join(" ")).toMatch(
      /MOUNTAIN DEW HORSESHOE BAY/,
    );
    expect(situsSearchStreetKeys("1504 Mountain Dew Horseshoe Bay TX")).not.toEqual([
      "1504 MOUNTAIN",
    ]);
  });
});

describe("main fails / branch passes falsifier", () => {
  it("comma-less keys must not include SAN MARCOS (pre-S08b keys missed the roll spelling)", () => {
    const keys = situsSearchStreetKeys(COMMALESS);
    expect(keys).toContain("3939 S IH 35");
    expect(keys.some((k) => /SAN\s+MARCOS/.test(k))).toBe(false);
  });
});