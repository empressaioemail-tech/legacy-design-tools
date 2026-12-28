import { afterEach, describe, expect, it } from "vitest";

import { resetOneDoorModeMemoryForTests, setOneDoorFetcherForTests, type OneDoorFact, type OneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import { buildSiteFacts, CONDITIONAL_FLATTEN_METHOD, tidyReason, type Field, type SiteFactsDocument } from "./build";
import { canonicalJson, siteFactsSha256 } from "./canonical";
import { SITE_FACTS_ALWAYS_NOT_ON_RECORD, SITE_FACTS_FIELD_NAMES, validateSiteFacts } from "./fieldList";
import { matchEdgesToRing, type LonLat } from "./geometry";
import { readSiteFacts } from "./serve";
import { setOneDoorLiveFetcherForTests, type OneDoorGroundElevationResult, type OneDoorLiveFactsResult } from "../oneDoor/oneDoorLiveFacts";

// ---------------------------------------------------------------------------
// Fixtures: a synthetic 100 ft x 200 ft lot. No real owner, address or parcel.
// ---------------------------------------------------------------------------
const R = 6_378_137;
const LON0 = -98.2;
const LAT0 = 30.5;
const M = 0.3048;
// WGS84 ellipsoid: a 100 x 200 ft fixture is 100 x 200 ft on the ellipsoid (the builder's frame), not on a sphere.
const E2 = 0.006694379990141316;
const sinL = Math.sin((LAT0 * Math.PI) / 180);
const W = 1 - E2 * sinL * sinL;
const RADIUS_M = (R * (1 - E2)) / Math.pow(W, 1.5);
const RADIUS_N = R / Math.sqrt(W);
const lonlat = (xm: number, ym: number): LonLat => [LON0 + ((xm / (RADIUS_N * Math.cos((LAT0 * Math.PI) / 180))) * 180) / Math.PI, LAT0 + ((ym / RADIUS_M) * 180) / Math.PI];

const SRC = { adapter: "fixture", vintage: "2026", asOf: "2026-12-01T00:00:00Z" };
const fact = (state: OneDoorFact["state"], value?: unknown, extra: Partial<OneDoorFact> = {}): OneDoorFact => ({
  state,
  ...(state === "value" ? { value } : {}),
  words: state === "value" ? "" : "Not on the county record",
  source: SRC,
  ...extra,
});
const V = (value: unknown) => fact("value", value);

/** Counter-clockwise 100 x 200 ft rectangle, centred on the placement point. Corner 0 is south-west. */
const w = 50 * M;
const h = 100 * M;
const CORNERS_M: Array<[number, number]> = [[-w, -h], [w, -h], [w, h], [-w, h]];
const RING_CCW: LonLat[] = CORNERS_M.map(([x, y]) => lonlat(x, y));
const closed = (r: LonLat[]) => [...r, r[0]!];

function geometryFact(ring: LonLat[] = RING_CCW): OneDoorFact {
  return V({
    geometry: { type: "Polygon", coordinates: [closed(ring)] },
    placementPoint: { lng: LON0, lat: LAT0 },
    partCount: 1,
    areaSqM: 100 * M * 200 * M,
  });
}

/** Edge atoms in their OWN frame (origin offset from the ring's), same four corners. */
const OFF: [number, number] = [1234.5, -987.25];
function edgeAtom(i: number, role: string | null, road: string | null, setbackFeet: number | null) {
  const a = CORNERS_M[i]!;
  const b = CORNERS_M[(i + 1) % 4]!;
  return {
    entityId: `48021:90001:boundary:${i}`,
    entityType: "property-boundary-edge",
    edgeIndex: i,
    role,
    adjacencyKind: role === "front" ? "ROW" : "neighbor-parcel",
    facingRoad: road ? { roadNodeId: road, classification: "local", provenance: "fixture", osmHighwayTag: null } : null,
    frontBasis: role === "front" ? "street-centreline" : null,
    setback: setbackFeet === null ? null : { feet: setbackFeet, provenance: "fixture-table" },
    interior: { ringCcw: true, centroidInside: true, inwardNormal: null, edgeEndpoints: [[a[0] + OFF[0], a[1] + OFF[1]], [b[0] + OFF[0], b[1] + OFF[1]]] },
    propertyLineTags: { bearing: null, distanceFeet: null, provenance: null },
    status: "active",
  };
}
const EDGES = (setback: number | null = null) => [edgeAtom(0, "front", "road:1", setback), edgeAtom(1, "side", null, setback), edgeAtom(2, "rear", null, setback), edgeAtom(3, "side", null, setback)];

const WHOLE_LOT_WORDS = "No setbacks are on record for this parcel; the envelope is the whole lot.";

function record(over: Record<string, OneDoorFact | undefined> = {}): OneDoorRecord {
  const facts: Record<string, OneDoorFact> = {
    situsAddress: V("100 EXAMPLE ST"),
    situsCity: V("EXAMPLETOWN"),
    situsState: V("TX"),
    situsZip: V("78000"),
    countyName: V("Example County"),
    parcelGeometry: geometryFact(),
    lotArea: V({ sqft: 20000, acres: 0.4591, method: "parcel-shape", display: "0.46 acres" }),
    lotDimensions: V({ shortSideFt: 100, longSideFt: 200, rectangularity: 1, irregular: false, partCount: 1, method: "parcel-shape-bounding-rectangle" }),
    setbackFrontFt: fact("held", undefined, { detail: { code: "SETBACK_TABLE_ABSENT" } }),
    setbackSideFt: fact("held", undefined, { detail: { code: "SETBACK_TABLE_ABSENT" } }),
    setbackRearFt: fact("held", undefined, { detail: { code: "SETBACK_TABLE_ABSENT" } }),
    setbackCornerFt: fact("held", undefined, { detail: { code: "SETBACK_TABLE_ABSENT" } }),
    buildableAreaSqFt: V(20000),
    envelopeBasis: V("whole_lot_no_setbacks_on_record"),
    boundaryEdges: V(EDGES()),
    zoningDistrict: V("R-1"),
    cityLimits: V("Exampletown"),
    flood: V([{ zone: "X", subtype: "AREA OF MINIMAL FLOOD HAZARD", isSfha: false, floodway: false, bfe: null, areaShare: 1, overlap: "single" }]),
    ...over,
  };
  for (const k of Object.keys(facts)) if (facts[k] === undefined) delete facts[k];
  return { parcelNodeId: "48021:90001", countyFips: "48021", mode: "on", readAt: "2026-12-23T00:00:00Z", facts };
}

const NOW = () => new Date("2026-12-23T12:00:00Z");
const build = (r: OneDoorRecord) => buildSiteFacts(r, { now: NOW });
const F = (doc: ReturnType<typeof build>, k: string) => doc.facts[k as keyof typeof doc.facts] as Field<any>;

/** Every leaf field in a document: a not_on_record leaf must carry null, never 0. */
function leaves(node: unknown, path: string, out: Array<[string, Record<string, any>]>) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((n, i) => leaves(n, `${path}[${i}]`, out));
    return;
  }
  const rec = node as Record<string, any>;
  if (typeof rec.status === "string" && "value" in rec) out.push([path, rec]);
  for (const [k, v] of Object.entries(rec)) leaves(v, `${path}.${k}`, out);
}

afterEach(() => {
  setOneDoorLiveFetcherForTests(null);
  setOneDoorFetcherForTests(null);
  resetOneDoorModeMemoryForTests();
});

describe("site-facts/1 document shape", () => {
  it("carries exactly the fixed field list, validates, and rejects a field outside it", () => {
    const doc = build(record());
    expect(doc.schema).toBe("site-facts/1");
    expect(Object.keys(doc.facts).sort()).toEqual([...SITE_FACTS_FIELD_NAMES].sort());
    expect(validateSiteFacts(doc)).toEqual({ ok: true });
    const extra = { ...doc, facts: { ...doc.facts, invented: { value: 1, status: "on_record" } } };
    const v = validateSiteFacts(extra);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.problems).toContain("unknown field: invented");
    expect(validateSiteFacts({ ...doc, surprise: 1 }).ok).toBe(false);
  });

  it("a not_on_record value is null, never 0, in every leaf (record with almost nothing on it)", () => {
    const bare = build({ parcelNodeId: "48021:90001", countyFips: "48021", mode: "on", readAt: null, facts: {} });
    const all: Array<[string, Record<string, any>]> = [];
    leaves(bare.facts, "facts", all);
    expect(all.length).toBeGreaterThan(30);
    for (const [path, leaf] of all) {
      if (leaf.status === "not_on_record") expect(leaf.value, path).toBeNull();
      expect(["on_record", "derived", "not_on_record"], path).toContain(leaf.status);
    }
    expect(validateSiteFacts(bare)).toEqual({ ok: true });
    const lot = F(bare, "lotAreaSqFt");
    expect(lot.status).toBe("not_on_record");
    expect(lot.value).toBeNull();
    expect(lot.reason).toMatch(/lotArea/);
  });

  it("c, phi and gamma are ALWAYS not_on_record, even when a soil fact carries keys of those names; so are the reserved environmental keys", () => {
    const doc = build(record({ soil: V({ c: 12, phi: 30, gamma: 18, cohesion: 5, frictionAngle: 28, unitWeight: 17, hydrologicSoilGroup: "C" }) }));
    for (const k of SITE_FACTS_ALWAYS_NOT_ON_RECORD) {
      expect(F(doc, k).status, k).toBe("not_on_record");
      expect(F(doc, k).value, k).toBeNull();
    }
    expect(F(doc, "soilCohesionC").reason).toMatch(/geotechnical report/);
  });

  it("lists every missing fact as a gap with where it would come from", () => {
    const doc = build(record());
    const names = doc.gaps.map((g) => g.field);
    expect(names).toContain("streetName");
    expect(names).toContain("ieccClimateZone");
    expect(names).toContain("statePlaneCrs");
    expect(names).toContain("setbacksPerSideFt.front");
    expect(doc.gaps.find((g) => g.field === "streetName")?.wouldComeFrom).toMatch(/Street names on the lot's boundary edges/);
    expect(doc.followUps.join(" ")).not.toMatch(/File form|State Plane/); // both are done: export_instrument file form (7.4) and statePlaneCrs (#691)
  });

  it("no reason ever carries a doubled period, whatever the door's own words end with", () => {
    const check = (d: SiteFactsDocument) => {
      const texts: string[] = [];
      const walk = (v: unknown) => {
        if (typeof v === "string") texts.push(v);
        else if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") Object.values(v).forEach(walk);
      };
      walk(d.gaps);
      for (const t of texts) expect(t, t).not.toMatch(/(?<!\.)\.\.(?!\.)/);
      return texts;
    };
    const texts = check(build(record()));
    expect(texts.join(" ")).toContain("Soil is a live-only fact on the record.");
    // the door's words end with a period, a period plus a space, or an ellipsis
    for (const words of ["Soil not loaded.", "Soil not loaded. ", "Soil not loaded..."]) {
      const d = build(record({ soil: fact("not-loaded", undefined, { words }) }));
      check(d);
    }
    expect(tidyReason("a.. b")).toBe("a. b");
    expect(tidyReason("ends here..")).toBe("ends here.");
    expect(tidyReason("keeps...an ellipsis")).toBe("keeps...an ellipsis");
  });
});

