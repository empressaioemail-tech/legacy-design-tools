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

describe("FEMA service read (clip to the box)", () => {
  it("clips a big polygon to the box and keeps its zone", async () => {
    const { rowsFromFema, floodAreasNear } = await import("../src/property-card-v2/flood-areas.js");
    const big = { type: "FeatureCollection", features: [{ type: "Feature", properties: { FLD_ZONE: "A", ZONE_SUBTY: null, SFHA_TF: "T" }, geometry: { type: "Polygon", coordinates: [[[-98, 29], [-96, 29], [-96, 31], [-98, 31], [-98, 29]]] } }] };
    const rows = rowsFromFema(big, { w: -97.4, s: 30.1, e: -97.39, n: 30.11 });
    expect(rows).toHaveLength(1);
    const g = JSON.parse(rows[0]!.gj!);
    for (const [x, y] of g.coordinates[0]) {
      expect(x).toBeGreaterThanOrEqual(-97.4);
      expect(x).toBeLessThanOrEqual(-97.39);
      expect(y).toBeGreaterThanOrEqual(30.1);
      expect(y).toBeLessThanOrEqual(30.11);
    }
    const ok = (async () => new Response(JSON.stringify(big), { status: 200 })) as unknown as typeof fetch;
    const areas = await floodAreasNear([-97.123, 30.456], ok);
    expect(areas.map((a) => a.kind)).toEqual(["high"]);
  });

  it("an ArcGIS error body (HTTP 200) gives no shapes", async () => {
    const { floodAreasNear } = await import("../src/property-card-v2/flood-areas.js");
    const err = (async () => new Response(JSON.stringify({ error: { code: 500, message: "x" } }), { status: 200 })) as unknown as typeof fetch;
    expect(await floodAreasNear([-97.777, 30.777], err)).toEqual([]);
  });
});
