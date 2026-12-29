/** get_smart_site gives the building outlines place_my_plan checks against, so the two never disagree. Synthetic only. */
import { describe, expect, it } from "vitest";

import { frameToLngLat } from "../src/placed-building.js";
import { parsePlanContext } from "../src/plan-context.js";
import { attachExistingBuildings } from "../src/tools.js";

const ANCHOR = { lat: 30.11, lon: -97.32 };
const rect = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const context = parsePlanContext({
  schema: "plan-context/1",
  envelope: { state: "whole_lot", ring: null },
  buildings: [{ id: "primary", ring: frameToLngLat(ANCHOR, rect(-20, -60, 22, -10)) }],
  buildingsState: "present",
  buildingsSource: "building-footprint-writer",
  buildingsVintage: "2025",
})!;
const read = {
  draw: { frame: { anchor: ANCHOR }, ring: rect(-50, -100, 50, 100), overlays: [] },
  facts: { buildingFootprint: { state: "not-on-record", words: "No building footprint in the machine-learned building map" } },
};

describe("existing buildings on a full read", () => {
  it("falsifier: outlines in the lot's frame with source and vintage, and the footprint fact no longer says there are none", () => {
    const out = JSON.parse(attachExistingBuildings(JSON.stringify(read), context)) as Record<string, any>;
    expect(out.existingBuildings).toMatchObject({ state: "present", count: 1, source: "building-footprint-writer", vintage: "2025" });
    const [x, y] = out.existingBuildings.buildings[0].ringFt[0];
    expect(x).toBeCloseTo(-20, 0);
    expect(y).toBeCloseTo(-60, 0);
    expect(out.facts.buildingFootprint).toMatchObject({ state: "value", value: { count: 1 } });
  });

  it("adds nothing without an outline to frame them on, or when the read failed", () => {
    const bare = JSON.stringify({ facts: read.facts });
    expect(attachExistingBuildings(bare, context)).toBe(bare);
    expect(attachExistingBuildings(JSON.stringify(read), null)).toBe(JSON.stringify(read));
  });
});
