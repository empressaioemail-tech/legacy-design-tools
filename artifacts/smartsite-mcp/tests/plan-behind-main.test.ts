/**
 * Nick 12-30: a house or ADU goes behind the main house first when the back has room. The lot is fixtures/long-lot.ts, read the
 * way place_my_plan reads it (lng/lat plan-context to the lot's frame).
 */
import { describe, expect, it } from "vitest";

import { houseArgs, SAMPLE_HOUSES } from "../src/card-v2/houses.js";
import { parsePlanContext } from "../src/plan-context.js";
import { siteFor } from "../src/plan-fit.js";
import { bounds, checkPlacement, findCandidates, fitLine, noSpotSentence, parseIntent, placeParts, type PlanSite, type Pt } from "../src/plan-place.js";
import { viewParts } from "../src/plan-view.js";
import { LONG_ANCHOR, LONG_BUILDINGS, longContext, longLl } from "./fixtures/long-lot.js";

const PARCEL = "48021:90002";
const read = (raw: unknown): PlanSite => siteFor({}, parsePlanContext(raw)!, LONG_ANCHOR)!;
const site = read(longContext(PARCEL));
const house = LONG_BUILDINGS.find((b) => b.id === "house")!;
const HOUSE_BACK = bounds(house.ringFt).maxY;
const plan = (widthFt: number, depthFt: number) => viewParts({ widthFt, depthFt, outline: null, attachments: [] });

describe("behind the main house first", () => {
  for (const [name, w, d] of [["a 45 by 40 ft house", 45, 40], ["a 32 by 32 ft ADU", 32, 32]] as const) {
    it(`falsifier: ${name} goes behind the house by the street, not between buildings`, () => {
      const parts = plan(w, d);
      const got = findCandidates(site, parts);
      const best = got[0]!;
      expect(got.map((c) => c.where)).toContain("between");
      expect(best.where).toBe("behind");
      const placed = placeParts(parts, best.center, best.turnDeg);
      expect(bounds(placed.flatMap((p) => p.ringFt)).minY).toBeGreaterThanOrEqual(HOUSE_BACK - 0.1);
      expect(best.center.y).toBeLessThan(HOUSE_BACK + 150); // near the house, not out by the barn
      expect(best.reason).toMatch(/^Behind the main building, away from the street, \d+ ft from the closest building\.$/);
      expect(fitLine(site, checkPlacement(site, placed))).toBe("It fits inside the lot and clear of the existing buildings at this spot.");
    });
  }

  it("the card's ADU sample asks for behind the house and gets it", () => {
    const adu = houseArgs(PARCEL, SAMPLE_HOUSES[0]!);
    expect(findCandidates(site, plan(32, 32), { intent: parseIntent(adu.intent) })[0]!.where).toBe("behind");
  });

  it("with no room behind, the plan still goes beside or between", () => {
    const full: PlanSite = { ...site, buildings: [...site.buildings, { id: "yard", ringFt: [[-130, -550], [130, -550], [130, 725], [-130, 725]] }] };
    const got = findCandidates(full, plan(32, 32));
    expect(got.length).toBeGreaterThan(0);
    expect(got[0]!.where).not.toBe("behind");
  });

  it("falsifier: asked for behind, no spot is between the house and the street, with room behind or without", () => {
    const houseMidY = (bounds(house.ringFt).minY + HOUSE_BACK) / 2;
    const behind = { intent: parseIntent("behind the house") };
    for (const c of findCandidates(site, plan(32, 32), behind)) expect(c.center.y).toBeGreaterThanOrEqual(houseMidY - 0.1);
    // The back is full: nothing is offered on the street side instead, and the sentence speaks only for the back.
    const full: PlanSite = { ...site, buildings: [...site.buildings, { id: "back", ringFt: [[-130, HOUSE_BACK + 1], [130, HOUSE_BACK + 1], [130, 725], [-130, 725]] }] };
    expect(findCandidates(full, plan(32, 32)).length).toBeGreaterThan(0);
    for (const c of findCandidates(full, plan(32, 32), behind)) expect(c.center.y).toBeGreaterThanOrEqual(houseMidY - 0.1);
    expect(noSpotSentence(full, 32, 32, false, "behind")).toMatch(/behind the main building\.$/);
  });

  it("with no street front on record, neither the back nor the front is claimed", () => {
    for (const c of findCandidates({ ...site, fronts: [] }, plan(32, 32))) expect(c.reason).not.toMatch(/street|Behind/);
  });
});

describe("the front lot line", () => {
  const inLot = (s: PlanSite) => {
    const b = bounds(s.lot);
    for (const [x, y] of s.fronts.flat() as Pt[]) {
      expect(x).toBeGreaterThanOrEqual(b.minX - 1);
      expect(x).toBeLessThanOrEqual(b.maxX + 1);
      expect(y).toBeGreaterThanOrEqual(b.minY - 1);
      expect(y).toBeLessThanOrEqual(b.maxY + 1);
    }
  };

  it("falsifier: it is in the lot's frame, inside the lot's box", () => {
    expect(site.fronts).toHaveLength(1);
    inLot(site);
  });

  it("falsifier: end points that are not [lng, lat] (the edge atoms' local metres) are left out, never drawn millions of feet away", () => {
    const got = read({ ...longContext(PARCEL), frontEdges: [[[-39.6, -221], [39.6, -221]], longLl([[-130, -725], [130, -725]])] });
    expect(got.fronts).toHaveLength(1);
    inLot(got);
  });
});
