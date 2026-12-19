import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://coverage-test:unused@127.0.0.1:1/unused";
  }
});

vi.mock("@workspace/db", () => ({
  db: {},
  txgioParcel: {},
  txgioAddress: {},
}));

import type { CoverageCountyWire } from "./wire";
import { setCoverageClientForTests } from "./coverageClient";
import {
  constraintSearchFipsFromSnapshot,
  nearestParcelsFipsFromSnapshot,
} from "./countyRegistryServe";
import { centralTexasLegacyRows, installFakeCoverageClient, snapshotFromRows } from "./testCoverageFixtures";

const { constraintSearchCounties, isConstraintSearchCounty } = await import("../parcelConstraintSearch");
const { nearestParcelsServingCounties } = await import("../txgioNearestParcels");

/** Data loaded into parcel_record, but the one-door switch is off: not served. */
function loadedOffRow(fips: string, name: string): CoverageCountyWire {
  return {
    countyFips: fips,
    name,
    bbox: { west: -95.9, south: 30.0, east: -95.0, north: 30.6 },
    centroid: { lon: -95.5, lat: 30.3 },
    parcelCount: 1,
    loaded: true,
    oneDoorMode: "off",
    addressSource: "txgio-situs",
    rollSource: null,
    rollYear: null,
    tier: "stratmap-roll",
    routing: "bbox",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const rows = (): CoverageCountyWire[] => [
  ...centralTexasLegacyRows(),
  loadedOffRow("48339", "Montgomery"),
  loadedOffRow("48485", "Wichita"),
];

beforeEach(() => {
  setCoverageClientForTests(null);
});

describe("served = oneDoorMode on, never loaded", () => {
  it("constraint search leaves out loaded/off counties", () => {
    const fips = constraintSearchFipsFromSnapshot(snapshotFromRows(rows()));
    expect(fips).not.toContain("48339");
    expect(fips).not.toContain("48485");
    expect(fips).toContain("48453");
  });

  it("nearest parcels leaves out loaded/off counties", () => {
    const fips = nearestParcelsFipsFromSnapshot(snapshotFromRows(rows()));
    expect(fips).not.toContain("48339");
    expect(fips).not.toContain("48485");
    expect(fips).toContain("48453");
    // fips-only routing stays excluded from nearest, as before.
    expect(fips).not.toContain("48053");
  });

  it("live callers refuse Montgomery while its switch is off", () => {
    installFakeCoverageClient(rows());
    expect(isConstraintSearchCounty("48339")).toBe(false);
    expect(constraintSearchCounties()).not.toContain("48485");
    expect(nearestParcelsServingCounties()).not.toContain("48339");
    expect(nearestParcelsServingCounties()).not.toContain("48485");
  });

  it("a county loaded but switched on is served", () => {
    const on = { ...loadedOffRow("48339", "Montgomery"), oneDoorMode: "on" as const };
    const snap = snapshotFromRows([...centralTexasLegacyRows(), on]);
    expect(constraintSearchFipsFromSnapshot(snap)).toContain("48339");
    expect(nearestParcelsFipsFromSnapshot(snap)).toContain("48339");
  });
});
