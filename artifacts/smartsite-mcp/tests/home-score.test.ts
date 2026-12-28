/** The Austin HOME score rules, one case per rule. Made-up lots only. */
import { describe, expect, it } from "vitest";

import { isCustomerText } from "../src/customer-payload.js";
import { attachHomeScore, homeScoreFromBrief } from "../src/home-score/from-brief.js";
import { homeScore, HOME_SCORE_DISCLAIMER, type HomeScoreInput } from "../src/home-score/home-score.js";
import { HOME_RULES } from "../src/home-score/rules.js";

const AUSTIN = { state: "in_city" as const, city: "Austin" };
const base: HomeScoreInput = { zoningCode: "SF-3", jurisdiction: AUSTIN, lotAreaSqFt: 8000, existingFootprintSqFt: 2000 };

type Case = [name: string, over: Partial<HomeScoreInput>, status: string, units: number | null, reason: RegExp];

const CASES: Case[] = [
  ["SF-3 lot that qualifies for 3", {}, "on_record", 3, /up to 3 homes/],
  ["SF-1", { zoningCode: "SF-1" }, "on_record", 3, /up to 3 homes/],
  ["SF-2 with NP", { zoningCode: "SF-2-NP" }, "on_record", 3, /up to 3 homes/],
  ["SF-3 historic variant", { zoningCode: "SF-3-HD-NP" }, "on_record", 3, /up to 3 homes/],
  ["exactly 5,750", { lotAreaSqFt: 5750 }, "on_record", 3, /up to 3 homes/],
  ["just under 5,750", { lotAreaSqFt: 5749 }, "on_record", 1, /small-lot path allows one home/],
  ["small lot", { lotAreaSqFt: 3000 }, "on_record", 1, /small-lot path/],
  ["exactly 1,800", { lotAreaSqFt: 1800 }, "on_record", 1, /small-lot path/],
  ["under 1,800", { lotAreaSqFt: 1799 }, "not_on_record", null, /not on record/],
  ["outside any city", { jurisdiction: { state: "outside_city", city: null } }, "not_applicable", null, /outside the City of Austin/],
  ["non-Austin city", { jurisdiction: { state: "in_city", city: "Pflugerville" } }, "not_applicable", null, /in Pflugerville/],
  ["limited purpose", { jurisdiction: { ...AUSTIN, purpose: "limited" } }, "not_applicable", null, /limited-purpose/],
  ["split by the city line", { jurisdiction: { ...AUSTIN, split: true } }, "not_on_record", null, /city line/],
  ["city unknown", { jurisdiction: { state: "unknown", city: null } }, "not_on_record", null, /not on record/],
  ["no jurisdiction", { jurisdiction: null }, "not_on_record", null, /not on record/],
  ["non-SF zone", { zoningCode: "CS-1-MU" }, "not_applicable", null, /zoned CS-1-MU/],
  ["SF-4A is not covered", { zoningCode: "SF-4A" }, "not_applicable", null, /SF-4A/],
  ["bare SF", { zoningCode: "SF" }, "not_on_record", null, /not which district/],
  ["interim", { zoningCode: "I-SF-2" }, "not_on_record", null, /interim/],
  ["conditional overlay", { zoningCode: "SF-3-CO-NP" }, "not_on_record", null, /condition/],
  ["conservation district", { zoningCode: "SF-3-NCCD-NP" }, "not_on_record", null, /condition/],
  ["another city's zoning key", { zoningJurisdictionKey: "bastrop-tx" }, "not_on_record", null, /not Austin's/],
  ["missing zoning", { zoningCode: null }, "not_on_record", null, /zoning district is not on record/],
  ["missing lot area", { lotAreaSqFt: null }, "not_on_record", null, /lot area is not on record/],
];

describe("homeScore rules", () => {
  it.each(CASES)("%s", (_name, over, status, units, reason) => {
    const s = homeScore({ ...base, ...over });
    expect(s.status).toBe(status);
    expect(s.units).toBe(units);
    expect(s.reasons.join(" ")).toMatch(reason);
    expect(s.disclaimer).toBe(HOME_SCORE_DISCLAIMER);
    expect(s.headline).toBe(units === null ? null : `This lot could hold ${units} ${units === 1 ? "home" : "homes"}`);
    if (status !== "on_record") expect([s.adu, s.smallLot, s.citations]).toEqual([null, null, []]);
    const spoken = [...s.reasons, s.headline, s.smallLot?.note, s.adu?.note, ...s.citations.map((c) => c.cite)].filter((t): t is string => !!t);
    for (const text of spoken) {
      expect(isCustomerText(text), text).toBe(true);
      expect(text).not.toMatch(/agent|\$|price/i);
    }
  });

  it("room for an ADU: the 40 percent building limit less the buildings there, and the design-area caps", () => {
    const s = homeScore(base);
    expect(s.adu).toMatchObject({
      status: "on_record",
      buildingCoverageMaxPct: 40,
      imperviousCoverMaxPct: 45,
      groundRoomSqFt: 1200,
      designAreaCapsSqFt: { newUnit: 3200, twoUnits: 4400, site: 5200 },
    });
    expect(homeScore({ ...base, existingFootprintSqFt: 5000 }).adu!.groundRoomSqFt).toBe(0);
    expect(homeScore({ ...base, lotAreaSqFt: 5750 }).adu!.designAreaCapsSqFt).toEqual({ newUnit: 2300, twoUnits: 3200, site: 4350 });
  });

  it("unknown buildings leave the room unstated", () => {
    expect(homeScore({ ...base, existingFootprintSqFt: null }).adu).toMatchObject({ status: "not_on_record", groundRoomSqFt: null });
  });

  it("a small lot has one home, no second unit, and its own floor-area limit", () => {
    const s = homeScore({ ...base, lotAreaSqFt: 4000 });
    expect(s.smallLot).toMatchObject({ qualifies: true, minSqFt: 1800, belowSqFt: 5750, minWidthFt: 15 });
    expect(s.adu).toMatchObject({ status: "not_applicable", groundRoomSqFt: null, designAreaCapsSqFt: { newUnit: 2200, site: 2200 } });
    expect(homeScore(base).smallLot!.qualifies).toBe(false);
  });

  it("every rule row is cited from the City, or is null with a reason", () => {
    const rows = Object.entries(HOME_RULES).flatMap(([name, row]) =>
      name === "maxUnits" ? Object.values(row) : [row],
    ) as Array<{ value: unknown; citation: { url: string; cite: string } | null; reason?: string }>;
    for (const row of rows) {
      if (row.value === null) expect(row.reason).toBeTruthy();
      else expect(row.citation!.url).toMatch(/^https:\/\/(services\.austintexas\.gov|www\.austintexas\.gov)\//);
    }
  });
});

/** About 100 ft by 20 ft near 30.27 N. */
const outline = {
  type: "Polygon",
  coordinates: [[[-97.74, 30.27], [-97.739683, 30.27], [-97.739683, 30.270055], [-97.74, 30.270055], [-97.74, 30.27]]],
};

describe("reading the record", () => {
  const data = {
    brief: { sections: [{ id: "zoning", disposition: "present", data: { district: "SF-3" } }] },
    cityLimitsFact: { status: "incorporated", cityName: "Austin" },
    parcelAreaSqFtFact: { state: "present", sqFt: 8000 },
    buildingFootprintFact: { state: "present", footprints: [{ footprintGeometry: outline }] },
  };

  it("sums the building outlines, and states nothing when one has no outline", () => {
    const adu = homeScoreFromBrief(data).adu!;
    expect(adu.existingFootprintSqFt).toBeGreaterThan(1900);
    expect(adu.existingFootprintSqFt).toBeLessThan(2100);
    const partial = { ...data, buildingFootprintFact: { state: "present", footprints: [{ footprintGeometry: outline }, { footprintGeometry: null }] } };
    expect(homeScoreFromBrief(partial).adu!.status).toBe("not_on_record");
  });

  it("missing facts are not on record, never guessed", () => {
    expect(homeScoreFromBrief({}).status).toBe("not_on_record");
    expect(homeScoreFromBrief({ ...data, parcelAreaSqFtFact: { state: "refused" }, onRecord: { acreage: { value: 1, sqft: 43560 } } }).status).toBe("not_on_record");
    expect(homeScoreFromBrief({ oneDoorMode: "on", facts: { cityLimits: { state: "not-loaded" } } }).status).toBe("not_on_record");
    expect(homeScoreFromBrief({ oneDoorMode: "on", facts: { cityLimits: { state: "not-on-record" } } }).status).toBe("not_applicable");
  });

  it("switch off, or a row with no full read, returns the text unchanged", () => {
    const text = JSON.stringify(data, null, 2);
    expect(attachHomeScore(text, text, {})).toBe(text);
    const stubs = JSON.stringify({ parcels: [{ parcelNodeId: "48453:1" }] });
    expect(JSON.parse(attachHomeScore(stubs, stubs, { SS_HOME_SCORE: "1" }))).toEqual(JSON.parse(stubs));
  });
});
