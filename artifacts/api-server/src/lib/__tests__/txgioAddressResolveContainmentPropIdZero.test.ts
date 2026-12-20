/**
 * Lane S03 (statewide-runs-1219). address-point containment must not mint
 * pseudo parcel node ids when TxGIO geometry carries prop_id 0 / blank.
 *
 * FALSIFIER: on origin/main, a fixture rooftop inside a parcel whose only
 * prop_id is "0" returned source "address-point-containment" with
 * parcelNodeId "48053:0". This branch drops that bind; the hit stays an
 * unbound address point (located-unbound downstream).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { centralTexasLegacyRows, installFakeCoverageClient } from "../coverage/testCoverageFixtures";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";

vi.mock("@workspace/db", () => ({
  db: {},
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

const { isStoreParcelPropId } = await import("../parcelNodeId");
const { searchPlaceByPrefix } = await import("../txgioAddressResolve");
const TXGIO_ADDRESS = (await import("@workspace/db")).txgioAddress;

beforeEach(() => {
  seedCoverageRegistryForTests(null);
  installFakeCoverageClient(centralTexasLegacyRows());
});

describe("isStoreParcelPropId (pe_pci_prop_id_chk mirror)", () => {
  it("refuses blank, zero, and all-zero spellings", () => {
    for (const bad of ["", "  ", "0", "0000", "000.00000000"]) {
      expect(isStoreParcelPropId(bad)).toBe(false);
    }
    expect(isStoreParcelPropId("34137")).toBe(true);
    expect(isStoreParcelPropId("0034137")).toBe(true);
    expect(isStoreParcelPropId("R609663")).toBe(true);
  });
});

describe("address-point containment refuses pseudo prop id 0 (S03)", () => {
  it("FALSIFIER: prop_id 0 does not bind; origin/main returned 48053:0 via containment", async () => {
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () => {
              if (table === TXGIO_ADDRESS) {
                return [
                  {
                    countyFips: "48053",
                    fullAddr: "220 S PIERCE ST",
                    postComm: "BURNET",
                    state: "TX",
                    postCode: "78611",
                    latitude: 30.75812,
                    longitude: -98.22845,
                  },
                ];
              }
              return [{ propId: "0" }];
            },
          }),
        }),
      }),
    };

    const result = await searchPlaceByPrefix({
      query: "220 S Pierce St, Burnet, TX 78611",
      database: db as never,
    });

    expect(result.missClass).toBeUndefined();
    expect(result.hits).toHaveLength(1);
    const hit = result.hits[0]!;
    expect(hit.source).toBe("address-point");
    expect(hit.parcelNodeId).toBeNull();
    expect(hit.countyFips).toBe("48053");
  });

  it("comma-less Burnet query finds the same address point as the comma+ZIP form", async () => {
    const addrRow = {
      countyFips: "48053",
      fullAddr: "220 S PIERCE ST",
      postComm: "BURNET",
      state: "TX",
      postCode: "78611",
      latitude: 30.75812,
      longitude: -98.22845,
    };
    const mkDb = () => ({
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () => (table === TXGIO_ADDRESS ? [addrRow] : [{ propId: "0" }]),
          }),
        }),
      }),
    });
    const comma = await searchPlaceByPrefix({
      query: "220 S Pierce St, Burnet, TX 78611",
      database: mkDb() as never,
    });
    const bare = await searchPlaceByPrefix({
      query: "220 S Pierce St Burnet TX",
      database: mkDb() as never,
    });
    expect(comma.hits[0]?.situsAddress).toContain("220 S PIERCE");
    expect(bare.hits[0]?.situsAddress).toContain("220 S PIERCE");
    expect(bare.hits[0]?.source).toBe("address-point");
  });

  it("a real prop id still binds through containment when situs missed", async () => {
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () => {
              if (table === TXGIO_ADDRESS) {
                return [
                  {
                    countyFips: "48053",
                    fullAddr: "220 S PIERCE ST",
                    postComm: "BURNET",
                    state: "TX",
                    postCode: "78611",
                    latitude: 30.75812,
                    longitude: -98.22845,
                  },
                ];
              }
              return [{ propId: "22884" }];
            },
          }),
        }),
      }),
    };

    const result = await searchPlaceByPrefix({
      query: "220 S Pierce St, Burnet, TX 78611",
      database: db as never,
    });

    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({
      source: "address-point-containment",
      parcelNodeId: "48053:22884",
    });
  });
});