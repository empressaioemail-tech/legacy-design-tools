/**
 * A terrain refresh that takes longer than a tool call may (live 2026-12-27, 48021:121413: three asks, all "timed out",
 * while the card's 3D view served the engine's stored model in seconds).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeExportInstrument } from "../src/export-instrument.js";
import { ENGINE_CONFIG } from "./export-engine-rig.js";

const T0 = Date.parse("2026-12-27T12:00:00Z");
const DAY = 24 * 60 * 60_000;

/** An engine whose terrain refresh takes `refreshMs` and, like the real one, stores the set only when it finishes. */
function slowEngine(refreshMs: number, opts: { storedAt?: number; refreshStatus?: number } = {}) {
  let storedAt: number | undefined = opts.storedAt;
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const leg = url.pathname.split("/terrain-export")[1] || "read";
    calls.push(leg.replace("/", ""));
    if (leg === "read") {
      if (storedAt === undefined) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      return new Response(JSON.stringify({ artifacts: { glb: { ref: "r", generatedAt: new Date(storedAt).toISOString() } } }));
    }
    if (leg === "/download") return new Response(Buffer.from("glTF"), { headers: { "content-type": "model/gltf-binary" } });
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      setTimeout(() => {
        const status = opts.refreshStatus ?? 201;
        if (status < 300) storedAt = Date.now();
        resolve(new Response("{}", { status }));
      }, refreshMs);
    });
  }) as typeof fetch;
  return { calls, deps: { loadConfig: () => ENGINE_CONFIG, fetchImpl } };
}

const ask = (id: string, deps: Parameters<typeof executeExportInstrument>[1]) =>
  executeExportInstrument({ parcelNodeId: id, kind: "terrain", format: "glb", callerTier: "public-paid" }, deps);
const body = (r: Awaited<ReturnType<typeof ask>>) => JSON.parse(r.content[0]!.text) as Record<string, unknown>;
const refreshes = (calls: string[]) => calls.filter((c) => c === "refresh").length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("terrain: a refresh slower than the tool call", () => {
  it("answers being prepared inside the tool budget, joins the same build on a repeat, then returns the file", async () => {
    const e = slowEngine(90_000);
    const first = ask("48021:121413", e.deps);
    await vi.advanceTimersByTimeAsync(25_000);
    const one = await first;
    expect(one.isError).toBe(false);
    expect(body(one)).toMatchObject({ status: "in_progress", kind: "terrain", state: "running" });

    const second = ask("48021:121413", e.deps);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(body(await second)).toMatchObject({ status: "in_progress" });
    expect(refreshes(e.calls)).toBe(1);

    await vi.advanceTimersByTimeAsync(40_000);
    expect(body(await ask("48021:121413", e.deps))).toMatchObject({ status: "ok" });
    expect(refreshes(e.calls)).toBe(1);
  });

  it("serves a stored recent file without drawing again", async () => {
    const e = slowEngine(90_000, { storedAt: T0 - 2 * DAY });
    expect(body(await ask("48021:2", e.deps))).toMatchObject({ status: "ok" });
    expect(e.calls).toEqual(["read", "download"]);
  });

  it("draws again when the stored file is old, and serves the old one if that drawing fails", async () => {
    const e = slowEngine(1_000, { storedAt: T0 - 40 * DAY, refreshStatus: 422 });
    const run = ask("48021:3", e.deps);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(body(await run)).toMatchObject({ status: "ok" });
    expect(e.calls).toEqual(["read", "refresh", "download"]);
  });

  it("a build that fails after the wait is reported once, gives the charge back, and the ask after draws again", async () => {
    const e = slowEngine(60_000, { refreshStatus: 422 });
    const onLateFailure = vi.fn();
    const first = ask("48021:4", { ...e.deps, onLateFailure });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(body(await first)).toMatchObject({ status: "in_progress" });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(onLateFailure).toHaveBeenCalledTimes(1);

    const second = await ask("48021:4", e.deps);
    expect(second.isError).toBe(true);
    expect(body(second)).toMatchObject({ status: "error", reason: "export_failed" });
    expect(refreshes(e.calls)).toBe(1);

    const third = ask("48021:4", e.deps);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(body(await third)).toMatchObject({ status: "in_progress" });
    expect(refreshes(e.calls)).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
  });
});
