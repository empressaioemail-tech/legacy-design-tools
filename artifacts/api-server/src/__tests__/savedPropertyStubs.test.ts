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
});
