/**
 * Writes the four site-facts/1 sample documents for the Hauska reader, produced by the REAL builder from SYNTHETIC records.
 * Nothing here is a real parcel, owner or address. Run from artifacts/api-server:
 *   npx tsx src/lib/siteFacts/fixtures/makeSamples.ts <outDir>
 * Each file is the canonical JSON text (site-facts-canonical-json/1) of the document INCLUDING its sha256 key, so the bytes on disk
 * are exactly the bytes that were hashed (plus the sha256 member). Verify: parse, drop sha256, canonicalize, SHA-256, compare.
 *
 * Climate samples (site-facts-samples-v1.2/climate, Hauska ask 2): the setbacks-conditional record read with the one door's live
 * climate fact. The climate fact is a JSON file (the Fact the engine's /live-facts serves for the point):
 *   SAMPLE_LAT0=29.55 SAMPLE_LON0=-98.47 SAMPLE_LIVE=fixtures/climate-live-with-dewpoint.json SAMPLE_NAME=setbacks-conditional-dewpoint.json \
 *     npx tsx src/lib/siteFacts/fixtures/makeSamples.ts <outDir> --climate
 *   SAMPLE_LAT0=30.7 SAMPLE_LON0=-98.23 SAMPLE_LIVE=fixtures/climate-live-isd-dewpoint.json SAMPLE_NAME=setbacks-conditional-isd-dewpoint.json \
 *     npx tsx src/lib/siteFacts/fixtures/makeSamples.ts <outDir> --climate
 *   SAMPLE_LAT0=29.15 SAMPLE_LON0=-103.15 SAMPLE_LIVE=fixtures/climate-live-no-dewpoint.json SAMPLE_NAME=setbacks-conditional-no-dewpoint.json \
 *     npx tsx src/lib/siteFacts/fixtures/makeSamples.ts <outDir> --climate   (Big Bend: a normals station but no ISD station within 75 miles)
 * Without SAMPLE_LAT0/SAMPLE_LON0 the parcel is at the default point and the four original samples are written as before.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { OneDoorGroundElevationResult } from "../../oneDoor/oneDoorLiveFacts";
import type { OneDoorFact, OneDoorRecord } from "../../oneDoor/oneDoorReaderClient";
import { buildSiteFacts } from "../build";
import { canonicalJson, siteFactsSha256 } from "../canonical";
import type { LonLat } from "../geometry";

const A = 6_378_137;
const E2 = 0.006694379990141316;
const LON0 = Number(process.env.SAMPLE_LON0 ?? -97.74);
const LAT0 = Number(process.env.SAMPLE_LAT0 ?? 30.27);
const FT = 0.3048;
const s = Math.sin((LAT0 * Math.PI) / 180);
const Wd = 1 - E2 * s * s;
const Rm = (A * (1 - E2)) / Math.pow(Wd, 1.5);
const Rn = A / Math.sqrt(Wd);
const lonlat = (x: number, y: number): LonLat => [LON0 + ((x / (Rn * Math.cos((LAT0 * Math.PI) / 180))) * 180) / Math.PI, LAT0 + ((y / Rm) * 180) / Math.PI];

const SRC = { adapter: "synthetic-sample", vintage: "2026", asOf: "2026-12-01T00:00:00Z" };
const fact = (state: OneDoorFact["state"], value?: unknown, extra: Partial<OneDoorFact> = {}): OneDoorFact => ({
  state,
  ...(state === "value" ? { value } : {}),
  words: state === "value" ? "" : "Not on the county record",
  source: SRC,
  ...extra,
});
const V = (v: unknown) => fact("value", v);
const held = () => fact("held", undefined, { detail: { code: "SETBACK_TABLE_ABSENT" } });

const w = 50 * FT;
const h = 100 * FT;
const CORNERS: Array<[number, number]> = [[-w, -h], [w, -h], [w, h], [-w, h]];
const ring = CORNERS.map(([x, y]) => lonlat(x, y));
const geometry = V({
  geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!]] },
  placementPoint: { lng: LON0, lat: LAT0 },
  partCount: 1,
  areaSqM: 100 * FT * 200 * FT,
});

function edge(i: number, role: string | null, road: string | null, setbackFeet: number | null) {
  const a = CORNERS[i]!;
  const b = CORNERS[(i + 1) % 4]!;
  return {
    entityId: `48453:sample:boundary:${i}`,
    entityType: "property-boundary-edge",
    edgeIndex: i,
    role,
    adjacencyKind: role === "front" || role === "side_corner" ? "ROW" : "neighbor-parcel",
    facingRoad: road ? { roadNodeId: road, classification: "local", provenance: "synthetic", osmHighwayTag: null, streetName: `Sample Street ${road.slice(-1)}`, streetNameSource: "synthetic", streetNameAsOf: "2026-12-01" } : null,
    frontBasis: role === "front" ? "street-centreline" : null,
    setback: setbackFeet === null ? null : { feet: setbackFeet, provenance: "synthetic-table" },
    interior: { ringCcw: true, centroidInside: true, inwardNormal: null, edgeEndpoints: [[a[0], a[1]], [b[0], b[1]]] },
    propertyLineTags: { bearing: null, distanceFeet: null, provenance: null },
    status: "active",
  };
}

function record(over: Record<string, OneDoorFact | undefined> = {}, mode: "on" | "off" = "on"): OneDoorRecord {
  const facts: Record<string, OneDoorFact> = {
    situsAddress: V("100 SAMPLE ST"),
    situsCity: V("SAMPLETOWN"),
    situsState: V("TX"),
    situsZip: V("78000"),
    countyName: V("Sample County"),
    parcelGeometry: geometry,
    lotArea: V({ sqft: 20000, acres: 0.4591, method: "parcel-shape", display: "0.46 acres" }),
    lotDimensions: V({ shortSideFt: 100, longSideFt: 200, rectangularity: 1, irregular: false, partCount: 1, method: "parcel-shape-bounding-rectangle" }),
    setbackFrontFt: held(),
    setbackSideFt: held(),
    setbackRearFt: held(),
    setbackCornerFt: held(),
    buildableAreaSqFt: V(20000),
    envelopeBasis: V("whole_lot_no_setbacks_on_record"),
    boundaryEdges: V([edge(0, "front", "road:1", null), edge(1, "side", null, null), edge(2, "rear", null, null), edge(3, "side", null, null)]),
    zoningDistrict: V("R-1"),
    cityLimits: V("Sampletown"),
    flood: V([{ zone: "X", subtype: "AREA OF MINIMAL FLOOD HAZARD", isSfha: false, floodway: false, bfe: null, areaShare: 1, overlap: "single" }]),
    ...over,
  };
  for (const k of Object.keys(facts)) if (facts[k] === undefined) delete facts[k];
  return { parcelNodeId: "48453:sample", countyFips: "48453", mode, readAt: "2026-12-23T00:00:00Z", facts };
}

/**
 * facts.envelopeInset as the door serves it (hauska-engine #693, `deriveEnvelopeInsetFact`) for THIS synthetic lot with the conditional
 * front below (largest branch 40 ft), sides 7.5 and rear 10. Produced by running the engine's own function on the same synthetic record
 * on 2026-12-23 and pasted here: LDT does not import the engine. The rail figure beside it is the engine's `insetPerEdge` area on the
 * same setbacks in the engine's spherical frame (12808.09), which differs from the polygon's ellipsoid-frame 12750.00 by about 0.46 percent.
 */
