import { describe, expect, it } from "vitest";
import { situsStateFromCountyFips } from "./nodeFacetTier1Assemble";

describe("situsStateFromCountyFips", () => {
  it("is unchanged for Texas and the other registered states, and reads 12xxx as FL", () => {
    expect(situsStateFromCountyFips("48453")).toBe("TX");
    expect(situsStateFromCountyFips("48201")).toBe("TX");
    expect(situsStateFromCountyFips("49019")).toBe("UT");
    expect(situsStateFromCountyFips("16001")).toBe("ID");
    expect(situsStateFromCountyFips("12086")).toBe("FL");
  });

  it("still falls back to the prefix for an unregistered state", () => {
    expect(situsStateFromCountyFips("99001")).toBe("99");
  });
});
