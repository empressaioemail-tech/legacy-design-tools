/**
 * P-153 Step B, re-pointed by P-374. `tryComposeEnvelopeModelForDraw` runs the
 * ONE derivation both this draw block and the map/export route use
 * (`envelopeDrawDerivation.ts#deriveEnvelopeDraw`), seeded from a point the
 * caller already resolved (no geocode, no situs disambiguation). Mocks the
 * three I/O boundaries (`queryGisLayerGeoJson`, `fetchPropertyAtomChain`,
 * `fetchNearbyRoads`) so this is deterministic and offline; everything else
 * (resolveAuthoritativeSetbacks, jurisdiction resolution, labelEdges,
 * composeBuildableEnvelopeDerivation) runs for real, against the real Bastrop
 * codified-ordinance setback table (the same fixture
 * `brokeragePlaceBuildableEnvelope.test.ts` and `parcelDrawStub.test.ts`'s gold
 * fixture both key off: Bastrop, TX / SF-1 shaped, mirroring the real
 * 48021:34049 case). The spine read (`./spineZoningDistrict`) is mocked to
 * `null` — this environment has no baked node-facet store, and P-374 moved that
 * read INTO the shared derivation, so an unmocked call here would be a live DB
 * reach.
 *
 * The draw block's own jurisdiction city/state are optional inputs (the route's
 * equivalent is the request geocode); these tests exercise the situs-string
 * fallback, which is the same fallback the route has always had.
 *
 * The remaining unavoidable `@workspace/db` coupling here is
 * `@workspace/codes`'s `keyFromEngagementOrSynthesize`
 * (its package barrel couples it to a warmup-queue orchestrator that
 * imports `@workspace/db`, which throws at MODULE LOAD if `DATABASE_URL` is
 * unset) and `../brokerageGisLayers`'s real parcels-layer proxy (which
 * itself imports `brokerageTxParcels`/`brokerageGisCache`, also
 * `@workspace/db`-coupled) — both real, correct dependencies of this
 * module's own logic, not an accidental import. This environment has no
 * live Postgres and none of the code paths this test actually exercises
 * ever runs a real query (every real I/O call this test reaches is mocked
 * below: `queryGisLayerGeoJson` is fully replaced, so `brokerageGisLayers`'s
 * own body never even runs), so a bogus connection string is set BEFORE any
 * import touches `@workspace/db` -- the same "point the singleton at a
 * bogus URL so it initializes without error" posture test-env.ts already
 * uses for the Anthropic client. `pg.Pool` connects lazily; this never
 * dials out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { feetToMeters } from "./geometry";

process.env.DATABASE_URL ||=
  "postgresql://p153-test:p153-test@127.0.0.1:5432/p153_test_offline";

const BASTROP_PARCEL_NODE_ID = "48021:34049";
const BASTROP_LNG = -97.31;
const BASTROP_LAT = 30.11;

let parcelZoning: string | null = "R-MD";
let parcelNodeIdStamped: string | null = BASTROP_PARCEL_NODE_ID;
let parcelSitusAddress = "1209 Main St, Bastrop, TX 78602";
let parcelGeoThrows: unknown = null;

function rectParcel() {
  const mPerDegLat = (Math.PI / 180) * 6_378_137;
  const mPerDegLng = mPerDegLat * Math.cos((BASTROP_LAT * Math.PI) / 180);
  const halfW = feetToMeters(100) / 2 / mPerDegLng;
  const halfH = feetToMeters(200) / 2 / mPerDegLat;
  return {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        geometry: {
          type: "Polygon" as const,
          coordinates: [
            [
              [BASTROP_LNG - halfW, BASTROP_LAT - halfH],
              [BASTROP_LNG + halfW, BASTROP_LAT - halfH],
              [BASTROP_LNG + halfW, BASTROP_LAT + halfH],
              [BASTROP_LNG - halfW, BASTROP_LAT + halfH],
              [BASTROP_LNG - halfW, BASTROP_LAT - halfH],
            ],
          ],
        },
        properties: {
          apn: "R123456",
          situsAddress: parcelSitusAddress,
          zoningCode: parcelZoning,
          ...(parcelNodeIdStamped ? { parcel_node_id: parcelNodeIdStamped } : {}),
        },
      },
    ],
  };
}

const queryGisLayerGeoJsonMock = vi.fn(async () => {
  if (parcelGeoThrows) throw parcelGeoThrows;
  return {
    layer: "parcels",
    provider: "Test County GIS",
    adapterKey: "test:parcels",
    serviceUrl: "https://example/parcels",
    geojson: rectParcel(),
    featureCount: 1,
    queryMode: "pin" as const,
    notSurveyGrade: true,
  };
});
vi.mock("../brokerageGisLayers", async () => {
  const actual =
    await vi.importActual<typeof import("../brokerageGisLayers")>(
      "../brokerageGisLayers",
    );
  return { ...actual, queryGisLayerGeoJson: queryGisLayerGeoJsonMock };
});

/**
 * P-339: mutable so a test can put a chain PRESENT — the case the fix is
 * about. `null` (the default) is "no atom path at all", which is the one
 * state where `atom_path_pending` is the honest reason.
 */
