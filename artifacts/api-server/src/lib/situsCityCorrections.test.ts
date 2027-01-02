// Nick 2027-01-02: a misspelled roll city ("BASTOP") is corrected at cortex's
// read layer; the raw roll is never edited.
import { describe, expect, it } from "vitest";
import {
  SITUS_CITY_CORRECTIONS,
  correctSitusCity,
  correctSitusCityInLine,
} from "./situsCityCorrections";
import { composeDisplaySitusLine, formatTxgioDisplaySitus } from "./situsCompose";
import { parseOneDoorRecord } from "./oneDoor/oneDoorReaderClient";

const RAW = "100 SWIFTWATER LOOP, BASTOP, TX 78602";
const FIXED = "100 SWIFTWATER LOOP, BASTROP, TX 78602";

describe("situs city corrections", () => {
  it("corrects every listed misspelling in the caller's letter case", () => {
    expect(correctSitusCity("BASTOP")).toBe("BASTROP");
    expect(correctSitusCity("Bastop")).toBe("Bastrop");
    expect(correctSitusCity("AUSITN")).toBe("AUSTIN");
    expect(correctSitusCity("DRIPPING SPRIGNS")).toBe("DRIPPING SPRINGS");
    expect(correctSitusCity("Dripping Spgs.")).toBe("Dripping Springs");
    expect(correctSitusCity("NEIDERWALD")).toBe("NIEDERWALD");
    expect(correctSitusCity("PLUGERVILLE")).toBe("PFLUGERVILLE");
    expect(correctSitusCity("WESTLAKE HILLS")).toBe("WEST LAKE HILLS");
  });
  it("leaves real places and non-strings alone", () => {
    for (const c of ["BASTROP", "Henly", "WESTLAKE", "West"]) expect(correctSitusCity(c)).toBe(c);
    expect(correctSitusCity(null)).toBeNull();
    for (const good of Object.values(SITUS_CITY_CORRECTIONS)) {
      expect(correctSitusCity(good)).toBe(good);
    }
  });
  it("corrects only the city segment of a line", () => {
    expect(correctSitusCityInLine(RAW)).toBe(FIXED);
    expect(correctSitusCityInLine("1 MAIN ST, BASTOP TX 78602")).toBe("1 MAIN ST, BASTROP TX 78602");
    expect(correctSitusCityInLine("1 BASTOP RD, ELGIN, TX 78621")).toBe("1 BASTOP RD, ELGIN, TX 78621");
    expect(correctSitusCityInLine("100 SWIFTWATER LOOP")).toBe("100 SWIFTWATER LOOP");
  });
});

describe("cortex read layer", () => {
  it("the display situs line (card title, find_parcel) says Bastrop", () => {
    expect(composeDisplaySitusLine({ situsAddress: RAW })).toBe("100 SWIFTWATER LOOP, Bastrop, TX 78602");
    expect(
      formatTxgioDisplaySitus({ situsAddress: "100 SWIFTWATER LOOP", situsCity: "BASTOP", situsState: "TX", situsZip: "78602" }),
    ).toBe("100 SWIFTWATER LOOP, Bastrop, TX 78602");
  });
  it("the one-door reader's situs facts are corrected as they enter cortex", () => {
    const fact = (value: unknown) => ({ state: "value", value, words: "", source: { adapter: "cad-roll", vintage: null, asOf: null } });
    const rec = parseOneDoorRecord(
      {
        contract: "one-door-v1",
        mode: "on",
        facts: {
          situsAddress: fact(RAW),
          situsCity: fact("BASTOP"),
          situsZip: fact("78602"),
          zoningDistrict: fact("BASTOP"),
        },
      },
      "48021:8702708",
    )!;
    expect(rec.facts.situsAddress!.value).toBe(FIXED);
    expect(rec.facts.situsCity!.value).toBe("BASTROP");
    expect(rec.facts.situsCity!.source.adapter).toBe("cad-roll");
    // Only the situs rails are read as a city.
    expect(rec.facts.zoningDistrict!.value).toBe("BASTOP");
  });
});
