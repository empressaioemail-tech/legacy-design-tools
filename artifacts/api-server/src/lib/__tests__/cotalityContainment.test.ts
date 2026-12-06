import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbSpy = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
}));

vi.mock("@workspace/db", () => ({
  db: dbSpy,
  placeLayerSnapshots: {},
}));

import { adaptersForInvestorTier } from "../brokerageTierGate";
import {
  readPlaceLayerSnapshot,
  writePlaceLayerSnapshot,
} from "../placeLayerSnapshots";

const ENV_KEYS = [
  "COTALITY_LICENSED_ENABLED",
  "COTALITY_PROPERTY_KEY",
  "COTALITY_PROPERTY_SECRET",
];

describe("Cotality containment (api-server)", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    dbSpy.select.mockReset();
    dbSpy.insert.mockReset();
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("the free plan carries no cotality: adapter", () => {
    const keys = adaptersForInvestorTier("free").map((a) => a.adapterKey);
    expect(keys.filter((k) => k.startsWith("cotality:"))).toEqual([]);
    expect(keys).toContain("fema:nfhl-flood-zone");
  });

  it("stored cotality: snapshots are neither read nor written unless enabled", async () => {
    process.env.COTALITY_PROPERTY_KEY = "k";
    process.env.COTALITY_PROPERTY_SECRET = "s";
    const read = await readPlaceLayerSnapshot({
      adapterKey: "cotality:property",
      latitude: 30.5,
      longitude: -97.6,
    });
    expect(read).toBeNull();
    await writePlaceLayerSnapshot({
      adapterKey: "cotality:property",
      latitude: 30.5,
      longitude: -97.6,
      result: { payload: { a: 1 } } as never,
    });
    expect(dbSpy.select).not.toHaveBeenCalled();
    expect(dbSpy.insert).not.toHaveBeenCalled();
  });

  it("other adapters' snapshots still reach the database", async () => {
    dbSpy.select.mockImplementation(() => {
      throw new Error("db reached");
    });
    await readPlaceLayerSnapshot({
      adapterKey: "fema:nfhl-flood-zone",
      latitude: 30.5,
      longitude: -97.6,
    });
    expect(dbSpy.select).toHaveBeenCalled();
  });
});