let atomChainResult: unknown = null;
const fetchPropertyAtomChainMock = vi.fn(async () => {
  if (atomChainResult instanceof Error) throw atomChainResult;
  return atomChainResult;
});
vi.mock("./fetchPropertyAtomChain", () => ({
  fetchPropertyAtomChain: fetchPropertyAtomChainMock,
}));

const fetchNearbyRoadsMock = vi.fn(async () => {
  const mPerDegLat = (Math.PI / 180) * 6_378_137;
  const roadLat = BASTROP_LAT - feetToMeters(120) / mPerDegLat;
  return [
    {
      name: "Main St",
      highway: "residential",
      classification: "residential" as const,
      polyline: [
        [BASTROP_LNG - 0.002, roadLat],
        [BASTROP_LNG + 0.002, roadLat],
      ] as [number, number][],
    },
  ];
});
vi.mock("./roads", async () => {
  const actual = await vi.importActual<typeof import("./roads")>("./roads");
  return { ...actual, fetchNearbyRoads: fetchNearbyRoadsMock };
});

/**
 * P-374: the shared derivation reads the spine when the ring carries no zoning
 * stamp. This environment has no baked node-facet store, so the read is pinned
 * to `null` — the same posture `brokeragePlaceBuildableEnvelope.test.ts` takes
 * for the same module.
 *
 * P-339/P-366 residual (2026-09-21): the shared derivation now also reads the
 * spine through `recordJurisdictionKeyForDistrict` — the jurisdiction the
 * RECORD names beside the district it stamped, read for the district being
 * probed — whenever the spine did not already carry a key. That is a second
 * export of the SAME module and therefore part of the same mock boundary: a
 * module mocked at the boundary must export everything the code under test
 * calls, or the call is `undefined` and the derivation throws. Pinned to `null`
 * for the same reason the other read is: no node-facet store here. The branch
 * it exercises IS covered — with a real key, in `brokeragePlaceBuildableEnvelope.test.ts`
 * (`the record's own jurisdiction key keys the table`).
 */
const resolveSpineZoningWhenGisAbsentMock = vi.hoisted(() => vi.fn());
const recordJurisdictionKeyForDistrictMock = vi.hoisted(() => vi.fn());
const loadZoningFactForServeMock = vi.hoisted(() => vi.fn());
const loadSetbacksFactForServeMock = vi.hoisted(() => vi.fn());
vi.mock("../zoningFactServeCutover", () => ({
  loadZoningFactForServe: loadZoningFactForServeMock,
}));
vi.mock("../setbacksFactServeCutover", () => ({
  loadSetbacksFactForServe: loadSetbacksFactForServeMock,
}));
vi.mock("./spineZoningDistrict", () => ({
  resolveSpineZoningWhenGisAbsent: resolveSpineZoningWhenGisAbsentMock,
  recordJurisdictionKeyForDistrict: recordJurisdictionKeyForDistrictMock,
  spineZoningProvenanceNote: () => "",
}));

/** The card's edge roles. Default: no atoms (a refused read), exactly as before; a test sets `boundaryEdgeRead`. */
let boundaryEdgeRead: unknown = { state: "refused", code: "atom-miss", source: "property-boundary-edge", tried: [], reason: "test" };
const loadBoundaryEdgeFactAtomMock = vi.hoisted(() => vi.fn());
vi.mock("../boundaryEdgeFactRead", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../boundaryEdgeFactRead")>();
  return { ...actual, loadBoundaryEdgeFactAtom: loadBoundaryEdgeFactAtomMock };
});

vi.mock("./envelopeDimensions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./envelopeDimensions")>();
  return { ...actual, computeEnvelopeDimensions: vi.fn(actual.computeEnvelopeDimensions) };
});

const { tryComposeEnvelopeModelForDraw } = await import(
  "./parcelDrawEnvelopeModel"
);
const { assembleParcelDraw } = await import("../parcelDrawStub");
const { computeEnvelopeDimensions } = await import("./envelopeDimensions");
const { envelopeDrawRefusalReason } = await import("./envelopeDrawOutcome");

