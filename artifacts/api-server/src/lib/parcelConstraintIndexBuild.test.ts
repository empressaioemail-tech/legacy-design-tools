import { describe, expect, it } from "vitest";
import {
  buildConstraintIndexForCounty,
  indexRowFromBake,
  placeKeyRangeForCounty,
  propIdFromPlaceKey,
  type BakeRow,
  type ConstraintBuildStore,
  type ConstraintIndexColumns,
} from "./parcelConstraintIndexBuild";

const ctx = { buildRunId: "11111111-1111-4111-8111-111111111111", builtAt: new Date("2026-12-03T00:00:00Z") };
const tier1 = (acres: number) => ({
  baseFacts: { acres, lotAreaSqFt: acres * 43560, situsAddress: "1 MAIN ST" },
  acreage: acres,
});

function fakeStore(bake: BakeRow[]) {
  const calls: string[] = [];
  const written: ConstraintIndexColumns[] = [];
  const store: ConstraintBuildStore = {
    insertLedgerStarted: async () => void calls.push("ledger-started"),
    readBakeBatch: async ({ after, limit }) =>
      bake.filter((b) => (after ? b.placeKey > after : true)).slice(0, limit),
    upsertRows: async (rows) => {
      calls.push("upsert");
      written.push(...rows);
    },
    deleteSupersededRows: async () => (calls.push("delete-superseded"), 0),
    finishLedger: async (r) => void calls.push(`ledger-${r.outcome}`),
  };
  return { store, calls, written };
}

describe("place key helpers", () => {
  it("range covers exactly one county", () => {
    expect(placeKeyRangeForCounty("48021")).toEqual({ lo: "node:48021:", hi: "node:48021;" });
    expect("node:48021:123" < "node:48021;").toBe(true);
    expect("node:48055:1" < "node:48021;").toBe(false);
  });
  it("refuses prop id 0, blank and foreign keys (pe_pci_prop_id_chk)", () => {
    expect(propIdFromPlaceKey("node:48021:0", "48021")).toBeNull();
    expect(propIdFromPlaceKey("node:48021:", "48021")).toBeNull();
    expect(propIdFromPlaceKey("node:48055:5", "48021")).toBeNull();
    expect(propIdFromPlaceKey("node:48021:34137", "48021")).toBe("34137");
  });
});

describe("indexRowFromBake", () => {
  it("never carries a value under a non-present state, and names every rail", () => {
    const row = indexRowFromBake(
      { placeKey: "node:48021:34137", payloadJson: tier1(2.5), snapshotAt: "2026-11-01T00:00:00Z" },
      "48021",
      ctx,
    )!;
    expect(row.parcelNodeId).toBe("48021:34137");
    // flood and special district are not read by this build: honest, not invented
    expect(row.floodState).not.toBe("present");
    expect(row.floodInSfha).toBeNull();
    expect(row.etjState).toBe("unread");
    for (const [value, state] of [
      [row.acreageAcres, row.acreageState],
      [row.landUseCode, row.landUseState],
      [row.zoningDistrict, row.zoningState],
      [row.marketValue, row.marketValueState],
    ] as const) {
      expect(value !== null).toBe(state === "present");
    }
  });
  it("a row with no tier-1 payload is all-unread, never dropped or matched", () => {
    const row = indexRowFromBake({ placeKey: "node:48021:9", payloadJson: null, snapshotAt: null }, "48021", ctx)!;
    expect(row.acreageState).toBe("unread");
    expect(row.acreageAcres).toBeNull();
  });
});

describe("buildConstraintIndexForCounty", () => {
  it("refuses a county outside the v1 six without touching the store", async () => {
    const { store, calls } = fakeStore([]);
    const r = await buildConstraintIndexForCounty({ countyFips: "48201", invocation: "t", store });
    expect(r).toMatchObject({ ok: false, refused: true });
    expect(calls).toEqual([]);
  });
  it("writes the ledger BEFORE any row, batches, then removes superseded rows", async () => {
    const bake: BakeRow[] = ["1", "2", "3", "4", "5"].map((p) => ({
      placeKey: `node:48021:${p}`, payloadJson: tier1(1), snapshotAt: "2026-11-01T00:00:00Z",
    }));
    const { store, calls, written } = fakeStore(bake);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", store, batchSize: 2 });
    expect(r).toMatchObject({ ok: true, bakeRowsRead: 5, rowsWritten: 5 });
    expect(written).toHaveLength(5);
    expect(calls[0]).toBe("ledger-started");
    expect(calls.slice(-2)).toEqual(["delete-superseded", "ledger-succeeded"]);
  });
  it("an empty bake is a recorded refusal, not an empty success", async () => {
    const { store, calls } = fakeStore([]);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", store });
    expect(r).toMatchObject({ ok: false, refused: true });
    expect(calls).toEqual(["ledger-started", "ledger-refused"]);
  });
  it("a failing write is recorded as failed and keeps older rows", async () => {
    const { store, calls } = fakeStore([{ placeKey: "node:48021:1", payloadJson: tier1(1), snapshotAt: null }]);
    store.upsertRows = async () => { throw new Error("boom"); };
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", store });
    expect(r).toMatchObject({ ok: false, error: "boom" });
    expect(calls).toEqual(["ledger-started", "ledger-failed"]);
  });
});