describe("canonical JSON and sha256", () => {
  it("writes sorted keys with no whitespace, keeps array order, drops undefined", () => {
    expect(canonicalJson({ b: 1, a: [3, 1, { z: null, y: "x" }], c: undefined })).toBe('{"a":[3,1,{"y":"x","z":null}],"b":1}');
    expect(canonicalJson({ n: -0 })).toBe('{"n":0}');
    expect(() => canonicalJson({ n: NaN })).toThrow();
  });

  it("the document's sha256 is the hash of its canonical JSON without the sha256 key, and is key-order stable", () => {
    const doc = build(record());
    expect(doc.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(siteFactsSha256(doc as any)).toBe(doc.sha256);
    const shuffled = Object.fromEntries(Object.entries(doc).reverse());
    expect(siteFactsSha256(shuffled)).toBe(doc.sha256);
    // a re-read of the same record at the same instant is the same document
    expect(build(record()).sha256).toBe(doc.sha256);
  });

  it("any changed fact changes the hash", () => {
    const a = build(record());
    const b = build(record({ zoningDistrict: V("R-2") }));
    expect(b.sha256).not.toBe(a.sha256);
  });
});

describe("whole-lot envelope (no setbacks on record)", () => {
  const doc = build(record());

  it("labels the basis, says it plainly, and never defaults a setback", () => {
    expect(F(doc, "envelopeBasis").value).toMatchObject({ basis: "whole_lot_no_setbacks_on_record", label: "Whole lot: no setbacks on record", words: WHOLE_LOT_WORDS });
    const sides = doc.facts.setbacksPerSideFt as Record<string, Field<number> & { conditional: boolean }>;
    expect(Object.keys(sides).sort()).toEqual(["front", "rear", "side", "streetSide"]);
    for (const s of Object.values(sides)) {
      expect(s.status).toBe("not_on_record");
      expect(s.value).toBeNull();
      expect(s.conditional).toBe(false);
    }
  });

  it("the envelope is the parcel outline and the buildable area is the lot area", () => {
    const poly = F(doc, "parcelPolygon").value;
    const env = F(doc, "envelopePolygon");
    expect(env.status).toBe("derived");
    expect(env.value.ring).toEqual(poly.ring);
    expect(F(doc, "buildableAreaSqFt")).toMatchObject({ value: 20000, status: "derived" });
    expect(F(doc, "lotAreaSqFt").value).toBe(20000);
  });

  it("states width along the front and depth square to it, in the front frame", () => {
    const d = F(doc, "envelopeDimensions");
    expect(d.status).toBe("derived");
    expect(d.value.widthAlongFrontFt).toBeCloseTo(100, 0);
    expect(d.value.depthFromFrontFt).toBeCloseTo(200, 0);
    expect(d.value.frontEdgeBearingDeg).toBeCloseTo(90, 0);
    expect(d.value.fillRatio).toBeCloseTo(1, 2);
    expect(d.value.meaning).toMatch(/Bounding extents/);
    expect(d.value.meaning).toMatch(/No eaves or projections/);
  });

  it("without the engine's envelopeBasis the basis and polygon are not on record; nothing is guessed", () => {
    const d = build(record({ envelopeBasis: undefined }));
    expect(F(d, "envelopeBasis").status).toBe("not_on_record");
    expect(F(d, "envelopePolygon").status).toBe("not_on_record");
    expect(F(d, "envelopeDimensions").status).toBe("not_on_record");
    expect(F(d, "buildableAreaSqFt")).toMatchObject({ value: 20000, status: "on_record" });
    expect(d.gaps.find((g) => g.field === "envelopeBasis")?.wouldComeFrom).toMatch(/envelopeBasis on the Smart Site property record/);
  });

  it("with setbacks on record the basis is 'setbacks' and the door's inset polygon gap is listed", () => {
    const d = build(record({ envelopeBasis: V("setbacks"), setbackFrontFt: V(25), setbackSideFt: V(5), setbackRearFt: V(10), setbackCornerFt: V(15), buildableAreaSqFt: V(12000), boundaryEdges: V(EDGES(25)) }));
    expect(F(d, "envelopeBasis").value).toMatchObject({ basis: "setbacks", label: null });
    expect(F(d, "buildableAreaSqFt")).toMatchObject({ value: 12000, status: "on_record" });
    expect(F(d, "envelopePolygon").status).toBe("not_on_record");
    const sides = d.facts.setbacksPerSideFt as Record<string, Field<number>>;
    expect(sides.front).toMatchObject({ value: 25, status: "on_record" });
    expect(sides.streetSide).toMatchObject({ value: 15, status: "on_record" });
  });
});

describe("setbacks: per side, per edge, conditional", () => {
  const conditional = (dimension: string, vals: Array<number | null>) =>
    V({
      kind: "conditional",
      dimension,
      platNote: null,
      zone: null,
      branches: vals.map((v, i) => ({
        condition: i === 0 ? "If the lot fronts a collector street" : "Otherwise",
        label: `branch ${i}`,
        citation: "Fixture code 1.2",
        citationUrl: null,
        front: { value: dimension === "front" ? v : null, text: v === null ? "as the plat shows" : `${v} ft` },
        side: { value: null, text: "" },
        rear: { value: null, text: "" },
        corner: { value: null, text: "" },
      })),
    });

  it("a conditional keeps a flattened number marked conditional with a basis note AND every branch in plain words", () => {
    const d = build(record({ envelopeBasis: V("setbacks"), setbackFrontFt: conditional("front", [25, 20]) }));
    const front = (d.facts.setbacksPerSideFt as any).front;
    expect(front.conditional).toBe(true);
    expect(front.value).toBe(25);
    expect(front.status).toBe("derived");
    expect(front.method).toBe(CONDITIONAL_FLATTEN_METHOD);
    expect(front.basis).toMatch(/Conditional ordinance/);
    expect(front.branches).toEqual([
      { condition: "If the lot fronts a collector street", label: "branch 0", citation: "Fixture code 1.2", valueFt: 25, text: "25 ft" },
      { condition: "Otherwise", label: "branch 1", citation: "Fixture code 1.2", valueFt: 20, text: "20 ft" },
    ]);
  });

  it("a conditional with no single number is null and not_on_record but keeps its branches", () => {
    const d = build(record({ setbackFrontFt: conditional("front", [null]) }));
    const front = (d.facts.setbacksPerSideFt as any).front;
    expect(front).toMatchObject({ value: null, status: "not_on_record", conditional: true });
    expect(front.branches[0].text).toBe("as the plat shows");
  });

  it("per edge: each edge names its label, ring segments, both end points and its own setback; the record's side_corner reads street_side", () => {
    const edges = [edgeAtom(0, "front", "road:1", 25), edgeAtom(1, "side_corner", "road:2", 15), edgeAtom(2, "rear", null, 10), edgeAtom(3, "side", null, 5)];
    const d = build(record({ boundaryEdges: V(edges), envelopeBasis: V("setbacks"), setbackFrontFt: V(25), setbackRearFt: V(10), setbackSideFt: V(5), setbackCornerFt: V(15) }));
    const e = F(d, "setbacksPerEdge").value as any[];
    expect(e.map((x) => x.label)).toEqual(["front", "street_side", "rear", "side"]);
    expect(e.map((x) => x.segs)).toEqual([[0], [1], [2], [3]]);
    expect(e.map((x) => x.setbackFt.value)).toEqual([25, 15, 10, 5]);
    expect(e[0].startVertex.index).toBe(0);
    expect(e[0].endVertex.index).toBe(1);
    expect(e[0].startVertex.lonLat).toEqual(RING_CCW[0]);
    expect(e[0].lengthFt).toBeCloseTo(100, 0);
    expect(e[0].streetName).toMatchObject({ value: null, status: "not_on_record" });
    expect(e[0].roadNodeId).toBe("road:1");
  });

  it("a curved frontage chorded into several segments is ONE edge record that lists its segs", () => {
    // five ring vertices along the south side: the ring has 8 points, the front atom spans corner 0 to corner 1
    const mids: Array<[number, number]> = [[-w / 2, -h - 0.2], [0, -h - 0.3], [w / 2, -h - 0.2]];
    const cornersM: Array<[number, number]> = [CORNERS_M[0]!, ...mids, CORNERS_M[1]!, CORNERS_M[2]!, CORNERS_M[3]!];
    const ring = cornersM.map(([x, y]) => lonlat(x, y));
    const d = build(record({ parcelGeometry: geometryFact(ring) }));
    const e = F(d, "setbacksPerEdge").value as any[];
    const front = e.find((x) => x.label === "front");
    expect(front.segs).toEqual([0, 1, 2, 3]);
    expect(front.startVertex.index).toBe(0);
    expect(front.endVertex.index).toBe(4);
    expect(e.filter((x) => x.label === "front")).toHaveLength(1);
  });

  it("consecutive front atoms on the same road merge into one edge record", () => {
    const atoms = [
      { ...edgeAtom(0, "front", "road:1", null), interior: { ringCcw: true, edgeEndpoints: [[CORNERS_M[0]![0] + OFF[0], CORNERS_M[0]![1] + OFF[1]], [0 + OFF[0], -h + OFF[1]]] } },
      { ...edgeAtom(1, "front", "road:1", null), edgeIndex: 1, interior: { ringCcw: true, edgeEndpoints: [[0 + OFF[0], -h + OFF[1]], [CORNERS_M[1]![0] + OFF[0], CORNERS_M[1]![1] + OFF[1]]] } },
      { ...edgeAtom(2, "side", null, null), edgeIndex: 2, interior: { ringCcw: true, edgeEndpoints: [[w + OFF[0], -h + OFF[1]], [w + OFF[0], h + OFF[1]]] } },
      { ...edgeAtom(2, "rear", null, null), edgeIndex: 3, interior: { ringCcw: true, edgeEndpoints: [[w + OFF[0], h + OFF[1]], [-w + OFF[0], h + OFF[1]]] } },
      { ...edgeAtom(3, "side", null, null), edgeIndex: 4, interior: { ringCcw: true, edgeEndpoints: [[-w + OFF[0], h + OFF[1]], [-w + OFF[0], -h + OFF[1]]] } },
    ];
    const ring = [CORNERS_M[0]!, [0, -h] as [number, number], CORNERS_M[1]!, CORNERS_M[2]!, CORNERS_M[3]!].map(([x, y]) => lonlat(x, y));
    const d = build(record({ parcelGeometry: geometryFact(ring), boundaryEdges: V(atoms) }));
    const e = F(d, "setbacksPerEdge").value as any[];
    expect(e).toHaveLength(4);
    expect(e[0]).toMatchObject({ label: "front", atomEdgeIndexes: [0, 1], segs: [0, 1] });
  });

  it("when the edge outline cannot be laid on the parcel outline, edges say so and carry no segs; the front is still named", () => {
    const atoms = EDGES().map((a) => ({ ...a, interior: { ringCcw: true, edgeEndpoints: [[a.interior.edgeEndpoints[0]![0] * 9 + 5000, a.interior.edgeEndpoints[0]![1] * 3], [a.interior.edgeEndpoints[1]![0] * 9 + 5000, a.interior.edgeEndpoints[1]![1] * 3]] } }));
    const d = build(record({ boundaryEdges: V(atoms) }));
    const e = F(d, "setbacksPerEdge").value as any[];
    expect(e.every((x) => x.segs === null && /could not be laid onto/.test(x.reason))).toBe(true);
    expect(F(d, "frontEdge").status).toBe("on_record");
    expect(F(d, "envelopeDimensions").status).toBe("not_on_record");
  });

  it("no edge labelled front means no front edge: never the shortest edge", () => {
    const atoms = EDGES().map((a) => ({ ...a, role: a.role === "front" ? "side" : a.role }));
    const d = build(record({ boundaryEdges: V(atoms) }));
    const fe = F(d, "frontEdge");
    expect(fe.status).toBe("not_on_record");
    expect(fe.value).toBeNull();
    expect(fe.reason).toMatch(/never guessed from the shortest edge/);
    expect(F(d, "envelopeDimensions").status).toBe("not_on_record");
  });

  it("a through lot lists two fronts with a note and states no single front frame", () => {
    const atoms = EDGES().map((a, i) => (i === 2 ? { ...a, role: "front", frontBasis: "street-centreline", facingRoad: { roadNodeId: "road:2", classification: "local", provenance: "x", osmHighwayTag: null } } : a));
    const d = build(record({ boundaryEdges: V(atoms) }));
    const fe = F(d, "frontEdge");
    expect(Array.isArray(fe.value)).toBe(true);
    expect(fe.value).toHaveLength(2);
    expect(fe.value[0].note).toMatch(/through or corner lot/);
    expect(F(d, "envelopeDimensions").status).toBe("not_on_record");
  });

  it("no boundary edges on the record: per-edge and front edge are not on record", () => {
    const d = build(record({ boundaryEdges: undefined }));
    expect(F(d, "setbacksPerEdge").status).toBe("not_on_record");
    expect(F(d, "frontEdge").status).toBe("not_on_record");
  });
});

describe("matchEdgesToRing", () => {
  it("returns null segs for every edge when nothing registers, never a guess", () => {
    const out = matchEdgesToRing(RING_CCW, [LON0, LAT0], [{ edgeIndex: 0, start: [0, 0], end: [400, 400] }]);
    expect(out[0]).toMatchObject({ segs: null });
  });
});

describe("outline, units and frame", () => {
  it("serves an open, counter-clockwise ring in EPSG:4326 even when the record's ring is clockwise and closed", () => {
    const cw = [...RING_CCW].reverse();
    const d = build(record({ parcelGeometry: geometryFact(cw) }));
    const p = F(d, "parcelPolygon");
    expect(p.value.crs).toBe("EPSG:4326");
    expect(p.value.winding).toBe("ccw");
    expect(p.value.closed).toBe(false);
    expect(p.value.sourceWinding).toBe("cw");
    expect(p.value.ring).toHaveLength(4);
    const local = F(d, "parcelPolygonLocalFt").value.ring as number[][];
    let area = 0;
    for (let i = 0; i < local.length; i++) area += local[i]![0]! * local[(i + 1) % local.length]![1]! - local[(i + 1) % local.length]![0]! * local[i]![1]!;
    expect(area / 2).toBeGreaterThan(0);
    expect(Math.abs(area / 2)).toBeCloseTo(20000, -1);
    expect(F(d, "referencePoint").value).toMatchObject({ lon: LON0, lat: LAT0 });
  });

  it("states one length unit, and the convergence and State Plane are honest about being derived or absent", () => {
    const d = build(record());
    expect(d.units.length).toMatch(/international_foot/);
    expect(F(d, "gridConvergenceDeg")).toMatchObject({ value: 0, status: "derived" });
    expect(F(d, "gridConvergenceDeg").method).toBe("the local frame is true-north aligned; the State Plane convergence is under statePlaneCrs");
    expect(F(d, "statePlaneCrs")).toMatchObject({ value: null, status: "not_on_record" });
  });
});

describe("flood: sfha is explicit and respects the sliver rule", () => {
  const rows = (r: Array<Record<string, unknown>>) => V(r);
  it("a non-sliver SFHA zone is in", () => {
    const d = build(record({ flood: rows([{ zone: "AE", isSfha: true, floodway: false, bfe: 512.3, areaShare: 0.4, overlap: "partial" }]) }));
    expect(F(d, "sfha").value).toEqual({ sfha: true, touchesSfhaEdge: false });
    expect(F(d, "bfeFt")).toMatchObject({ value: 512.3, status: "derived" });
    expect(F(d, "bfeDatum").status).toBe("not_on_record");
    expect(F(d, "bfeDatum").reason).toBe("datum not carried in the stored flood rows; re-ingest needed");
  });
  it("a sliver-only touch is NOT in the SFHA, and says it touches the edge", () => {
    const d = build(record({ flood: rows([{ zone: "AE", isSfha: true, floodway: false, bfe: 512.3, areaShare: 0.01, overlap: "sliver" }, { zone: "X", isSfha: false, floodway: false, bfe: null, areaShare: 0.99, overlap: "partial" }]) }));
    expect(F(d, "sfha").value).toEqual({ sfha: false, touchesSfhaEdge: true });
  });
  it("a zone that cannot be classed leaves sfha not_on_record, never false", () => {
    const d = build(record({ flood: rows([{ zone: "D", isSfha: null, floodway: false, bfe: null, areaShare: 1, overlap: "single" }]) }));
    expect(F(d, "sfha")).toMatchObject({ value: null, status: "not_on_record" });
  });
  it("a datum on the flood rows is carried when the record states one", () => {
    const d = build(record({ flood: rows([{ zone: "AE", isSfha: true, bfe: 500, areaShare: 1, overlap: "single", verticalDatum: "NAVD88" }]) }));
    expect(F(d, "bfeDatum")).toMatchObject({ value: "NAVD88", status: "on_record" });
  });
  const AE = (extra: Record<string, unknown>) => ({ zone: "AE", isSfha: true, floodway: false, areaShare: 0.5, overlap: "partial", ...extra });
  it("NGVD29 is carried as stated, never replaced by NAVD88", () => {
    const d = build(record({ flood: rows([AE({ bfe: 480, verticalDatum: "NGVD29", lenUnit: "Feet" })]) }));
    expect(F(d, "bfeDatum")).toMatchObject({ value: "NGVD29", status: "on_record" });
    expect(F(d, "bfeFt")).toMatchObject({ value: 480, status: "derived" });
  });
  it("two BFE rows that agree on the datum (spelling aside) are on_record", () => {
    const d = build(record({ flood: rows([AE({ bfe: 480, verticalDatum: "NAVD88" }), AE({ bfe: 482, verticalDatum: "NAVD 88" })]) }));
    expect(F(d, "bfeDatum")).toMatchObject({ value: "NAVD 88", status: "on_record" }); // as the highest-BFE row states it
  });
  it("BFE rows on different datums: derived from the row that carries the highest BFE, and the method names the other", () => {
    const d = build(record({ flood: rows([AE({ bfe: 480, verticalDatum: "NGVD29" }), AE({ bfe: 482, verticalDatum: "NAVD88" })]) }));
    const f = F(d, "bfeDatum");
    expect(f).toMatchObject({ value: "NAVD88", status: "derived" });
    expect(f.method).toMatch(/highest BFE/);
    expect(f.method).toMatch(/NGVD29/);
  });
  it("a datum on a zone with no BFE is not the BFE's datum", () => {
    const d = build(record({ flood: rows([AE({ bfe: 480, verticalDatum: "NAVD88" }), { zone: "X", isSfha: false, floodway: false, bfe: null, areaShare: 0.5, overlap: "partial", verticalDatum: "NGVD29" }]) }));
    expect(F(d, "bfeDatum")).toMatchObject({ value: "NAVD88", status: "on_record" });
  });
  it("the key present and null (FEMA stated none) is not_on_record and says FEMA states none, and borrows nothing", () => {
    const d = build(record({ flood: rows([AE({ bfe: 480, verticalDatum: null }), AE({ bfe: 470, verticalDatum: "NAVD88" })]) }));
    const f = F(d, "bfeDatum");
    expect(f).toMatchObject({ value: null, status: "not_on_record" });
    expect(f.reason).toMatch(/FEMA states no vertical datum/);
  });
  it("no BFE on the record means no BFE datum, even with a datum on the row", () => {
    const d = build(record({ flood: rows([{ zone: "AE", isSfha: true, bfe: null, areaShare: 1, overlap: "single", verticalDatum: "NAVD88" }]) }));
    expect(F(d, "bfeDatum")).toMatchObject({ value: null, status: "not_on_record" });
  });
  it("a BFE stated in a length unit that is not feet is not served as feet", () => {
    const d = build(record({ flood: rows([AE({ bfe: 150, verticalDatum: "NAVD88", lenUnit: "Meters" })]) }));
    expect(F(d, "bfeDatum").status).toBe("not_on_record");
    expect(F(d, "bfeFt")).toMatchObject({ value: null, status: "not_on_record" });
  });
  it("no flood fact means no flag", () => {
    const d = build(record({ flood: undefined }));
    expect(F(d, "sfha")).toMatchObject({ value: null, status: "not_on_record" });
  });
});

describe("jurisdiction, soil, on-record-only", () => {
  it("in city limits, unincorporated, ETJ, and a disagreement that is not chosen", () => {
    expect(F(build(record()), "jurisdiction").value).toMatchObject({ status: "in_city_limits", city: "Exampletown", county: "Example County" });
    expect(F(build(record({ cityLimits: fact("not-on-record") })), "jurisdiction").value).toMatchObject({ status: "unincorporated", city: null });
    expect(F(build(record({ cityLimits: fact("not-on-record"), etjStatus: V("present") })), "jurisdiction").value).toMatchObject({ status: "etj" });
    expect(F(build(record({ etjStatus: V("present") })), "jurisdiction")).toMatchObject({ value: null, status: "not_on_record" });
    expect(F(build(record({ cityLimits: undefined })), "jurisdiction").status).toBe("not_on_record");
    expect(F(build(record()), "ieccClimateZone")).toMatchObject({ value: null, status: "not_on_record" });
  });

  it("serves the #683 soil names with their unit suffixes when the record carries them, and names the live route when it does not", () => {
    const soil = V({
      saturatedHydraulicConductivitySurfaceUmPerS: 9.2,
      saturatedHydraulicConductivityMinTop150cmUmPerS: 0.4,
      bulkDensitySurfaceGPerCm3: 1.35,
      bulkDensityWeightedTop150cmGPerCm3: 1.5,
      hydrologicSoilGroup: "C",
      drainageClass: "Well drained",
      waterTableDepthMinFeet: 6.5,
      depthToBedrockMinFeet: 40,
    });
    const d = build(record({ soil }));
    expect(F(d, "saturatedHydraulicConductivitySurfaceUmPerS")).toMatchObject({ value: 9.2, status: "on_record" });
    expect(F(d, "saturatedHydraulicConductivityMinTop150cmUmPerS").value).toBe(0.4);
    expect(F(d, "bulkDensitySurfaceGPerCm3").value).toBe(1.35);
    expect(F(d, "bulkDensityWeightedTop150cmGPerCm3").value).toBe(1.5);
    expect(F(d, "hydrologicSoilGroup").value).toBe("C");
    expect(F(d, "waterTableDepthMinFt").value).toBe(6.5);
    expect(F(d, "depthToBedrockMinFt").value).toBe(40);
    const none = build(record({ soil: fact("not-loaded") }));
    expect(F(none, "bulkDensitySurfaceGPerCm3")).toMatchObject({ value: null, status: "not_on_record" });
    expect(none.gaps.find((g) => g.field === "bulkDensitySurfaceGPerCm3")?.wouldComeFrom).toMatch(/Smart Site's live soil and climate lookup/);
  });

  it("a soil fact with a null ksat leaves that field null, not 0", () => {
    const d = build(record({ soil: V({ saturatedHydraulicConductivitySurfaceUmPerS: null, bulkDensitySurfaceGPerCm3: 1.3 }) }));
    expect(F(d, "saturatedHydraulicConductivitySurfaceUmPerS")).toMatchObject({ value: null, status: "not_on_record" });
    expect(F(d, "bulkDensitySurfaceGPerCm3").value).toBe(1.3);
  });

  it("zoning limits are percents 0 to 100 as stated, and easements and utilities only when rows exist", () => {
    const d = build(record({ maxLotCoveragePct: V(40), maxHeightFt: V(35), easements: V([{ kind: "utility", widthFt: 10 }]), utilityService: V([]) }));
    expect(F(d, "maxLotCoveragePct")).toMatchObject({ value: 40, status: "on_record" });
    expect(F(d, "maxHeightFt").value).toBe(35);
    expect(F(d, "easements").value).toHaveLength(1);
    expect(F(d, "utilityService").status).toBe("not_on_record");
    expect(F(d, "platBuildingLines").status).toBe("not_on_record");
    expect(F(d, "maxImperviousCoverPct")).toMatchObject({ value: null, status: "not_on_record" });
  });
});

describe("readSiteFacts: one door read, no owner entitlements", () => {
  const ok = (facts: Record<string, unknown>) => async (args: { entitlementsHeader: string | null }) => {
    seen.push(args.entitlementsHeader);
    return { kind: "ok" as const, status: 200, body: { contract: "one-door-v1", mode: "on", parcelNodeId: "48021:90001", countyFips: "48021", facts } };
  };
  const seen: Array<string | null> = [];

  it("reads the record as a caller with no entitlements and builds the document", async () => {
    seen.length = 0;
    setOneDoorFetcherForTests(ok({ situsAddress: { state: "value", value: "100 EXAMPLE ST", words: "", source: SRC } }) as never);
    const r = await readSiteFacts("48021:90001", { now: NOW });
    expect(r.kind).toBe("document");
    expect(seen).toEqual([null]);
    if (r.kind === "document") expect(F(r.document, "address").value).toMatchObject({ line: "100 EXAMPLE ST" });
  });

  it("a parcel the door does not know is parcel-not-found", async () => {
    setOneDoorFetcherForTests((async () => ({ kind: "ok", status: 404, body: { errorClass: "parcel-not-found", mode: "on" } })) as never);
    expect((await readSiteFacts("48021:1")).kind).toBe("parcel-not-found");
  });

  it("a record with a failed fact is unavailable, never a document built on a failed read", async () => {
    setOneDoorFetcherForTests(ok({ flood: { state: "failed", words: "x", source: SRC } }) as never);
    expect((await readSiteFacts("48021:90001")).kind).toBe("unavailable");
  });

  it("an unreachable reader is unavailable", async () => {
    setOneDoorFetcherForTests((async () => ({ kind: "timeout" })) as never);
    expect((await readSiteFacts("48021:90001")).kind).toBe("unavailable");
  });
});

// ---------------------------------------------------------------------------
// Live soil and climate (the one door's /live-facts, the client the full read uses)
// ---------------------------------------------------------------------------
const LIVE_SRC = { adapter: "usda:ssurgo-soils", vintage: null, asOf: "2026-12-23T11:00:00.000Z" };
const liveSoilFact = (over: Record<string, unknown> = {}): OneDoorFact => ({
  state: "value",
  words: "",
  source: LIVE_SRC,
  value: {
    drainageClass: "Well drained",
    hydrologicSoilGroup: "B",
    depthToBedrockMinFeet: null,
    waterTableDepthMinFeet: 5.5,
    saturatedHydraulicConductivitySurfaceUmPerS: 9.17,
    saturatedHydraulicConductivityMinTop150cmUmPerS: 4.2,
    bulkDensitySurfaceGPerCm3: 1.35,
    bulkDensityWeightedTop150cmGPerCm3: 1.48,
    ...over,
  },
});
const liveClimateFact = (): OneDoorFact => ({
  state: "value",
  words: "",
  source: { adapter: "noaa:climate-normals", vintage: "1991-2020", asOf: "2026-12-23T11:00:00.000Z" },
  value: {
    normalsPeriod: "1991-2020",
    station: { id: "TEST0001", name: "EXAMPLE FIELD, TX US", latitude: 30.4, longitude: -98.1, elevationMeters: 140, distanceKm: 12.5, distanceMiles: 7.8 },
    annual: { heatingDegreeDaysBase65F: 1650, coolingDegreeDaysBase65F: 3000, precipitationInches: 34.5, meanTempF: 68.1 },
    monthly: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, meanTempF: 40 + i, maxTempF: 50 + i, minTempF: 30 + i, precipitationInches: 2 + i / 10, heatingDegreeDaysBase65F: 500 - i * 40, coolingDegreeDaysBase65F: i * 40 })),
  },
});
const liveFacts = (soil?: OneDoorFact, climate?: OneDoorFact): OneDoorLiveFactsResult => ({ kind: "facts", facts: { ...(soil ? { soil } : {}), ...(climate ? { climate } : {}) } as never });
const failedLive = (): OneDoorFact => ({ state: "failed", words: "Couldn't load this just now", source: { adapter: null, vintage: null, asOf: null } } as never);
const buildLive = (r: OneDoorRecord, live: OneDoorLiveFactsResult | undefined) => buildSiteFacts(r, { now: NOW, live });

