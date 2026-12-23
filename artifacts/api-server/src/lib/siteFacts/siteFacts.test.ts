import { afterEach, describe, expect, it } from "vitest";

import { resetOneDoorModeMemoryForTests, setOneDoorFetcherForTests, type OneDoorFact, type OneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import { buildSiteFacts, CONDITIONAL_FLATTEN_METHOD, type Field } from "./build";
import { canonicalJson, siteFactsSha256 } from "./canonical";
import { SITE_FACTS_ALWAYS_NOT_ON_RECORD, SITE_FACTS_FIELD_NAMES, validateSiteFacts } from "./fieldList";
import { matchEdgesToRing, type LonLat } from "./geometry";
import { readSiteFacts } from "./serve";
import { setOneDoorLiveFetcherForTests, type OneDoorLiveFactsResult } from "../oneDoor/oneDoorLiveFacts";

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
    expect(doc.gaps.find((g) => g.field === "streetName")?.wouldComeFrom).toMatch(/street names/);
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
    monthly: [{ month: 1, meanTempF: 49.5 }],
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
    expect(c.value.annual.heatingDegreeDaysBase65F).toBe(1650);
    for (const k of SITE_FACTS_ALWAYS_NOT_ON_RECORD) expect(F(d, k).status, k).toBe("not_on_record");
  });

  it("an unreachable or unarmed route leaves soil and climate not_on_record, with a reason, never a default", () => {
    for (const live of [undefined, { kind: "skip" } as OneDoorLiveFactsResult, liveFacts(failedLive(), failedLive()), liveFacts()]) {
      const d = buildLive(record({ soil: fact("not-loaded") }), live);
      for (const k of ["saturatedHydraulicConductivitySurfaceUmPerS", "bulkDensitySurfaceGPerCm3", "hydrologicSoilGroup", "waterTableDepthMinFt", "noaaClimateNormals"]) {
        expect(F(d, k), k).toMatchObject({ value: null, status: "not_on_record" });
        expect(F(d, k).reason, k).toMatch(/\S/);
      }
    }
    expect(F(buildLive(record(), { kind: "skip" }), "bulkDensitySurfaceGPerCm3").reason).toMatch(/not reachable or not armed/);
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
    expect(seenPoints).toEqual([[LAT0, LON0]]);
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
      expect(F(d, k).reason).toMatch(/#691/);
    }
    expect(d.units.statePlane).toMatch(/not on record/);
    expect(d.gaps.map((g) => g.field)).toEqual(expect.arrayContaining(["ieccClimateZone", "statePlaneCrs"]));
  });
});
