import {
  appraisalOfficeNoun,
  coveredStatesPhrase,
  isOutsideTexas,
  isParcelOutsideTexas,
} from "../states";
import { POINT_FLOOD_TEXAS_BOUNDS } from "@workspace/adapters/point-flood-gate";
import { describe, expect, it } from "vitest";
import { normalizeCountyBoundaryFeature } from "../boundary/parse";
import {
  STATES_BY_FIPS,
  TEXAS_STATE_FIPS,
  isCountyFipsInState,
  stateForCounty,
  stateUspsFromCountyFips,
} from "../states";
import { TEXAS_WGS84_BOUNDS } from "../txgio/geo";
import { newCounters } from "../types";

const square = {
  type: "Polygon" as const,
  coordinates: [[[-97, 30], [-96, 30], [-96, 31], [-97, 31], [-97, 30]]],
};

const feature = (properties: Record<string, unknown>) => ({
  type: "Feature" as const,
  properties,
  geometry: square,
});

describe("state registry", () => {
  it("keeps the codes the FIPS-prefix maps already returned, and names Florida", () => {
    expect(stateUspsFromCountyFips("48453")).toBe("TX");
    expect(stateUspsFromCountyFips("49019")).toBe("UT");
    expect(stateUspsFromCountyFips("16001")).toBe("ID");
    expect(stateUspsFromCountyFips("12086")).toBe("FL");
    expect(stateUspsFromCountyFips("99001")).toBeNull();
    expect(STATES_BY_FIPS["12"]?.name).toBe("Florida");
  });

  it("matches what /^48\\d{3}$/ matched, for Texas", () => {
    for (const c of ["48001", "48453", "48507", "12086", "4845", "484530", "48abc", ""]) {
      expect(isCountyFipsInState(c, TEXAS_STATE_FIPS)).toBe(/^48\d{3}$/.test(c));
    }
    expect(isCountyFipsInState("12086", "12")).toBe(true);
  });
});

describe("county boundary state FIPS", () => {
  it.each([
    [{ GEOID: "48453", NAME: "Travis County", STATE: "48" }, "48"],
    [{ GEOID: "48453", NAME: "Travis County" }, "48"],
    [{ GEOID: "12086", NAME: "Miami-Dade County", STATE: "12" }, "12"],
    [{ GEOID: "12086", NAME: "Miami-Dade County" }, "12"],
  ])("%o -> %s", (properties, expected) => {
    const rec = normalizeCountyBoundaryFeature(feature(properties), newCounters());
    expect(rec?.stateFips).toBe(expected);
  });
});

describe("state label for a county (never from a ZIP or a state string)", () => {
  it("a 12xxx county is Florida whatever the address text says", () => {
    expect(stateForCounty("12086", "TX")).toBe("FL"); // junk 75xxx ZIP line
    expect(stateForCounty("12086", null)).toBe("FL");
    expect(stateForCounty("12086", "FL")).toBe("FL");
  });

  it("keeps the caller's value for Texas and for an unreadable county", () => {
    expect(stateForCounty("48453", "TX")).toBe("TX");
    expect(stateForCounty("48453", null)).toBeNull();
    expect(stateForCounty("48453", "LA")).toBe("LA");
    expect(stateForCounty("", "TX")).toBe("TX");
    expect(stateForCounty(undefined, null)).toBeNull();
  });
});

describe("point flood envelope", () => {
  it("is the same envelope as the TxGIO parse bounds", () => {
    expect(POINT_FLOOD_TEXAS_BOUNDS).toEqual(TEXAS_WGS84_BOUNDS);
  });
});

describe("state applicability and coverage text", () => {
  it("is outside Texas only for a readable non-48 county", () => {
    expect([isOutsideTexas("12086"), isOutsideTexas("49035")]).toEqual([true, true]);
    expect([isOutsideTexas("48453"), isOutsideTexas(null), isOutsideTexas("x")]).toEqual([false, false, false]);
    expect(isParcelOutsideTexas("12086:1")).toBe(true);
  });

  it("builds coverage from the list", () => {
    expect(coveredStatesPhrase()).toBe("Texas");
    expect(coveredStatesPhrase(["48", "12"])).toBe("Texas and Florida");
    expect(coveredStatesPhrase(["48", "12", "49"])).toBe("Texas, Florida and Utah");
  });

  it("names the roll office by state", () => {
    expect(appraisalOfficeNoun("48453")).toBe("appraisal district");
    expect(appraisalOfficeNoun("12086")).toBe("property appraiser");
    expect(appraisalOfficeNoun("49035")).toBe("county assessor");
  });
});
