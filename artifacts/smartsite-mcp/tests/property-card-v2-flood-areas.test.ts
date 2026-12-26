import { describe, expect, it } from "vitest";

import { areasFromRows, floodKind } from "../src/property-card-v2/flood-areas.js";

const square = JSON.stringify({ type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] });

describe("card v2 flood areas", () => {
  it("sorts FEMA rows into floodway, 1% and shaded 0.2%; minimal hazard is not drawn", () => {
    expect(floodKind({ sfha_tf: "T", zone_subty: "FLOODWAY" })).toBe("floodway");
    expect(floodKind({ sfha_tf: "T", zone_subty: null })).toBe("high");
    expect(floodKind({ sfha_tf: "F", zone_subty: "0.2 PCT ANNUAL CHANCE FLOOD HAZARD" })).toBe("moderate");
    expect(floodKind({ sfha_tf: "F", zone_subty: "AREA OF MINIMAL FLOOD HAZARD" })).toBeNull();
  });

  it("keeps polygons only and drops empty or broken cuts", () => {
    const areas = areasFromRows([
      { fld_zone: "AE", zone_subty: null, sfha_tf: "T", gj: square },
      { fld_zone: "AE", zone_subty: null, sfha_tf: "T", gj: JSON.stringify({ type: "Polygon", coordinates: [] }) },
      { fld_zone: "A", zone_subty: null, sfha_tf: "T", gj: JSON.stringify({ type: "LineString", coordinates: [[0, 0], [1, 1]] }) },
      { fld_zone: "X", zone_subty: "0.2 PCT ANNUAL CHANCE FLOOD HAZARD", sfha_tf: "F", gj: JSON.stringify({ type: "GeometryCollection", geometries: [JSON.parse(square), { type: "Point", coordinates: [0, 0] }] }) },
      { fld_zone: "AE", zone_subty: null, sfha_tf: "T", gj: "{not json" },
      { fld_zone: "AE", zone_subty: null, sfha_tf: "T", gj: null },
    ]);
    expect(areas.map((a) => [a.kind, a.zone, a.geometry.type])).toEqual([
      ["high", "AE", "Polygon"],
      ["moderate", "X", "Polygon"],
    ]);
  });
});