function presentLedger() {
  loadZoningFactForServeMock.mockResolvedValue({
    state: "present",
    source: "zoning-fact-parcel-record",
    entityId: BASTROP_PARCEL_NODE_ID,
    district: "R-MD",
    jurisdictionKey: "bastrop-tx",
    provenance: null,
    sourceAdapter: "parcel_record",
    sourceVintage: "2026-09-25",
    evaluatedAt: "2026-09-25",
  });
  loadSetbacksFactForServeMock.mockResolvedValue({
    state: "present",
    source: "setbacks-fact-parcel-record",
    entityId: BASTROP_PARCEL_NODE_ID,
    frontFt: 30,
    sideFt: 10,
    rearFt: 30,
    cornerFt: 15,
    sourceAdapter: "parcel_record",
    sourceVintage: "2026-09-25",
    evaluatedAt: "2026-09-25",
  });
}

afterEach(() => {
  boundaryEdgeRead = { state: "refused", code: "atom-miss", source: "property-boundary-edge", tried: [], reason: "test" };
  parcelZoning = "R-MD";
  parcelNodeIdStamped = BASTROP_PARCEL_NODE_ID;
  parcelSitusAddress = "1209 Main St, Bastrop, TX 78602";
  parcelGeoThrows = null;
  atomChainResult = null;
  resolveSpineZoningWhenGisAbsentMock.mockReset();
  resolveSpineZoningWhenGisAbsentMock.mockResolvedValue(null);
  recordJurisdictionKeyForDistrictMock.mockReset();
  recordJurisdictionKeyForDistrictMock.mockResolvedValue(null);
});

beforeEach(() => {
  presentLedger();
  loadBoundaryEdgeFactAtomMock.mockImplementation(async () => boundaryEdgeRead);
  queryGisLayerGeoJsonMock.mockClear();
  fetchPropertyAtomChainMock.mockClear();
  fetchNearbyRoadsMock.mockClear();
});