describe("soil and climate from the one door's live-facts route", () => {
  it("serves the #683 soil names as on_record, sourced to USDA Soil Data Access, dated by the lookup", () => {
    const d = buildLive(record({ soil: fact("not-loaded") }), liveFacts(liveSoilFact(), liveClimateFact()));
    const ksat = F(d, "saturatedHydraulicConductivitySurfaceUmPerS");
    expect(ksat).toMatchObject({ value: 9.17, status: "on_record", source: "USDA SSURGO via Soil Data Access", asOf: "2026-12-23T11:00:00.000Z" });
    expect(F(d, "saturatedHydraulicConductivityMinTop150cmUmPerS").value).toBe(4.2);
    expect(F(d, "bulkDensitySurfaceGPerCm3").value).toBe(1.35);
    expect(F(d, "bulkDensityWeightedTop150cmGPerCm3").value).toBe(1.48);
    expect(F(d, "hydrologicSoilGroup").value).toBe("B");
    expect(F(d, "drainageClass").value).toBe("Well drained");
    expect(F(d, "waterTableDepthMinFt").value).toBe(5.5);
    // a null on the map unit stays null with its own reason: never 0, never defaulted
    expect(F(d, "depthToBedrockMinFt")).toMatchObject({ value: null, status: "not_on_record" });
    expect(F(d, "depthToBedrockMinFt").reason).toMatch(/map unit/);
    // c, phi, gamma stay absent whatever the live route says
    expect(F(d, "soilCohesionC")).toMatchObject({ value: null, status: "not_on_record" });
    expect(validateSiteFacts(d)).toEqual({ ok: true });
  });

  it("NOAA normals are served with the station and its distance; the other reserved keys stay absent", () => {
    const d = buildLive(record(), liveFacts(liveSoilFact(), liveClimateFact()));
    const c = F(d, "noaaClimateNormals");
    expect(c).toMatchObject({ status: "on_record", source: "NOAA NCEI climate normals 1991-2020 (nearest station)" });
    expect(c.value.station).toMatchObject({ id: "TEST0001", name: "EXAMPLE FIELD, TX US", distanceKm: 12.5, distanceMiles: 7.8 });
    expect(c.value.annual).toEqual({ hdd65F: 1650, cdd65F: 3000, precipIn: 34.5, meanTempF: 68.1 });
    expect(c.value.monthly).toHaveLength(12);
    expect(c.value.monthly[0]).toEqual({ month: 1, meanTempF: 40, maxTempF: 50, minTempF: 30, precipIn: 2, hdd65F: 500, cdd65F: 0, dewPointF: null });
    expect(c.value.monthlyMeanTempF).toEqual(Array.from({ length: 12 }, (_, i) => 40 + i));
    expect(c.value.station).toMatchObject({ elevationM: 140, latitudeDeg: 30.4, longitudeDeg: -98.1 });
    for (const k of SITE_FACTS_ALWAYS_NOT_ON_RECORD) expect(F(d, k).status, k).toBe("not_on_record");
  });

  describe("climate for the performance checks (Hauska ask 2, 7.9)", () => {
    const dewMonthly = [39.5, 43.1, 49.6, 56.1, 64.2, 69.1, 69.7, 69.1, 65.7, 57.8, 48.8, 41.2];
    const design = {
      heatingDb99_6F: 27.1,
      coolingDb1F: 98.3,
      coolingMcwb1F: 73.9,
      heatingCoincidentDewPointF: 16.4,
      heatingCoincidentHumidityRatioGrPerLb: 13.1,
      heatingCoincidentHours: 88,
      heatingCoincidentReason: null,
      stationPressureHpa: 996.2,
      stationPressureSource: "isd-observed-mean",
      station: { id: "72000000001", name: "EXAMPLE MUNI AIRPORT", latitudeDeg: 30.4, longitudeDeg: -98.1, elevationM: 140, elevationFt: 459.3, distanceMiles: 8.25 },
      periodYears: 10,
      hoursUsed: 85600,
      period: "2016-2025",
      meaning: "engine words",
      method: "Computed by Smart Site from NOAA Integrated Surface Database (ISD) hourly observations, 2016-2025, 10 qualifying years, 85600 hours used; not ASHRAE's published figures.",
    };
    const climateWith = (extra: Record<string, unknown>, monthlyDew?: Array<number | null>): OneDoorFact => {
      const base = liveClimateFact();
      const v = base.value as Record<string, unknown>;
      const monthly = (v.monthly as Array<Record<string, unknown>>).map((m, i) => ({ ...m, dewPointF: monthlyDew ? monthlyDew[i] : null }));
      return { ...base, value: { ...v, monthly, ...extra } } as OneDoorFact;
    };

    it("dewPointF per month and monthlyMeanDewPointF (12 values) when the station carries hourly normals", () => {
      const d = buildLive(record(), liveFacts(undefined, climateWith({ dewPoint: { available: true, reason: null } }, dewMonthly)));
      const c = F(d, "noaaClimateNormals");
      expect(c.status).toBe("on_record");
      expect(c.value.monthlyMeanDewPointF).toEqual(dewMonthly);
      expect(c.value.monthly.map((m: { dewPointF: number }) => m.dewPointF)).toEqual(dewMonthly);
      expect(c.value.monthly[0]).toEqual({ month: 1, meanTempF: 40, maxTempF: 50, minTempF: 30, precipIn: 2, hdd65F: 500, cdd65F: 0, dewPointF: 39.5 });
      expect(c.value.dewPointReason).toBeNull();
      expect(c.value.monthlyMeanTempF).toHaveLength(12); // the existing keys are unchanged
      expect(validateSiteFacts(d)).toEqual({ ok: true });
    });

    it("a station without dew point: null in every month, monthlyMeanDewPointF null, with the reason", () => {
      const reason = "NCEI publishes dew point only in its hourly normals, and this station has none.";
      const d = buildLive(record(), liveFacts(undefined, climateWith({ dewPoint: { available: false, reason } })));
      const c = F(d, "noaaClimateNormals");
      expect(c.status).toBe("on_record");
      expect(c.value.monthlyMeanDewPointF).toBeNull();
      expect(c.value.monthly.every((m: { dewPointF: number | null }) => m.dewPointF === null)).toBe(true);
      expect(c.value.dewPointReason).toBe(reason);
      // an older live route that knows nothing of dew point reads the same way, with a stated reason
      const old = F(buildLive(record(), liveFacts(undefined, liveClimateFact())), "noaaClimateNormals");
      expect(old.value.monthlyMeanDewPointF).toBeNull();
      expect(old.value.dewPointReason).toMatch(/hourly dew point normals/);
    });

    it("dewPointSource: hourly normals keep the field on_record; ISD monthly means make it derived and name the station, period and distance", () => {
      const hourly = { kind: "hourly-normals-1991-2020", period: "1991-2020", station: { id: "TEST0001", name: "EXAMPLE FIELD, TX US", distanceMiles: 7.8 } };
      const a = F(buildLive(record(), liveFacts(undefined, climateWith({ dewPoint: { available: true, reason: null }, dewPointSource: hourly }, dewMonthly))), "noaaClimateNormals");
      expect(a.status).toBe("on_record");
      expect(a.value.dewPointSource).toEqual(hourly);
      expect(a.method).toBeUndefined();
      const isd = { kind: "isd-2015-2024", period: "2015-2024", station: { id: "72000000001", name: "EXAMPLE MUNI AIRPORT", distanceMiles: 8.25 } };
      const b = F(buildLive(record(), liveFacts(undefined, climateWith({ dewPoint: { available: true, reason: null }, dewPointSource: isd }, dewMonthly))), "noaaClimateNormals");
      expect(b.status).toBe("derived");
      expect(b.value.dewPointSource).toEqual(isd);
      expect(b.value.monthlyMeanDewPointF).toEqual(dewMonthly);
      expect(b.source).toMatch(/Integrated Surface Database hourly observations 2015-2024/);
      expect(b.method).toMatch(/EXAMPLE MUNI AIRPORT/);
      expect(b.method).toMatch(/not a 1991-2020 normal/);
      // neither exists: null source, null list, reason
      const none = F(buildLive(record(), liveFacts(undefined, climateWith({ dewPoint: { available: false, reason: "no dew point anywhere" }, dewPointSource: null }))), "noaaClimateNormals");
      expect(none.status).toBe("on_record");
      expect(none.value.dewPointSource).toBeNull();
      expect(none.value.monthlyMeanDewPointF).toBeNull();
      expect(none.value.dewPointReason).toBe("no dew point anywhere");
    });

    it("design conditions are served even where no normals station is in range (the climate value carries no station)", () => {
      const noNormals = { ...liveClimateFact(), value: { normalsPeriod: null, station: null, annual: null, monthly: null, normalsReason: "No NOAA climate-normals station is in range of this location", designConditions: design, designConditionsReason: null } } as OneDoorFact;
      const d = buildLive(record(), liveFacts(undefined, noNormals));
      expect(F(d, "ashraeDesignConditions").status).toBe("derived");
      const n = F(d, "noaaClimateNormals");
      expect(n.status).toBe("not_on_record");
      expect(n.reason).toMatch(/in range of this location/);
      expect(validateSiteFacts(d)).toEqual({ ok: true });
    });

    it("a month with no dew point stays null in the list, with a reason", () => {
      const partial = dewMonthly.map((v, i) => (i === 2 ? null : v));
      const c = F(buildLive(record(), liveFacts(undefined, climateWith({ dewPoint: { available: true, reason: null } }, partial))), "noaaClimateNormals");
      expect(c.value.monthlyMeanDewPointF).toEqual(partial);
      expect(c.value.dewPointReason).toMatch(/incomplete/);
    });

    it("ashraeDesignConditions is derived from NOAA ISD hourly data, with the station, distance and the not-ASHRAE method text", () => {
      const d = buildLive(record(), liveFacts(undefined, climateWith({ designConditions: design })));
      const f = F(d, "ashraeDesignConditions");
      expect(f.status).toBe("derived");
      expect(f.value).toEqual({
        heatingDb99_6F: 27.1,
        coolingDb1F: 98.3,
        coolingMcwb1F: 73.9,
        heatingCoincidentDewPointF: 16.4,
        heatingCoincidentHumidityRatioGrPerLb: 13.1,
        heatingCoincidentReason: null,
        stationPressureHpa: 996.2,
        stationPressureSource: "isd-observed-mean",
        station: { id: "72000000001", name: "EXAMPLE MUNI AIRPORT", latitudeDeg: 30.4, longitudeDeg: -98.1, elevationM: 140, elevationFt: 459.3, distanceMiles: 8.25 },
        periodYears: 10,
        hoursUsed: 85600,
        meaning: expect.stringContaining("not ASHRAE's published figures"),
      });
      expect(f.method).toContain("Computed by Smart Site from NOAA Integrated Surface Database (ISD) hourly observations");
      expect(f.method).toContain("not ASHRAE's published figures");
      expect(f.source).toMatch(/NOAA NCEI Integrated Surface Database/);
      expect(f.asOf).toBe("2026-12-23T11:00:00.000Z");
      expect(validateSiteFacts(d)).toEqual({ ok: true });
      expect(d.gaps.map((g) => g.field)).not.toContain("ashraeDesignConditions");
      expect(d.followUps.join(" ")).not.toMatch(/ASHRAE/);
    });

    it("every station object carries distanceMiles: the normals station, the design-conditions station and the dew point source", () => {
      const dir = new URL("./fixtures/", import.meta.url);
      for (const name of ["climate-live-with-dewpoint.json", "climate-live-isd-dewpoint.json"]) {
        const fact = JSON.parse(readFileSync(new URL(name, dir), "utf8")) as OneDoorFact;
        const d = buildLive(record(), liveFacts(undefined, fact));
        const n = F(d, "noaaClimateNormals").value;
        expect(typeof n.station.distanceMiles, name).toBe("number");
        expect(typeof n.station.distanceKm, name).toBe("number");
        expect(typeof n.dewPointSource.station.distanceMiles, name).toBe("number");
        expect(typeof F(d, "ashraeDesignConditions").value.station.distanceMiles, name).toBe("number");
      }
      // a design station without a distance is not served (nothing is stated without how far it is)
      const noDist = climateWith({ designConditions: { ...design, station: { ...design.station, distanceMiles: null } } });
      expect(F(buildLive(record(), liveFacts(undefined, noDist)), "ashraeDesignConditions")).toMatchObject({ status: "not_on_record", value: null });
    });

    it("winter coincident humidity, station elevation and station pressure come from the same ISD hours and are labelled as computed", () => {
      const dir = new URL("./fixtures/", import.meta.url);
      const fact = JSON.parse(readFileSync(new URL("climate-live-with-dewpoint.json", dir), "utf8")) as OneDoorFact;
      const f = F(buildLive(record(), liveFacts(undefined, fact)), "ashraeDesignConditions");
      expect(f.status).toBe("derived");
      expect(f.value.heatingCoincidentDewPointF).toBeLessThan(f.value.heatingDb99_6F);
      expect(f.value.heatingCoincidentHumidityRatioGrPerLb).toBeGreaterThan(0);
      expect(f.value.station.elevationM).toBe(240.5);
      expect(f.value.station.elevationFt).toBeCloseTo(240.5 * 3.280839895, 0);
      expect(["isd-observed-mean", "standard-atmosphere-from-elevation"]).toContain(f.value.stationPressureSource);
      expect(f.value.stationPressureHpa).toBeGreaterThan(900);
      expect(f.method).toContain("heatingCoincidentDewPointF");
      expect(f.method).toContain("not ASHRAE's published figures");
      expect(f.method).toContain("elevationFt");
    });

    it("Big Bend (29.15, -103.15): a normals station with no hourly normals and no ISD station within 75 miles gives a null dew point with its reason, and no design conditions", () => {
      const dir = new URL("./fixtures/", import.meta.url);
      const fact = JSON.parse(readFileSync(new URL("climate-live-no-dewpoint.json", dir), "utf8")) as OneDoorFact;
      const d = buildLive(record(), liveFacts(undefined, fact));
      const n = F(d, "noaaClimateNormals");
      expect(n.status).toBe("on_record");
      expect(n.value.monthlyMeanDewPointF).toBeNull();
      expect(n.value.dewPointSource).toBeNull();
      expect(n.value.dewPointReason).toMatch(/No NOAA ISD station with a complete monthly dew point is within 75 miles/);
      expect(n.value.monthly.every((m: { dewPointF: number | null }) => m.dewPointF === null)).toBe(true);
      expect(F(d, "ashraeDesignConditions")).toMatchObject({ status: "not_on_record", value: null });
      expect(validateSiteFacts(d)).toEqual({ ok: true });
    });

    it("the recorded climate facts (engine adapter run on real NCEI responses, real ISD design table) read through the builder", () => {
      const dir = new URL("./fixtures/", import.meta.url);
      const withDew = JSON.parse(readFileSync(new URL("climate-live-with-dewpoint.json", dir), "utf8")) as OneDoorFact;
      const a = buildLive(record(), liveFacts(undefined, withDew));
      const c = F(a, "noaaClimateNormals");
      expect(c.value.station).toMatchObject({ id: "USW00012921", name: "SAN ANTONIO INTL AP, TX US" });
      expect(c.value.monthlyMeanDewPointF).toEqual(dewMonthly);
      expect(c.value.dewPointReason).toBeNull();
      const dcf = F(a, "ashraeDesignConditions");
      expect(dcf.status).toBe("derived");
      expect(dcf.value.station).toMatchObject({ id: "72253012921", distanceMiles: 0.94 });
      expect(dcf.value.heatingDb99_6F).toBeLessThan(c.value.monthly[0].minTempF); // coldest 0.4 percent of hours is below January's normal low
      expect(dcf.value.coolingDb1F).toBeGreaterThan(c.value.monthly[6].maxTempF); // hottest 1 percent is above July's normal high
      expect(validateSiteFacts(a)).toEqual({ ok: true });

      const isd = JSON.parse(readFileSync(new URL("climate-live-isd-dewpoint.json", dir), "utf8")) as OneDoorFact;
      const b = buildLive(record(), liveFacts(undefined, isd));
      const cb = F(b, "noaaClimateNormals");
      expect(cb.value.station.id).toBe("USW00003999");
      // Burnet Muni AP has no hourly normals: the nearest qualifying ISD station's 2015-2024 monthly means stand in, and the field says so
      expect(cb.status).toBe("derived");
      expect(cb.value.dewPointSource).toMatchObject({ kind: "isd-2015-2024", period: "2015-2024", station: { name: "BURNET MUNICIPAL CRADOCK FIELD AIRPORT", distanceMiles: 2.85 } });
      expect(cb.value.monthlyMeanDewPointF).toHaveLength(12);
      expect(cb.value.monthlyMeanDewPointF.every((v: unknown) => typeof v === "number")).toBe(true);
      expect(cb.value.dewPointReason).toBeNull();
      expect(cb.method).toMatch(/not a 1991-2020 normal/);
      expect(F(b, "ashraeDesignConditions").status).toBe("derived");
      expect(F(a, "noaaClimateNormals").value.dewPointSource).toMatchObject({ kind: "hourly-normals-1991-2020", station: { id: "USW00012921", distanceMiles: 0.93 } });
    });

    it("no design conditions on the climate fact (or no climate fact) is not_on_record with a reason, never a default", () => {
      const noStation = F(buildLive(record(), liveFacts(undefined, climateWith({ designConditions: null, designConditionsReason: "No NOAA ISD station with enough complete hourly years is within 75 miles of this location." }))), "ashraeDesignConditions");
      expect(noStation).toMatchObject({ status: "not_on_record", value: null });
      expect(noStation.reason).toMatch(/within 75 miles/);
      const partial = climateWith({ designConditions: { ...design, coolingMcwb1F: null } });
      expect(F(buildLive(record(), liveFacts(undefined, partial)), "ashraeDesignConditions")).toMatchObject({ status: "not_on_record", value: null });
      for (const live of [undefined, liveFacts(), liveFacts(undefined, failedLive())]) {
        const f = F(buildLive(record(), live), "ashraeDesignConditions");
        expect(f).toMatchObject({ status: "not_on_record", value: null });
        expect(f.reason).toMatch(/design-conditions/);
      }
    });
  });

  it("an unreachable or unarmed route leaves soil and climate not_on_record, with a reason, never a default", () => {
    for (const live of [undefined, { kind: "skip" } as OneDoorLiveFactsResult, liveFacts(failedLive(), failedLive()), liveFacts()]) {
      const d = buildLive(record({ soil: fact("not-loaded") }), live);
      for (const k of ["saturatedHydraulicConductivitySurfaceUmPerS", "bulkDensitySurfaceGPerCm3", "hydrologicSoilGroup", "waterTableDepthMinFt", "noaaClimateNormals"]) {
        expect(F(d, k), k).toMatchObject({ value: null, status: "not_on_record" });
        expect(F(d, k).reason, k).toMatch(/\S/);
      }
    }
    expect(F(buildLive(record(), { kind: "skip" }), "bulkDensitySurfaceGPerCm3").reason).toMatch(/not reachable just now/);
    expect(F(buildLive(record(), liveFacts(failedLive(), failedLive())), "bulkDensitySurfaceGPerCm3").reason).toMatch(/failed just now/);
  });

  it("a climate answer with no station distance is not served", () => {
    const bad = liveClimateFact();
    (bad.value as any).station = { name: "NO DISTANCE" };
    expect(F(buildLive(record(), liveFacts(undefined, bad)), "noaaClimateNormals").status).toBe("not_on_record");
  });

  it("the record's own soil value, when the door serves it, wins over the live route", () => {
    const d = buildLive(record({ soil: V({ bulkDensitySurfaceGPerCm3: 1.11 }) }), liveFacts(liveSoilFact()));
    expect(F(d, "bulkDensitySurfaceGPerCm3")).toMatchObject({ value: 1.11, status: "on_record" });
  });

  it("readSiteFacts asks the live route by the placement point, with no owner entitlements, and a dead route leaves the fields absent", async () => {
    const seenPoints: Array<[number, number]> = [];
    const recordBody = { contract: "one-door-v1", mode: "on", parcelNodeId: "48021:90001", countyFips: "48021", facts: { parcelGeometry: geometryFact(), soil: fact("not-loaded") } };
    setOneDoorFetcherForTests((async () => ({ kind: "ok", status: 200, body: recordBody })) as never);
    setOneDoorLiveFetcherForTests((async ({ latitude, longitude }: { latitude: number; longitude: number }) => {
      seenPoints.push([latitude, longitude]);
      return { kind: "ok", status: 200, body: { facts: { soil: liveSoilFact(), climate: liveClimateFact() } } };
    }) as never);
    const r = await readSiteFacts("48021:90001", { now: NOW });
    expect(seenPoints).toEqual([[LAT0, LON0], [LAT0, LON0]]); // soil/climate read, then the ground-elevation read
    if (r.kind !== "document") throw new Error("expected a document");
    expect(F(r.document, "bulkDensitySurfaceGPerCm3")).toMatchObject({ value: 1.35, status: "on_record" });
    expect(F(r.document, "noaaClimateNormals").status).toBe("on_record");

    setOneDoorLiveFetcherForTests((async () => ({ kind: "network" })) as never);
    const dead = await readSiteFacts("48021:90001", { now: NOW });
    if (dead.kind !== "document") throw new Error("expected a document");
    expect(F(dead.document, "bulkDensitySurfaceGPerCm3")).toMatchObject({ value: null, status: "not_on_record" });
    expect(dead.document.gaps.map((g) => g.field)).toContain("noaaClimateNormals");
  });
});

