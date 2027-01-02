// Nick 2027-01-02: a misspelled roll city ("BASTOP") is corrected at cortex's
// read layer; the raw roll is never edited.
import { describe, expect, it } from "vitest";
import {
  SITUS_CITY_CORRECTIONS,
  correctSitusCity,
  correctSitusCityInLine,
} from "./situsCityCorrections";
import { composeDisplaySitusLine, formatTxgioDisplaySitus } from "./situsCompose";
import { parseOneDoorRecord, type OneDoorRecord } from "./oneDoor/oneDoorReaderClient";
import { oneDoorShadowDiffRows, oneDoorSitusLabel } from "./oneDoor/oneDoorSurfaces";
import { composeOneDoorSmartSiteStub } from "./oneDoor/oneDoorStub";
import { buildSiteFacts } from "./siteFacts/build";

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
  const fact = (value: unknown) => ({ state: "value", value, words: "", source: { adapter: "cad-roll", vintage: null, asOf: null } });
  const bastop = (facts: Record<string, unknown>): OneDoorRecord =>
    parseOneDoorRecord({ contract: "one-door-v1", mode: "shadow", facts }, "48021:8702708")!;
  const RECORD_FACTS = { situsAddress: fact(RAW), situsCity: fact("BASTOP"), situsState: fact("TX"), situsZip: fact("78602") };

  it("the reader's record stays raw: the correction is display-only", () => {
    const rec = bastop({ ...RECORD_FACTS, zoningDistrict: fact("BASTOP") });
    expect(rec.facts.situsAddress!.value).toBe(RAW);
    expect(rec.facts.situsCity!.value).toBe("BASTOP");
    expect(rec.facts.zoningDistrict!.value).toBe("BASTOP");
  });

  it("every display built from the reader's record says Bastrop", () => {
    const rec = bastop(RECORD_FACTS);
    expect(oneDoorSitusLabel(rec)).toBe(FIXED);
    expect(composeOneDoorSmartSiteStub("48021:8702708", rec).label).toBe("100 SWIFTWATER LOOP, Bastrop, TX 78602");
    // Site facts are served for an `on` county only.
    const address = buildSiteFacts({ ...rec, mode: "on" }).facts.address as { value?: { line?: string; city?: string } };
    expect(address.value?.line).toBe(FIXED);
    expect(address.value?.city).toBe("BASTROP");
  });

  it("a BASTOP parcel writes no shadow diff row, whichever spelling the old door shows", () => {
    const rec = bastop(RECORD_FACTS);
    for (const situsAddress of [RAW, FIXED]) {
      for (const situsCity of ["BASTOP", "Bastrop"]) {
        const rows = oneDoorShadowDiffRows({
          surface: "cortex-facets",
          parcelNodeId: "48021:8702708",
          record: rec,
          oldBody: { facets: { baseFacts: { situsAddress, situsCity, situsState: "TX", situsZip: "78602" } } },
        });
        expect(rows.filter((r) => r.fact === "situsAddress" || r.fact === "situsCity")).toEqual([]);
      }
    }
    for (const label of [RAW, "100 SWIFTWATER LOOP, Bastrop, TX 78602"]) {
      const rows = oneDoorShadowDiffRows({
        surface: "cortex-brief",
        parcelNodeId: "48021:8702708",
        record: rec,
        oldBody: { draw: { label } },
      });
      expect(rows.filter((r) => r.fact === "situsAddress")).toEqual([]);
    }
  });

  it("a real situs difference still writes its row", () => {
    const rows = oneDoorShadowDiffRows({
      surface: "cortex-facets",
      parcelNodeId: "48021:8702708",
      record: bastop(RECORD_FACTS),
      oldBody: { facets: { baseFacts: { situsAddress: "100 SWIFTWATER LOOP, ELGIN, TX 78602", situsCity: "ELGIN" } } },
    });
    const byFact = Object.fromEntries(rows.map((r) => [r.fact, r]));
    expect(byFact.situsAddress?.oldShown.differs).toEqual(["value"]);
    expect(byFact.situsCity?.oldShown.differs).toEqual(["value"]);
  });
});
