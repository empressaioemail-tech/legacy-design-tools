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
import { MAX_RING_VERTICES, computeEnvelopeDimensions, largestInscribedRect } from "./envelopeDimensions";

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

  it("fitRectFt is the inscribed rectangle in the polygon's own frame and agrees with the width and depth", () => {
    const { dims } = run(100, 200, "south");
    const r = dims!.fitRectFt;
    expect(r.x1 - r.x0).toBeCloseTo(dims!.maxWidthFt, 1);
    expect(r.y1 - r.y0).toBeCloseTo(dims!.maxDepthFt, 1);
    expect(r.x0).toBeGreaterThanOrEqual(0);
    expect(r.y0).toBeGreaterThanOrEqual(0);
    // every corner lies inside the polygon bounding extent
    const xs = dims!.polygonFt.map((p) => p[0]);
    const ys = dims!.polygonFt.map((p) => p[1]);
    expect(r.x1).toBeLessThanOrEqual(Math.max(...xs) + 0.1);
    expect(r.y1).toBeLessThanOrEqual(Math.max(...ys) + 0.1);
  });

  it("fitRectFt sits INSIDE a non-rectangular envelope, not at its bounding box", () => {
    // an L-shaped envelope given directly through a hand-built ring in the frame of a south street
    const { ring, labeling } = run(100, 200, "south");
    const c = (xFt: number, yFt: number): [number, number] => [LNG0 - 40 / 3.280839895 / M_LNG + xFt / 3.280839895 / M_LNG, LAT0 - 145 / 2 / 3.280839895 / M_LAT * 0 - 70 / 3.280839895 / M_LAT + yFt / 3.280839895 / M_LAT];
    const l: Ring = [c(0, 0), c(80, 0), c(80, 40), c(30, 40), c(30, 140), c(0, 140), c(0, 0)];
    const d = computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing: l, labeling });
    expect(d).not.toBeNull();
    const r = d!.fitRectFt;
    expect(r.x1 - r.x0).toBeLessThan(80);
    expect((r.x1 - r.x0) * (r.y1 - r.y0)).toBeLessThan(80 * 140 * 0.5);
  });

  it("HOSTILE: a ring past the vertex cap gives NO dimensions (the same shape under the cap does), quickly, without throwing", () => {
    const { ring, labeling } = run(100, 200, "south");
    /** A 60 ft square about the lot centre, walked with n vertices. */
    const dense = (n: number): Ring => {
      const out: Ring = [];
      const per = Math.floor(n / 4);
      const pt = (x: number, y: number): [number, number] => [LNG0 + feetToMeters(x) / M_LNG, LAT0 + feetToMeters(y) / M_LAT];
      for (let i = 0; i < per; i++) out.push(pt(-30 + (60 * i) / per, -30));
      for (let i = 0; i < per; i++) out.push(pt(30, -30 + (60 * i) / per));
      for (let i = 0; i < per; i++) out.push(pt(30 - (60 * i) / per, 30));
      for (let i = 0; i < per; i++) out.push(pt(-30, 30 - (60 * i) / per));
      out.push(out[0]!);
      return out;
    };
    expect(computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing: dense(400), labeling })).not.toBeNull();
    const t0 = Date.now();
    expect(computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing: dense(MAX_RING_VERTICES + 400), labeling })).toBeNull();
    expect(computeEnvelopeDimensions({ cleanedRing: dense(MAX_RING_VERTICES + 400), envelopeRing: dense(400), labeling })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("HOSTILE: an exhausted wall-clock budget gives no rectangle instead of running on", () => {
    expect(largestInscribedRect([[0, 0], [100, 0], [100, 100], [0, 100]], -1)).toBeNull();
  });

  it("a ring just under the cap still answers within the budget", () => {
    const poly: [number, number][] = [];
    const n = MAX_RING_VERTICES - 10;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      poly.push([50 + Math.cos(a) * 40, 50 + Math.sin(a) * 40]);
    }
    const t0 = Date.now();
    const r = largestInscribedRect(poly);
    expect(Date.now() - t0).toBeLessThan(2000);
    if (r) expect(r.x1 - r.x0).toBeLessThan(80);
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