// ---------------------------------------------------------------------------
// Ground elevation at the envelope (engine /live-facts?...&only=groundElevation)
// ---------------------------------------------------------------------------
describe("groundElevationAtEnvelopeFt from the reader's live ground-elevation fact", () => {
  const lotStats = { minFt: 367.54, maxFt: 375.53, meanFt: 370.54, sampleCount: 10201 };
  const gfact = (over: Record<string, unknown> = {}): OneDoorGroundElevationResult => ({
    kind: "fact",
    fact: fact("value", {
      lot: lotStats, envelope: null, verticalDatum: "NAVD88", verticalDatumText: "North American Vertical Datum of 1988 (NAVD 88)",
      unit: "international foot", sourceProject: "FIXTURE_B1_2017", acquisitionDate: "2017-03-22", resolutionMetersFetched: 1, nativePixelSize: 1,
      method: "mean, min and max of the 3DEP DEM cells whose centres fall inside the polygon", ...over,
    }, { source: { adapter: "usgs:3dep-dem", vintage: "FIXTURE_B1_2017 2017-03-22", asOf: "2026-12-23T11:59:00Z" } }),
  });
  const withGround = (r: OneDoorRecord, ground: OneDoorGroundElevationResult | undefined) => buildSiteFacts(r, { now: NOW, ground });

  it("whole-lot envelope: scope envelope, derived, datum and source named", () => {
    const f = F(withGround(record(), gfact()), "groundElevationAtEnvelopeFt");
    expect(f).toMatchObject({ status: "derived", asOf: "2026-12-23T11:59:00Z" });
    expect(f.value).toMatchObject({ scope: "envelope", minFt: 367.54, maxFt: 375.53, meanFt: 370.54, verticalDatum: "NAVD88", unit: "international foot", sourceProject: "FIXTURE_B1_2017", envelopeIsWholeLot: true });
    expect(f.value.envelope).toEqual(f.value.lot);
    expect(f.source).toMatch(/3DEP/);
    expect(f.method).toMatch(/DEM cells/);
  });
  it("setbacks on record: the numbers are the lot's, labelled so, the method says the envelope polygon is served separately", () => {
    const r = record({ envelopeBasis: V("setbacks_applied"), boundaryEdges: V(EDGES(10)) });
    const f = F(withGround(r, gfact()), "groundElevationAtEnvelopeFt");
    expect(f.status).toBe("derived");
    expect(f.value).toMatchObject({ scope: "lot", envelope: null, envelopeIsWholeLot: false });
    expect(f.value.meaning).toMatch(/whole lot/);
  });
  it("not asked, skipped, failed and not-on-record all stay not_on_record with words, never a number", () => {
    const cases: Array<[OneDoorGroundElevationResult | undefined, RegExp]> = [
      [undefined, /not asked/],
      [{ kind: "skip", reason: "the one-door reader does not serve ground elevation yet" }, /does not serve ground elevation yet/],
      [{ kind: "failed" }, /failed just now/],
      [{ kind: "fact", fact: fact("not-on-record", undefined, { words: "the DEM has no usable cells over this lot" }) }, /no usable cells/],
    ];
    for (const [g, re] of cases) {
      const f = F(withGround(record(), g), "groundElevationAtEnvelopeFt");
      expect(f, String(re)).toMatchObject({ value: null, status: "not_on_record" });
      expect(f.reason).toMatch(re);
    }
  });
  it("a fact with a missing statistic or datum is not served", () => {
    expect(F(withGround(record(), gfact({ verticalDatum: null })), "groundElevationAtEnvelopeFt").status).toBe("not_on_record");
    expect(F(withGround(record(), gfact({ lot: { minFt: 1, maxFt: 2 } })), "groundElevationAtEnvelopeFt").status).toBe("not_on_record");
  });
  it("readSiteFacts asks with parcelId and only=groundElevation, and serves the answer", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const recordBody = { contract: "one-door-v1", mode: "on", parcelNodeId: "48021:90001", countyFips: "48021", facts: { parcelGeometry: geometryFact(), soil: fact("not-loaded"), envelopeBasis: V("whole_lot_no_setbacks_on_record") } };
    setOneDoorFetcherForTests((async () => ({ kind: "ok", status: 200, body: recordBody })) as never);
    setOneDoorLiveFetcherForTests((async (a: Record<string, unknown>) => {
      seen.push(a);
      return a.only === "groundElevation"
        ? { kind: "ok", status: 200, body: { facts: { groundElevation: (gfact() as unknown as { fact: OneDoorFact }).fact } } }
        : { kind: "ok", status: 200, body: { facts: {} } };
    }) as never);
    const r = await readSiteFacts("48021:90001", { now: NOW });
    if (r.kind !== "document") throw new Error("expected a document");
    expect(seen.find((a) => a.only === "groundElevation")).toMatchObject({ parcelId: "48021:90001", only: "groundElevation" });
    expect(seen.find((a) => a.only === undefined)?.parcelId).toBeUndefined();
    expect(F(r.document, "groundElevationAtEnvelopeFt")).toMatchObject({ status: "derived" });
    // an old reader (404) leaves it absent with the reader-does-not-serve reason
    setOneDoorLiveFetcherForTests((async () => ({ kind: "ok", status: 404, body: {} })) as never);
    const old = await readSiteFacts("48021:90001", { now: NOW });
    if (old.kind !== "document") throw new Error("expected a document");
    expect(F(old.document, "groundElevationAtEnvelopeFt")).toMatchObject({ value: null, status: "not_on_record" });
    expect(old.document.gaps.map((g) => g.field)).toContain("groundElevationAtEnvelopeFt");
  });
});

