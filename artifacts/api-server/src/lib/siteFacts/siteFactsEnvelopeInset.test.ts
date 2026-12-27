import { describe, expect, it } from "vitest";

import type { OneDoorFact, OneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import { buildSiteFacts, type Field } from "./build";
import { validateSiteFacts } from "./fieldList";
import type { LonLat } from "./geometry";

/**
 * The two fields site-facts/1 used to mark not_on_record (12-23): the setback INSET polygon (and the envelope dimensions
 * measured on it) and the STREET-TIED lot dimensions. Synthetic lots only; areas are hand calculations in square feet,
 * checked to 0.1. Every lot is drawn in east/north international feet about its placement point on the WGS84 ellipsoid,
 * the document's own frame.
 */
const R = 6_378_137;
const LON0 = -98.2;
const LAT0 = 30.5;
const FT = 0.3048;
const E2 = 0.006694379990141316;
const sinL = Math.sin((LAT0 * Math.PI) / 180);
const W = 1 - E2 * sinL * sinL;
const RM = (R * (1 - E2)) / Math.pow(W, 1.5);
const RN = R / Math.sqrt(W);
const lonlatFt = (x: number, y: number): LonLat => [LON0 + (((x * FT) / (RN * Math.cos((LAT0 * Math.PI) / 180))) * 180) / Math.PI, LAT0 + (((y * FT) / RM) * 180) / Math.PI];

const SRC = { adapter: "fixture", vintage: "2026", asOf: "2026-12-01T00:00:00Z" };
const fact = (state: OneDoorFact["state"], value?: unknown, extra: Partial<OneDoorFact> = {}): OneDoorFact => ({
  state,
  ...(state === "value" ? { value } : {}),
  words: state === "value" ? "" : "Not on the county record",
  source: SRC,
  ...extra,
});
const V = (value: unknown) => fact("value", value);

type Pt = [number, number];
const OFF: Pt = [1234.5, -987.25];
const shoelace = (pts: readonly Pt[]) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
};

function atoms(pts: Pt[], roles: Array<string | null>, roads: Array<string | null>, setback: Array<number | null>) {
  return pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    return {
      entityId: `48021:90001:boundary:${i}`,
      entityType: "property-boundary-edge",
      edgeIndex: i,
      role: roles[i] ?? null,
      adjacencyKind: roles[i] === "front" ? "ROW" : "neighbor-parcel",
      facingRoad: roads[i] ? { roadNodeId: roads[i], classification: "local", provenance: "fixture", osmHighwayTag: null } : null,
      frontBasis: roles[i] === "front" ? "street-centreline" : null,
      setback: setback[i] === null || setback[i] === undefined ? null : { feet: setback[i], provenance: "fixture-table" },
      interior: { ringCcw: true, centroidInside: true, inwardNormal: null, edgeEndpoints: [[a[0] * FT + OFF[0], a[1] * FT + OFF[1]], [b[0] * FT + OFF[0], b[1] * FT + OFF[1]]] },
      propertyLineTags: { bearing: null, distanceFeet: null, provenance: null },
      status: "active",
    };
  });
}

type Lot = { pts: Pt[]; roles: Array<string | null>; roads: Array<string | null> };
const RECT: Lot = { pts: [[-50, -100], [50, -100], [50, 100], [-50, 100]], roles: ["front", "side", "rear", "side"], roads: ["road:1", null, null, null] };

function record(lot: Lot, over: Record<string, OneDoorFact | undefined> = {}): OneDoorRecord {
  const ring = lot.pts.map(([x, y]) => lonlatFt(x, y));
  const facts: Record<string, OneDoorFact> = {
    situsAddress: V("100 EXAMPLE ST"),
    countyName: V("Example County"),
    parcelGeometry: V({ geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] }, placementPoint: { lng: LON0, lat: LAT0 }, partCount: 1 }),
    lotArea: V({ sqft: shoelace(lot.pts), acres: 1, method: "parcel-shape", display: "x" }),
    lotDimensions: V({ shortSideFt: 100, longSideFt: 200, rectangularity: 1, irregular: false, partCount: 1, method: "parcel-shape-bounding-rectangle" }),
    setbackFrontFt: V(25),
    setbackSideFt: V(7.5),
    setbackRearFt: V(10),
    setbackCornerFt: V(15),
    buildableAreaSqFt: V(14000),
    envelopeBasis: V("setbacks"),
    boundaryEdges: V(atoms(lot.pts, lot.roles, lot.roads, lot.roles.map(() => null))),
    zoningDistrict: V("R-1"),
    ...over,
  };
  for (const k of Object.keys(facts)) if (facts[k] === undefined) delete facts[k];
  return { parcelNodeId: "48021:90001", countyFips: "48021", mode: "on", readAt: "2026-12-23T00:00:00Z", facts };
}

