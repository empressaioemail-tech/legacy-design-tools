/** The 3D model: the build starts when a card opens, site_model says "preparing" while it runs, the card asks again. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({
  glbs: new Map<string, Buffer>(),
  exportTerrain: vi.fn(),
  tool: vi.fn(),
}));

vi.mock("../src/property-card-v2/site-model.js", async (original) => ({
  ...(await original<typeof import("../src/property-card-v2/site-model.js")>()),
  terrainGlb: async (id: string) => engine.glbs.get(id) ?? null,
  buildSiteModel: async (id: string) => ({ ok: true, json: JSON.stringify({ parcelId: id }) }),
}));
vi.mock("../src/export-instrument.js", async (original) => ({
  ...(await original<typeof import("../src/export-instrument.js")>()),
  executeExportInstrument: engine.exportTerrain,
}));
vi.mock("../src/card-host/public-card.js", async (original) => ({
  ...(await original<typeof import("../src/card-host/public-card.js")>()),
  readPublicCard: async () => ({ ok: true, card: { outline: null, address: "1 SAMPLE ST" } }),
  lotRing: () => [[0, 0], [1, 0], [1, 1]],
}));
vi.mock("../src/property-card-v2/flood-areas.js", () => ({ floodAreasNear: async () => [] }));
vi.mock("../src/request-context.js", async (original) => ({
  ...(await original<typeof import("../src/request-context.js")>()),
  requireAuthContext: () => ({ userId: "u1", devRole: true }),
}));
vi.mock("../src/tools.js", () => ({ runSmartsiteTool: engine.tool }));
vi.mock("../src/property-card-v2/open-outcome.js", () => ({ pickParcel: (b: { id: string }) => ({ ok: true, id: b.id, hit: {} }) }));
vi.mock("../src/property-card-v2/shape.js", async (original) => ({
  ...(await original<typeof import("../src/property-card-v2/shape.js")>()),
  anchorOf: () => null,
  buildCardPayload: (i: { id: string }) => ({ parcel: { id: i.id } }),
}));

import { loadSiteModel, SLOW_MESSAGE } from "../src/card-v2/site-model-load.js";
import { liveBackend, prewarmTerrain, siteModelChunk } from "../src/property-card-v2/live.js";

const ok = { content: [{ type: "text" as const, text: '{"status":"ok"}' }], isError: false };
const failed = (cause: string) => ({ content: [{ type: "text" as const, text: JSON.stringify({ status: "error", cause }) }], isError: true });
const model = async (id: string) => (await siteModelChunk(id, 0, false)).structuredContent as Record<string, unknown>;

/** An export that finishes when the test says so. */
function held(id: string) {
  let done!: () => void;
  engine.exportTerrain.mockImplementation(
    () => new Promise((resolve) => (done = () => (engine.glbs.set(id, Buffer.from("glTF")), resolve(ok)))),
  );
  return () => done();
}

let clock = Date.now();
beforeEach(() => {
  vi.useFakeTimers();
  // each test starts past the last one's per-minute limit
  clock += 3_600_000;
  vi.setSystemTime(clock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  engine.exportTerrain.mockReset().mockResolvedValue(ok);
  engine.tool.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("prewarm", () => {
  it("starts the build on open without waiting for it, and a 3D tap joins that build", async () => {
    const id = "48021:1001";
    engine.tool.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ id }) }] });
    const done = held(id);
    const opened = await liveBackend().open("1 Sample St");
    expect(opened.ok).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.exportTerrain).toHaveBeenCalledTimes(1);
    expect(engine.exportTerrain).toHaveBeenCalledWith({ kind: "terrain", parcelNodeId: id, format: "glb", callerTier: "public-paid" });
    // only find_parcel went through the charge wrapper
    expect(engine.tool.mock.calls.map((c) => c[0])).toEqual(["find_parcel"]);

    const tap = model(id);
    await vi.advanceTimersByTimeAsync(1_000);
    done();
    expect((await tap).state).toBe("ready");
    expect(engine.exportTerrain).toHaveBeenCalledTimes(1);
  });

  it("goes through the per-minute limit and leaves room for taps", async () => {
    engine.exportTerrain.mockImplementation(() => new Promise(() => {}));
    for (let i = 0; i < 12; i++) prewarmTerrain(`48021:20${i}`);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.exportTerrain).toHaveBeenCalledTimes(7);
    const tap = model("48021:2999");
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await tap).state).toBe("preparing");
    expect(engine.exportTerrain).toHaveBeenCalledTimes(8);
  });
});