// ---------------------------------------------------------------------------
// Street names (factory #720: streetName, streetNameSource, streetNameAsOf on facingRoad)
// ---------------------------------------------------------------------------
function namedEdges(front: { name: string | null; source?: string; asOf?: string } | null) {
  const e = EDGES();
  const road = (name: string | null, source?: string, asOf?: string) => ({
    roadNodeId: "road:1", classification: "local", provenance: "fixture", osmHighwayTag: null,
    ...(name !== null ? { streetName: name, streetNameSource: source ?? "fixture-centreline", streetNameAsOf: asOf ?? "2026-12-20" } : {}),
  });
  if (front) e[0]!.facingRoad = road(front.name, front.source, front.asOf) as never;
  return e;
}

describe("street names from the boundary edges' facingRoad", () => {
  it("a street edge with a name is on_record with its source and as-of; the parcel streetName is the front edge's", () => {
    const d = build(record({ boundaryEdges: V(namedEdges({ name: "Testwood Lane", source: "fixture-centreline", asOf: "2026-12-20" })) }));
    const e = F(d, "setbacksPerEdge").value as any[];
    expect(e[0].streetName).toEqual({ value: "Testwood Lane", status: "on_record", source: "fixture-centreline", asOf: "2026-12-20" });
    expect(F(d, "streetName")).toMatchObject({ value: "Testwood Lane", status: "derived", source: "fixture-centreline", asOf: "2026-12-20" });
    expect(F(d, "streetName").method).toMatch(/front/);
    expect(d.gaps.map((g) => g.field)).not.toContain("streetName");
  });

  it("no name on the front edge: the parcel streetName is not_on_record with a reason, and so is the edge", () => {
    const d = build(record());
    expect(F(d, "streetName")).toMatchObject({ value: null, status: "not_on_record" });
    expect(F(d, "streetName").reason).toMatch(/front edge has no streetName/);
    expect(((F(d, "setbacksPerEdge").value as any[])[0]).streetName.reason).toMatch(/no streetName/);
  });

  it("no front edge: not_on_record even when a side edge is named (the name is never taken from another edge)", () => {
    const edges = [edgeAtom(0, "side", "road:1", null), edgeAtom(1, "side", null, null), edgeAtom(2, "rear", null, null), edgeAtom(3, "side", null, null)];
    (edges[0] as any).facingRoad = { roadNodeId: "road:1", classification: "local", provenance: "f", osmHighwayTag: null, streetName: "Side Street", streetNameSource: "f", streetNameAsOf: "2026-12-20" };
    const d = build(record({ boundaryEdges: V(edges) }));
    expect(F(d, "streetName")).toMatchObject({ value: null, status: "not_on_record" });
    expect(F(d, "streetName").reason).toMatch(/No edge on the record is labelled front/);
    expect(((F(d, "setbacksPerEdge").value as any[])[0]).streetName).toMatchObject({ value: "Side Street", status: "on_record" });
  });

  it("two separate fronts that name different streets: none is chosen", () => {
    const edges = [edgeAtom(0, "front", "road:1", null), edgeAtom(1, "side", null, null), edgeAtom(2, "front", "road:2", null), edgeAtom(3, "side", null, null)];
    (edges[0] as any).facingRoad = { roadNodeId: "road:1", classification: "local", provenance: "f", osmHighwayTag: null, streetName: "Alpha Road", streetNameSource: "f", streetNameAsOf: "2026-12-20" };
    (edges[2] as any).facingRoad = { roadNodeId: "road:2", classification: "local", provenance: "f", osmHighwayTag: null, streetName: "Beta Road", streetNameSource: "f", streetNameAsOf: "2026-12-20" };
    const d = build(record({ boundaryEdges: V(edges) }));
    expect(F(d, "streetName")).toMatchObject({ value: null, status: "not_on_record" });
    expect(F(d, "streetName").reason).toMatch(/Alpha Road, Beta Road/);
  });

  it("an empty or blank streetName is not a name", () => {
    const e = namedEdges({ name: "   " });
    const d = build(record({ boundaryEdges: V(e) }));
    expect(F(d, "streetName").status).toBe("not_on_record");
  });
});