/** What the door serves as facts.envelopeInset for a hand-drawn inset polygon (local ft, CCW). */
function insetFact(poly: Pt[], over: Record<string, unknown> = {}): OneDoorFact {
  return V({
    ring: poly.map(([x, y]) => lonlatFt(x, y)),
    areaSqFt: shoelace(poly),
    parcelAreaSqFt: 20000,
    referencePoint: { lng: LON0, lat: LAT0 },
    perSegmentInsetFt: [25, 7.5, 10, 7.5],
    segmentLabels: ["front", "side", "rear", "side"],
    sideSetbacksFt: { front: 25, rear: 10, side: 7.5, streetSide: null },
    flattenedConditionalSides: [],
    method: "x",
    frame: "y",
    ...over,
  });
}
// the 100 x 200 lot with front 25 (south), sides 7.5, rear 10 (north): x in [-42.5, 42.5], y in [-75, 90]
const INSET_RECT: Pt[] = [[-42.5, -75], [42.5, -75], [42.5, 90], [-42.5, 90]];

const NOW = () => new Date("2026-12-23T12:00:00Z");
const build = (r: OneDoorRecord) => buildSiteFacts(r, { now: NOW });
const F = (doc: ReturnType<typeof build>, k: string) => doc.facts[k as keyof typeof doc.facts] as Field<any>;

