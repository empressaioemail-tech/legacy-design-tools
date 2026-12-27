import { afterEach, describe, expect, it } from "vitest";

import { resetOneDoorModeMemoryForTests, setOneDoorFetcherForTests, type OneDoorFact, type OneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import { buildSiteFacts, CONDITIONAL_FLATTEN_METHOD, type Field } from "./build";
import { canonicalJson, siteFactsSha256 } from "./canonical";
import { SITE_FACTS_ALWAYS_NOT_ON_RECORD, SITE_FACTS_FIELD_NAMES, validateSiteFacts } from "./fieldList";
import { matchEdgesToRing, type LonLat } from "./geometry";
import { readSiteFacts } from "./serve";

// ---------------------------------------------------------------------------
// Fixtures: a synthetic 100 ft x 200 ft lot. No real owner, address or parcel.
// ---------------------------------------------------------------------------
const R = 6_378_137;
const LON0 = -98.2;
const LAT0 = 30.5;
const M = 0.3048;
const lonlat = (xm: number, ym: number): LonLat => [LON0 + ((xm / (R * Math.cos((LAT0 * Math.PI) / 180))) * 180) / Math.PI, LAT0 + ((ym / R) * 180) / Math.PI];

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
    expect(doc.gaps.find((g) => g.field === "streetName")?.wouldComeFrom).toMatch(/street-name source/);
    expect(doc.followUps.join(" ")).toMatch(/File form/);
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
    expect(d.gaps.find((g) => g.field === "envelopeBasis")?.wouldComeFrom).toMatch(/#690/);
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
    expect(fe.value.edges).toHaveLength(2);
    expect(fe.value.note).toMatch(/through or corner lot/);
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
    expect(F(d, "gridConvergenceDeg").method).toMatch(/true-north-aligned/);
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
    expect(F(d, "bfeDatum").reason).toMatch(/NAVD88/);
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
    expect(none.gaps.find((g) => g.field === "bulkDensitySurfaceGPerCm3")?.wouldComeFrom).toMatch(/live-facts/);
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
