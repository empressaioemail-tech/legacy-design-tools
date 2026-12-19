/**
 * L07: exposure follows retrieval-api /coverage oneDoorMode, not per-county probes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://coverage-test:unused@127.0.0.1:1/unused";
  }
});
import {
  centralTexasLegacyRows,
  installFakeCoverageClient,
} from "../coverage/testCoverageFixtures";
import { seedCoverageRegistryForTests } from "../coverage/coverageClient";
import type { CoverageCountyWire } from "../coverage/wire";

vi.mock("../brokerageGisCache", () => ({
  tileKey: vi.fn(),
  getTxParcelTile: vi.fn(async () => null),
  putTxParcelTile: vi.fn(async () => {}),
}));

import {
  allStoreCounties,
  countiesContainingPoint,
  resolveTxParcelCounty,
  servedTxParcelCounties,
  storeCountiesContainingPoint,
} from "../brokerageTxParcels";
import { deriveTxgioStoreCounties } from "../txParcelCountiesDerived";
import { warmTxParcelCountyModesAt } from "../txParcelCountyExposure";

const CONROE = { latitude: 30.3119, longitude: -95.4561 };
const AUSTIN = { latitude: 30.2672, longitude: -97.7431 };

function montgomeryRow(mode: "on" | "off" = "on"): CoverageCountyWire {
  return {
    countyFips: "48339",
    name: "Montgomery",
    bbox: { west: -95.7, south: 30.0, east: -95.0, north: 30.7 },
    centroid: { lon: -95.4561, lat: 30.3119 },
    parcelCount: 1,
    loaded: true,
    oneDoorMode: mode,
    addressSource: "txgio-situs",
    rollSource: null,
    rollYear: null,
    tier: null,
    routing: "bbox",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

beforeEach(() => {
  seedCoverageRegistryForTests(null);
  installFakeCoverageClient(centralTexasLegacyRows());
});

describe("roster derivation (ingest geometry, not a serving list)", () => {
  it("derivation skips rows lacking a URL or geometry", () => {
    const geo = {
      bbox: { westLng: 0, southLat: 0, eastLng: 1, northLat: 1 },
      centroid: { latitude: 0.5, longitude: 0.5 },
    };
    const out = deriveTxgioStoreCounties(
      [
        { fips: "1", name: "A", geometry: { download_url: "u1" } },
        { fips: "2", name: "B", geometry: { download_url: "u2" } },
        { fips: "3", name: "C", geometry: { download_url: null } },
      ],
      { "1": geo, "2": geo, "3": geo },
      new Set(["2"]),
    );
    expect(out.map((c) => c.fips)).toEqual(["1"]);
  });
});

describe("exposure follows registry oneDoorMode", () => {
  it("mode ON: Montgomery routes by point", async () => {
    installFakeCoverageClient([...centralTexasLegacyRows(), montgomeryRow("on")]);
    await warmTxParcelCountyModesAt(CONROE.latitude, CONROE.longitude);
    expect(resolveTxParcelCounty(CONROE)?.fips).toBe("48339");
    expect(storeCountiesContainingPoint(CONROE.latitude, CONROE.longitude).map((c) => c.fips)).toEqual([
      "48339",
    ]);
    expect(allStoreCounties().map((c) => c.fips)).toContain("48339");
  });

  it("mode off: Montgomery does not route", async () => {
    installFakeCoverageClient([...centralTexasLegacyRows(), montgomeryRow("off")]);
    await warmTxParcelCountyModesAt(CONROE.latitude, CONROE.longitude);
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
    expect(allStoreCounties().map((c) => c.fips)).not.toContain("48339");
  });

  it("unreadable registry: nothing routes", () => {
    seedCoverageRegistryForTests({
      ok: false,
      stale: true,
      readAt: null,
      revision: null,
      refusalCode: "coverage-fetch-failed",
      refusalReason: "down",
      counties: [],
    });
    expect(servedTxParcelCounties()).toEqual([]);
    expect(resolveTxParcelCounty(AUSTIN)).toBeNull();
  });

  it("legacy central-TX rows with on still route Austin to Travis", () => {
    expect(resolveTxParcelCounty(AUSTIN)?.fips).toBe("48453");
    expect(countiesContainingPoint(AUSTIN.latitude, AUSTIN.longitude).map((c) => c.fips)).toContain(
      "48453",
    );
  });
});