const ENVELOPE_INSET_VALUE = {
  "ring": [
    [
      -97.74013462335083,
      30.269835030723176
    ],
    [
      -97.73986537664916,
      30.269835030723176
    ],
    [
      -97.73986537664916,
      30.270247453915236
    ],
    [
      -97.74013462335083,
      30.270247453915236
    ]
  ],
  "areaSqFt": 12750,
  "parcelAreaSqFt": 20000,
  "referencePoint": {
    "lng": -97.74,
    "lat": 30.27
  },
  "perSegmentInsetFt": [
    40,
    7.5,
    10,
    7.5
  ],
  "segmentLabels": [
    "front",
    "side",
    "rear",
    "side"
  ],
  "sideSetbacksFt": {
    "front": 40,
    "rear": 10,
    "side": 7.5,
    "streetSide": null
  },
  "flattenedConditionalSides": [
    "front"
  ],
  "method": "parcel outline inset segment by segment by its side's setback (front, rear, side, corner by the edge atom's label); a conditional setback uses its largest numeric branch value",
  "frame": "WGS84 ellipsoid local frame about the reference point: x = N*cos(lat0)*dLon and y = M*dLat with the radii of curvature M and N at the reference latitude, +y true north, metres to international feet"
};
const ENGINE_RAIL_BUILDABLE_AREA_SQFT = 12808.09;
const envelopeInset = V(ENVELOPE_INSET_VALUE);