describe("site_model while a build runs", () => {
  it("says preparing, then ready", async () => {
    const id = "48021:3001";
    const done = held(id);
    const first = model(id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toMatchObject({ state: "preparing", message: "Building the 3D model\u2026" });
    done();
    await vi.advanceTimersByTimeAsync(0);
    expect((await model(id)).state).toBe("ready");
    expect(engine.exportTerrain).toHaveBeenCalledTimes(1);
  });

  it("keeps preparing, without a second build, when the engine call timed out", async () => {
    const id = "48021:3002";
    engine.exportTerrain.mockResolvedValue(failed("timed_out"));
    expect((await model(id)).state).toBe("preparing");
    expect((await model(id)).state).toBe("preparing");
    expect(engine.exportTerrain).toHaveBeenCalledTimes(1);
    engine.glbs.set(id, Buffer.from("glTF"));
    expect((await model(id)).state).toBe("ready");
  });

  it("reports a refusal as a failure, logs its cause, and does not rebuild on the next ask", async () => {
    const id = "48021:3003";
    engine.exportTerrain.mockResolvedValue(failed("refresh_refused"));
    expect(await model(id)).toMatchObject({ state: "unknown", message: "The 3D model could not be built just now. Try again in a minute." });
    expect((await model(id)).state).toBe("unknown");
    expect(engine.exportTerrain).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.warn).mock.calls.flat().join(" ")).toContain("refresh_refused");
  });

  it("says not available where there is no elevation data", async () => {
    engine.exportTerrain.mockResolvedValue(failed("no_elevation_data"));
    expect(await model("48021:3004")).toMatchObject({ state: "unknown", message: "The 3D model is not available for this lot.", retry: false });
  });
});

describe("the card's read", () => {
  const run = (answers: Record<string, unknown>[], alive: () => boolean = () => true) => {
    let at = 0;
    const notes: string[] = [];
    const ask = vi.fn(async () => answers[Math.min(at++, answers.length - 1)]);
    const out = loadSiteModel(ask, { alive, onPreparing: (m) => notes.push(m) });
    return { out, ask, notes };
  };
  const preparing = { state: "preparing", message: "Building the 3D model\u2026" };

  it("asks again every 5 s while preparing, then reads the chunks", async () => {
    const { out, ask, notes } = run([preparing, preparing, { state: "ready", chunk: '{"a":', next: 5 }, { state: "ready", chunk: "1}", next: null }]);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_001);
    expect(await out).toEqual({ ok: true, model: { a: 1 } });
    expect(ask.mock.calls.map((c) => (c as unknown[])[0])).toEqual([0, 0, 0, 5]);
    expect(notes).toEqual([preparing.message, preparing.message]);
  });

  it("gives up after about two minutes with a retry", async () => {
    const { out, ask } = run([preparing]);
    await vi.advanceTimersByTimeAsync(125_000);
    expect(await out).toEqual({ ok: false, message: SLOW_MESSAGE, retry: true });
    expect(ask).toHaveBeenCalledTimes(25);
  });

  it("stops asking when the view is closed, and shows a failure as it is", async () => {
    let open = true;
    const closed = run([preparing], () => open);
    await vi.advanceTimersByTimeAsync(0);
    open = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await closed.out).toBeNull();
    expect(closed.ask).toHaveBeenCalledTimes(1);
    const none = run([{ state: "unknown", message: "The 3D model is not available for this lot.", retry: false }]);
    expect(await none.out).toEqual({ ok: false, message: "The 3D model is not available for this lot.", retry: false });
  });
});
