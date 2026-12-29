/** Where a plan goes on a lot, and the re-fit as it is moved or turned (plan-place.ts, card-v2/plan.ts). Synthetic only. */
import { describe, expect, it } from "vitest";

import { checkState, contextText, faceStreet, moveTo, parsePlanView, planArg, planState } from "../src/card-v2/plan.js";
import { findSpot, noSpotSentence, placeParts, checkPlacement, streetTurn, tooClose, type PlanSite, type Pt } from "../src/plan-place.js";
import { viewParts, type PlanView } from "../src/plan-view.js";

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const COTTAGE = {
  widthFt: 32,
  depthFt: 28,
  outline: null,
  attachments: [
    { label: "front porch", widthFt: 12.667, depthFt: 6, side: "front" as const },
    { label: "back patio", widthFt: 14.583, depthFt: 6, side: "back" as const },
  ],
};
const parts = viewParts(COTTAGE);

/** A 100 x 200 lot with the street to the south, a house near the street, and a 25/7.5/10 setback envelope. */
const improved: PlanSite = {
  lot: box(-50, -100, 50, 100),
  area: box(-42.5, -75, 42.5, 90),
  basis: "setbacks",
  lotLinesWhy: null,
  buildings: [{ id: "primary", ringFt: box(-20, -60, 22, -10) }],
  buildingsKnown: true,
  fronts: [[[-50, -100], [50, -100]]],
  flood: null,
};
const bare: PlanSite = { ...improved, buildings: [] };

const placed = (site: PlanSite, spot: ReturnType<typeof findSpot>) => placeParts(parts, spot.center, spot.turnDeg);
const ys = (list: ReturnType<typeof placed>) => list.flatMap((p) => p.ringFt.map((q) => q[1]));

describe("the starting spot", () => {
  it("falsifier: an existing house is avoided and the plan lands behind it", () => {
    const spot = findSpot(improved, parts);
    expect(spot).toMatchObject({ fits: true, where: "behind", turnDeg: 0 });
    const list = placed(improved, spot);
    expect(Math.min(...ys(list))).toBeGreaterThanOrEqual(-10 + 5 - 0.01);
    for (const p of list) expect(tooClose(p.ringFt, improved.buildings[0]!.ringFt, 5)).toBe(false);
    // the middle of the lot, where it used to go, is on the house
    expect(checkPlacement(improved, placeParts(parts, { x: 0, y: -20 }, 0)).hits).toContain("building");
  });

  it("falsifier: a bare lot places the house on the front setback, facing the street, centred", () => {
    const spot = findSpot(bare, parts);
    expect(spot).toMatchObject({ fits: true, where: "front_setback", turnDeg: 0 });
    expect(Math.min(...ys(placed(bare, spot)))).toBeCloseTo(-75, 0);
    expect(spot.center.x).toBeCloseTo(0, 0);
  });

  it("turns the front to whichever side the street is on", () => {
    const east: PlanSite = { ...bare, lot: box(-100, -50, 100, 50), area: box(-90, -42.5, 75, 42.5), fronts: [[[100, -50], [100, 50]]] };
    expect(streetTurn(east)).toBe(90);
    const spot = findSpot(east, parts);
    expect(spot).toMatchObject({ fits: true, turnDeg: 90 });
    // the porch (the front) is the part nearest the street
    const list = placed(east, spot);
    const maxX = (name: string) => Math.max(...list.find((p) => p.name.includes(name))!.ringFt.map((q) => q[0]));
    expect(maxX("porch")).toBeCloseTo(75, 0);
  });

  it("goes beside the house when there is no room behind it", () => {
    const deepHouse: PlanSite = { ...improved, lot: box(-80, -60, 80, 60), area: box(-72, -40, 72, 50), buildings: [{ id: "primary", ringFt: box(-70, -38, -20, 45) }], fronts: [[[-80, -60], [80, -60]]] };
    expect(findSpot(deepHouse, parts)).toMatchObject({ fits: true, where: "beside" });
  });

  it("nothing fits: one plain sentence says why", () => {
    const tight: PlanSite = { ...improved, area: box(-30, -75, 30, 10) };
    expect(findSpot(tight, parts).fits).toBe(false);
    expect(noSpotSentence(tight, 32, 28, false)).toBe("The existing building and setbacks leave no 32 by 28 ft spot.");
    expect(noSpotSentence({ ...tight, buildings: [] }, 32, 28, false)).toBe("The setbacks leave no 32 by 28 ft spot on this lot.");
  });
});

const view = (site: PlanSite): PlanView => {
  const spot = findSpot(site, parts);
  const plan = { label: "Cottage", ...COTTAGE, eastFt: spot.center.x, northFt: spot.center.y, turnDeg: spot.turnDeg, anchor: { lat: 30.1, lon: -97.3 } };
  return { v: 1, parcelId: "48021:1", anchor: plan.anchor, status: "to_confirm", site, plan, parts, kept: false };
};

describe("drag and turn in the card", () => {
  const start = () => planState(parsePlanView(JSON.parse(JSON.stringify(view(improved))))!)!;

  it("falsifier: the fit re-checks as it moves, and says why", () => {
    let s = start();
    expect(checkState(s)).toMatchObject({ fits: true, line: "It fits inside the setbacks and clear of the existing building at this spot." });
    s = moveTo(s, { northFt: -35 });
    expect(checkState(s).fits).toBe(false);
    expect(checkState(s).line).toMatch(/does not fit at this spot: .*existing building/);
    s = moveTo(s, { eastFt: 40, northFt: 60 });
    expect(checkState(s).line).toMatch(/outside the setbacks/);
    expect(checkState(s).checked).toContain("Easements were not checked.");
  });

  it("falsifier: a turn re-checks, and Face the street puts the front back to the street", () => {
    const s = moveTo(start(), { turnDeg: 180 });
    expect(s.spot.turnDeg).toBe(180);
    expect(s.moved).toBe(true);
    expect(faceStreet(s)!.spot.turnDeg).toBe(0);
    expect(faceStreet({ ...s, view: { ...s.view, site: { ...s.view.site, fronts: [] } } })).toBeNull();
  });

  it("the final spot is what is saved and what the AI is told", () => {
    const s = moveTo(start(), { eastFt: 3, northFt: 55, turnDeg: 90 });
    expect(planArg(s)).toMatchObject({ eastFt: 3, northFt: 55, turnDeg: 90, widthFt: 32, anchor: { lat: 30.1, lon: -97.3 } });
    const text = contextText(s, checkState(s));
    expect(text).toContain("eastFt 3, northFt 55");
    expect(text).toContain("save_property with plan =");
    expect(text).not.toMatch(/\broom\b|\$|credit/i);
  });

  it("lots with no setbacks on record are the whole lot, and say so", () => {
    const s = planState(view({ ...bare, area: bare.lot, basis: "whole_lot_no_setbacks_on_record" }))!;
    expect(checkState(s).checked).toContain("Setbacks were not checked. Setbacks are not on record for this lot, so the whole lot is used.");
  });
});