// ---------------------------------------------------------------------------
// IECC climate zone and State Plane (hauska-engine #691: derived facts on the one-door record)
// ---------------------------------------------------------------------------
const SIGN = "Positive east of the zone central meridian: grid north is east (clockwise) of true north. true azimuth = grid azimuth + convergence.";
const ieccFact = (): OneDoorFact => ({
  state: "value",
  words: "",
  source: { adapter: "reference-table:iecc-2021-county-climate-zones", vintage: "IECC 2021", asOf: "2022-09" },
  value: { zone: "2A", zoneNumber: 2, moisture: "A", countyFips: "48021" },
  detail: { derived: true, method: "county table", table: "IECC 2021 county climate zones (DOE/PNNL-33270)", edition: "IECC 2021" },
});
const spFact = (): OneDoorFact => ({
  state: "value",
  words: "",
  source: { adapter: "reference-table:texas-state-plane-zones", vintage: "NAD83 SPCS83", asOf: null },
  value: { zone: "Texas Central", zoneCode: "4203", datum: "NAD83", projection: "Lambert Conformal Conic (2SP)", epsgUsFt: 2277, epsgMeters: 32139, crs: "EPSG:2277", unit: "US survey foot", unitInMeters: 0.3048006096012192, centralMeridianDeg: -100.3333333333 },
  detail: { derived: true, method: "county to Texas State Plane zone table (Tex. Nat. Res. Code sec. 21.074)" },
});
const convFact = (over: Partial<OneDoorFact> = {}): OneDoorFact => ({
  state: "value",
  words: "",
  source: SRC,
  value: 1.334123,
  detail: { derived: true, method: "Lambert Conformal Conic convergence gamma = n * (lon - lon0), GRS80, at the parcel centroid", unit: "degrees", signConvention: SIGN },
  ...over,
});

