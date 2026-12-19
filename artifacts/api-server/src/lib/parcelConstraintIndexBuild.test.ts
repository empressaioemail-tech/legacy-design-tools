import { beforeEach, describe, expect, it } from "vitest";
import { installFakeCoverageClient, centralTexasLegacyRows } from "./coverage/testCoverageFixtures";
import {
  buildConstraintIndexForCounty,
  indexRowFromBake,
  parseParcelKeysFile,
  placeKeyRangeForCounty,
  propIdFromPlaceKey,
  type BakeRow,
  type ConstraintBuildStore,
  type ConstraintIndexColumns,
} from "./parcelConstraintIndexBuild";

beforeEach(() => {
  installFakeCoverageClient(centralTexasLegacyRows());
});

const ctx = { buildRunId: "11111111-1111-4111-8111-111111111111", builtAt: new Date("2026-12-03T00:00:00Z") };
const keys = (county: string, ...ids: string[]) => new Set(ids.map((i) => `${county}:${i}`));
const ALL = keys("48021", "1", "2", "3", "4", "5", "9", "77");
const tier1 = (acres: number) => ({
  baseFacts: { acres, lotAreaSqFt: acres * 43560, situsAddress: "1 MAIN ST" },
  acreage: acres,
});

function fakeStore(bake: BakeRow[], existing: string[] = [], lockHeld = false) {
  const calls: string[] = [];
  const written: ConstraintIndexColumns[] = [];
  const store: ConstraintBuildStore = {
    tryLockCounty: async () => {
      calls.push("lock");
      return lockHeld ? null : { release: async () => void calls.push("unlock") };
    },
    countExistingRows: async () => existing.length,
    readExistingPropIds: async ({ after, limit }) =>
      [...existing].sort().filter((id) => (after ? id > after : true)).slice(0, limit),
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
    const r = await buildConstraintIndexForCounty({ countyFips: "48201", invocation: "t", parcelKeys: ALL, store });
    expect(r).toMatchObject({ ok: false, refused: true });
    expect(calls).toEqual([]);
  });
  it("writes the ledger BEFORE any row, batches, then removes superseded rows", async () => {
    const bake: BakeRow[] = ["1", "2", "3", "4", "5"].map((p) => ({
      placeKey: `node:48021:${p}`, payloadJson: tier1(1), snapshotAt: "2026-11-01T00:00:00Z",
    }));
    const { store, calls, written } = fakeStore(bake);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store, batchSize: 2 });
    expect(r).toMatchObject({ ok: true, bakeRowsRead: 5, rowsWritten: 5 });
    expect(written).toHaveLength(5);
    expect(calls.slice(0, 2)).toEqual(["lock", "ledger-started"]);
    expect(calls.slice(-3)).toEqual(["delete-superseded", "ledger-succeeded", "unlock"]);
  });
  it("an empty bake is a recorded refusal, not an empty success", async () => {
    const { store, calls } = fakeStore([]);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store });
    expect(r).toMatchObject({ ok: false, refused: true });
    expect(calls).toEqual(["lock", "ledger-started", "ledger-refused", "unlock"]);
    expect((r as { reason: string }).reason).toContain("No tier-1 bake rows exist");
  });
  it("rows read but none usable says so, not that the bake is empty", async () => {
    const { store } = fakeStore([
      { placeKey: "node:48021:0", payloadJson: tier1(1), snapshotAt: null },
      { placeKey: "node:48021:", payloadJson: tier1(1), snapshotAt: null },
    ]);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store });
    expect(r).toMatchObject({ ok: false, refused: true });
    const reason = (r as { reason: string }).reason;
    expect(reason).toContain("Read 2 tier-1 bake rows");
    expect(reason).toContain("none had a usable parcel id");
  });
  it("refuses to start when another build for the county holds the lock", async () => {
    const { store, calls } = fakeStore([{ placeKey: "node:48021:1", payloadJson: tier1(1), snapshotAt: null }], [], true);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store });
    expect(r).toMatchObject({ ok: false, refused: true });
    expect(calls).toEqual(["lock"]);
  });
  it("a short bake does not delete the older rows (under 90% of what is there)", async () => {
    const existing = Array.from({ length: 20 }, (_, i) => String(i + 1));
    const bake: BakeRow[] = ["1", "2", "3"].map((p) => ({ placeKey: `node:48021:${p}`, payloadJson: tier1(1), snapshotAt: null }));
    const { store, calls } = fakeStore(bake, existing);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store });
    expect(r).toMatchObject({ ok: false, refused: true });
    expect((r as { reason: string }).reason).toContain("--allow-shrink");
    expect(calls).not.toContain("delete-superseded");
    expect(calls).toContain("ledger-refused");
  });
  it("--allow-shrink lets the smaller bake replace the old rows", async () => {
    const existing = Array.from({ length: 20 }, (_, i) => String(i + 1));
    const bake: BakeRow[] = ["1", "2", "3"].map((p) => ({ placeKey: `node:48021:${p}`, payloadJson: tier1(1), snapshotAt: null }));
    const { store, calls } = fakeStore(bake, existing);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store, allowShrink: true });
    expect(r).toMatchObject({ ok: true, rowsWritten: 3 });
    expect(calls).toContain("delete-superseded");
  });
  it("dry run writes nothing, takes no lock, and reports wouldWrite and wouldRemove", async () => {
    const existing = ["1", "2", "gone-1", "gone-2"];
    const bake: BakeRow[] = ["1", "2", "3"].map((p) => ({ placeKey: `node:48021:${p}`, payloadJson: tier1(1), snapshotAt: null }));
    const { store, calls, written } = fakeStore(bake, existing);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store, dryRun: true });
    expect(r).toEqual({ ok: true, dryRun: true, bakeRowsRead: 3, excludedNotInParcelRecord: 0, wouldWrite: 3, wouldRemove: 2 });
    expect(written).toHaveLength(0);
    expect(calls).toEqual([]);
  });
  it("two place keys that trim to one prop id are written once per batch", async () => {
    const bake: BakeRow[] = [
      { placeKey: "node:48021:77", payloadJson: tier1(1), snapshotAt: null },
      { placeKey: "node:48021:77 ", payloadJson: tier1(2), snapshotAt: null },
    ];
    const { store, written } = fakeStore(bake);
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store });
    expect(r).toMatchObject({ ok: true, rowsWritten: 1 });
    expect(written).toHaveLength(1);
  });
  it("the default batch is 1000", async () => {
    const { CONSTRAINT_BUILD_BATCH } = await import("./parcelConstraintIndexBuild");
    expect(CONSTRAINT_BUILD_BATCH).toBe(1_000);
  });
  it("a failing write is recorded as failed and keeps older rows", async () => {
    const { store, calls } = fakeStore([{ placeKey: "node:48021:1", payloadJson: tier1(1), snapshotAt: null }]);
    store.upsertRows = async () => { throw new Error("boom"); };
    const r = await buildConstraintIndexForCounty({ countyFips: "48021", invocation: "t", parcelKeys: ALL, store });
    expect(r).toMatchObject({ ok: false, error: "boom" });
    expect(calls).toEqual(["lock", "ledger-started", "ledger-failed", "unlock"]);
  });

  describe("parcel_record filter", () => {
    const bake48491: BakeRow[] = ["R1", "R2", "R3", "100001", "100002"].map((p) => ({
      placeKey: `node:48491:${p}`, payloadJson: tier1(1), snapshotAt: null,
    }));
    const inSet = keys("48491", "R1", "R2", "R3");
    it("writes only bake keys present in parcel_record and counts the rest as excluded", async () => {
      const { store, written } = fakeStore(bake48491);
      const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, parcelKeys: inSet });
      expect(r).toMatchObject({ ok: true, bakeRowsRead: 5, excludedNotInParcelRecord: 2, rowsWritten: 3 });
      expect(written.map((w) => w.propId).sort()).toEqual(["R1", "R2", "R3"]);
    });
    it("dry run reports bakeRowsRead, excludedNotInParcelRecord, wouldWrite, wouldRemove and writes nothing", async () => {
      const { store, written, calls } = fakeStore(bake48491, ["R1", "100001", "stale"]);
      const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, dryRun: true, parcelKeys: inSet });
      expect(r).toEqual({ ok: true, dryRun: true, bakeRowsRead: 5, excludedNotInParcelRecord: 2, wouldWrite: 3, wouldRemove: 2 });
      expect(written).toHaveLength(0);
      expect(calls).toEqual([]);
    });
    it("a dry run without a key set is unfiltered and says so (excluded is null)", async () => {
      const { store } = fakeStore(bake48491);
      const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, dryRun: true });
      expect(r).toMatchObject({ ok: true, dryRun: true, excludedNotInParcelRecord: null, wouldWrite: 5 });
    });
    it("a write without a key set (or an empty one) is refused before the lock, ledger or any row", async () => {
      for (const parcelKeys of [undefined, new Set<string>()]) {
        const { store, calls, written } = fakeStore(bake48491);
        const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, parcelKeys });
        expect(r).toMatchObject({ ok: false, refused: true });
        expect((r as { reason: string }).reason).toContain("--parcel-keys-file");
        expect(calls).toEqual([]);
        expect(written).toHaveLength(0);
      }
    });
    it("a key set that matches nothing is a refusal that names the exclusion, not an empty success", async () => {
      const { store, written } = fakeStore(bake48491);
      const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, parcelKeys: keys("48491", "ZZ") });
      expect(r).toMatchObject({ ok: false, refused: true });
      expect((r as { reason: string }).reason).toContain("none were in parcel_record (5 excluded)");
      expect(written).toHaveLength(0);
    });
    it("a key for another county never admits a row", async () => {
      const { store, written } = fakeStore([{ placeKey: "node:48491:R1", payloadJson: tier1(1), snapshotAt: null }]);
      const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, parcelKeys: keys("48021", "R1") });
      expect(r).toMatchObject({ ok: false, refused: true });
      expect(written).toHaveLength(0);
    });
    it("parseParcelKeysFile maps newline keys, tolerates CRLF, blanks, comments and foreign counties", () => {
      const set = parseParcelKeysFile("48491:R1\r\n\n# note\n 48491:R2 \n48021:9\nnode:48491:R3\n", "48491");
      expect([...set].sort()).toEqual(["48491:R1", "48491:R2"]);
    });
  });
});
