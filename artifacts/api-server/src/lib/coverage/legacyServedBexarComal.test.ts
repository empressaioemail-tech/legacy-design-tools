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
import { seedCoverageRegistryForTests, setCoverageClientForTests } from "./coverageClient";
import { centralTexasLegacyRows, installFakeCoverageClient } from "./testCoverageFixtures";
import {
  LEGACY_SERVED_FIPS,
  resolveTxParcelCounty,
  servedTxParcelCounties,
  storeCountiesContainingPoint,
  txParcelCountyByFips,
} from "../brokerageTxParcels";
import { parcelNodeIdFromCountyQuery } from "../countyParcelQuery";
import { constraintSearchCounties } from "../parcelConstraintSearch";
import { nearestParcelsServingCounties } from "../txgioNearestParcels";

/**
 * Today's registry shape: the served counties on, Bexar/Comal/Bell/Guadalupe
 * loaded but off (never onboarded through the one door), Montgomery loaded/off.
 */
function rows(): CoverageCountyWire[] {
  const off = new Set(["48029", "48091", "48027", "48187"]);
  const base = centralTexasLegacyRows().map((r) =>
    off.has(r.countyFips) ? { ...r, oneDoorMode: "off" as const } : r,
  );
  return [
    ...base,
    {
      ...base.find((r) => r.countyFips === "48453")!,
      countyFips: "48339",
      name: "Montgomery",
      bbox: { west: -95.9, south: 30.0, east: -95.0, north: 30.6 },
      centroid: { lon: -95.5, lat: 30.3 },
      oneDoorMode: "off",
    },
  ];
}

// Downtown San Antonio and New Braunfels.
const SAN_ANTONIO = { latitude: 29.4241, longitude: -98.4936 };
const NEW_BRAUNFELS = { latitude: 29.703, longitude: -98.1245 };
const CONROE = { latitude: 30.3119, longitude: -95.4561 };

beforeEach(() => {
  setCoverageClientForTests(null);
  installFakeCoverageClient(rows());
});

describe("legacy-served Bexar and Comal (owner ruling 2026-12-19)", () => {
  it("the set is exactly Bexar and Comal", () => {
    expect([...LEGACY_SERVED_FIPS].sort()).toEqual(["48029", "48091"]);
  });

  it("a Bexar point and a Comal point still route to their store", () => {
    expect(resolveTxParcelCounty(SAN_ANTONIO)?.fips).toBe("48029");
    expect(resolveTxParcelCounty(NEW_BRAUNFELS)?.fips).toBe("48091");
    expect(storeCountiesContainingPoint(SAN_ANTONIO.latitude, SAN_ANTONIO.longitude).map((c) => c.fips)).toContain("48029");
    expect(storeCountiesContainingPoint(NEW_BRAUNFELS.latitude, NEW_BRAUNFELS.longitude).map((c) => c.fips)).toContain("48091");
  });

  it("county-name query and the envelope's fips lookup still admit them", async () => {
    expect(await parcelNodeIdFromCountyQuery("Bexar County parcel 101165")).toBe("48029:101165");
    expect(await parcelNodeIdFromCountyQuery("Comal County parcel 864")).toBe("48091:864");
    expect((await txParcelCountyByFips("48029"))?.source).toBe("txgio-store");
    expect((await txParcelCountyByFips("48091"))?.source).toBe("txgio-store");
  });

  it("Bell, Guadalupe and Montgomery (loaded, off) stay unserved", async () => {
    const served = servedTxParcelCounties().map((c) => c.fips);
    for (const fips of ["48027", "48187", "48339"]) {
      expect(served).not.toContain(fips);
      expect(await txParcelCountyByFips(fips)).toBeNull();
    }
    expect(resolveTxParcelCounty(CONROE)).toBeNull();
  });

  it("legacy-served is catalog routing only: not constraint search or nearest", () => {
    for (const fips of ["48029", "48091", "48339"]) {
      expect(constraintSearchCounties()).not.toContain(fips);
      expect(nearestParcelsServingCounties()).not.toContain(fips);
    }
  });

  it("an unreadable registry routes nothing, legacy included (fail closed)", async () => {
    seedCoverageRegistryForTests({
      ok: false, stale: true, readAt: null, revision: null,
      refusalCode: "coverage-fetch-failed", refusalReason: "down", counties: [],
    });
    expect(servedTxParcelCounties()).toEqual([]);
    expect(resolveTxParcelCounty(SAN_ANTONIO)).toBeNull();
    expect(await txParcelCountyByFips("48029")).toBeNull();
  });

  it("once the registry turns a legacy county on, the registry entry is used, once", () => {
    setCoverageClientForTests(null);
    installFakeCoverageClient(rows().map((r) => (r.countyFips === "48029" ? { ...r, oneDoorMode: "on" as const } : r)));
    const bexar = servedTxParcelCounties().filter((c) => c.fips === "48029");
    expect(bexar).toHaveLength(1);
    expect(bexar[0]!.bbox).toEqual({ westLng: -98.82, southLat: 29.1, eastLng: -98.11, northLat: 29.77 });
  });
});

describe("the dependency-free legacy FIPS set matches the legacy county list (12-19)", () => {
  it("lists exactly the legacy counties' FIPS", async () => {
    const { LEGACY_SERVED_FIPS: standalone } = await import("./legacyServedFips");
    const { LEGACY_SERVED_TX_PARCEL_COUNTIES } = await import("../brokerageTxParcels");
    expect([...standalone].sort()).toEqual(LEGACY_SERVED_TX_PARCEL_COUNTIES.map((c) => c.fips).sort());
  });
});