describe("IECC climate zone and State Plane from the record (#691)", () => {
  it("ieccClimateZone is derived by county table, naming DOE/PNNL-33270 and IECC 2021", () => {
    const f = F(build(record({ ieccClimateZone: ieccFact() })), "ieccClimateZone");
    expect(f).toMatchObject({ status: "derived", source: "reference-table:iecc-2021-county-climate-zones IECC 2021" });
    expect(f.value).toMatchObject({ zone: "2A", zoneNumber: 2, moisture: "A", edition: "IECC 2021" });
    expect(f.method).toMatch(/^county table/);
    expect(f.method).toMatch(/DOE\/PNNL-33270/);
  });

  it("statePlaneCrs is derived with the EPSG code and the US survey foot, and carries the convergence with the engine's sign convention", () => {
    const d = build(record({ ieccClimateZone: ieccFact(), statePlaneCrs: spFact(), statePlaneConvergenceDeg: convFact() }));
    const f = F(d, "statePlaneCrs");
    expect(f).toMatchObject({ status: "derived", value: { crs: "EPSG:2277", epsg: 2277, unit: "US survey foot", zone: "Texas Central", epsgMeters: 32139 } });
    expect(f.value.unitInMeters).toBeCloseTo(0.3048006096, 9);
    expect(f.value.gridConvergenceDeg).toMatchObject({ value: 1.334123, status: "derived", unit: "degrees", signConvention: SIGN });
    // the local frame's own convergence is still 0, and the document's lengths stay international feet
    expect(F(d, "gridConvergenceDeg").value).toBe(0);
    expect(d.units.length).toMatch(/international_foot/);
    expect(d.units.statePlane).toMatch(/EPSG:2277.*US survey foot.*1200|EPSG:2277.*US survey foot.*0\.3048006/);
    expect(d.gaps.map((g) => g.field)).not.toContain("statePlaneCrs");
    expect(d.gaps.map((g) => g.field)).not.toContain("ieccClimateZone");
    expect(validateSiteFacts(d)).toEqual({ ok: true });
  });

  it("a CRS without a convergence keeps the CRS and marks the convergence not_on_record with a reason; a convergence with no sign convention is not served", () => {
    const noConv = F(build(record({ statePlaneCrs: spFact() })), "statePlaneCrs");
    expect(noConv.status).toBe("derived");
    expect(noConv.value.gridConvergenceDeg).toMatchObject({ value: null, status: "not_on_record" });
    expect(noConv.value.gridConvergenceDeg.reason).toMatch(/no State Plane convergence/);
    const noSign = F(build(record({ statePlaneCrs: spFact(), statePlaneConvergenceDeg: convFact({ detail: { derived: true } }) })), "statePlaneCrs");
    expect(noSign.value.gridConvergenceDeg).toMatchObject({ value: null, status: "not_on_record" });
    expect(noSign.value.gridConvergenceDeg.reason).toMatch(/sign convention/);
  });

  it("before #691 deploys (the record carries neither) both are not_on_record with a reason and the stated unit says so", () => {
    const d = build(record());
    for (const k of ["ieccClimateZone", "statePlaneCrs"]) {
      expect(F(d, k)).toMatchObject({ value: null, status: "not_on_record" });
      expect(F(d, k).reason).toMatch(/not yet served, or the county is outside the table/);
    }
    expect(d.units.statePlane).toMatch(/not on record/);
    expect(d.gaps.map((g) => g.field)).toEqual(expect.arrayContaining(["ieccClimateZone", "statePlaneCrs"]));
  });
});

// ---------------------------------------------------------------------------
// Hauska review 12-23: ellipsoid local feet, per-side conditionals with tests, list-shaped front edge, canonical vector
// ---------------------------------------------------------------------------
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { branchTestFromCondition } from "./branchTest";
import { compareCodePoints } from "./canonical";

/** Meridian arc length between two latitudes by Simpson's rule over M(phi): shares no code with the builder. */
function meridianArcM(latA: number, latB: number): number {
  const a = 6378137;
  const e2 = 0.006694379990141316;
  const Mf = (deg: number) => {
    const s = Math.sin((deg * Math.PI) / 180);
    return (a * (1 - e2)) / Math.pow(1 - e2 * s * s, 1.5);
  };
  const n = 200;
  const h = (latB - latA) / n;
  let sum = Mf(latA) + Mf(latB);
  for (let i = 1; i < n; i++) sum += Mf(latA + i * h) * (i % 2 ? 4 : 2);
  return ((sum * h) / 3) * (Math.PI / 180);
}
/** The latitude `metres` north of `lat0` along the meridian, by bisection on the Simpson arc. */
function latNorthOf(lat0: number, metres: number): number {
  let lo = lat0;
  let hi = lat0 + 0.01;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (meridianArcM(lat0, mid) < metres) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

describe("local feet are on the WGS84 ellipsoid", () => {
  it("a 150 ft north-south edge near 30 N is 150 ft within 0.01 ft (the sphere would say 150.65)", () => {
    const lat0 = 30.0;
    const lon0 = -98.2;
    const nsM = 150 * 0.3048;
    const ewM = 100 * 0.3048;
    const latN = latNorthOf(lat0, nsM);
    // parallels are exact: east-west metres per degree of longitude = N cos(lat)
    const s = Math.sin((lat0 * Math.PI) / 180);
    const Np = 6378137 / Math.sqrt(1 - 0.006694379990141316 * s * s);
    const dLon = ((ewM / (Np * Math.cos((lat0 * Math.PI) / 180))) * 180) / Math.PI;
    const ring: LonLat[] = [[lon0, lat0], [lon0 + dLon, lat0], [lon0 + dLon, latN], [lon0, latN]];
    const atoms = [0, 1, 2, 3].map((i) => {
      const m: Array<[number, number]> = [[0, 0], [ewM, 0], [ewM, nsM], [0, nsM]];
      const a = m[i]!;
      const b = m[(i + 1) % 4]!;
      return { ...edgeAtom(i, i === 0 ? "front" : i === 2 ? "rear" : "side", i === 0 ? "road:1" : null, null), interior: { ringCcw: true, centroidInside: true, inwardNormal: null, edgeEndpoints: [a, b] } };
    });
    const d = build(record({ parcelGeometry: V({ geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!]] }, placementPoint: { lng: lon0, lat: lat0 }, partCount: 1 }), boundaryEdges: V(atoms) }));
    const edges = F(d, "setbacksPerEdge").value as any[];
    expect(Math.abs(edges[1].lengthFt - 150)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(edges[3].lengthFt - 150)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(edges[0].lengthFt - 100)).toBeLessThanOrEqual(0.01);
    const dims = F(d, "lotDimensions").value;
    expect(Math.abs(dims.longSideFt - 150)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(dims.shortSideFt - 100)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(F(d, "lotAreaSqFt").value - 15000)).toBeLessThanOrEqual(2);
    const local = F(d, "parcelPolygonLocalFt").value.ring as number[][];
    expect(Math.abs(local[3]![1] - local[0]![1] - 150)).toBeLessThanOrEqual(0.01);
    for (const k of ["parcelPolygonLocalFt", "lotAreaSqFt", "lotDimensions"]) expect(F(d, k).method, k).toMatch(/WGS84 ellipsoid/);
    // the old sphere (R = 6378137 m for both axes) would put the same edge at about 150.65 ft
    const sphereFt = ((latN - lat0) * Math.PI / 180) * 6378137 / 0.3048;
    expect(Math.abs(sphereFt - 150)).toBeGreaterThan(0.5);
  });
});

describe("conditional setbacks sit on EACH side, with an optional numeric test", () => {
  const cond = (dim: string) =>
    V({
      kind: "conditional",
      branches: [
        { condition: "2 stories or fewer", label: "Low", citation: "Sec. 1", [dim]: { value: 25, text: "25 ft" } },
        { condition: "Corner lot", label: "Corner", citation: "Sec. 2", [dim]: { value: 15, text: "15 ft" } },
        { condition: "height over 35 ft", label: "Tall", citation: "Sec. 3", [dim]: { value: 40 } },
      ],
    });
  it("front, rear, side and streetSide each carry conditional, basis and branches; the others say conditional false", () => {
    const d = build(record({ setbackFrontFt: cond("front"), setbackSideFt: cond("side"), setbackRearFt: V(10), setbackCornerFt: V(15) }));
    const s = F(d, "setbacksPerSideFt") as any;
    expect(Object.keys(s).sort()).toEqual(["front", "rear", "side", "streetSide"]);
    expect(s.conditional).toBeUndefined();
    for (const k of ["front", "side"]) {
      expect(s[k]).toMatchObject({ conditional: true, status: "derived", value: 40 });
      expect(s[k].basis).toMatch(/Conditional ordinance/);
      expect(s[k].branches).toHaveLength(3);
    }
    for (const k of ["rear", "streetSide"]) expect(s[k]).toMatchObject({ conditional: false, status: "on_record" });
    expect(s.rear.branches).toBeUndefined();
  });
  it("one edge, one number: on a conditional side every edge with that label serves the side's value, status, method and conditional true", () => {
    // the door's atoms say 25 on every edge; the sides say front 40 (flattened) and side 40 (flattened), rear 10 on record
    const d = build(record({ envelopeBasis: V("setbacks"), setbackFrontFt: cond("front"), setbackSideFt: cond("side"), setbackRearFt: V(10), boundaryEdges: V(EDGES(25)) }));
    const s = F(d, "setbacksPerSideFt") as any;
    const edges = F(d, "setbacksPerEdge").value as any[];
    const bySide: Record<string, string> = { front: "front", side: "side", rear: "rear", street_side: "streetSide" };
    for (const label of ["front", "side"]) {
      const group = edges.filter((e) => e.label === label);
      expect(group.length, label).toBeGreaterThan(0);
      for (const e of group) {
        const sf = s[bySide[label]!];
        expect(e.setbackFt.value, label).toBe(sf.value);
        expect(e.setbackFt.value).toBe(40);
        expect(e.setbackFt.status).toBe(sf.status);
        expect(e.setbackFt.status).toBe("derived");
        expect(e.setbackFt.method).toBe(sf.method);
        expect(e.setbackFt.method).toBe(CONDITIONAL_FLATTEN_METHOD);
        expect(e.setbackFt.source).toBe(sf.source);
        expect(e.setbackFt.conditional).toBe(true);
        expect(e.setbackFt.branches).toBeUndefined();
      }
    }
    // a side that is not conditional keeps the edge's own figure, with no conditional key
    const rear = edges.find((e) => e.label === "rear");
    expect(rear.setbackFt).toMatchObject({ value: 25, status: "on_record" });
    expect(rear.setbackFt.conditional).toBeUndefined();
  });
  it("a conditional side with no single number leaves its edges not_on_record, never the atom's number", () => {
    const none = V({ kind: "conditional", branches: [{ condition: "x", label: "L", citation: "c", front: { text: "see ordinance" } }] });
    const d = build(record({ envelopeBasis: V("setbacks"), setbackFrontFt: none, boundaryEdges: V(EDGES(25)) }));
    const front = (F(d, "setbacksPerEdge").value as any[]).find((e) => e.label === "front");
    expect(front.setbackFt).toMatchObject({ value: null, status: "not_on_record", conditional: true });
  });
  it("a test is added only when the condition states a number; never for a label, a number word or two numbers", () => {
    const d = build(record({ setbackFrontFt: cond("front") }));
    const b = (F(d, "setbacksPerSideFt") as any).front.branches;
    expect(b[0].test).toEqual({ on: "stories", op: "<=", value: 2 });
    expect(b[1]).not.toHaveProperty("test");
    expect(b[2].test).toEqual({ on: "heightFt", op: ">", value: 35 });
    const t = branchTestFromCondition;
    expect(t("lot width >= 50 ft")).toEqual({ on: "lotWidthFt", op: ">=", value: 50 });
    expect(t("at least 60 feet of lot frontage")).toEqual({ on: "lotWidthFt", op: ">=", value: 60 });
    expect(t("fewer than 3 stories")).toEqual({ on: "stories", op: "<", value: 3 });
    expect(t("1 story")).toEqual({ on: "stories", op: "==", value: 1 });
    expect(t("one story")).toBeNull();
    expect(t("2 stories and 35 ft height")).toBeNull();
    expect(t("height over 35")).toBeNull();
    expect(t("corner lot")).toBeNull();
    expect(t("up to 2 stories, over 3 stories")).toBeNull();
    expect(t(null)).toBeNull();
  });
  it("a well-formed test the door itself carries is passed through, a malformed one is dropped", () => {
    const f = V({ kind: "conditional", branches: [{ condition: "Special", test: { on: "stories", op: "<=", value: 1 }, front: { value: 20 } }, { condition: "Other", test: { on: "stories", op: "~", value: 1 }, front: { value: 30 } }] });
    const b = (F(build(record({ setbackFrontFt: f })), "setbacksPerSideFt") as any).front.branches;
    expect(b[0].test).toEqual({ on: "stories", op: "<=", value: 1 });
    expect(b[1]).not.toHaveProperty("test");
  });
});

