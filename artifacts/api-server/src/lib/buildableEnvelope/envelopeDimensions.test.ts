/**
 * Site-to-house lane A: envelope width and depth in feet. Fixtures run the REAL derivation
 * (labelEdges -> mapDistrict -> deriveBuildableEnvelope) on a real-coordinate lot with a ruled setback table,
 * then ask the one dimensions module what box fits.
 */
import { describe, expect, it } from "vitest";
import type { SetbackTable } from "@workspace/adapters";
import { feetToMeters, type Ring } from "./geometry";
import { labelEdges } from "./edgeLabeling";
import { mapDistrict } from "./districtMapping";
import { deriveBuildableEnvelope } from "./derive";
import { computeEnvelopeDimensions, largestInscribedRect } from "./envelopeDimensions";

const LNG0 = -97.31;
const LAT0 = 30.11;
const M_LAT = (Math.PI / 180) * 6_378_137;
const M_LNG = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

/** A wFt (east-west) by hFt (north-south) lot about the origin. */
function rectRing(wFt: number, hFt: number): Ring {
  const halfW = feetToMeters(wFt) / 2 / M_LNG;
  const halfH = feetToMeters(hFt) / 2 / M_LAT;
  return [
    [LNG0 - halfW, LAT0 - halfH],
    [LNG0 + halfW, LAT0 - halfH],
    [LNG0 + halfW, LAT0 + halfH],
    [LNG0 - halfW, LAT0 + halfH],
    [LNG0 - halfW, LAT0 - halfH],
  ];
}

const TABLE: SetbackTable = {
  jurisdictionKey: "test-tx",
  jurisdictionDisplayName: "Test, TX",
  districts: [
    {
      district_name: "R-LD Residential Low Density",
      front_ft: 30,
      rear_ft: 25,
      side_ft: 10,
      side_corner_ft: 20,
      max_height_ft: 35,
      max_lot_coverage_pct: 35,
      max_impervious_pct: 50,
      citation_url: "https://library.municode.com/tx/test",
    },
  ],
};

type Side = "south" | "north" | "east";
function road(side: Side, wFt: number, hFt: number): [number, number][] {
  if (side === "south") {
    const lat = LAT0 - feetToMeters(hFt / 2 + 20) / M_LAT;
    return [[LNG0 - 0.002, lat], [LNG0 + 0.002, lat]];
  }
  if (side === "north") {
    const lat = LAT0 + feetToMeters(hFt / 2 + 20) / M_LAT;
    return [[LNG0 - 0.002, lat], [LNG0 + 0.002, lat]];
  }
  const lng = LNG0 + feetToMeters(wFt / 2 + 20) / M_LNG;
  return [[lng, LAT0 - 0.002], [lng, LAT0 + 0.002]];
}

function run(wFt: number, hFt: number, side: Side | null) {
  const ring = rectRing(wFt, hFt);
  const labeling = labelEdges({ ring, ...(side ? { road: road(side, wFt, hFt) } : {}) })!;
  const district = mapDistrict(TABLE, "R-LD")!;
  const derived = deriveBuildableEnvelope({ ring, table: TABLE, district, labeling });
  const envelopeRing = derived.geojson.features[0]!.geometry!.coordinates[0] as Ring;
  return { ring, labeling, envelopeRing, dims: computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing, labeling }) };
}

