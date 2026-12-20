/**
 * Burnet (48053) address search, 2026-12-05. Two defects seen on live smartsite.cloud:
 *
 *  1. A situs row with NO city (TxGIO ", , TX") never matched a query that carried the city:
 *     "1302 Oak St Burnet TX" found the street key in five counties, and the locality filter
 *     dropped Burnet's own row because its stored city was blank. County context fixes it: a blank
 *     stored city may stand in for the query's city when that CITY is known to be in that row's
 *     county (the county has other rows that name it). Never a statewide match: the candidate set
 *     is still the exact street-key rows, and the county must be one the street key already found.
 *
 *  2. "1504 Mountain Dew Horseshoe Bay TX" (comma-less, a street with no type word, a two-word
 *     city, a trailing state) parsed to NO locality at all, because the heuristic city split
 *     refuses any tail that contains the state token. It found nothing and reported "no locality
 *     signal". The fallback below tries every city/street split of such a query, only after the
 *     ordinary ladder found nothing.
 *
 * Both are scoped to {@link addressSearchContextCounties}: every other county answers exactly as
 * before (regression tests at the bottom: Bastrop and Travis).
 *
 * Mock db only (no DATABASE_URL). The mock answers by call order; each test names the order.
 */
import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  centralTexasLegacyRows,
  installFakeCoverageClient,
} from "../coverage/testCoverageFixtures";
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

const { searchPlaceByPrefix, addressSearchContextCounties } = await import("../txgioAddressResolve");

beforeEach(() => {
  seedCoverageRegistryForTests(null);
  installFakeCoverageClient(centralTexasLegacyRows());
});

const COVERED = { checkCoverage: async () => ({ status: "covered" as const }) };

type Row = {
  countyFips: string;
  propId: string;
  situsAddress: string;
  situsCity?: string | null;
  situsState?: string | null;
  situsZip?: string | null;
};

/** Answers call N with `plan[N-1]` (a row list); beyond the plan, []. Records what was selected. */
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

// The shapes below are the answer key's `situsLoaded` column (doc_repo
// _design/2026-10-14_burnet_78_answer_key.json), i.e. the TxGIO rows as stored.
const BURNET_OAK: Row = { countyFips: "48053", propId: "33591", situsAddress: "1302 OAK ST , , TX" };
const BANDERA_OAK: Row = { countyFips: "48019", propId: "154037", situsAddress: "1302 OAK ST , , TX" };
const HARLINGEN_OAK: Row = { countyFips: "48061", propId: "69397", situsAddress: "1302 OAK ST, HARLINGEN, TX", situsCity: "HARLINGEN" };
const HSB_DEW: Row = { countyFips: "48053", propId: "22883", situsAddress: "1504 MOUNTAIN DEW , HORSESHOE BAY, TX 78657" };
const HSB_DOE: Row = { countyFips: "48053", propId: "21155", situsAddress: "2203 DOE , HORSESHOE BAY, TX 78657" };
const MF_NINTH: Row = { countyFips: "48053", propId: "29743", situsAddress: "2204 NINTH ST , MARBLE FALLS, TX 78654" };
const MF_VILLA: Row = { countyFips: "48053", propId: "44982", situsAddress: "209 VILLA VISTA WAY , MARBLE FALLS, TX 78654" };
const MF_CEDAR: Row = { countyFips: "48053", propId: "123452", situsAddress: "273 LONE CEDAR ROAD, MARBLE FALLS, TX 78654" };
const GREER: Row = { countyFips: "48053", propId: "57503", situsAddress: "124 GREER LANE , , TX" };

describe("the context set is Burnet only", () => {
  it("names 48053 and nothing else", () => {
    expect(addressSearchContextCounties()).toContain("48053");
  });
});