describe("envelopePolygon and edges share one frame", () => {
  it("whole lot: envelopePolygon.localFt is parcelPolygonLocalFt, vertex for vertex, so seg indexes line up", () => {
    const d = build(record());
    expect(F(d, "envelopePolygon").value.localFt).toEqual(F(d, "parcelPolygonLocalFt").value.ring);
    expect(F(d, "envelopePolygon").value.ring).toEqual(F(d, "parcelPolygon").value.ring);
    expect(F(d, "envelopePolygon").method).toMatch(/WGS84 ellipsoid/);
  });
  it("segs is a plain list of ints; startVertex is the start of the first seg and endVertex the end of the last", () => {
    const e = F(build(record()), "setbacksPerEdge").value as any[];
    const n = (F(build(record()), "parcelPolygon").value.ring as unknown[]).length;
    for (const edge of e) {
      expect(edge.segs.every((k: unknown) => Number.isInteger(k))).toBe(true);
      expect(edge.startVertex.index).toBe(edge.segs[0]);
      expect(edge.endVertex.index).toBe((edge.segs[edge.segs.length - 1] + 1) % n);
    }
  });
  it("frontEdge.value is ALWAYS a list: one entry for one front, two for a through or corner lot", () => {
    const one = F(build(record()), "frontEdge").value;
    expect(Array.isArray(one)).toBe(true);
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ edge: 0, segs: [0], basis: "street-centreline" });
    expect(one[0].startVertex.index).toBe(0);
    const atoms = EDGES().map((a, i) => (i === 2 ? { ...a, role: "front", frontBasis: "street-centreline", facingRoad: { roadNodeId: "road:2", classification: "local", provenance: "x", osmHighwayTag: null } } : a));
    expect(F(build(record({ boundaryEdges: V(atoms) })), "frontEdge").value).toHaveLength(2);
  });
  it("frontEdgeBearingDeg is a TRUE bearing, clockwise from north, start of the first front seg to the end of the last: a west-to-east front reads 90", () => {
    const dims = F(build(record()), "envelopeDimensions").value;
    expect(dims.frontEdgeBearingDeg).toBe(90);
    expect(dims.frontEdgeBearingMeaning).toMatch(/true bearing, degrees clockwise from north/);
  });
});

describe("small confirmations", () => {
  it("no statePlaneConvergenceDeg key is in the document: the convergence is under statePlaneCrs", () => {
    const d = build(record({ statePlaneCrs: spFact(), statePlaneConvergenceDeg: convFact() }));
    expect(Object.keys(d.facts)).not.toContain("statePlaneConvergenceDeg");
    expect(JSON.stringify(d)).not.toMatch(/"statePlaneConvergenceDeg"/);
    expect(F(d, "statePlaneCrs").value.gridConvergenceDeg.value).toBe(1.334123);
  });
  it.each(["off", "shadow"] as const)("doorMode %s: the full fixed key list, every field not_on_record with a reason (only the parcel id is echoed)", (mode) => {
    const r = { ...record({ statePlaneCrs: spFact(), soil: V({ bulkDensitySurfaceGPerCm3: 1.2 }) }), mode };
    const d = build(r);
    expect(d.doorMode).toBe(mode);
    expect(Object.keys(d.facts).sort()).toEqual([...SITE_FACTS_FIELD_NAMES].sort());
    expect(validateSiteFacts(d)).toEqual({ ok: true });
    for (const k of SITE_FACTS_FIELD_NAMES) {
      if (k === "parcelId") {
        expect(F(d, k).status).toBe("on_record");
        continue;
      }
      if (k === "setbacksPerSideFt") {
        for (const side of Object.values(F(d, k) as Record<string, any>)) expect(side).toMatchObject({ value: null, status: "not_on_record", conditional: false });
        continue;
      }
      expect(F(d, k), k).toMatchObject({ value: null, status: "not_on_record" });
      expect(F(d, k).reason, k).toMatch(/Smart Site does not serve this county yet/);
    }
    expect(d.gaps.length).toBeGreaterThan(30);
  });
});

describe("served words carry no internal labels", () => {
  // A drafting app reads reason and wouldComeFrom as plain words: no PR numbers, repo or service names, or "one door" jargon.
  const INTERNAL = /#\d{3}|hauska-|[Ff]actory|retrieval-api|engine-api|live-facts|one-door|one door|\bmode (on|off|shadow)\b/;
  it.each([
    ["an empty record", () => build(record())],
    ["doorMode off", () => build({ ...record(), mode: "off" as const })],
    ["live route unreachable", () => buildLive(record(), { kind: "skip" } as OneDoorLiveFactsResult)],
    ["no live result", () => buildLive(record(), undefined)],
  ])("%s", (_name, make) => {
    const d = make();
    const words: string[] = [];
    for (const f of Object.values(d.facts) as any[]) for (const k of ["reason", "source", "method"]) if (typeof f?.[k] === "string") words.push(f[k]);
    for (const g of d.gaps) words.push(String(g.reason ?? ""), String(g.wouldComeFrom ?? ""));
    for (const w of words) expect(w).not.toMatch(INTERNAL);
  });
});

describe("canonical JSON: the fixed test vector", () => {
  const dir = new URL("./fixtures/", import.meta.url);
  const doc = JSON.parse(readFileSync(new URL("canonical-vector.json", dir), "utf8"));
  const expected = JSON.parse(readFileSync(new URL("canonical-vector.expected.json", dir), "utf8")) as { canonical: string; sha256: string };
  it("canonicalizes to the expected text and hashes to the expected sha256", () => {
    const { sha256: _omit, ...body } = doc;
    void _omit;
    expect(canonicalJson(body)).toBe(expected.canonical);
    expect(siteFactsSha256(doc)).toBe(expected.sha256);
    expect(expected.sha256).toBe("ef15386b6a6d07844be32a2878160edb0cac6419c1792605d93af9bdac9238bf");
  });
  it("number rule: integral float 5, negative zero 0, 1e-7, 1e21 and a big integral value, ECMAScript Number::toString", () => {
    const c = canonicalJson({ a: 5.0, b: -0, c: 1e-7, d: 1e21, e: 123456789012345680000, f: 0.000001, g: 1.5e300, h: -1e-7 });
    expect(c).toBe('{"a":5,"b":0,"c":1e-7,"d":1e+21,"e":123456789012345680000,"f":0.000001,"g":1.5e+300,"h":-1e-7}');
  });
  it("keys sort by code point, not UTF-16 code unit: U+FFEE comes before U+1F600", () => {
    expect(["😀", "\uffee"].sort()).toEqual(["😀", "\uffee"]); // the JS default (code units) puts the astral key first
    expect(["😀", "\uffee"].sort(compareCodePoints)).toEqual(["\uffee", "😀"]);
    expect(canonicalJson({ "😀": 1, "\uffee": 2 })).toBe('{"\uffee":2,"😀":1}');
  });
  it("a non-finite number is an error", () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    expect(() => canonicalJson({ a: Infinity })).toThrow();
  });
  it("the independent Python check (scripts/site-facts-canonical-check.py) agrees byte for byte", () => {
    const script = fileURLToPath(new URL("../../../../../scripts/site-facts-canonical-check.py", import.meta.url));
    for (const exe of ["python3", "python", "py"]) {
      const r = spawnSync(exe, [script], { encoding: "utf8" });
      if (r.error) continue;
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(expected.sha256);
      return;
    }
    // No Python on this machine: the JS half above still pins the bytes. CI images carry python3.
  });
});

// ---------------------------------------------------------------------------
// A live lot shape: a simplified 7-point outline under 11 edge atoms, the front split at the atom numbering seam.
// Coordinates are a public parcel outline; no owner, address or parcel id from it is used.
// ---------------------------------------------------------------------------
describe("edges on a simplified outline, the front split at the seam", () => {
  const RING: LonLat[] = [
    [-97.293988, 30.126647], [-97.294421, 30.126618], [-97.29455, 30.126622], [-97.294783, 30.125689],
    [-97.292392, 30.123658], [-97.293248, 30.126464], [-97.293253, 30.126761],
  ];
  const PLACE = { lng: -97.293529, lat: 30.125192 };
  const along = (i: number, t: number): LonLat => {
    const a = RING[i]!;
    const b = RING[(i + 1) % RING.length]!;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  // The unsimplified ring the atoms were cut on: two extra points on segment 6 (the front) and two on segment 0.
  const ATOM_RING: LonLat[] = [
    along(6, 0.35), along(6, 0.7), RING[0]!, along(0, 0.3), along(0, 0.65),
    RING[1]!, RING[2]!, RING[3]!, RING[4]!, RING[5]!, RING[6]!,
  ];
  /** The atom writer's frame (hauska-engine projectRing): spherical metres about the vertex mean. */
  const atomFrame = (() => {
    const lng0 = ATOM_RING.reduce((s, p) => s + p[0], 0) / ATOM_RING.length;
    const lat0 = ATOM_RING.reduce((s, p) => s + p[1], 0) / ATOM_RING.length;
    const perDeg = (Math.PI / 180) * R;
    return ATOM_RING.map(([lng, lat]) => [(lng - lng0) * perDeg * Math.cos((lat0 * Math.PI) / 180), (lat - lat0) * perDeg] as [number, number]);
  })();
  const ROLES: Array<[string, string | null]> = [
    ["front", "road:front"], ["front", "road:front"], ["side_corner", "road:side"], ["side_corner", "road:side"], ["side_corner", "road:side"],
    ["rear", null], ["rear", null], ["side", null], ["side", null], ["side", null], ["front", "road:front"],
  ];
  const atoms = ROLES.map(([role, road], i) => ({
    ...edgeAtom(0, role, road, null),
    entityId: `48021:90002:boundary:${i}`,
    edgeIndex: i,
    setback: { state: "absent", basis: 'No setback row matched district "".' },
    interior: { ringCcw: true, centroidInside: true, inwardNormal: null, edgeEndpoints: [atomFrame[i]!, atomFrame[(i + 1) % 11]!] },
  }));
  const na = fact("not-applicable", undefined, { words: "Does not apply to this parcel" });
  const d = build(
    record({
      parcelGeometry: V({ geometry: { type: "Polygon", coordinates: [closed(RING)] }, placementPoint: PLACE, partCount: 1 }),
      boundaryEdges: V(atoms),
      buildableAreaSqFt: V(377080),
      setbackFrontFt: na,
      setbackSideFt: na,
      setbackRearFt: na,
      setbackCornerFt: na,
      zoningDistrict: fact("not-applicable", undefined, { words: "Unincorporated: the county does not zone" }),
    }),
  );
  const edges = F(d, "setbacksPerEdge").value as any[];

  it("ties every edge to the outline and merges the front split across the seam", () => {
    expect(edges.map((e) => [e.label, e.atomEdgeIndexes, e.segs])).toEqual([
      ["front", [10, 0, 1], [6]],
      ["street_side", [2, 3, 4], [0]],
      ["rear", [5], [1]],
      ["rear", [6], [2]],
      ["side", [7], [3]],
      ["side", [8], [4]],
      ["side", [9], [5]],
    ]);
    expect(edges.every((e) => e.lengthFt > 0 && !e.reason)).toBe(true);
    expect(F(d, "frontEdge").value).toHaveLength(1);
    expect(F(d, "envelopeDimensions").status).toBe("derived");
    expect((F(d, "lotDimensions").value as any).streetTied.status).toBe("derived");
  });

  it("states one area for the lot and the whole-lot buildable area", () => {
    expect(F(d, "buildableAreaSqFt").value).toBe(F(d, "lotAreaSqFt").value);
  });

  it("an edge says does-not-apply in the side's own words, never a lookup on an empty district", () => {
    const sides = F(d, "setbacksPerSideFt") as unknown as Record<string, Field<number>>;
    const byLabel: Record<string, string> = { front: "front", rear: "rear", side: "side", street_side: "streetSide" };
    for (const e of edges) expect(e.setbackFt.reason).toBe(sides[byLabel[e.label]!]!.reason);
    expect(sides.front!.reason).toContain("Does not apply");
  });

  it("the street name carries its reason", () => {
    expect(F(d, "streetName").status).toBe("not_on_record");
    expect(F(d, "streetName").reason).toBeTruthy();
    expect(edges.every((e) => e.streetName.value !== null || e.streetName.reason)).toBe(true);
  });

  it("two same-label atoms with no outline corner between them are one edge", () => {
    const sides = atoms.map((a) => (a.edgeIndex >= 2 && a.edgeIndex <= 4 ? { ...a, role: "side", facingRoad: null } : a));
    const out = build(record({ parcelGeometry: V({ geometry: { type: "Polygon", coordinates: [closed(RING)] }, placementPoint: PLACE, partCount: 1 }), boundaryEdges: V(sides) }));
    const merged = (F(out, "setbacksPerEdge").value as any[]).find((e) => e.atomEdgeIndexes.includes(3));
    expect(merged.atomEdgeIndexes).toEqual([2, 3, 4]);
    expect(merged.segs).toEqual([0]);
  });
});