describe("computeEnvelopeDimensions", () => {
  it("FALSIFIER: street on the south of a 100 x 200 lot with 30/25/10 setbacks gives 80 x 145 ft, front edge east, facade facing south", () => {
    const { dims } = run(100, 200, "south");
    expect(dims).not.toBeNull();
    expect(dims!.maxWidthFt).toBeGreaterThan(79.5);
    expect(dims!.maxWidthFt).toBeLessThanOrEqual(80.1);
    expect(dims!.maxDepthFt).toBeGreaterThan(144.5);
    expect(dims!.maxDepthFt).toBeLessThanOrEqual(145.1);
    expect(dims!.frontEdgeBearingDeg).toBeCloseTo(90, 0);
    expect(dims!.frontFacingBearingDeg).toBeCloseTo(180, 0);
    expect(dims!.basis).toBe("modelled from setbacks");
    expect(dims!.status).toBe("modelled");
    // contract: facing bearing is the front edge bearing plus a quarter turn
    expect((dims!.frontEdgeBearingDeg + 90) % 360).toBeCloseTo(dims!.frontFacingBearingDeg, 5);
  });

  it("the polygon is in the front-aligned frame: origin at the front-left extreme, all coordinates non-negative, counter-clockwise", () => {
    const { dims } = run(100, 200, "south");
    const poly = dims!.polygonFt;
    expect(poly.length).toBeGreaterThanOrEqual(4);
    expect(poly[0]).toEqual([0, 0]);
    for (const [x, y] of poly) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
    }
    const xs = poly.map((p) => p[0]);
    const ys = poly.map((p) => p[1]);
    expect(Math.max(...xs)).toBeCloseTo(80, 0);
    expect(Math.max(...ys)).toBeCloseTo(145, 0);
    let a2 = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      a2 += p[0] * q[1] - q[0] * p[1];
    }
    expect(a2).toBeGreaterThan(0);
  });

  it("turns with the street: a street on the north gives the same 80 x 145 but a front edge bearing west and a facade facing north", () => {
    const { dims } = run(100, 200, "north");
    expect(dims!.maxWidthFt).toBeCloseTo(80, 0);
    expect(dims!.maxDepthFt).toBeCloseTo(145, 0);
    expect(dims!.frontEdgeBearingDeg).toBeCloseTo(270, 0);
    expect(dims!.frontFacingBearingDeg).toBeCloseTo(0, 0);
  });

  it("width runs ALONG the street: a street on the east of a 100 wide by 200 long lot gives 180 wide by 45 deep", () => {
    const { dims } = run(100, 200, "east");
    expect(dims!.maxWidthFt).toBeCloseTo(180, 0);
    expect(dims!.maxDepthFt).toBeCloseTo(45, 0);
    expect(dims!.frontEdgeBearingDeg).toBeCloseTo(0, 0);
    expect(dims!.frontFacingBearingDeg).toBeCloseTo(90, 0);
  });

  it("never states a figure when the front edge came from lot shape alone or a geocoded point (orientation is a guess)", () => {
    const { labeling, ring, envelopeRing } = run(100, 200, null);
    expect(labeling.signal).toBe("shape");
    expect(computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing, labeling })).toBeNull();
    expect(computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing, labeling: { ...labeling, signal: "point" } })).toBeNull();
  });

  it("carries no area figure", () => {
    const { dims } = run(100, 200, "south");
    expect(JSON.stringify(dims)).not.toMatch(/area/i);
  });

  it("returns null for an unusable envelope ring", () => {
    const { ring, labeling } = run(100, 200, "south");
    expect(computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing: [[0, 0], [1, 1]], labeling })).toBeNull();
  });
});

describe("largestInscribedRect", () => {
  it("an L shape picks the larger arm, wholly inside", () => {
    const r = largestInscribedRect([[0, 0], [100, 0], [100, 30], [40, 30], [40, 100], [0, 100]])!;
    expect(r.x1 - r.x0).toBeCloseTo(40, 0);
    expect(r.y1 - r.y0).toBeCloseTo(100, 0);
  });
  it("a trapezoid is bounded by its slanted sides (about 60 x 50, area within 1% of exact), not its bounding box", () => {
    const r = largestInscribedRect([[0, 0], [100, 0], [80, 50], [20, 50]])!;
    expect(r.x1 - r.x0).toBeGreaterThan(59);
    expect(r.x1 - r.x0).toBeLessThanOrEqual(61);
    expect(r.y1 - r.y0).toBeGreaterThan(49);
  });
  it("a U shape does not bridge the notch", () => {
    const r = largestInscribedRect([[0, 0], [90, 0], [90, 100], [60, 100], [60, 30], [30, 30], [30, 100], [0, 100]])!;
    // best is the 90 x 30 base or a 30 x 100 arm; never a rectangle that spans the notch above y=30
    const spansNotch = r.x0 < 30 && r.x1 > 60 && r.y1 > 30.01;
    expect(spansNotch).toBe(false);
  });
});