describe("Fix 1: a blank stored city matches a query city when the county is confirmed", () => {
  it("1302 Oak St Burnet TX -> 48053:33591 (not Bandera's blank-city homonym, not Harlingen)", async () => {
    // call 1: street-key rows. Then ONE probe per candidate county in the context set whose own city
    // is blank: only 48053 qualifies, and it answers that it has a BURNET row.
    const { db, calls } = planDb([[BANDERA_OAK, BURNET_OAK, HARLINGEN_OAK], [{ countyFips: "48053" }]]);
    const r = await searchPlaceByPrefix({ query: "1302 Oak St Burnet TX", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48053:33591"]);
    expect(r.missClass).toBeUndefined();
    // street keys, one county probe, then the address-point pass that always follows a short result.
    expect(calls).toHaveLength(3);
    expect(calls[1]!.fields).toEqual(["countyFips"]);
  });

  it("the comma form resolves the same way (1302 Oak St, Burnet, TX)", async () => {
    const { db } = planDb([[BANDERA_OAK, BURNET_OAK, HARLINGEN_OAK], [{ countyFips: "48053" }]]);
    const r = await searchPlaceByPrefix({ query: "1302 Oak St, Burnet, TX", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48053:33591"]);
  });

  it("the county is NOT confirmed (no BURNET row in it) -> the blank-city row stays out; no statewide fallback", async () => {
    const { db } = planDb([[BURNET_OAK, BANDERA_OAK], []]);
    const r = await searchPlaceByPrefix({
      query: "1302 Oak St Burnet TX",
      database: db,
      resolveCityCounties: async () => ["48053"],
    });
    expect(r.hits).toEqual([]);
    expect(r.missClass).toBe("no-hit");
  });

  it("a ZIP that contradicts the row's own ZIP still excludes it (only the blank city is forgiven)", async () => {
    const withZip: Row = { ...BURNET_OAK, situsZip: "78613" };
    const { db } = planDb([[withZip, BANDERA_OAK], [{ countyFips: "48053" }]]);
    const r = await searchPlaceByPrefix({ query: "1302 Oak St Burnet TX 78611", database: db, coverageSource: COVERED });
    expect(r.hits).toEqual([]);
  });

  it("a row whose own city is KNOWN and different is never rescued by county context", async () => {
    const mf: Row = { countyFips: "48053", propId: "1", situsAddress: "1302 OAK ST , MARBLE FALLS, TX 78654" };
    const { db } = planDb([[mf], [{ countyFips: "48053" }]]);
    const r = await searchPlaceByPrefix({ query: "1302 Oak St Burnet TX", database: db, coverageSource: COVERED });
    expect(r.hits).toEqual([]);
  });
});

describe("Fix 2: a comma-less address with a type-less street, a two-word city and a state", () => {
  it("1504 Mountain Dew Horseshoe Bay TX -> 48053:22883", async () => {
    // order: 1 street keys (bare parse) -> [], 2 bare prefix -> [], then the split fallback:
    // 3 = city "BAY" (street "1504 MOUNTAIN DEW HORSESHOE") -> [], 4 = city "HORSESHOE BAY" -> the row.
    const { db } = planDb([[], [], [], [HSB_DEW]]);
    const r = await searchPlaceByPrefix({ query: "1504 Mountain Dew Horseshoe Bay TX", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48053:22883"]);
    expect(r.hits[0]).toMatchObject({ source: "parcel-situs", countyFips: "48053" });
    expect(r.missClass).toBeUndefined();
  });

  it("2203 Doe Horseshoe Bay TX -> 48053:21155", async () => {
    const { db } = planDb([[], [], [], [HSB_DOE]]);
    const r = await searchPlaceByPrefix({ query: "2203 Doe Horseshoe Bay TX", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48053:21155"]);
  });

  it("the same query with no state (2203 Doe Horseshoe Bay) resolves too", async () => {
    // the ordinary parse reads city "BAY" (one word), so the fallback skips that split and tries "HORSESHOE BAY".
    const { db } = planDb([[], [], [HSB_DOE]]);
    const r = await searchPlaceByPrefix({ query: "2203 Doe Horseshoe Bay", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48053:21155"]);
  });

  it("a split hit whose stored city differs from the split's city is not accepted", async () => {
    // "city BAY" returns the Marble Falls row for the same street key: contradicts BAY, so no hit.
    const wrong: Row = { countyFips: "48053", propId: "9", situsAddress: "2203 DOE , MARBLE FALLS, TX 78654" };
    const { db } = planDb([[], [], [wrong], [wrong]]);
    const r = await searchPlaceByPrefix({ query: "2203 Doe Horseshoe Bay TX", database: db, coverageSource: COVERED });
    expect(r.hits).toEqual([]);
  });

  it("only counties in the context set are handed back by the split fallback", async () => {
    const travis: Row = { countyFips: "48453", propId: "5", situsAddress: "2203 DOE , ROUND ROCK, TX 78664" };
    const { db } = planDb([[], [], [], [travis]]);
    const r = await searchPlaceByPrefix({ query: "2203 Doe Round Rock TX", database: db, coverageSource: COVERED });
    expect(r.hits).toEqual([]);
  });

  it("the fallback only runs after the ordinary ladder found nothing: a normal hit makes no extra queries", async () => {
    const { db, calls } = planDb([[HSB_DEW]]);
    const r = await searchPlaceByPrefix({ query: "1504 Mountain Dew, Horseshoe Bay TX", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48053:22883"]);
    expect(calls).toHaveLength(2); // street keys + the address-point pass: the ordinary ladder, nothing more
  });
});

describe("the other Burnet sample addresses still resolve as they did (regression)", () => {
  const cases: [string, Row[], string][] = [
    ["2204 Ninth St Marble Falls TX", [MF_NINTH], "48053:29743"],
    ["209 Villa Vista Way Marble Falls TX", [MF_VILLA], "48053:44982"],
    ["273 Lone Cedar Road Marble Falls TX", [MF_CEDAR], "48053:123452"],
    ["124 Greer Lane", [GREER], "48053:57503"],
  ];
  for (const [query, rows, id] of cases) {
    it(`${query} -> ${id}`, async () => {
      const { db, calls } = planDb([rows]);
      const r = await searchPlaceByPrefix({ query, database: db });
      expect(r.hits.map((h) => h.parcelNodeId)).toEqual([id]);
      expect(calls).toHaveLength(2); // the ordinary ladder's own two queries, no probe, no fallback
    });
  }
});

describe("other counties answer exactly as before (Bastrop and Travis)", () => {
  it("Bastrop: 908 Pine St, Bastrop TX 78602 -> 48021:34137, Georgetown homonym out", async () => {
    const { db, calls } = planDb([
      [
        { countyFips: "48491", propId: "999999", situsAddress: "908 PINE ST, GEORGETOWN, TX 78626" },
        { countyFips: "48021", propId: "34137", situsAddress: "908 PINE , BASTROP, TX 78602" },
      ],
    ]);
    const r = await searchPlaceByPrefix({ query: "908 Pine St, Bastrop TX 78602", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48021:34137"]);
    expect(calls).toHaveLength(2); // street keys + address points, exactly as before
    expect(calls.some((c) => c.fields.length === 1 && c.fields[0] === "countyFips")).toBe(false);
  });

  it("Bastrop: a blank-city Bastrop row is NOT rescued by county context (still filtered, as before)", async () => {
    const blank: Row = { countyFips: "48021", propId: "1", situsAddress: "1302 OAK ST , , TX" };
    const other: Row = { countyFips: "48019", propId: "2", situsAddress: "1302 OAK ST , , TX" };
    const { db, calls } = planDb([[blank, other]]);
    const r = await searchPlaceByPrefix({
      query: "1302 Oak St Bastrop TX",
      database: db,
      resolveCityCounties: async () => ["48021"],
    });
    expect(r.hits).toEqual([]);
    expect(r.missClass).toBe("no-hit");
    expect(calls.some((c) => c.fields.length === 1 && c.fields[0] === "countyFips")).toBe(false);
  });

  it("Travis: a blank-city Travis row among homonyms is NOT rescued, and no probe query is issued", async () => {
    const travis: Row = { countyFips: "48453", propId: "113408", situsAddress: "414 SPILLER LN", situsCity: null };
    const other: Row = { countyFips: "48491", propId: "7", situsAddress: "414 SPILLER LN, GEORGETOWN, TX 78626", situsCity: "GEORGETOWN" };
    const { db, calls } = planDb([[travis, other]]);
    const r = await searchPlaceByPrefix({ query: "414 Spiller Ln Austin TX", database: db, coverageSource: COVERED });
    expect(r.hits).toEqual([]);
    expect(calls.some((c) => c.fields.length === 1 && c.fields[0] === "countyFips")).toBe(false);
  });

  it("Travis: the unique blank-city row still resolves for a bare street (P-172, unchanged)", async () => {
    const { db } = planDb([[{ countyFips: "48453", propId: "113408", situsAddress: "414 SPILLER LN", situsCity: null }]]);
    const r = await searchPlaceByPrefix({ query: "414 SPILLER LN", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48453:113408"]);
  });
});

describe("served-county gate on situs hits (owner ruling 2026-12-19)", () => {
  const offBurnet = () =>
    centralTexasLegacyRows().map((r) => (r.countyFips === "48053" ? { ...r, oneDoorMode: "off" as const } : r));

  it("the same Burnet address, with Burnet off in the registry, is the named county decline, no hit", async () => {
    installFakeCoverageClient(offBurnet());
    const { db } = planDb([[MF_NINTH]]);
    const r = await searchPlaceByPrefix({ query: "2204 Ninth St Marble Falls TX", database: db });
    expect(r.hits).toEqual([]);
    expect(r.missClass).toBe("county_out_of_coverage");
    expect(r.outOfCoverageCounty).toEqual({ countyFips: "48053", countyName: "Burnet", state: "TX" });
  });

  it("shadow is not served either", async () => {
    installFakeCoverageClient(
      centralTexasLegacyRows().map((r) => (r.countyFips === "48053" ? { ...r, oneDoorMode: "shadow" as const } : r)),
    );
    const { db } = planDb([[MF_NINTH]]);
    const r = await searchPlaceByPrefix({ query: "2204 Ninth St Marble Falls TX", database: db });
    expect(r.missClass).toBe("county_out_of_coverage");
  });

  it("mixed hits: the unserved one is dropped, the served one is kept (Bastrop over a Burnet-off homonym)", async () => {
    installFakeCoverageClient(offBurnet());
    const { db } = planDb([
      [
        { countyFips: "48053", propId: "777", situsAddress: "908 PINE ST, BURNET, TX 78611" },
        { countyFips: "48021", propId: "34137", situsAddress: "908 PINE , BASTROP, TX 78602" },
      ],
    ]);
    const r = await searchPlaceByPrefix({ query: "908 Pine St", database: db });
    expect(r.hits.map((h) => h.parcelNodeId)).toEqual(["48021:34137"]);
  });
});