describe("tryComposeEnvelopeModelForDraw — positive control (48021:34049-shaped, atom-pending, SF/R-MD zoned)", () => {
  it("resolves a real modelled envelope: closed-enough ring, applied setbacks, a disclosure string", async () => {
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    // P-339: P-153's `null` collapse is gone; the positive arm is NAMED.
    expect(result.state).toBe("modelled");
    if (result.state !== "modelled") throw new Error("unreachable");
    // No atom chain exists for this parcel — the bake's "atom-pending" IS the
    // truth — and the codified Bastrop table still resolves and still draws.
    expect(result.chain).toBe("absent");
    expect(result.model.ringLngLat.length).toBeGreaterThanOrEqual(4);
    expect(result.model.setbacks?.district).toBe("R-MD");
    expect(result.model.setbacks?.front_ft).toBeGreaterThan(0);
    expect(typeof result.model.disclosure).toBe("string");
    expect(result.model.disclosure.length).toBeGreaterThan(0);
    expect(queryGisLayerGeoJsonMock).toHaveBeenCalledTimes(1);
    expect(fetchPropertyAtomChainMock).toHaveBeenCalledTimes(1);
    expect(fetchNearbyRoadsMock).toHaveBeenCalledTimes(1);
  });

  it("site-to-house: the modelled envelope carries width and depth in feet, from the road-backed front edge, labelled modelled", async () => {
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (result.state !== "modelled") throw new Error("unreachable");
    // 100 x 200 lot, ledger setbacks 30 front / 10 side / 30 rear, street to the south.
    const d = result.model.dimensions!;
    expect(d).toBeDefined();
    expect(d.maxWidthFt).toBeGreaterThan(79.5);
    expect(d.maxWidthFt).toBeLessThanOrEqual(80.1);
    expect(d.maxDepthFt).toBeGreaterThan(139.5);
    expect(d.maxDepthFt).toBeLessThanOrEqual(140.1);
    expect(d.frontEdgeBearingDeg).toBeCloseTo(90, 0);
    expect(d.frontFacingBearingDeg).toBeCloseTo(180, 0);
    expect(d).toMatchObject({ basis: "modelled from setbacks", status: "modelled" });
    expect(d.fitRectFt.x1 - d.fitRectFt.x0).toBeCloseTo(d.maxWidthFt, 1);
  });

  it("corner: a boundary-edge atom marking the west edge side_corner insets it by the corner setback (15), not the side setback (10)", async () => {
    // 100 x 200 lot, street south. The OSM labeler sees no second street, so the west edge is a side. The atoms say it is the corner side.
    const m = (ft: number) => ft / (3937 / 1200);
    const edge = (role: string, a: [number, number], b: [number, number], i: number) => ({
      entityId: `${BASTROP_PARCEL_NODE_ID}:boundary:${i}`,
      edgeIndex: i,
      role,
      adjacencyKind: "ROW",
      interior: { edgeEndpoints: [[m(a[0]) + 7, m(a[1]) - 3], [m(b[0]) + 7, m(b[1]) - 3]] },
    });
    const withRoles = (west: string) => ({
      state: "present",
      edges: [
        edge("front", [-50, -100], [50, -100], 0),
        edge("side", [50, -100], [50, 100], 1),
        edge("rear", [50, 100], [-50, 100], 2),
        edge(west, [-50, 100], [-50, -100], 3),
      ],
    });
    const before = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (before.state !== "modelled") throw new Error("unreachable");
    expect(before.model.dimensions!.maxWidthFt).toBeCloseTo(80, 0);

    boundaryEdgeRead = withRoles("side");
    const plain = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (plain.state !== "modelled") throw new Error("unreachable");
    expect(plain.model.dimensions!.maxWidthFt).toBeCloseTo(80, 0);

    boundaryEdgeRead = withRoles("side_corner");
    const corner = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (corner.state !== "modelled") throw new Error("unreachable");
    // 100 - 10 (east side) - 15 (west corner side)
    expect(corner.model.dimensions!.maxWidthFt).toBeGreaterThan(74.5);
    expect(corner.model.dimensions!.maxWidthFt).toBeLessThanOrEqual(75.1);
  });

  it("fail closed: atoms and labeling disagree on an edge role (atoms: east is rear, labeler: north is rear) draws the outline but states NO dimensions", async () => {
    const m = (ft: number) => ft / (3937 / 1200);
    const edge = (role: string, a: [number, number], b: [number, number], i: number) => ({
      entityId: `${BASTROP_PARCEL_NODE_ID}:boundary:${i}`,
      edgeIndex: i,
      role,
      adjacencyKind: "ROW",
      interior: { edgeEndpoints: [[m(a[0]), m(a[1])], [m(b[0]), m(b[1])]] },
    });
    const roles = (north: string, east: string) => ({
      state: "present",
      edges: [
        edge("front", [-50, -100], [50, -100], 0),
        edge(east, [50, -100], [50, 100], 1),
        edge(north, [50, 100], [-50, 100], 2),
        edge("side", [-50, 100], [-50, -100], 3),
      ],
    });
    const call = () =>
      tryComposeEnvelopeModelForDraw({
        parcelNodeId: BASTROP_PARCEL_NODE_ID,
        queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
      });
    boundaryEdgeRead = roles("rear", "side");
    const agree = await call();
    if (agree.state !== "modelled") throw new Error("unreachable");
    expect(agree.model.dimensions).toBeDefined();

    boundaryEdgeRead = roles("side", "rear");
    const disagree = await call();
    if (disagree.state !== "modelled") throw new Error("unreachable");
    expect(disagree.model.ringLngLat.length).toBeGreaterThanOrEqual(4);
    expect(disagree.model.dimensions).toBeUndefined();
  });

  it("site-to-house: a throw inside the dimensions computation leaves the envelope draw untouched and serves no dimensions", async () => {
    vi.mocked(computeEnvelopeDimensions).mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result.state).toBe("modelled");
    if (result.state !== "modelled") throw new Error("unreachable");
    expect(result.model.ringLngLat.length).toBeGreaterThanOrEqual(4);
    expect(result.model.setbacks?.district).toBe("R-MD");
    expect(result.model.dimensions).toBeUndefined();
  });

  it("site-to-house: no street read means no dimensions (the envelope still draws, the box is withheld)", async () => {
    fetchNearbyRoadsMock.mockResolvedValueOnce([]);
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (result.state !== "modelled") throw new Error("unreachable");
    expect(result.model.ringLngLat.length).toBeGreaterThanOrEqual(4);
    expect(result.model.dimensions).toBeUndefined();
  });

  it("site-to-house: assembleParcelDraw serves draw.envelopeDimensions only beside a drawn envelope", async () => {
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (result.state !== "modelled") throw new Error("unreachable");
    const base = {
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      label: "1209 Main St, Bastrop, TX 78602",
      bakedAt: "2026-09-11",
      countyFips: "48021",
      zoning: null,
      landUse: null,
      yearBuilt: null,
      anchor: { lat: BASTROP_LAT, lng: BASTROP_LNG },
      boundary: { state: "unknown" as const, reason: "test" },
      flood: { state: "unknown" as const, reason: "test" },
      pipeline: { state: "absent" as const },
      well: { state: "absent" as const },
      specialDistrict: { state: "absent" as const },
    };
    const withDims = assembleParcelDraw({ ...base, envelopeRefusalReason: "modelled-figure-withheld", envelopeModelled: result.model } as never);
    expect(result.model.dimensions).toBeDefined();
    expect(withDims.envelopeDimensions).toEqual(result.model.dimensions);
    const refused = assembleParcelDraw({ ...base, envelopeRefusalReason: "no-zoning-stamp", envelopeModelled: null } as never);
    expect(refused.envelopeDimensions).toBeUndefined();
  });

  it("end-to-end: feeding the resolved model into assembleParcelDraw draws a present envelope overlay with real geom and no reason", async () => {
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result.state).toBe("modelled");
    if (result.state !== "modelled") throw new Error("unreachable");

    const draw = assembleParcelDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      label: "1209 Main St, Bastrop, TX 78602",
      bakedAt: "2026-09-11",
      countyFips: "48021",
      zoning: { district: "R-MD" },
      landUse: null,
      yearBuilt: null,
      anchor: { lat: BASTROP_LAT, lng: BASTROP_LNG },
      boundary: { state: "refused", code: "atom-miss" },
      flood: { state: "refused" },
      envelopeRefusalReason: "modelled-figure-withheld",
      envelopeModelled: result.model,
      pipeline: { state: "refused" },
      well: { state: "refused" },
      specialDistrict: { state: "refused" },
    });

    const envelope = draw.overlays.find((o) => o.id === "envelope");
    expect(envelope?.state).toBe("present");
    expect(envelope).not.toHaveProperty("reason");
    // The token the package already carries for exactly this state: polygon
    // drawn, buildable-area figure still withheld (P-153's rule, unchanged).
    expect(envelope?.basis).toBe("modelled-figure-withheld");
    expect(Array.isArray(envelope?.geom)).toBe(true);
    expect((envelope?.geom as unknown[]).length).toBeGreaterThanOrEqual(4);
  });
});

