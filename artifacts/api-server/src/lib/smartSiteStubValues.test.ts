import { describe, expect, it } from "vitest";
import { composeSmartSiteStub } from "./smartSiteStub";
import { composeOneDoorSmartSiteStub } from "./oneDoor/oneDoorStub";
import { withoutStubValues } from "./smartSiteStubValues";
import type { OneDoorFact, OneDoorRecord } from "./oneDoor/oneDoorReaderClient";
import type { FloodHazardFactRead } from "./floodHazardFactRead";
import type { LandUseFactRead } from "./landUseFactRead";
import type { ZoningFactRead } from "./zoningFactFromParcelRecord";

/* Nick 12-12: the free stub carries display values for the three public facts, never owner or dollar fields. */

const NODE = "48053:49296";
const SOURCE = { adapter: "parcel_record", vintage: null, asOf: null };
const value = (v: unknown): OneDoorFact => ({ state: "value", value: v, words: "", source: SOURCE });
const gap = (state: OneDoorFact["state"]): OneDoorFact => ({ state, words: "x", source: SOURCE });

function record(facts: Record<string, OneDoorFact>, mode: "on" | "shadow" = "on"): OneDoorRecord {
  return { parcelNodeId: NODE, countyFips: "48053", mode: mode as never, readAt: null, facts };
}

const FORBIDDEN = ["ownerName", "owner", "mailing", "marketValue", "assessed", "appraised", "exemption", "taxAmount"];

describe("one-door stub values", () => {
  it("an `on` county carries zoning, land use and flood values for present rails", () => {
    const stub = composeOneDoorSmartSiteStub(
      NODE,
      record({
        situsAddress: value("1202 S WATER STREET"),
        zoningDistrict: value("R-1"),
        landUseCode: value("A1"),
        landUseDescription: value("Single family residence"),
        flood: value([{ zone: "x", areaShare: 1 }]),
        ownerName: value("PRIVATE PERSON"),
        marketValue: value(123456),
      }),
    );
    expect(stub.values).toEqual({ zoning: "R-1", landUse: "Single family residence", flood: "Zone X" });
    const json = JSON.stringify(stub);
    for (const bad of FORBIDDEN) expect(json).not.toContain(bad);
    expect(json).not.toContain("PRIVATE PERSON");
    expect(json).not.toContain("123456");
  });

  it("only a present rail carries a value; a held or absent rail carries none; a bare code is not a land use value", () => {
    const stub = composeOneDoorSmartSiteStub(
      NODE,
      record({
        zoningDistrict: gap("held"),
        landUseCode: value("A1"),
        flood: gap("not-on-record"),
      }),
    );
    expect(stub.zoning).toBe("refused");
    expect(stub.values).toBeUndefined();
  });

  it("several flood zones read Mostly <largest-share zone>", () => {
    const stub = composeOneDoorSmartSiteStub(
      NODE,
      record({ flood: value([{ zone: "X" }, { zone: "AE" }]) }),
    );
    expect(stub.values?.flood).toBe("Mostly Zone X");
  });

  it("FALSIFIER: the lead is the largest share, not row 0, and the flood-hazard share is disclosed (Grok QA 12-12: Mostly Zone A)", () => {
    const stub = composeOneDoorSmartSiteStub(
      NODE,
      record({ flood: value([{ zone: "A", areaShare: 0.01, isSfha: true }, { zone: "AE", areaShare: 0.01, isSfha: true }, { zone: "X", areaShare: 0.98 }]) }),
    );
    expect(stub.values?.flood).toBe("Mostly Zone X; 2% in a special flood hazard area (A, AE)");
  });

  it("no zone above half reads Largest share", () => {
    const stub = composeOneDoorSmartSiteStub(
      NODE,
      record({ flood: value([{ zone: "AE", areaShare: 0.4, isSfha: true }, { zone: "X", areaShare: 0.6 }, { zone: "A", areaShare: 0.0, isSfha: true }]) }),
    );
    expect(stub.values?.flood).toBe("Mostly Zone X; 40% in a special flood hazard area (AE)");
  });

  it("the batch / list stub drops the values", () => {
    const stub = composeOneDoorSmartSiteStub(NODE, record({ zoningDistrict: value("R-1") }));
    expect(stub.values).toEqual({ zoning: "R-1" });
    expect(withoutStubValues(stub)).not.toHaveProperty("values");
  });
});

describe("legacy (off / shadow county) stub values", () => {
  const zoning: ZoningFactRead = {
    state: "present",
    source: "zoning-fact-parcel-record",
    entityId: NODE,
    district: "SF-1",
    jurisdictionKey: "burnet_city_tx",
    provenance: null,
    sourceAdapter: "parcel_record",
    sourceVintage: null,
    evaluatedAt: null,
  };
  const landUse = {
    state: "present",
    source: "land-use-fact",
    boundAs: NODE,
    tried: [],
    entityId: NODE,
    taxYear: 2026,
    landUseCode: "A1",
    landUseLabel: "Single family residence",
    sourceAdapter: null,
    sourceVintage: null,
    evaluatedAt: null,
  } as unknown as LandUseFactRead;
  const flood = {
    state: "present",
    inSpecialFloodHazardArea: false,
    floodZone: "X",
    zones: [{ zone: "X" }],
  } as unknown as FloodHazardFactRead;

  it("carries the values from the facts it already loads, and no owner or dollar field", () => {
    const stub = composeSmartSiteStub({
      parcelNodeId: NODE,
      facets: { baseFacts: { ownerName: "PRIVATE PERSON", marketValue: 123456 } },
      parcelRecordZoningFact: zoning,
      landUseFact: landUse,
      flood: { attempted: true, state: "present", kind: "flood" },
      floodFact: flood,
    });
    expect(stub.values).toEqual({ zoning: "SF-1", landUse: "Single family residence", flood: "Zone X" });
    const json = JSON.stringify(stub);
    for (const bad of FORBIDDEN) expect(json).not.toContain(bad);
    expect(json).not.toContain("123456");
  });

  it("no values when no fact was read", () => {
    const stub = composeSmartSiteStub({ parcelNodeId: NODE, facets: {} });
    expect(stub.values).toBeUndefined();
  });
});
