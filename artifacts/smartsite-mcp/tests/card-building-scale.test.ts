/** Buildings in the card are one to one with the ground, and nothing resizes them. Footprints are made up. */
import fs from "node:fs";
import { describe, expect, it } from "vitest";

import { buildingBlock, DEFAULT_BUILDING_HEIGHT_M, FOOT_M, SINK_M, storyHeightM } from "../src/card-v2/building-block.js";
import { layers3dHtml } from "../src/card-v2/layers3d.js";

const src = (path: string) => fs.readFileSync(new URL(`../src/card-v2/${path}`, import.meta.url), "utf8");

/** A 67 x 51 ft footprint in model metres, standing on ground at scene height 2 m. */
function block(heightM: number) {
  const w = 67 * FOOT_M, d = 51 * FOOT_M;
  const { geometry, y } = buildingBlock([[0, 0], [w, 0], [w, d], [0, d]], 0, 0, 2, heightM);
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  return { wideFt: (max.x - min.x) / FOOT_M, deepFt: (max.z - min.z) / FOOT_M, topFt: (y + max.y - 2) / FOOT_M, bottomM: y + min.y - 2 };
}

describe("building scale in the 3D card", () => {
  it("draws a footprint with no height on record at one 12 ft storey, in the ground's metres", () => {
    expect(DEFAULT_BUILDING_HEIGHT_M).toBeCloseTo(3.6576, 6);
    const b = block(DEFAULT_BUILDING_HEIGHT_M);
    expect(b.wideFt).toBeCloseTo(67, 3);
    expect(b.deepFt).toBeCloseTo(51, 3);
    expect(b.topFt).toBeCloseTo(12, 3);
    expect(b.bottomM).toBeCloseTo(-SINK_M, 6);
  });

  it("draws two storeys at 10 ft each", () => {
    expect(block(storyHeightM(2)).topFt).toBeCloseTo(20, 3);
    expect(storyHeightM(1)).toBe(DEFAULT_BUILDING_HEIGHT_M);
  });

  it("scales ground and buildings the same: neither is stretched", () => {
    const model = src("model3d.ts");
    expect(model).not.toMatch(/world\.scale|exag/i);
    // The ground's heights go into the scene as read, in metres.
    expect(model).toContain("const S = (x: number, y: number, z: number) => [x - cx, z - minZ, -(y - cy)] as const;");
  });

  it("renders no control that resizes or stretches", () => {
    const html = layers3dHtml(
      { base: "elev", over: { contours: true, water: true, paths: true, zones: true, floor: true, buildings: true, lot: true, dim: true, context: true }, hasAerial: true, hasWater: true, hasPaths: true, hasZones: true, hasContext: true, facts: { floorFt: 500 } as never },
      { files: true },
    );
    expect(html).not.toMatch(/exag|stretch|true scale|type="range"|type="number"|resize|>Height</i);
    expect([...html.matchAll(/type="radio" name="([^"]+)"/g)].every((m) => m[1] === "base3d")).toBe(true);
    expect(src("app.ts")).not.toMatch(/exag|type="range"/i);
    // The plan on the flat map can be moved and turned, nothing else.
    expect(src("map.ts")).toContain('kind: "move" | "turn"');
  });
});
