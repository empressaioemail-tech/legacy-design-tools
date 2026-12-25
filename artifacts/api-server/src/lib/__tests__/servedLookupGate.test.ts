/**
 * Served-county gate (owner ruling 2026-12-19): only registry `on` + the legacy set (Bexar, Comal)
 * answer; every other county is a named decline; an unreadable registry is unavailable everywhere.
 */
import { describe, expect, it } from "vitest";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";
import { servedGateProdRows, snapshotFromRows } from "../coverage/testCoverageFixtures";
import {
  gateHitListAnswer,
  partitionHitsToServed,
  servedLookupFips,
  servedVerdictForFips,
  servedVerdictForNodeId,
  unservedRefusal,
} from "../servedLookupGate";

const PROD = snapshotFromRows(servedGateProdRows());
const UNREADABLE = snapshotFromRows([], {
  ok: false,
  refusalCode: "coverage-fetch-failed",
  refusalReason: "retrieval-api /coverage timed out",
});

describe("servedLookupFips / servedVerdictForFips", () => {
  it("served = the seven `on` counties plus legacy Bexar and Comal, nothing else", () => {
    expect([...servedLookupFips(PROD)].sort()).toEqual(
      ["48021", "48029", "48053", "48055", "48091", "48209", "48309", "48453", "48491"].sort(),
    );
  });

  it.each([
    ["48027", "Bell"],
    ["48187", "Guadalupe"],
    ["48085", "Collin"],
    ["48201", "Harris"],
    ["48339", "Montgomery"],
    ["48485", "Wichita"],
    ["48141", "El Paso"],
  ])("%s (%s) is unserved, named from the registry", (fips, name) => {
    expect(servedVerdictForFips(fips, PROD)).toEqual({ kind: "unserved", countyFips: fips, countyName: name });
  });

  it("a county missing from the registry is unserved, named by its FIPS", () => {
    expect(servedVerdictForFips("48999", PROD)).toEqual({ kind: "unserved", countyFips: "48999", countyName: "48999" });
  });

  it("Bexar and Comal are served while the registry reads them off (legacy set); Burnet by `on`", () => {
    expect(servedVerdictForFips("48029", PROD).kind).toBe("served");
    expect(servedVerdictForFips("48091", PROD).kind).toBe("served");
    expect(servedVerdictForFips("48053", PROD).kind).toBe("served");
  });

  it("an unreadable or empty registry is unavailable, even for legacy and `on` counties", () => {
    for (const fips of ["48029", "48053", "48201"]) {
      expect(servedVerdictForFips(fips, UNREADABLE)).toEqual({
        kind: "unavailable",
        reason: "retrieval-api /coverage timed out",
        refusalCode: "coverage-fetch-failed",
      });
      expect(servedVerdictForFips(fips, snapshotFromRows([])).kind).toBe("unavailable");
    }
    expect(servedLookupFips(UNREADABLE).size).toBe(0);
  });
});

describe("servedVerdictForNodeId (reads the live registry)", () => {
  it("decides from the id's county", async () => {
    seedCoverageRegistryForTests(PROD);
    expect((await servedVerdictForNodeId("48201:780990020040")).kind).toBe("unserved");
    expect((await servedVerdictForNodeId("48339:100004.00000000")).kind).toBe("unserved");
    expect((await servedVerdictForNodeId("48029:101165")).kind).toBe("served");
    expect((await servedVerdictForNodeId("48053:10001")).kind).toBe("served");
    seedCoverageRegistryForTests(UNREADABLE);
    expect((await servedVerdictForNodeId("48053:10001")).kind).toBe("unavailable");
  });
});

describe("unservedRefusal", () => {
  it("unserved is a 404 county_out_of_coverage naming the county; unavailable is a 503", () => {
    expect(unservedRefusal({ kind: "unserved", countyFips: "48201", countyName: "Harris" })).toEqual({
      status: 404,
      body: {
        error: "county_out_of_coverage",
        message: "Smart Site does not serve Harris County yet.",
        outOfCoverageCounty: { countyFips: "48201", countyName: "Harris", state: "TX" },
      },
    });
    expect(unservedRefusal({ kind: "unavailable", reason: "r", refusalCode: "c" })).toEqual({
      status: 503,
      body: { error: "coverage_check_unavailable", reason: "r", refusalCode: "c" },
    });
  });
});

describe("partitionHitsToServed / gateHitListAnswer", () => {
  const hits = [
    { parcelNodeId: "48201:1", countyFips: "48201" },
    { parcelNodeId: "48453:2", countyFips: "48453" },
    { parcelNodeId: "48029:3", countyFips: "48029" },
  ];

  it("keeps served hits in order and names the first dropped county", () => {
    const out = partitionHitsToServed(hits, PROD);
    expect(out.served.map((h) => h.parcelNodeId)).toEqual(["48453:2", "48029:3"]);
    expect(out.firstUnserved).toEqual({ countyFips: "48201", countyName: "Harris" });
  });

  it("a list of only unserved hits is the named decline in the 200 shape; received is recounted", async () => {
    seedCoverageRegistryForTests(PROD);
    const out = await gateHitListAnswer({ hits: [hits[0]!], received: 1, cap: 50 });
    expect(out).toEqual({
      kind: "ok",
      body: {
        hits: [],
        received: 0,
        cap: 50,
        missClass: "county_out_of_coverage",
        outOfCoverageCounty: { countyFips: "48201", countyName: "Harris", state: "TX" },
      },
    });
  });

  it("names a 12xxx county's state from its FIPS", async () => {
    seedCoverageRegistryForTests(PROD);
    const out = await gateHitListAnswer({ hits: [{ countyFips: "12086" }], received: 1 });
    expect(out.kind === "ok" && out.body.outOfCoverageCounty?.state).toBe("FL");
    const verdict = servedVerdictForFips("12086", PROD);
    expect(verdict.kind).toBe("unserved");
    if (verdict.kind === "unserved") {
      expect(unservedRefusal(verdict).body).toMatchObject({ outOfCoverageCounty: { state: "FL" } });
    }
  });

  it("an unreadable registry refuses the list (503), never returns hits", async () => {
    seedCoverageRegistryForTests(UNREADABLE);
    const out = await gateHitListAnswer({ hits, received: 3 });
    expect(out.kind).toBe("refused");
    if (out.kind === "refused") {
      expect(out.status).toBe(503);
      expect(out.body.error).toBe("coverage_check_unavailable");
    }
  });
});

describe("ids the gate cannot place in a county are refused, never passed (review nit on #955)", () => {
  it.each(["R609663", "48201", "4820:1", "abc:1", "", " 48201 1"])("%j is invalid", async (id) => {
    seedCoverageRegistryForTests(PROD);
    expect(await servedVerdictForNodeId(id)).toEqual({ kind: "invalid", parcelNodeId: id.trim() });
  });

  it("invalid is a 400 invalid_parcel_node_id", () => {
    expect(unservedRefusal({ kind: "invalid", parcelNodeId: "x" })).toMatchObject({
      status: 400,
      body: { error: "invalid_parcel_node_id" },
    });
  });
});