describe("envelopePolygon and envelopeDimensions with setbacks on record", () => {
  const doc = build(record(RECT, { envelopeInset: insetFact(INSET_RECT) }));
  const env = F(doc, "envelopePolygon");

  it("serves the inset polygon, derived, in the document's frame, with its area to 0.1 sq ft", () => {
    expect(env.status).toBe("derived");
    expect(env.value.ring).toHaveLength(4);
    expect(env.value.winding).toBe("ccw");
    expect(env.value.closed).toBe(false);
    expect(Math.abs(env.value.areaSqFt - 14025)).toBeLessThan(0.1);
    expect(Math.abs(shoelace(env.value.localFt) - 14025)).toBeLessThan(0.1);
    const xs = env.value.localFt.map((p: Pt) => p[0]);
    const ys = env.value.localFt.map((p: Pt) => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((n) => Math.round(n * 10) / 10)).toEqual([-42.5, 42.5, -75, 90]);
    expect(env.value.sameAs).toBeNull();
    expect(env.value.sideSetbacksFt).toEqual({ front: 25, rear: 10, side: 7.5, streetSide: null });
    expect(env.method).toMatch(/largest-branch/);
    expect(env.method).toMatch(/ellipsoid/);
  });

  it("the basis is 'setbacks' and the buildable area IS the polygon's area (one area), not the door's spherical-frame 14000", () => {
    expect(F(doc, "envelopeBasis").value).toMatchObject({ basis: "setbacks" });
    const b = F(doc, "buildableAreaSqFt");
    expect(b.status).toBe("derived");
    expect(b.value).toBe(env.value.areaSqFt);
    expect(Math.abs(b.value - 14025)).toBeLessThan(0.1);
    expect(b.method).toMatch(/envelopePolygon/);
    expect(b.method).toMatch(/14000/);
  });

  it("without a polygon the door's buildable area is served and the method says why", () => {
    const d = build(record(RECT));
    const b = F(d, "buildableAreaSqFt");
    expect(b).toMatchObject({ value: 14000, status: "on_record" });
    expect(b.method).toMatch(/spherical frame/);
    expect(b.method).toMatch(/no setback inset polygon/);
  });

  it("states width along the front and depth square to it for the inset polygon: 85 x 165, bearing 90", () => {
    const d = F(doc, "envelopeDimensions");
    expect(d.status).toBe("derived");
    expect(Math.abs(d.value.widthAlongFrontFt - 85)).toBeLessThan(0.1);
    expect(Math.abs(d.value.depthFromFrontFt - 165)).toBeLessThan(0.1);
    expect(d.value.frontEdgeBearingDeg).toBeCloseTo(90, 1);
    expect(d.value.fillRatio).toBeCloseTo(1, 3);
    expect(d.method).toMatch(/setback inset polygon/);
  });

  it("a conditional front is the largest branch: front 40 -> 85 x 150 = 12750 sq ft, and the polygon says which side it flattened", () => {
    const cond = V({
      kind: "conditional",
      branches: [
        { condition: "2 stories or fewer", label: "Low", citation: "x", front: { value: 25, text: "25 ft" } },
        { condition: "height over 35 ft", label: "Tall", citation: "y", front: { value: 40, text: "40 ft" } },
      ],
    });
    const poly: Pt[] = [[-42.5, -60], [42.5, -60], [42.5, 90], [-42.5, 90]];
    const d = build(record(RECT, { setbackFrontFt: cond, envelopeInset: insetFact(poly, { sideSetbacksFt: { front: 40, rear: 10, side: 7.5, streetSide: null }, flattenedConditionalSides: ["front"] }) }));
    const e = F(d, "envelopePolygon");
    expect(e.status).toBe("derived");
    expect(Math.abs(shoelace(e.value.localFt) - 12750)).toBeLessThan(0.1);
    expect(e.value.conditionalSidesFlattened).toEqual(["front"]);
    expect((d.facts.setbacksPerSideFt as Record<string, any>).front).toMatchObject({ value: 40, conditional: true });
  });

  it("an L-shaped envelope: area 4716 sq ft and bounding extents 88 x 82 with a fill ratio under 1", () => {
    // L lot (0,0) (100,0) (100,50) (50,50) (50,100) (0,100); its inset by 10 / 6 / 8 / 6 / 8 / 6 as drawn by hand
    const L: Lot = { pts: [[0, 0], [100, 0], [100, 50], [50, 50], [50, 100], [0, 100]], roles: ["front", "side", "rear", "side", "rear", "side"], roads: ["road:1", null, null, null, null, null] };
    const inset: Pt[] = [[6, 10], [94, 10], [94, 42], [44, 42], [44, 92], [6, 92]];
    const d = build(record(L, { envelopeInset: insetFact(inset, { sideSetbacksFt: { front: 25, rear: 10, side: 7.5, streetSide: null } }) }));
    const e = F(d, "envelopePolygon");
    expect(Math.abs(shoelace(e.value.localFt) - 4716)).toBeLessThan(0.1);
    const dim = F(d, "envelopeDimensions");
    expect(Math.abs(dim.value.widthAlongFrontFt - 88)).toBeLessThan(0.1);
    expect(Math.abs(dim.value.depthFromFrontFt - 82)).toBeLessThan(0.1);
    expect(dim.value.fillRatio).toBeCloseTo(4716 / (88 * 82), 3);
  });

  it("setbacks larger than the lot: the door's held reason is the document's reason; no polygon, null never 0", () => {
    const held = fact("held", undefined, { words: "The setbacks consume the lot: what remains is empty.", detail: { code: "setbacks-consume-lot", reason: "The setbacks consume the lot: what remains is empty." } });
    const d = build(record(RECT, { envelopeInset: held }));
    const e = F(d, "envelopePolygon");
    expect(e).toMatchObject({ status: "not_on_record", value: null });
    expect(e.reason).toMatch(/consume the lot/);
    expect(e.reason).toMatch(/setbacks-consume-lot/);
    expect(F(d, "envelopeDimensions")).toMatchObject({ status: "not_on_record", value: null });
    expect(d.gaps.find((g) => g.field === "envelopePolygon")?.wouldComeFrom).toMatch(/envelopeInset/);
  });

  it("an older door that carries no envelopeInset leaves the polygon and dimensions not_on_record with the reason", () => {
    const d = build(record(RECT));
    expect(F(d, "envelopePolygon")).toMatchObject({ status: "not_on_record", value: null });
    expect(F(d, "envelopePolygon").reason).toMatch(/no envelopeInset fact/);
    expect(F(d, "envelopeDimensions")).toMatchObject({ status: "not_on_record", value: null });
    expect(F(d, "buildableAreaSqFt")).toMatchObject({ value: 14000, status: "on_record" });
  });

  it("no basis on the record: the polygon is not stated even if an envelopeInset is carried", () => {
    const d = build(record(RECT, { envelopeBasis: undefined, envelopeInset: insetFact(INSET_RECT) }));
    expect(F(d, "envelopePolygon").status).toBe("not_on_record");
  });

  it("a door that used a side number the document does not state is refused, not served", () => {
    const d = build(record(RECT, { envelopeInset: insetFact(INSET_RECT, { sideSetbacksFt: { front: 30, rear: 10, side: 7.5, streetSide: null } }) }));
    const e = F(d, "envelopePolygon");
    expect(e.status).toBe("not_on_record");
    expect(e.reason).toMatch(/front setback of 30 ft/);
  });

  it("a door area that does not match its own ring is refused", () => {
    const d = build(record(RECT, { envelopeInset: insetFact(INSET_RECT, { areaSqFt: 14100 }) }));
    expect(F(d, "envelopePolygon").status).toBe("not_on_record");
  });

  it("a malformed ring is refused", () => {
    const d = build(record(RECT, { envelopeInset: V({ ring: [[1, 2], [3, 4]], areaSqFt: 1, sideSetbacksFt: {} }) }));
    expect(F(d, "envelopePolygon").status).toBe("not_on_record");
  });

  it("the whole-lot envelope is unchanged: the outline itself, still in seg order", () => {
    const d = build(record(RECT, { envelopeBasis: V("whole_lot_no_setbacks_on_record"), envelopeInset: insetFact(INSET_RECT) }));
    const e = F(d, "envelopePolygon");
    expect(e.value.sameAs).toBe("parcelPolygon");
    expect(e.value.localFt).toEqual(F(d, "parcelPolygonLocalFt").value.ring);
  });

  it("the document keeps its fixed field list and validates", () => {
    expect(validateSiteFacts(doc)).toEqual({ ok: true });
    expect(Object.keys(doc).sort()).toEqual(["canonicalization", "doorMode", "facts", "followUps", "gaps", "parcelId", "retrievedAt", "schema", "sha256", "units"]);
    expect(doc.followUps.join(" ")).not.toMatch(/inset polygon/);
  });
});