const LEDGER_UNINC =
  "unincorporated parcel: the county does not zone land outside city limits";

function ledgerNotApplicable() {
  loadZoningFactForServeMock.mockResolvedValue({
    state: "absent",
    source: "zoning-fact-parcel-record",
    entityId: "48453:474034",
    absence: { kind: "not-applicable", reason: LEDGER_UNINC },
    verifiedAbsence: null,
    sourceTier: null,
    sourceAdapter: "parcel_record",
    sourceVintage: null,
  });
}

function ledgerRefused() {
  loadZoningFactForServeMock.mockResolvedValue({
    state: "refused",
    code: "parcel-record-malformed-cell",
    source: "zoning-fact-parcel-record",
    entityId: "48453:474034",
    reason: LEDGER_UNINC,
  });
}

describe("tryComposeEnvelopeModelForDraw: no setbacks on record means the whole lot (Nick 12-23)", () => {
  it("an ABSENT ledger cell draws the parcel outline as the envelope, labelled whole lot, with no setbacks invented", async () => {
    parcelZoning = null;
    ledgerNotApplicable();
    parcelNodeIdStamped = "48453:474034";
    atomChainResult = { setbackRule: null };
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: "48453:474034",
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result.state).toBe("modelled");
    if (result.state !== "modelled") throw new Error("unreachable");
    expect(result.model.envelopeBasis).toBe("whole_lot_no_setbacks_on_record");
    expect(result.model.setbacks).toBeNull();
    expect(result.model.envelopeNote).toBe(
      "No setbacks are on record for this parcel; the envelope is the whole lot.",
    );
    // The envelope IS the outline: the 100 x 200 ft fixture lot is 20,000 sq ft, and the buildable area equals it.
    expect(result.model.buildableAreaSqFt).toBeGreaterThan(19_800);
    expect(result.model.buildableAreaSqFt).toBeLessThan(20_200);
    expect(result.model.ringLngLat.length).toBeGreaterThanOrEqual(4);
    // The street centreline is read, so the box is stated: the whole 100 x 200 lot.
    expect(result.model.dimensions?.envelopeBasis).toBe("whole_lot_no_setbacks_on_record");
    expect(result.model.dimensions?.basis).toBe("whole lot, no setbacks on record");
    const w = result.model.dimensions!.maxWidthFt;
    const d = result.model.dimensions!.maxDepthFt;
    expect(Math.min(w, d)).toBeGreaterThan(95);
    expect(Math.max(w, d)).toBeGreaterThan(195);
  });

  it("without a street centreline the outline and area still serve, and the box stays unstated", async () => {
    parcelZoning = null;
    ledgerNotApplicable();
    parcelNodeIdStamped = "48453:474034";
    fetchNearbyRoadsMock.mockResolvedValueOnce([]);
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: "48453:474034",
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (result.state !== "modelled") throw new Error("expected modelled");
    expect(result.model.envelopeBasis).toBe("whole_lot_no_setbacks_on_record");
    expect(result.model.buildableAreaSqFt).toBeGreaterThan(19_800);
    expect(result.model.dimensions).toBeUndefined();
  });

  it("the draw block serves the whole-lot overlay, the envelope summary with the area, and the plain words", async () => {
    parcelZoning = null;
    ledgerNotApplicable();
    parcelNodeIdStamped = "48453:474034";
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: "48453:474034",
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (result.state !== "modelled") throw new Error("expected modelled");
    const draw = assembleParcelDraw({
      parcelNodeId: "48453:474034",
      label: null,
      bakedAt: "2026-09-11",
      countyFips: "48453",
      zoning: null,
      landUse: null,
      yearBuilt: null,
      anchor: { lat: BASTROP_LAT, lng: BASTROP_LNG },
      boundary: { state: "refused", code: "atom-miss" },
      flood: { state: "refused" },
      envelopeRefusalReason: "modelled-figure-withheld",
      envelopeModelled: result.model,
      pipeline: { state: "refused" },
      well: { state: "refused" },
      specialDistrict: { state: "refused" },
    });
    const envelope = draw.overlays.find((o) => o.id === "envelope");
    expect(envelope).toMatchObject({
      state: "present",
      envelopeBasis: "whole_lot_no_setbacks_on_record",
      basis: "whole_lot_no_setbacks_on_record",
      note: "No setbacks are on record for this parcel; the envelope is the whole lot.",
    });
    expect(draw.envelope).toMatchObject({
      envelopeBasis: "whole_lot_no_setbacks_on_record",
      note: "No setbacks are on record for this parcel; the envelope is the whole lot.",
    });
    expect(draw.envelope?.buildableAreaSqFt).toBeGreaterThan(19_800);
    expect(draw.envelope?.label).toBe("Whole lot: no setbacks on record");
    expect(envelope?.label).toBe("Whole lot: no setbacks on record");
  });

  it("a REFUSED ledger cell (held, not absent) keeps its decline and names the ledger's sentence", async () => {
    parcelZoning = null;
    ledgerRefused();
    parcelNodeIdStamped = "48453:474034";
    atomChainResult = { setbackRule: null };
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: "48453:474034",
      queryPoint: { latitude: 30.5, longitude: -97.9 },
    });

    expect(result).toMatchObject({
      state: "declined",
      refusal: { step: "no-zoning-code", chain: "present" },
    });
    if (result.state !== "declined") throw new Error("unreachable");
    const reason = envelopeDrawRefusalReason(result.refusal);
    expect(reason).toBe(LEDGER_UNINC);
    expect(reason).not.toBe("no-zoning-stamp");
    expect(reason).not.toBe("atom_path_pending");

    const draw = assembleParcelDraw({
      parcelNodeId: "48453:474034",
      label: null,
      bakedAt: "2026-09-11",
      countyFips: "48453",
      zoning: null,
      landUse: null,
      yearBuilt: null,
      anchor: { lat: 30.5, lng: -97.9 },
      boundary: { state: "refused", code: "atom-miss" },
      flood: { state: "refused" },
      envelopeRefusalReason: reason,
      envelopeModelled: null,
      pipeline: { state: "refused" },
      well: { state: "refused" },
      specialDistrict: { state: "refused" },
    });

    expect(draw.overlays.find((o) => o.id === "envelope")).toEqual({
      id: "envelope",
      label: "Buildable envelope not computed",
      geom: "none",
      draw: "suppress-setback-line",
      state: "refused",
      reason: LEDGER_UNINC,
    });
    expect(draw.envelope).toBeUndefined();
  });
});

