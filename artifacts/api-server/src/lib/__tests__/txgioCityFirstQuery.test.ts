/**
 * find_parcel QA 2026-12-11: an address written city-first found no locality.
 * "Jarrell TX 76537 Williamson County 100 W FM 487" carries a state and a ZIP in
 * plain sight, but every parse assumed the street comes first, so it came back
 * `coverage_check_unavailable: no locality signal` while the street-first spelling
 * "100 W FM 487, Jarrell, TX 76537" hit 48491:R012163. Pure parse; no DB.
 */
import { describe, it, expect } from "vitest";
import {
  canonicalizeCityFirstQuery,
  parsePlaceSearchLocality,
} from "../txgioAddressNormalize";

describe("city-first address parsing (QA 2026-12-11)", () => {
  it("finds city, state and ZIP in the reported Jarrell query", () => {
    expect(
      parsePlaceSearchLocality("Jarrell TX 76537 Williamson County 100 W FM 487"),
    ).toEqual({ city: "JARRELL", state: "TX", zip: "76537" });
  });

  it("yields the same locality as the street-first spelling that already worked", () => {
    expect(parsePlaceSearchLocality("Jarrell TX 76537 Williamson County 100 W FM 487")).toEqual(
      parsePlaceSearchLocality("100 W FM 487, Jarrell, TX 76537"),
    );
  });

  it("rewrites city-first to street-first, dropping the county phrase", () => {
    expect(canonicalizeCityFirstQuery("Jarrell TX 76537 Williamson County 100 W FM 487")).toBe(
      "100 W FM 487, Jarrell TX 76537",
    );
  });

  it("handles a state without a ZIP, a ZIP without a state, and a multi-word city", () => {
    expect(parsePlaceSearchLocality("Bastrop TX 1000 Main St")).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: null,
    });
    expect(parsePlaceSearchLocality("Bastrop 78602 1000 Main St")).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: "78602",
    });
    expect(parsePlaceSearchLocality("Horseshoe Bay TX 78657 1504 Mountain Dew").city).toBe(
      "HORSESHOE BAY",
    );
  });

  it("is idempotent and leaves street-first and comma queries untouched", () => {
    const once = canonicalizeCityFirstQuery("Jarrell TX 76537 Williamson County 100 W FM 487");
    expect(canonicalizeCityFirstQuery(once)).toBe(once);
    for (const q of [
      "100 W FM 487, Jarrell, TX 76537",
      "908 Pine St Bastrop TX 78602",
      "1301 Water St Bastrop TX",
      "Main St",
      "Jarrell TX 76537",
      "",
    ]) {
      expect(canonicalizeCityFirstQuery(q)).toBe(q);
    }
  });

  it("does not change how street-first addresses parse", () => {
    expect(parsePlaceSearchLocality("908 Pine St, Bastrop TX 78602")).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: "78602",
    });
    expect(parsePlaceSearchLocality("908 Pine St Bastrop TX 78602")).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: "78602",
    });
  });
});