const now = () => new Date("2026-12-23T12:00:00Z");
const conditionalFront = V({
  kind: "conditional",
  branches: [
    { condition: "2 stories or fewer", label: "Low", citation: "Sample ordinance Sec. 1", front: { value: 25, text: "25 ft" } },
    { condition: "height over 35 ft", label: "Tall", citation: "Sample ordinance Sec. 2", front: { value: 40, text: "40 ft" } },
  ],
});

/** A live ground-elevation answer as the engine serves it (synthetic numbers; NAVD88 as the 3DEP catalog states it). */
const GROUND: OneDoorGroundElevationResult = {
  kind: "fact",
  fact: fact("value", {
    lot: { minFt: 498.21, maxFt: 503.87, meanFt: 500.74, sampleCount: 10201 },
    envelope: null,
    verticalDatum: "NAVD88",
    verticalDatumText: "North American Vertical Datum of 1988 (NAVD 88)",
    unit: "international foot",
    sourceProject: "SAMPLE_B1_2017",
    acquisitionDate: "2017-03-22",
    resolutionMetersFetched: 1,
    nativePixelSize: 1,
    method: "mean, min and max of the USGS 3DEP bare-earth DEM cells whose centres fall inside the polygon (nodata and zero fill dropped)",
  }, { source: { adapter: "usgs:3dep-dem", vintage: "SAMPLE_B1_2017 2017-03-22", asOf: "2026-12-23T11:58:00Z" } }),
};
const floodAE = (datum: string) => V([{ zone: "AE", subtype: "AREA WITH BFE", isSfha: true, floodway: false, bfe: 502.4, bfeValues: [502.4], areaShare: 1, overlap: "single", verticalDatum: datum, lenUnit: "Feet" }]);
const GROUND_FOR: Record<string, OneDoorGroundElevationResult> = { "whole-lot.json": GROUND, "setbacks-conditional.json": GROUND, "flood-ngvd29.json": GROUND };

const samples: Record<string, OneDoorRecord> = {
  "whole-lot.json": record({ flood: floodAE("NAVD88") }),
  "flood-ngvd29.json": record({ flood: floodAE("NGVD29") }),
  "setbacks-conditional.json": record({
    setbackFrontFt: conditionalFront,
    setbackSideFt: V(7.5),
    setbackRearFt: V(10),
    setbackCornerFt: V(15),
    buildableAreaSqFt: V(ENGINE_RAIL_BUILDABLE_AREA_SQFT),
    envelopeBasis: V("setbacks"),
    envelopeInset,
    boundaryEdges: V([edge(0, "front", "road:1", 25), edge(1, "side", null, 7.5), edge(2, "rear", null, 10), edge(3, "side", null, 7.5)]),
  }),
  "corner-lot.json": record({
    setbackFrontFt: V(25),
    setbackSideFt: V(7.5),
    setbackRearFt: V(10),
    setbackCornerFt: V(15),
    buildableAreaSqFt: undefined,
    envelopeBasis: undefined,
    boundaryEdges: V([edge(0, "front", "road:1", 25), edge(1, "side_corner", "road:2", 15), edge(2, "front", "road:3", 25), edge(3, "side", null, 7.5)]),
  }),
  "door-off.json": record({}, "off"),
};

const out = process.argv[2];
if (!out) throw new Error("usage: makeSamples.ts <outDir> [--climate]");
mkdirSync(out, { recursive: true });
if (process.argv.includes("--climate")) {
  const livePath = process.env.SAMPLE_LIVE;
  const name = process.env.SAMPLE_NAME;
  if (!livePath || !name) throw new Error("--climate needs SAMPLE_LIVE (climate fact JSON) and SAMPLE_NAME");
  const climate = JSON.parse(readFileSync(livePath, "utf8")) as OneDoorFact;
  const doc = buildSiteFacts(samples["setbacks-conditional.json"]!, { now, live: { kind: "facts", facts: { climate } } as never }) as unknown as Record<string, unknown>;
  if (doc.sha256 !== siteFactsSha256(doc)) throw new Error(`${name}: sha256 does not match`);
  writeFileSync(join(out, name), canonicalJson(doc) + "\n", "utf8");
  console.log(name, doc.sha256);
  process.exit(0);
}
for (const [name, rec] of Object.entries(samples)) {
  const doc = buildSiteFacts(rec, { now, ground: GROUND_FOR[name] }) as unknown as Record<string, unknown>;
  if (doc.sha256 !== siteFactsSha256(doc)) throw new Error(`${name}: sha256 does not match`);
  writeFileSync(join(out, name), canonicalJson(doc) + "\n", "utf8");
  console.log(name, doc.sha256);
}