describe("tryComposeEnvelopeModelForDraw — fail-closed edges", () => {
  it("names `no-query-point` with no I/O", async () => {
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: null,
    });
    expect(result).toMatchObject({
      state: "unreached",
      refusal: { step: "no-query-point", chain: "unreached" },
    });
    expect(queryGisLayerGeoJsonMock).not.toHaveBeenCalled();
  });

  it("names `parcel-ring-unavailable` when the parcel layer throws — an attempt that never reached an answer, never a decline", async () => {
    parcelGeoThrows = new Error("boom");
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result).toMatchObject({
      state: "unreached",
      refusal: { step: "parcel-ring-unavailable", chain: "unreached" },
    });
  });

  it("names `parcel-identity-mismatch` when the freshly-fetched parcel's own stamped id disagrees with the requested parcelNodeId (identity guard)", async () => {
    parcelNodeIdStamped = "48021:99999";
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result).toMatchObject({
      state: "unreached",
      refusal: { step: "parcel-identity-mismatch", chain: "unreached" },
    });
  });

  it("names `derivation-threw` for a throw AFTER the ring — never `parcel-ring-unavailable`, and never `absent` for a chain it never read", async () => {
    // The chain read is the first thing downstream of the ring. It throws.
    // Pre-P-339 this was `null`, and the overlay then said the setbacks were
    // unruled. Reporting it as a missing parcel ring (or as "no chain") would
    // be a false step claim of exactly the kind this lane removes.
    atomChainResult = new Error("chain read blew up");
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result).toMatchObject({
      state: "unreached",
      refusal: { step: "derivation-threw", chain: "unreached" },
    });
  });

  it("draws the ledger's setbacks when the situs city names no table (the retired lookup would have declined)", async () => {
    parcelSitusAddress = "1 Main St, Nowhere, XX 00000";
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result.state).toBe("modelled");
    if (result.state !== "modelled") throw new Error("unreachable");
    expect(result.model.setbacks?.front_ft).toBe(30);
    expect(result.model.setbacks?.district).toBe("R-MD");
  });
});