describe("lotDimensions.streetTied: frontage along the front edge and depth square to it", () => {
  const tied = (d: ReturnType<typeof build>) => (F(d, "lotDimensions").value as Record<string, Field<any>>).streetTied;

  it("a rectangle: frontage 100, depth 200, bearing 90; the shape rectangle beside it is untouched", () => {
    const d = build(record(RECT));
    const ld = F(d, "lotDimensions");
    expect(ld.status).toBe("derived");
    expect(ld.value.shortSideFt).toBeCloseTo(100, 1);
    expect(ld.value.longSideFt).toBeCloseTo(200, 1);
    const t = tied(d);
    expect(t.status).toBe("derived");
    expect(Math.abs(t.value.frontageWidthFt - 100)).toBeLessThan(0.1);
    expect(Math.abs(t.value.depthSquareToFrontFt - 200)).toBeLessThan(0.1);
    expect(t.value.frontEdgeBearingDeg).toBeCloseTo(90, 1);
    expect(t.value.frontEdge).toBe(0);
    expect(t.value.roadNodeId).toBe("road:1");
    expect(t.value.frontBasis).toBe("street-centreline");
    expect(t.value.fillRatio).toBeCloseTo(1, 3);
    expect(t.method).toMatch(/single front edge/);
    expect(d.gaps.some((g) => g.field === "lotDimensions.streetTied")).toBe(false);
  });

  it("a front that runs north to south reads a bearing of 0 or 180, and the depth is still square to it", () => {
    // the same 100 x 200 lot, front on the EAST edge (running north): ring CCW from the south-east corner
    const east: Lot = { pts: [[50, -100], [50, 100], [-50, 100], [-50, -100]], roles: ["front", "side", "rear", "side"], roads: ["road:1", null, null, null] };
    const t = tied(build(record(east)));
    expect(t.status).toBe("derived");
    expect(Math.abs(t.value.frontageWidthFt - 200)).toBeLessThan(0.1);
    expect(Math.abs(t.value.depthSquareToFrontFt - 100)).toBeLessThan(0.1);
    expect(t.value.frontEdgeBearingDeg).toBeCloseTo(0, 1);
  });

  it("a flag lot: the frontage is the 30 ft pole end, the depth 200, and the widest extent along the front is the 100 ft body", () => {
    const flag: Lot = {
      pts: [[-15, -100], [15, -100], [15, 0], [50, 0], [50, 100], [-50, 100], [-50, 0], [-15, 0]],
      roles: ["front", "side", "side", "side", "rear", "side", "side", "side"],
      roads: ["road:1", null, null, null, null, null, null, null],
    };
    const t = tied(build(record(flag)));
    expect(t.status).toBe("derived");
    expect(Math.abs(t.value.frontageWidthFt - 30)).toBeLessThan(0.1);
    expect(Math.abs(t.value.depthSquareToFrontFt - 200)).toBeLessThan(0.1);
    expect(Math.abs(t.value.lotExtentAlongFrontFt - 100)).toBeLessThan(0.1);
    expect(t.value.fillRatio).toBeCloseTo(shoelace(flag.pts) / (100 * 200), 3);
  });

  it("a corner lot with ONE front and a street side: the frontage is the front edge, not the street side", () => {
    const corner: Lot = { pts: RECT.pts, roles: ["front", "side_corner", "rear", "side"], roads: ["road:1", "road:2", null, null] };
    const t = tied(build(record(corner)));
    expect(t.status).toBe("derived");
    expect(Math.abs(t.value.frontageWidthFt - 100)).toBeLessThan(0.1);
  });

  it("two fronts (a through lot): not_on_record, in the same words as envelopeDimensions, and listed as a gap", () => {
    const through: Lot = { pts: RECT.pts, roles: ["front", "side", "front", "side"], roads: ["road:1", null, "road:2", null] };
    const d = build(record(through, { envelopeInset: insetFact(INSET_RECT) }));
    const t = tied(d);
    expect(t).toMatchObject({ status: "not_on_record", value: null });
    expect(t.reason).toBe("More than one front edge: width and depth are not stated for an ambiguous front.");
    expect(F(d, "envelopeDimensions").reason).toBe(t.reason);
    expect(d.gaps.find((g) => g.field === "lotDimensions.streetTied")?.reason).toBe(t.reason);
    // the shape rectangle itself is still served
    expect(F(d, "lotDimensions").status).toBe("derived");
  });

  it("no front edge labelled: not_on_record, never the shortest edge", () => {
    const none: Lot = { pts: RECT.pts, roles: ["side", "side", "rear", "side"], roads: [null, null, null, null] };
    const t = tied(build(record(none)));
    expect(t).toMatchObject({ status: "not_on_record", value: null });
    expect(t.reason).toBe("No front edge, so no front frame: width and depth are not stated.");
  });

  it("no boundary edges on the record: not_on_record", () => {
    const t = tied(build(record(RECT, { boundaryEdges: undefined })));
    expect(t).toMatchObject({ status: "not_on_record", value: null });
  });

  it("a front that cannot be tied to the outline: not_on_record with the tie reason, no guess", () => {
    const edges = atoms(RECT.pts, RECT.roles, RECT.roads, [null, null, null, null]).map((a) => ({ ...a, interior: { ...a.interior, edgeEndpoints: a.interior.edgeEndpoints.map(([x, y]) => [x + 500, y + 300]) } }));
    const edges2 = edges.map((a, i) => (i === 0 ? { ...a, interior: { ...a.interior, edgeEndpoints: [[a.interior.edgeEndpoints[0]![0]! + 90, a.interior.edgeEndpoints[0]![1]!], a.interior.edgeEndpoints[1]!] } } : a));
    const t = tied(build(record(RECT, { boundaryEdges: V(edges2) })));
    expect(t).toMatchObject({ status: "not_on_record", value: null });
    expect(String(t.reason)).toMatch(/outline|tolerance|vertices/);
  });

  it("a curved frontage chorded into several atoms is ONE front: frontage is the chord, the edge length is longer", () => {
    // south edge bowed outward into 3 chords (the bow is 6 ft deep) on a 100 ft wide lot
    const bow: Lot = {
      pts: [[-50, -100], [-20, -106], [20, -106], [50, -100], [50, 100], [-50, 100]],
      roles: ["front", "front", "front", "side", "rear", "side"],
      roads: ["road:1", "road:1", "road:1", null, null, null],
    };
    const t = tied(build(record(bow)));
    expect(t.status).toBe("derived");
    expect(Math.abs(t.value.frontageWidthFt - 100)).toBeLessThan(0.1);
    expect(t.value.frontEdgeLengthAlongEdgeFt).toBeGreaterThan(t.value.frontageWidthFt);
    expect(Math.abs(t.value.frontEdgeLengthAlongEdgeFt - (Math.hypot(30, 6) * 2 + 40))).toBeLessThan(0.1);
  });

  it("no outline: the shape dimensions fall back to the door's and the street-tied part says why it is absent", () => {
    const d = build(record(RECT, { parcelGeometry: undefined }));
    const t = tied(d);
    expect(t).toMatchObject({ status: "not_on_record", value: null });
    expect(t.reason).toMatch(/No parcel outline/);
  });

  it("door mode off keeps the fixed list with every field not_on_record (no streetTied key invented)", () => {
    const r = { ...record(RECT), mode: "off" as const };
    const d = build(r);
    expect(F(d, "lotDimensions")).toMatchObject({ status: "not_on_record", value: null });
    expect(validateSiteFacts(d)).toEqual({ ok: true });
  });
});
