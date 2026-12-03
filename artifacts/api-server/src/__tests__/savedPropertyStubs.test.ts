/**
 * Saved-properties list stub reads: cap, cache, lean mode, failure isolation.
 * Pure unit test (injected reader, no DB, no network).
 */
import { describe, expect, it } from "vitest";
import {
  readSavedPropertyStubs,
  SAVED_STUB_CONCURRENCY,
  type StubReader,
} from "../lib/savedPropertyStubs";
import type { SmartSiteStub } from "../lib/smartSiteStub";

const stubOf = (id: string) => ({ parcelNodeId: id, label: `${id} MAIN ST, BASTROP, TX 78602` }) as unknown as SmartSiteStub;
const rowsOf = (n: number, label: string | null = null) =>
  Array.from({ length: n }, (_, i) => ({ parcelNodeId: `48021:${i}`, label }));

function instrumented(delayMs = 5) {
  let inFlight = 0;
  let peak = 0;
  const calls: string[] = [];
  const read: StubReader = async (id) => {
    calls.push(id);
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, delayMs));
    inFlight--;
    return stubOf(id);
  };
  return { read, calls, peak: () => peak };
}

describe("readSavedPropertyStubs", () => {
  it("never has more than the cap in flight (28 rows were all fired at once before)", async () => {
    const t = instrumented();
    const out = await readSavedPropertyStubs(rowsOf(28), { needRails: true, read: t.read, cache: new Map() });
    expect(out).toHaveLength(28);
    expect(t.calls).toHaveLength(28);
    expect(t.peak()).toBeLessThanOrEqual(SAVED_STUB_CONCURRENCY);
  });

  it("lean mode reads no stub for a row whose stored label already has a street", async () => {
    const t = instrumented();
    const labelled = rowsOf(10, "12 Mesquite Trl, Wimberley, TX 78676");
    const out = await readSavedPropertyStubs(labelled, { needRails: false, read: t.read, cache: new Map() });
    expect(t.calls).toHaveLength(0);
    expect(out.every((s) => s === null)).toBe(true);
  });

  it("lean mode still reads the rows that have no usable label (the label comes from the stub)", async () => {
    const t = instrumented();
    const rows = [
      { parcelNodeId: "48021:1", label: "12 Mesquite Trl, Wimberley, TX 78676" },
      { parcelNodeId: "48021:2", label: null },
      { parcelNodeId: "48021:3", label: "48021:3" },
    ];
    const out = await readSavedPropertyStubs(rows, { needRails: false, read: t.read, cache: new Map() });
    expect(t.calls.sort()).toEqual(["48021:2", "48021:3"]);
    expect(out[0]).toBeNull();
    expect(out[1]).not.toBeNull();
  });

  it("serves a repeat list from the cache, and shares one in-flight read between concurrent lists", async () => {
    const t = instrumented(20);
    const cache = new Map();
    const opts = { needRails: true, read: t.read, cache } as const;
    await Promise.all([
      readSavedPropertyStubs(rowsOf(8), opts),
      readSavedPropertyStubs(rowsOf(8), opts),
      readSavedPropertyStubs(rowsOf(8), opts),
    ]);
    expect(t.calls).toHaveLength(8);
    await readSavedPropertyStubs(rowsOf(8), opts);
    expect(t.calls).toHaveLength(8);
  });

  it("expires a cached stub after the TTL", async () => {
    const t = instrumented(1);
    const cache = new Map();
    let clock = 1_000;
    const opts = { needRails: true, read: t.read, cache, now: () => clock } as const;
    await readSavedPropertyStubs(rowsOf(2), opts);
    clock += 61_000;
    await readSavedPropertyStubs(rowsOf(2), opts);
    expect(t.calls).toHaveLength(4);
  });

  it("one throwing row does not fail the list, and a failure is not cached", async () => {
    let boom = true;
    const read: StubReader = async (id) => {
      if (id === "48021:1" && boom) throw new Error("reader down");
      return stubOf(id);
    };
    const cache = new Map();
    const first = await readSavedPropertyStubs(rowsOf(3), { needRails: true, read, cache });
    expect(first[0]).not.toBeNull();
    expect(first[1]).toBeNull();
    expect(first[2]).not.toBeNull();
    boom = false;
    const second = await readSavedPropertyStubs(rowsOf(3), { needRails: true, read, cache });
    expect(second[1]).not.toBeNull();
  });

  it("one stuck row is cut off at the per-row deadline instead of holding the list", async () => {
    const read: StubReader = (id) =>
      id === "48021:1" ? new Promise(() => undefined) : Promise.resolve(stubOf(id));
    const started = Date.now();
    const out = await readSavedPropertyStubs(rowsOf(3), {
      needRails: true,
      read,
      cache: new Map(),
      deadlineMs: 50,
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(out[1]).toBeNull();
    expect(out[0]).not.toBeNull();
  });

  it("never caches a transport-failed read: the next list asks the reader again (S3)", async () => {
    let down = true;
    let calls = 0;
    const read: StubReader = async (id) => {
      calls++;
      return down ? { stub: stubOf(id), transportFailed: true } : { stub: stubOf(id) };
    };
    const cache = new Map();
    const first = await readSavedPropertyStubs(rowsOf(2), { needRails: true, read, cache });
    expect(first.every((s) => s !== null)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(cache.size).toBe(0);
    down = false;
    await readSavedPropertyStubs(rowsOf(2), { needRails: true, read, cache });
    expect(calls).toBe(4);
    // and a good read IS cached
    await readSavedPropertyStubs(rowsOf(2), { needRails: true, read, cache });
    expect(calls).toBe(4);
  });

  it("a null answer is cached only briefly (S3)", async () => {
    let calls = 0;
    const read: StubReader = async () => {
      calls++;
      return null;
    };
    const cache = new Map();
    let clock = 1_000;
    const opts = { needRails: true, read, cache, now: () => clock } as const;
    await readSavedPropertyStubs(rowsOf(1), opts);
    clock += 5_000;
    await readSavedPropertyStubs(rowsOf(1), opts);
    expect(calls).toBe(1);
    clock += 6_000; // past SAVED_STUB_NULL_TTL_MS (10 s) but well inside the 60 s stub TTL
    await readSavedPropertyStubs(rowsOf(1), opts);
    expect(calls).toBe(2);
  });

  it("stops at the whole-list deadline: rows not yet read come back unread (S4)", async () => {
    const read: StubReader = (id) =>
      new Promise((resolve) => setTimeout(() => resolve(stubOf(id)), 40));
    const started = Date.now();
    const out = await readSavedPropertyStubs(rowsOf(30), {
      needRails: true,
      read,
      cache: new Map(),
      concurrency: 2,
      deadlineMs: 1_000,
      listDeadlineMs: 150,
    });
    expect(Date.now() - started).toBeLessThan(600);
    const answered = out.filter((s) => s !== null).length;
    expect(answered).toBeGreaterThan(0);
    expect(answered).toBeLessThan(30);
  });

  it("the lean list budget is 5 s and the full one 8 s", async () => {
    const { SAVED_LIST_DEADLINE_LEAN_MS, SAVED_LIST_DEADLINE_FULL_MS } = await import("../lib/savedPropertyStubs");
    expect(SAVED_LIST_DEADLINE_LEAN_MS).toBe(5_000);
    expect(SAVED_LIST_DEADLINE_FULL_MS).toBe(8_000);
  });

  it("a follower joining a slow read is cut off at that read's deadline, not a fresh deadline later (S4)", async () => {
    const read: StubReader = () => new Promise(() => undefined);
    const cache = new Map();
    const opts = { needRails: true, read, cache, deadlineMs: 120, listDeadlineMs: 5_000 } as const;
    const lead = readSavedPropertyStubs(rowsOf(1), opts);
    await new Promise((r) => setTimeout(r, 90));
    const t0 = Date.now();
    const follower = await readSavedPropertyStubs(rowsOf(1), opts);
    await lead;
    expect(follower[0]).toBeNull();
    // the read started 90 ms ago with a 120 ms deadline: about 30 ms left, never a fresh 120 ms
    expect(Date.now() - t0).toBeLessThan(90);
  });

  it("a timed-out read is aborted when the reader takes a signal", async () => {
    let aborted = false;
    const read: StubReader = (_id, _probe, signal) =>
      new Promise(() => {
        signal?.addEventListener("abort", () => {
          aborted = true;
        });
      });
    await readSavedPropertyStubs(rowsOf(1), { needRails: true, read, cache: new Map(), deadlineMs: 30 });
    expect(aborted).toBe(true);
  });

  it("a bare parcel-number label is not an address (lean mode reads the stub for it)", async () => {
    const t = instrumented();
    const rows = [
      { parcelNodeId: "48021:1", label: "Parcel 27273" },
      { parcelNodeId: "48021:2", label: "Parcel 48021:27273" },
      { parcelNodeId: "48021:3", label: "12 Mesquite Trl, Wimberley, TX 78676" },
    ];
    await readSavedPropertyStubs(rows, { needRails: false, read: t.read, cache: new Map() });
    expect(t.calls.sort()).toEqual(["48021:1", "48021:2"]);
  });
});
