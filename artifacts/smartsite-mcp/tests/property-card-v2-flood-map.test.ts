import { describe, expect, it } from "vitest";

import { chunkFloodMap, depthPicture, floodMapLayers } from "../src/property-card-v2/flood-map.js";

const poly = { type: "Polygon", coordinates: [[[-97.1234567891, 30.1], [-97.1, 30.1], [-97.1, 30.2], [-97.1234567891, 30.1]]] };
const fc = (geometry: unknown, properties: Record<string, unknown> = {}) => ({ type: "FeatureCollection", features: [{ type: "Feature", geometry, properties }] });

describe("card v2 flood study map", () => {
  it("keeps the phone's drawable layers, rounds coordinates, drops the rest", () => {
    const layers = floodMapLayers({
      data: {
        study: {
          gradient: { pngBase64: "iVBOR", bbox: { westLng: -97.2, southLat: 30, eastLng: -97, northLat: 30.3 }, note: "x" },
          drainageZonesGeoJson: fc(poly, { concentration: 2 }),
          rainfallResultGeoJson: fc(poly),
          catchmentGeoJson: fc(poly),
          flowLinesGeoJson: fc({ type: "LineString", coordinates: [[-97.1, 30.1], [-97.11, 30.11]] }, { accumulation: 50 }),
          flowPaths: [{ coordinates: [[-97.1, 30.1], [-97.2, 30.2]], strength: 1, kind: "interior" }],
          flowExits: [{ lng: -97.1, lat: 30.1, bearingDeg: 90 }],
          rainfallDepthInches: 12.5,
          wow: { modelGrid: "large" },
        },
      },
    })!;
    // The engine's own (cyan) gradient PNG is not passed on; with no depth grid there is no water picture.
    expect(layers.gradient).toBeNull();
    expect(layers.zones[0]!.concentration).toBe(2);
    expect((layers.ponding[0]!.geometry as { coordinates: number[][][] }).coordinates[0]![0]![0]).toBe(-97.123457);
    expect(layers.flowLines).toEqual([{ coordinates: [[-97.1, 30.1], [-97.11, 30.11]], accumulation: 50 }]);
    expect(layers.exits).toEqual([[-97.1, 30.1]]);
    expect(JSON.stringify(layers)).not.toContain("modelGrid");
  });

  it("draws the water picture from the design storm's depth grid, dry cells transparent", () => {
    // 4 x 3 grid, row 0 = north; two wet cells in the middle row, the rest dry.
    const depth = new Float32Array([0, 0, 0, 0, 0, 0.1, 0.3, 0, 0, 0, 0, 0]);
    const b64 = Buffer.from(depth.buffer).toString("base64");
    const bbox = { westLng: -97.2, southLat: 30, eastLng: -97, northLat: 30.3 };
    const layers = floodMapLayers({
      gradient: { pngBase64: "ENGINE-CYAN", bbox, note: "x" },
      catchmentGeoJson: fc(poly),
      rainfallDepthInches: 12.5,
      wow: {
        modelGrid: { width: 4, height: 3, bbox },
        activeStormIndex: 1,
        stormFrames: [{ depthInches: 4.16, pondingDepthBase64: Buffer.from(new Float32Array(12).buffer).toString("base64") }, { depthInches: 12.5, pondingDepthBase64: b64 }],
      },
    })!;
    expect(layers.gradient!.bbox).toEqual([-97.2, 30, -97, 30.3]);
    expect(JSON.stringify(layers)).not.toContain("ENGINE-CYAN");
    expect(JSON.stringify(layers)).not.toContain("modelGrid");
    const png = Buffer.from(layers.gradient!.png, "base64");
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([4 * 8, 3 * 8]);
    expect(depthPicture({ wow: { modelGrid: { width: 4, height: 3, bbox }, stormFrames: [{ depthInches: 12.5, pondingDepthBase64: b64 }] }, rainfallDepthInches: 12.5 })).not.toBeNull();
  });

  it("has no water picture for a depth grid of the wrong size or a storm that is not there", () => {
    const bbox = { westLng: -97.2, southLat: 30, eastLng: -97, northLat: 30.3 };
    const b64 = Buffer.from(new Float32Array([0.2, 0.2]).buffer).toString("base64");
    expect(depthPicture({ wow: { modelGrid: { width: 4, height: 3, bbox }, activeStormIndex: 0, stormFrames: [{ pondingDepthBase64: b64 }] } })).toBeNull();
    expect(depthPicture({ wow: { modelGrid: { width: 1, height: 2, bbox }, activeStormIndex: 3, stormFrames: [{ pondingDepthBase64: b64 }] } })).toBeNull();
    expect(depthPicture({ wow: { modelGrid: { width: 1, height: 2, bbox }, activeStormIndex: 0, stormFrames: [{ pondingDepthBase64: b64 }] } })).not.toBeNull();
  });

  it("gives nothing for a study with nothing to draw", () => {
    expect(floodMapLayers({ data: { study: { rainfallDepthInches: 12.5 } } })).toBeNull();
    expect(floodMapLayers(null)).toBeNull();
  });

  it("chunks a long string and reassembles it exactly", () => {
    const text = "x".repeat(600_000) + "end";
    let out = "";
    let offset: number | null = 0;
    while (offset !== null) {
      const c = chunkFloodMap("p", text, offset);
      out += c.chunk;
      offset = c.next;
    }
    expect(out).toBe(text);
  });
});
