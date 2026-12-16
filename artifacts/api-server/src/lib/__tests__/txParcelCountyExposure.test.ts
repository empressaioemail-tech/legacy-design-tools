/**
 * Exposure gate for roster-derived Texas parcel counties (Nick 2026-12-16;
 * ruling 09-27: a county is served only from the ledger-derived set).
 *
 * A derived county routes only while its one-door mode is `on`; `off`,
 * `shadow`, an unreadable reader, and a never-asked county all route nothing
 * new. The hand-listed counties keep routing in every case.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../brokerageGisCache", () => ({
  tileKey: vi.fn(),
  getTxParcelTile: vi.fn(async () => null),
  putTxParcelTile: vi.fn(async () => {}),
}));

import {
  TX_PARCEL_COUNTIES,
  TX_PARCEL_COUNTIES_DERIVED,
  allStoreCounties,
  countiesContainingPoint,
  resolveTxParcelCounty,
  servedTxParcelCounties,
  storeCountiesContainingPoint,
} from "../brokerageTxParcels";
import { parcelNodeIdFromCountyQuery } from "../countyParcelQuery";
import { deriveTxgioStoreCounties } from "../txParcelCountiesDerived";
import {
  FAILURE_TTL_MS,
  MODE_TTL_MS,
  readerCountyModeSource,
  setTxParcelCountyModeSourceForTests,
  warmAllTxParcelCountyModes,
  warmTxParcelCountyModes,
  warmTxParcelCountyModesAt,
  type CountyModeAnswer,
} from "../txParcelCountyExposure";
import { setOneDoorFetcherForTests, resetOneDoorModeMemoryForTests } from "../oneDoor/oneDoorReaderClient";

const CONROE = { latitude: 30.3119, longitude: -95.4561 };
const AUSTIN = { latitude: 30.2672, longitude: -97.7431 };
const LEGACY = [
  "48453", "48491", "48029", "48021", "48209", "48091",
  "48027", "48309", "48187", "48055", "48053",
];

function modeSource(modes: Record<string, CountyModeAnswer>) {
  return vi.fn(async (fips: string): Promise<CountyModeAnswer> => modes[fips] ?? "off");
}

beforeEach(() => {
  vi.useRealTimers();
  setTxParcelCountyModeSourceForTests(null);
  setOneDoorFetcherForTests(null);
  resetOneDoorModeMemoryForTests();
});

describe("registry shape", () => {
  it("the hand list is exactly the 11 pre-existing counties", () => {
    expect(TX_PARCEL_COUNTIES.map((c) => c.fips).sort()).toEqual([...LEGACY].sort());
  });

  it("every other roster county is derived as a txgio-store entry (254 total)", () => {
    expect(TX_PARCEL_COUNTIES_DERIVED).toHaveLength(254 - 11);
    const all = [...TX_PARCEL_COUNTIES, ...TX_PARCEL_COUNTIES_DERIVED];
    expect(new Set(all.map((c) => c.fips)).size).toBe(254);
    for (const c of TX_PARCEL_COUNTIES_DERIVED) {
      expect(c.source).toBe("txgio-store");
      expect(c.serviceUrl).toBe(
        `https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_${c.fips}_lp.zip`,
      );
      expect(c.bbox.westLng).toBeLessThan(c.bbox.eastLng);
      expect(c.bbox.southLat).toBeLessThan(c.bbox.northLat);
    }
  });

  it("derivation skips hand-listed fips and rows lacking a URL or geometry", () => {
    const geo = { bbox: { westLng: 0, southLat: 0, eastLng: 1, northLat: 1 }, centroid: { latitude: 0.5, longitude: 0.5 } };
    const out = deriveTxgioStoreCounties(
      [
        { fips: "1", name: "A", geometry: { download_url: "u1" } },
        { fips: "2", name: "B", geometry: { download_url: "u2" } },
        { fips: "3", name: "C", geometry: { download_url: null } },
        { fips: "4", name: "D", geometry: { download_url: "u4" } },
      ],
      { "1": geo, "2": geo, "3": geo },
      new Set(["2"]),
    );
    expect(out.map((c) => c.fips)).toEqual(["1"]);
  });
});

describe("exposure follows the one-door mode", () => {
  it("mode ON: the county routes by point, bbox, store list and no-point fallback", async () => {
    setTxParcelCountyModeSourceForTests(modeSource({ "48339": "on" }));
    await warmTxParcelCountyModesAt(CONROE.latitude, CONROE.longitude);
    expect(resolveTxParcelCounty(CONROE)?.fips).toBe("48339");
    expect(storeCountiesContainingPoint(CONROE.latitude, CONROE.longitude).map((c) => c.fips)).toEqual(["48339"]);
    expect(countiesContainingPoint(CONROE.latitude, CONROE.longitude).map((c) => c.fips)).toEqual(["48339"]);
    expect(allStoreCounties().map((c) => c.fips)).toContain("48339");
  });

  it.each(["off", "shadow"] as const)("mode %s: the same county routes nowhere", async (mode) => {
    setTxParcelCountyModeSourceForTests(modeSource({ "48339": mode }));
    await warmTxParcelCountyModesAt(CONROE.latitude, CONROE.longitude);
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
    expect(storeCountiesContainingPoint(CONROE.latitude, CONROE.longitude)).toEqual([]);
    expect(countiesContainingPoint(CONROE.latitude, CONROE.longitude)).toEqual([]);
    expect(allStoreCounties().map((c) => c.fips)).not.toContain("48339");
  });

  it("never warmed: a derived county is not served", () => {
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
    expect(servedTxParcelCounties()).toBe(TX_PARCEL_COUNTIES);
  });

  it("mode source down (throws or unreadable): only the hand list routes", async () => {
    setTxParcelCountyModeSourceForTests(async () => {
      throw new Error("reader down");
    });
    await warmAllTxParcelCountyModes();
    expect(servedTxParcelCounties().map((c) => c.fips).sort()).toEqual([...LEGACY].sort());
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
    setTxParcelCountyModeSourceForTests(modeSource({ "48339": "unreadable" }));
    await warmTxParcelCountyModes(["48339"]);
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
  });

  it("an `on` county closes when the next probe is unreadable (no stale on)", async () => {
    vi.useFakeTimers();
    let answer: CountyModeAnswer = "on";
    setTxParcelCountyModeSourceForTests(async () => answer);
    await warmTxParcelCountyModes(["48339"]);
    expect(resolveTxParcelCounty(CONROE)?.fips).toBe("48339");
    answer = "unreadable";
    vi.advanceTimersByTime(MODE_TTL_MS + 1);
    await warmTxParcelCountyModes(["48339"]);
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
  });

  it("answers are cached for MODE_TTL_MS, failures retried after FAILURE_TTL_MS", async () => {
    vi.useFakeTimers();
    const src = modeSource({ "48339": "on", "48485": "unreadable" });
    setTxParcelCountyModeSourceForTests(src);
    await warmTxParcelCountyModes(["48339", "48485"]);
    await warmTxParcelCountyModes(["48339", "48485"]);
    expect(src).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(FAILURE_TTL_MS + 1);
    await warmTxParcelCountyModes(["48339", "48485"]);
    expect(src).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(MODE_TTL_MS);
    await warmTxParcelCountyModes(["48339"]);
    expect(src).toHaveBeenCalledTimes(4);
  });

  it("concurrent warms share one probe per county", async () => {
    const src = modeSource({ "48339": "on" });
    setTxParcelCountyModeSourceForTests(src);
    await Promise.all([warmTxParcelCountyModes(["48339"]), warmTxParcelCountyModes(["48339"])]);
    expect(src).toHaveBeenCalledTimes(1);
  });

  it("hand-listed counties are never probed and route in every mode", async () => {
    const src = modeSource({});
    setTxParcelCountyModeSourceForTests(src);
    await warmTxParcelCountyModes(LEGACY);
    expect(src).not.toHaveBeenCalled();
    expect(resolveTxParcelCounty(AUSTIN)?.fips).toBe("48453");
    expect(servedTxParcelCounties().map((c) => c.fips).sort()).toEqual([...LEGACY].sort());
  });

  it("one county on does not expose its neighbours", async () => {
    setTxParcelCountyModeSourceForTests(modeSource({ "48339": "on" }));
    await warmAllTxParcelCountyModes();
    const served = servedTxParcelCounties().map((c) => c.fips);
    expect(served).toContain("48339");
    expect(served).toHaveLength(LEGACY.length + 1);
  });
});

describe("the reader-backed mode source", () => {
  const probe = (status: number, body: unknown) =>
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status, body }));

  it("reads the mode from the reader's parcel-not-found 404 and from a record", async () => {
    probe(404, { errorClass: "parcel-not-found", mode: "on" });
    expect(await readerCountyModeSource("48339")).toBe("on");
    probe(200, { contract: "one-door-v1", mode: "shadow", facts: {}, countyFips: "48339" });
    expect(await readerCountyModeSource("48339")).toBe("shadow");
  });

  it("an unreachable or erroring reader is unreadable, never the last seen mode", async () => {
    probe(404, { errorClass: "parcel-not-found", mode: "on" });
    expect(await readerCountyModeSource("48339")).toBe("on");
    setOneDoorFetcherForTests(async () => ({ kind: "network" }));
    expect(await readerCountyModeSource("48339")).toBe("unreadable");
    probe(500, {});
    expect(await readerCountyModeSource("48339")).toBe("unreadable");
    setOneDoorFetcherForTests(async () => ({ kind: "not-configured" }));
    expect(await readerCountyModeSource("48339")).toBe("unreadable");
  });

  it("a pre-contract reader (no mode) reads as off", async () => {
    probe(404, { errorClass: "parcel-not-found" });
    expect(await readerCountyModeSource("48339")).toBe("off");
  });

  it("end to end through the cache: reader says on -> routes; reader dies -> closes", async () => {
    vi.useFakeTimers();
    probe(404, { errorClass: "parcel-not-found", mode: "on" });
    await warmTxParcelCountyModes(["48339"]);
    expect(resolveTxParcelCounty(CONROE)?.fips).toBe("48339");
    setOneDoorFetcherForTests(async () => ({ kind: "timeout" }));
    vi.advanceTimersByTime(MODE_TTL_MS + 1);
    await warmTxParcelCountyModes(["48339"]);
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
  });
});

describe("typed 'X County parcel N' shortcut follows the same gate", () => {
  it("a derived county resolves only while on; a hand-listed one always", async () => {
    setTxParcelCountyModeSourceForTests(modeSource({ "48339": "off" }));
    expect(await parcelNodeIdFromCountyQuery("Montgomery County parcel 100000")).toBeNull();
    expect(await parcelNodeIdFromCountyQuery("Burnet County parcel 49296")).toBe("48053:49296");
    setTxParcelCountyModeSourceForTests(modeSource({ "48339": "on" }));
    expect(await parcelNodeIdFromCountyQuery("Montgomery County parcel 100000")).toBe("48339:100000");
  });
});
