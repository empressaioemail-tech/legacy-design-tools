import { describe, expect, it } from "vitest";

import { chunkFloodMap, floodMapLayers } from "../src/property-card-v2/flood-map.js";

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
    expect(layers.gradient).toEqual({ png: "iVBOR", bbox: [-97.2, 30, -97, 30.3] });
    expect(layers.zones[0]!.concentration).toBe(2);
    expect((layers.ponding[0]!.geometry as { coordinates: number[][][] }).coordinates[0]![0]![0]).toBe(-97.123457);
    expect(layers.flowLines).toEqual([{ coordinates: [[-97.1, 30.1], [-97.11, 30.11]], accumulation: 50 }]);
    expect(layers.exits).toEqual([[-97.1, 30.1]]);
    expect(JSON.stringify(layers)).not.toContain("modelGrid");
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
