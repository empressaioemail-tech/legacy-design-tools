/**
 * The ranked places for a plan (plan-place.ts) and the checks named at each. The first lot is the public outline of an 8.66 acre
 * irregular lot with a long south tip, with two synthetic buildings near its north road edge (QA 2026-12-29). No owner data.
 */
import { describe, expect, it } from "vitest";

import { lngLatToFrame } from "../src/placed-building.js";
import {
  checkedWords, checkPlacement, findCandidates, parseIntent, placeParts, planChecks, PIPELINE_BUFFER_FT, type PlanSite, type Pt,
} from "../src/plan-place.js";
import { viewParts } from "../src/plan-view.js";

const ANCHOR = { lat: 30.125192, lon: -97.293529 };
const LOT_LL: Pt[] = [
  [-97.293253, 30.126761], [-97.293248, 30.126464], [-97.292392, 30.123658], [-97.294783, 30.125689],
  [-97.29455, 30.126622], [-97.294421, 30.126618], [-97.293988, 30.126647],
];
const lot = lngLatToFrame(ANCHOR, LOT_LL);
const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const north = lngLatToFrame(ANCHOR, [LOT_LL[6]!, LOT_LL[0]!]) as [Pt, Pt];

const parts = viewParts({
  widthFt: 32,
  depthFt: 28,
  outline: null,
  attachments: [
    { label: "front porch", widthFt: 12.667, depthFt: 6, side: "front" },
    { label: "back patio", widthFt: 14.583, depthFt: 6, side: "back" },
  ],
});

const site: PlanSite = {
  lot,
  area: lot,
  basis: "whole_lot_no_setbacks_on_record",
  lotLinesWhy: null,
  buildings: [
    { id: "primary", ringFt: box(-45, 455, 5, 492) },
    { id: "accessory-1", ringFt: box(-166, 410, -135, 440) },
  ],
  buildingsKnown: true,
  fronts: [north],
  flood: null,
  easements: { state: "unknown", count: 0 },
  pipeline: { state: "near", nearestFt: 28.2, searchFt: 500, lines: [] },
};

const OWNER_SPOT = { x: -93, y: 435 };
const from = (c: { center: { x: number; y: number } }, at: { x: number; y: number }) => Math.hypot(c.center.x - at.x, c.center.y - at.y);

describe("ranked spots on a lot with buildings", () => {
  it("falsifier: the first spot is behind the main house, then between the buildings, never the far south tip", () => {
    const got = findCandidates(site, parts);
    expect(got.length).toBeGreaterThanOrEqual(2);
    expect(got[0]!.where).toBe("behind");
    expect(got[1]!.where).toBe("between");
    expect(from(got[1]!, OWNER_SPOT)).toBeLessThanOrEqual(25);
    for (const c of got) {
      expect(checkPlacement(site, placeParts(parts, c.center, c.turnDeg)).fits).toBe(true);
      expect(c.center.y).toBeGreaterThan(200); // the far tip is at y = -560
      expect(c.reason).toMatch(/^[A-Z].*\.$/);
    }
  });

  it("a hint moves that kind of spot first", () => {
    expect(findCandidates(site, parts, { intent: parseIntent("behind the house") })[0]!.where).toBe("behind");
    expect(findCandidates(site, parts, { intent: parseIntent("between the existing buildings") })[0]!.where).toBe("between");
    const road = findCandidates(site, parts, { intent: parseIntent("near the road") })[0]!;
    expect(road.center.y).toBeGreaterThan(420);
    expect(parseIntent("wherever")).toBeNull();
  });

  it("with one house, behind it but near it", () => {
    const one: PlanSite = { ...site, buildings: [site.buildings[0]!] };
    const best = findCandidates(one, parts)[0]!;
    expect(best.where).toBe("behind");
    expect(best.center.y).toBeLessThan(455);
    expect(best.center.y).toBeGreaterThan(455 - 90);
  });

  it("steep ground is avoided", () => {
    const steepWest = findCandidates(site, parts, { ground: (x) => ({ slopePct: x < -50 ? 18 : 2, elevFt: 500 }) })[0]!;
    expect(steepWest.center.x).toBeGreaterThan(-50);
    expect(steepWest.slopePct).toBe(2);
    expect(steepWest.reason).toContain("about 2% slope");
  });

  it("falsifier: a mapped pipeline's buffer excludes a spot", () => {
    const open = findCandidates(site, parts)[0]!;
    const through: Pt[] = [[open.center.x, 250], [open.center.x, 600]];
    const piped: PlanSite = { ...site, pipeline: { state: "near", nearestFt: 0, searchFt: 500, lines: [through] } };
    expect(checkPlacement(piped, placeParts(parts, open.center, open.turnDeg))).toMatchObject({ fits: false, onPipeline: expect.arrayContaining(["building"]) });
    for (const c of findCandidates(piped, parts)) {
      for (const p of placeParts(parts, c.center, c.turnDeg)) {
        for (const [x] of p.ringFt) expect(Math.abs(x - open.center.x)).toBeGreaterThanOrEqual(PIPELINE_BUFFER_FT - 0.01);
      }
    }
  });
});

describe("the four checks", () => {
  const placed = placeParts(parts, { x: -93, y: 435 }, 174);

  it("falsifier: setbacks, easements, pipeline and slope are each named, checked or not", () => {
    const checks = planChecks(site, placed, null);
    expect(checks.map((c) => [c.name, c.state])).toEqual([
      ["setbacks", "not_checked"], ["easements", "not_checked"], ["pipeline", "checked"], ["slope", "not_checked"],
    ]);
    const words = checkedWords(site, checks);
    expect(words).toContain("Setbacks are not on record for this lot, so the whole lot is used.");
    expect(words).toContain("Easements were not checked.");
    expect(words).toMatch(/Pipeline checked: a line is recorded 28 ft from the lot/);
    expect(words).toContain("Slope was not checked.");
    expect(planChecks(site, placed, 4.4)[3]).toEqual({ name: "slope", state: "checked", value: "about 4% at this spot" });
  });

  it("a pipeline on the lot with no mapped line is not checked, and says the spot may be inside the buffer", () => {
    const on: PlanSite = { ...site, pipeline: { state: "near", nearestFt: 0, searchFt: 500, lines: [] } };
    expect(planChecks(on, placed, null)[2]).toMatchObject({ state: "not_checked", value: expect.stringContaining("may be within 25 ft") });
  });

  it("setbacks on record are checked with their distances", () => {
    const set: PlanSite = { ...site, basis: "setbacks", setbackWords: "front 25 ft, side 5 ft" };
    expect(planChecks(set, placed, null)[0]).toEqual({ name: "setbacks", state: "checked", value: "front 25 ft, side 5 ft" });
  });
});