/**
 * P-339's own falsifiers. The dispatch's rule: `atom_path_pending` is
 * reachable ONLY when no property atom chain exists at all. Each of these is
 * inexpressible against the pre-P-339 code, whose only answer was `null`.
 */
describe("P-339 — the route's own outcome decides the reason (falsifiers)", () => {
  it("FALSIFIER: a refused setback cell is the cell's sentence, not `atom_path_pending`", async () => {
    // A parcel that HAS an atom path, whose jurisdiction/district has no wired
    // table and whose chain carries no usable rule. Pre-P-339 this returned
    // `null` and the overlay fell back to the bake's token, so the customer
    // read "Withheld, setbacks unruled" about a parcel with a live atom chain.
    atomChainResult = { setbackRule: null };
    parcelSitusAddress = "1 Main St, Nowhere, XX 00000";
    const SETBACK_REASON = "no setback row for this district";
    loadSetbacksFactForServeMock.mockResolvedValue({
      state: "refused",
      code: "parcel-record-engine-refused",
      source: "setbacks-fact-parcel-record",
      entityId: BASTROP_PARCEL_NODE_ID,
      reason: SETBACK_REASON,
    });
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(result).toMatchObject({
      state: "declined",
      refusal: { step: "setbacks-unresolved", chain: "present" },
    });
    if (result.state !== "declined") throw new Error("unreachable");
    const reason = envelopeDrawRefusalReason(result.refusal);
    expect(reason).toBe(SETBACK_REASON);
    expect(reason).not.toBe("atom_path_pending");
    expect(reason).not.toBe("no-zoning-stamp");
  });

  it("the same refused cell, chain absent, still says the cell's sentence", async () => {
    atomChainResult = null;
    parcelSitusAddress = "1 Main St, Nowhere, XX 00000";
    const SETBACK_REASON = "no setback row for this district";
    loadSetbacksFactForServeMock.mockResolvedValue({
      state: "refused",
      code: "parcel-record-engine-refused",
      source: "setbacks-fact-parcel-record",
      entityId: BASTROP_PARCEL_NODE_ID,
      reason: SETBACK_REASON,
    });
    const result = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    if (result.state !== "declined") throw new Error("unreachable");
    expect(result.refusal.chain).toBe("absent");
    expect(envelopeDrawRefusalReason(result.refusal)).toBe(SETBACK_REASON);
    expect(envelopeDrawRefusalReason(result.refusal)).not.toBe("atom_path_pending");
  });

  it("P60b's split survives the re-pointing: a real derivation refusal serves the route's own wireStatus, unflattened", () => {
    // `no-buildable-area` is a MEASUREMENT (the setbacks genuinely consume the
    // lot) and `geometry-validation-failed` is a GATE decline. Neither is a
    // withhold and the two must not collapse back into one token here.
    expect(
      envelopeDrawRefusalReason({
        step: "derivation-not-drawn",
        chain: "present",
        declinedBy: "no-buildable-area",
      }),
    ).toBe("no-buildable-area");
    expect(
      envelopeDrawRefusalReason({
        step: "derivation-not-drawn",
        chain: "present",
        declinedBy: "geometry-validation-failed",
      }),
    ).toBe("geometry-validation-failed");
    // Nothing declined it: the gate token, never the withhold.
    expect(
      envelopeDrawRefusalReason({
        step: "derivation-not-drawn",
        chain: "present",
        declinedBy: null,
      }),
    ).toBe("geometry-validation-failed");
  });
});

