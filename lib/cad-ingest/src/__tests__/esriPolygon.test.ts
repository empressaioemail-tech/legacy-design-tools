/**
 * Esri rings -> GeoJSON with holes kept (2026-12-13). ArcGIS Online's f=geojson emitted multi-part holes as
 * separate shells (Conroe: 26 holes -> 0); these fixtures are the shapes that broke.
 */
import { describe, expect, it } from "vitest";
import { esriRingsToPolygonal, pointInRing, signedArea } from "../boundary/esriPolygon";

// Esri winding: exterior clockwise, hole counter-clockwise (x/y, y up).
const sq = (x0: number, y0: number, s: number, clockwise: boolean): number[][] => {
  const r = [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]];
  return clockwise ? [...r].reverse() : r; // as listed, r runs counter-clockwise
};
const OUTER_A = sq(0, 0, 10, false).reverse(); // clockwise
const OUTER_B = sq(20, 0, 10, true);
const HOLE_IN_B = sq(22, 2, 2, false);

describe("esriRingsToPolygonal", () => {
  it("winding: our clockwise fixture is negative, as Esri exteriors are", () => {
    expect(signedArea(OUTER_B)).toBeLessThan(0);
    expect(signedArea(HOLE_IN_B)).toBeGreaterThan(0);
  });

  it("one exterior with one hole is a Polygon with the hole inside it", () => {
    const g = esriRingsToPolygonal([OUTER_B, HOLE_IN_B])!;
    expect(g.type).toBe("Polygon");
    expect(g.coordinates).toHaveLength(2);
  });

  it("the Conroe shape: two exteriors, the hole goes to the one that contains it (never a shell of its own)", () => {
    const g = esriRingsToPolygonal([OUTER_A, OUTER_B, HOLE_IN_B])!;
    expect(g.type).toBe("MultiPolygon");
    if (g.type !== "MultiPolygon") throw new Error("type");
    expect(g.coordinates.map((p) => p.length).sort()).toEqual([1, 2]);
    const withHole = g.coordinates.find((p) => p.length === 2)!;
    expect(pointInRing([25, 5], withHole[0]!)).toBe(true); // the hole sits in exterior B
  });

  it("a hole inside nested exteriors goes to the smallest one", () => {
    const big = sq(0, 0, 100, true);
    const island = sq(40, 40, 20, true);
    const pond = sq(45, 45, 5, false);
    const g = esriRingsToPolygonal([big, island, pond])!;
    if (g.type !== "MultiPolygon") throw new Error("type");
    const islandPoly = g.coordinates.find((p) => Math.abs(signedArea(p[0]!)) === 400)!;
    expect(islandPoly).toHaveLength(2);
  });

  it("output follows RFC 7946 winding: exterior counter-clockwise, holes clockwise", () => {
    const g = esriRingsToPolygonal([OUTER_B, HOLE_IN_B])!;
    if (g.type !== "Polygon") throw new Error("type");
    expect(signedArea(g.coordinates[0]!)).toBeGreaterThan(0);
    expect(signedArea(g.coordinates[1]!)).toBeLessThan(0);
  });

  it("a hole no exterior contains is kept as an exterior, never dropped", () => {
    const g = esriRingsToPolygonal([OUTER_A, sq(50, 50, 2, false)])!;
    expect(g.type).toBe("MultiPolygon");
    if (g.type !== "MultiPolygon") throw new Error("type");
    expect(g.coordinates).toHaveLength(2);
  });

  it("closes open rings and refuses nothing-to-draw input", () => {
    const open = OUTER_B.slice(0, -1);
    const g = esriRingsToPolygonal([open])!;
    if (g.type !== "Polygon") throw new Error("type");
    expect(g.coordinates[0]![0]).toEqual(g.coordinates[0]![g.coordinates[0]!.length - 1]);
    expect(esriRingsToPolygonal(null)).toBeNull();
    expect(esriRingsToPolygonal([])).toBeNull();
    expect(esriRingsToPolygonal([[[0, 0], [1, 1]]])).toBeNull();
  });
});
