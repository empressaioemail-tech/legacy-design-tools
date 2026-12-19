/**
 * Wichita (48485) and Montgomery (48339) as txgio-store parcel counties.
 *
 * They are NOT hand-listed: they are derived from the statewide roster and
 * routable only while their one-door mode is `on` (the mode source is
 * stubbed here). The exposure gate itself is covered in
 * txParcelCountyExposure.test.ts. The store reader is mocked (the
 * integration suite covers the real drizzle reader).
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import type { CoverageCountyWire } from "../coverage/wire";
import {
  centralTexasLegacyRows,
  installFakeCoverageClient,
} from "../coverage/testCoverageFixtures";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";

vi.mock("../brokerageGisCache", () => ({
  tileKey: vi.fn(),
  normalizeAddrKey: vi.fn(),
  getSpatialTile: vi.fn(async () => null),
  putSpatialTile: vi.fn(async () => {}),
  getPropertyAttr: vi.fn(async () => null),
  putPropertyAttr: vi.fn(async () => {}),
  getGeocodeClip: vi.fn(async () => null),
  putGeocodeClip: vi.fn(async () => {}),
  getTxParcelTile: vi.fn(async () => null),
  putTxParcelTile: vi.fn(async () => {}),
}));

vi.mock("../txgioParcelStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../txgioParcelStore")>();
  return {
    ...actual,
    queryTxgioParcelsGeoJson: vi.fn(),
    queryTxgioParcelByPropId: vi.fn(),
  };
});

import {
  allStoreCounties,
  countiesContainingPoint,
  queryTxCountyParcelByPropId,
  resolveTxParcelCounty,
  storeCountiesContainingPoint,
  txCountyAdapterKey,
  txCountyProviderLabel,
  txParcelCountyCatalog,
} from "../brokerageTxParcels";
import { queryTxgioParcelByPropId } from "../txgioParcelStore";
import { parcelNodeId, storedPropIdForms } from "../parcelNodeId";
import { PgDialect } from "drizzle-orm/pg-core";

const WICHITA_FALLS = { latitude: 33.9137, longitude: -98.4934 };
const CONROE = { latitude: 30.3119, longitude: -95.4561 };
const THE_WOODLANDS = { latitude: 30.1658, longitude: -95.4613 };

function wichitaRow(): CoverageCountyWire {
  return {
    countyFips: "48485",
    name: "Wichita",
    bbox: { west: -99.2, south: 33.6, east: -98.2, north: 34.2 },
    centroid: { lon: -98.4934, lat: 33.9137 },
    parcelCount: 1,
    loaded: true,
    oneDoorMode: "on",
    addressSource: "txgio-situs",
    rollSource: null,
    rollYear: null,
    tier: null,
    routing: "bbox",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function montgomeryRow(): CoverageCountyWire {
  return {
    countyFips: "48339",
    name: "Montgomery",
    bbox: { west: -95.7, south: 30.0, east: -95.0, north: 30.7 },
    centroid: { lon: -95.4561, lat: 30.3119 },
    parcelCount: 1,
    loaded: true,
    oneDoorMode: "on",
    addressSource: "txgio-situs",
    rollSource: null,
    rollYear: null,
    tier: null,
    routing: "bbox",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function byFips(fips: string) {
  return txParcelCountyCatalog().find((c) => c.fips === fips);
}

beforeEach(() => {
  vi.clearAllMocks();
  seedCoverageRegistryForTests(null);
  installFakeCoverageClient([...centralTexasLegacyRows(), wichitaRow(), montgomeryRow()]);
});

describe("registry: Wichita 48485 and Montgomery 48339", () => {
  it.each([
    ["48485", "Wichita"],
    ["48339", "Montgomery"],
  ])("%s is a point-routed txgio-store county named %s", (fips, name) => {
    const c = byFips(fips);
    expect(c?.name).toBe(name);
    expect(c?.source).toBe("txgio-store");
    expect(c?.routing).toBeUndefined();
    expect(c?.serviceUrl).toBe(
      `https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_${fips}_lp.zip`,
    );
    expect(c?.normalizeProps({ a: 1 })).toEqual({ a: 1 });
    expect(txCountyAdapterKey(c!)).toBe(`txgio:parcels:${fips}`);
    expect(txCountyProviderLabel(c!)).toBe(`${name} County parcels (TxGIO/StratMap)`);
    expect(allStoreCounties().map((s) => s.fips)).toContain(fips);
  });

  it("each centroid sits inside its own routing bbox", () => {
    for (const fips of ["48485", "48339"]) {
      const c = byFips(fips)!;
      expect(c.centroid.longitude).toBeGreaterThan(c.bbox.westLng);
      expect(c.centroid.longitude).toBeLessThan(c.bbox.eastLng);
      expect(c.centroid.latitude).toBeGreaterThan(c.bbox.southLat);
      expect(c.centroid.latitude).toBeLessThan(c.bbox.northLat);
    }
  });

  it("Wichita and Montgomery bboxes do not overlap each other", () => {
    const a = byFips("48485")!.bbox;
    const b = byFips("48339")!.bbox;
    const overlaps =
      a.westLng <= b.eastLng &&
      a.eastLng >= b.westLng &&
      a.southLat <= b.northLat &&
      a.northLat >= b.southLat;
    expect(overlaps).toBe(false);
  });
});

describe("bbox/point routing", () => {
  it("routes a Wichita Falls pin to Wichita", () => {
    expect(resolveTxParcelCounty(WICHITA_FALLS)?.fips).toBe("48485");
    expect(storeCountiesContainingPoint(WICHITA_FALLS.latitude, WICHITA_FALLS.longitude).map((c) => c.fips)).toEqual(["48485"]);
    expect(countiesContainingPoint(WICHITA_FALLS.latitude, WICHITA_FALLS.longitude).map((c) => c.fips)).toEqual(["48485"]);
  });

  it("routes Conroe and The Woodlands pins to Montgomery", () => {
    expect(resolveTxParcelCounty(CONROE)?.fips).toBe("48339");
    expect(resolveTxParcelCounty(THE_WOODLANDS)?.fips).toBe("48339");
  });

  it("routes a small in-county viewport bbox to each county", () => {
    expect(
      resolveTxParcelCounty({ bbox: { westLng: -98.5, southLat: 33.91, eastLng: -98.49, northLat: 33.92 } })?.fips,
    ).toBe("48485");
    expect(
      resolveTxParcelCounty({ bbox: { westLng: -95.46, southLat: 30.31, eastLng: -95.45, northLat: 30.32 } })?.fips,
    ).toBe("48339");
  });

  it("REGRESSION: Austin, Waco, Temple routing is unchanged; Dallas is still unsupported", () => {
    expect(resolveTxParcelCounty({ latitude: 30.2672, longitude: -97.7431 })?.fips).toBe("48453");
    expect(resolveTxParcelCounty({ latitude: 31.5493, longitude: -97.1467 })?.fips).toBe("48309");
    expect(resolveTxParcelCounty({ latitude: 31.0982, longitude: -97.3428 })?.fips).toBe("48027");
    expect(resolveTxParcelCounty({ latitude: 32.7767, longitude: -96.797 })).toBeNull();
  });
});

describe("identity hop (buildable-envelope parcel fetch by node id)", () => {
  it("a 48339 node id resolves its county and reaches the store reader with the canonical prop id", async () => {
    vi.mocked(queryTxgioParcelByPropId).mockResolvedValueOnce({
      geojson: { type: "FeatureCollection", features: [] },
      featureCount: 0,
      queryMode: "pin",
    } as unknown as Awaited<ReturnType<typeof queryTxgioParcelByPropId>>);
    const county = byFips("48339")!;
    await queryTxCountyParcelByPropId({ county, propId: "100000" });
    expect(queryTxgioParcelByPropId).toHaveBeenCalledWith({
      countyFips: "48339",
      countyName: "Montgomery",
      propId: "100000",
    });
  });

  it("the store spellings of a Montgomery id: integer and 8-zero-padded both reach the same row", () => {
    expect(storedPropIdForms("100000")).toEqual(["100000", "100000.00000000"]);
    expect(storedPropIdForms("100000.00000000")).toEqual(["100000.00000000", "100000"]);
  });

  it("non-numeric and empty ids are asked for as given (no invented spellings)", () => {
    expect(storedPropIdForms("R12345")).toEqual(["R12345"]);
    expect(storedPropIdForms("abc.00000000")).toEqual(["abc.00000000"]);
    expect(storedPropIdForms("  ")).toEqual([]);
  });

  it("the tile/store stamp of the '.00000000' row IS the canonical id (12-19; factory place_key form); the fetch still binds both stored forms", () => {
    expect(parcelNodeId("48339", "100000.00000000")).toBe("48339:100000");
    expect(parcelNodeId("48339", "100000")).toBe("48339:100000");
  });

  it("WIRING: the real store reader binds BOTH spellings of the id (and the county) in its WHERE", async () => {
    const actual = await vi.importActual<typeof import("../txgioParcelStore")>("../txgioParcelStore");
    let captured: unknown = null;
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: (w: unknown) => {
            captured = w;
            return { limit: async () => [] };
          },
        }),
      }),
    };
    const out = await actual.queryTxgioParcelByPropId({
      countyFips: "48339",
      countyName: "Montgomery",
      propId: "100000",
      database: fakeDb as never,
    });
    expect(out).toBeNull();
    const q = new PgDialect().sqlToQuery(captured as never);
    expect(q.params).toEqual(expect.arrayContaining(["48339", "100000", "100000.00000000"]));
  });
});