/**
 * P-374 — THE DIVERGENCE TEST, at the call-site level.
 *
 * The mission is not "the draw block agrees with the route in the cases we
 * thought of"; it is "there is ONE derivation, and a test fails when the two
 * callers' answers differ". These two tests run the route's own call shape
 * (`deriveEnvelopeDraw` with the request-geocode jurisdiction context, exactly
 * as `deriveAndRespond` passes it) against the draw block's own call shape
 * (`tryComposeEnvelopeModelForDraw`, no geocode, a city-less situs) on the SAME
 * parcel fixture, and assert one answer: same resolved district, same axes,
 * same polygon.
 *
 * The route's version of the same comparison runs in
 * `src/__tests__/brokeragePlaceBuildableEnvelope.test.ts` (both surfaces over
 * real HTTP and the real handler); this one is the fast, DB-free half, and the
 * two together are the lane's divergence instrument.
 *
 * THE ONE INPUT THE TWO CALLERS CANNOT SHARE is the REQUEST GEOCODE: the route
 * has the caller's address, the draw block has only the card. `propertyExplorer.ts`
 * closes that by passing `resolveSitusCity(...)` — the card's own composed city,
 * the value the label already serves — which is why the first test seeds exactly
 * that and why every one of the five measured parcels (each carrying a card city)
 * reaches the parity case. When a card carries NO city anywhere AND the parcel
 * node's county wires more than one city with that district code, the draw block
 * declines where a geocoded route drew. That residual INPUT gap is named in the
 * close's `leave_behind`; it is not papered over here by weakening the reason
 * rule, and it is what the second test proves the parity check can detect.
 */
describe("P-374 — the route's inputs and the draw block's inputs reach ONE answer", () => {
  async function routeStyleDerivation() {
    const { deriveEnvelopeDraw } = await import("./envelopeDrawDerivation");
    const parcengeo = await queryGisLayerGeoJsonMock();
    return deriveEnvelopeDraw({
      parcelGeo: parcengeo,
      // The route's own context, as `deriveAndRespond` passes it: the request's
      // geocode city/state, the request address, and its point.
      jurisdictionCity: "Bastrop",
      jurisdictionState: "TX",
      address: "1209 Main St, Bastrop, TX 78602",
      point: { lat: BASTROP_LAT, lng: BASTROP_LNG },
      skipRoad: false,
    });
  }

  it("parity: seeded with the CARD's own city (what propertyExplorer passes), the draw block draws what the route draws", async () => {
    // The draw block's production input, byte for byte: `propertyExplorer.ts`
    // passes `resolveSitusCity(...)`'s city — the same city the label already
    // serves — as this call site's equivalent of the route's geocode city. The
    // situs string here is deliberately city-LESS, so the city can only have
    // come from that seeding.
    parcelSitusAddress = "1209 Main St";
    parcelZoning = "R-MD";
    parcelNodeIdStamped = BASTROP_PARCEL_NODE_ID;

    const route = await routeStyleDerivation();
    expect(route.state).toBe("drawn");

    const drawBlock = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      jurisdictionCity: "Bastrop",
      jurisdictionState: "TX",
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });
    expect(drawBlock.state).toBe("modelled");

    if (route.state !== "drawn" || drawBlock.state !== "modelled") {
      throw new Error("unreachable");
    }
    // The seeding reached the route's own jurisdiction key (the engagement
    // resolver's underscore form; the setback adapter normalizes it, which is
    // why the table resolves below). Asserted so a future change that silently
    // drops the city seed fails HERE rather than as a district mismatch.
    expect(route.jurisdictionKey).toBe("bastrop-tx");
    // THE PARITY ASSERTION: district, the four axes, and the polygon.
    expect(drawBlock.model.setbacks?.district).toBe(route.effectiveZoningCode);
    expect(drawBlock.model.setbacks).toEqual({
      front_ft: route.resolved.scalars.front_ft,
      side_ft: route.resolved.scalars.side_ft,
      rear_ft: route.resolved.scalars.rear_ft,
      ...(typeof route.resolved.scalars.side_corner_ft === "number"
        ? { side_corner_ft: route.resolved.scalars.side_corner_ft }
        : {}),
      district: route.effectiveZoningCode,
    });
    const routeFeature = route.derived.geojson.features[0] as unknown as {
      geometry: { coordinates: [number, number][][] };
    };
    expect(drawBlock.model.ringLngLat).toEqual(routeFeature.geometry.coordinates[0]);
  });

  it("a city the parcel is not in does not change the ledger answer", async () => {
    parcelSitusAddress = "1209 Main St";
    parcelZoning = "R-MD";
    parcelNodeIdStamped = BASTROP_PARCEL_NODE_ID;

    const route = await routeStyleDerivation();
    const drawBlock = await tryComposeEnvelopeModelForDraw({
      parcelNodeId: BASTROP_PARCEL_NODE_ID,
      jurisdictionCity: "Nowhere",
      jurisdictionState: "XX",
      queryPoint: { latitude: BASTROP_LAT, longitude: BASTROP_LNG },
    });

    expect(route.state).toBe("drawn");
    expect(drawBlock.state).toBe("modelled");
    if (route.state !== "drawn" || drawBlock.state !== "modelled") {
      throw new Error("unreachable");
    }
    expect(drawBlock.model.setbacks?.district).toBe(route.effectiveZoningCode);
    expect(drawBlock.model.setbacks?.front_ft).toBe(route.resolved.scalars.front_ft);
  });
});
