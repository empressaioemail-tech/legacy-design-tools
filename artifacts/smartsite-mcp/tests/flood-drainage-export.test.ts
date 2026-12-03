import { afterEach, describe, expect, it } from "vitest";

import {
  executeFloodDrainageExport,
  floodDrainageNotConfiguredResult,
  FLOOD_DRAINAGE_FORMAT,
  FLOOD_DRAINAGE_PACKAGE_ID,
} from "../src/flood-drainage-export.js";

const CONFIG = { baseUrl: "https://engine.test", gateToken: "gate-key" };
const PARCEL = "48021:34137";
const ARGS = { parcelNodeId: PARCEL, callerTier: "public-paid" as const };
const BASE = `/v1/property-nodes/${encodeURIComponent(PARCEL)}/flood-drainage`;
const FAST = { loadConfig: () => CONFIG, sleepImpl: async () => {} };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

type Call = { method: string; path: string; headers: Record<string, string> };

/** Routes by the engine's own paths; records every call so tests can assert what was NOT called. */
function engine(routes: {
  status?: (n: number) => unknown;
  refresh?: () => Response;
  download?: () => Response;
}) {
  const calls: Call[] = [];
  let statusCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname + url.search;
    calls.push({
      method: init?.method ?? "GET",
      path,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    if (url.pathname === `${BASE}/refresh`) {
      if (!routes.refresh) throw new Error(`unexpected refresh: ${path}`);
      return routes.refresh();
    }
    if (url.pathname === `${BASE}/download`) {
      if (!routes.download) throw new Error(`unexpected download: ${path}`);
      return routes.download();
    }
    if (url.pathname === BASE) {
      if (!routes.status) throw new Error(`unexpected status read: ${path}`);
      statusCalls += 1;
      const out = routes.status(statusCalls);
      return out instanceof Response ? out : json(out);
    }
    throw new Error(`unexpected fetch: ${path}`);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function pdf(headers: Record<string, string> = {}): Response {
  return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
    status: 200,
    headers: { "content-type": "application/pdf", ...headers },
  });
}

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text);

afterEach(() => {
  delete process.env.SMARTSITE_FILE_LINK_SECRET;
});

describe("flood-drainage-export (Flood and Drainage, async like the web app's study)", () => {
  it("not configured: a declared degraded body that names no vendor and no env var", () => {
    const r = floodDrainageNotConfiguredResult();
    expect(r.isError).toBe(true);
    const body = parse(r);
    expect(body).toMatchObject({ status: "degraded", tool: "export_instrument", kind: "flood" });
    expect(JSON.stringify(body)).not.toMatch(/hauska|HAUSKA_|engine-api/i);
  });

  it("no config: returns not-configured and never calls fetch", async () => {
    const fetchImpl = (async () => {
      throw new Error("fetch must not run");
    }) as typeof fetch;
    const r = await executeFloodDrainageExport(ARGS, { loadConfig: () => null, fetchImpl });
    expect(parse(r).reason).toBe("engine_api_not_configured");
  });

  it("a recent ready job is served as is: status read then download, never a new refresh (no recompose)", async () => {
    const e = engine({
      status: () => ({ state: "ready", completedAt: new Date(Date.now() - 60_000).toISOString() }),
      download: () => pdf({ "x-flood-drainage-generated-at": "2026-12-03T10:00:00.000Z" }),
    });
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(false);
    const body = parse(r);
    expect(body).toMatchObject({
      status: "ok",
      kind: "flood",
      parcelNodeId: PARCEL,
      format: FLOOD_DRAINAGE_FORMAT,
      generatedAt: "2026-12-03T10:00:00.000Z",
    });
    expect(body.download.contentType).toBe("application/pdf");
    expect(Buffer.from(body.download.base64, "base64").toString()).toBe("%PDF");
    expect(e.calls.some((c) => c.path.endsWith("/refresh"))).toBe(false);
    expect(e.calls.at(-1)!.path).toBe(`${BASE}/download?format=pdf-flood-drainage`);
  });

  it("with file links configured the result is a short-lived link, not megabytes of base64", async () => {
    process.env.SMARTSITE_FILE_LINK_SECRET = "test-secret";
    const e = engine({
      status: () => ({ state: "ready", completedAt: new Date().toISOString() }),
      download: () => pdf({ "content-length": "4" }),
    });
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    const body = parse(r);
    expect(body.download.url).toMatch(/\/files\/flood\//);
    expect(body.download.base64).toBeUndefined();
    expect(body.download.byteCount).toBe(4);
  });

  it("nothing requested yet: refreshes ONCE, polls, and returns the PDF when the job becomes ready inside the budget", async () => {
    const e = engine({
      status: (n) => (n === 1 ? { state: "never-requested" } : n === 2 ? { state: "running", jobRef: "j1", pollAfterMs: 5000 } : { state: "ready", completedAt: new Date().toISOString() }),
      refresh: () => json({ state: "queued", jobRef: "j1", pollAfterMs: 5000 }, 202),
      download: () => pdf(),
    });
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    expect(parse(r).status).toBe("ok");
    expect(e.calls.filter((c) => c.path.endsWith("/refresh"))).toHaveLength(1);
  });

  it("the ~60 s case: still running at the end of the budget returns an honest 'being prepared' result, not an error", async () => {
    const e = engine({
      status: (n) => (n === 1 ? { state: "never-requested" } : { state: "running", jobRef: "j1", pollAfterMs: 5000 }),
      refresh: () => json({ state: "queued", jobRef: "j1", pollAfterMs: 5000 }, 202),
    });
    const r = await executeFloodDrainageExport(ARGS, {
      loadConfig: () => CONFIG,
      fetchImpl: e.fetchImpl,
      pollBudgetMs: 5,
      sleepImpl: () => new Promise((res) => setTimeout(res, 10)),
    });
    expect(r.isError).toBe(false);
    const body = parse(r);
    expect(body).toMatchObject({ status: "in_progress", tool: "export_instrument", kind: "flood", jobRef: "j1", state: "running" });
    expect(body.message).toMatch(/being prepared/);
    expect(body.message).toMatch(/same parcelNodeId/);
    expect(body.message).not.toMatch(/pending|hauska|job/i);
  });

  it("the second call joins the running job: it reads status and does NOT start another refresh", async () => {
    const e = engine({
      status: () => ({ state: "running", jobRef: "j1", pollAfterMs: 5000 }),
    });
    const r = await executeFloodDrainageExport(ARGS, {
      loadConfig: () => CONFIG,
      fetchImpl: e.fetchImpl,
      pollBudgetMs: 5,
      sleepImpl: () => new Promise((res) => setTimeout(res, 10)),
    });
    expect(parse(r).status).toBe("in_progress");
    expect(e.calls.some((c) => c.path.endsWith("/refresh"))).toBe(false);
  });

  it("a ready job older than the reuse window is recomposed, never served as current", async () => {
    const e = engine({
      status: (n) =>
        n === 1
          ? { state: "ready", completedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }
          : { state: "ready", completedAt: new Date().toISOString() },
      refresh: () => json({ state: "queued", jobRef: "j2", pollAfterMs: 5000 }, 202),
      download: () => pdf(),
    });
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    expect(parse(r).status).toBe("ok");
    expect(e.calls.filter((c) => c.path.endsWith("/refresh"))).toHaveLength(1);
  });

  it("a failed job is retried once, and a job that fails again reports a plain error with the class, never a stack", async () => {
    const e = engine({
      status: (n) => (n === 1 ? { state: "failed", errorClass: "geometry_unavailable", errorMessage: "internal ring detail" } : { state: "failed", errorClass: "geometry_unavailable", errorMessage: "internal ring detail" }),
      refresh: () => json({ state: "queued", jobRef: "j3" }, 202),
    });
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(true);
    const body = parse(r);
    expect(body).toMatchObject({ status: "error", kind: "flood", reason: "geometry_unavailable" });
    expect(JSON.stringify(body)).not.toMatch(/internal ring detail/);
  });

  it("the engine's own 404 'still being generated' on download is surfaced as in_progress, not an error", async () => {
    const e = engine({
      status: () => ({ state: "ready", completedAt: new Date().toISOString() }),
      download: () => json({ error: "flood_drainage_in_progress", state: "running", jobRef: "j9", pollAfterMs: 5000 }, 404),
    });
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(false);
    expect(parse(r)).toMatchObject({ status: "in_progress", jobRef: "j9" });
  });

  it("an evicted artifact is a declared error with a plain message", async () => {
    const e = engine({
      status: () => ({ state: "ready", completedAt: new Date().toISOString() }),
      download: () => json({ error: "artifact_evicted", message: "bytes gone" }, 410),
    });
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(true);
    expect(parse(r)).toMatchObject({ status: "error", reason: "artifact_evicted" });
  });

  it("an unreachable engine is a declared error, never a bare abort", async () => {
    const fetchImpl = (async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { name: "TypeError" });
    }) as typeof fetch;
    const r = await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl });
    expect(r.isError).toBe(true);
    const body = parse(r);
    expect(body).toMatchObject({ status: "error", kind: "flood", reason: "engine_unreachable" });
    expect(JSON.stringify(body)).not.toMatch(/ECONNREFUSED/);
  });

  it("sends the same gate headers the web app's flood BFF sends: package id, public-paid, bearer", async () => {
    const e = engine({
      status: () => ({ state: "ready", completedAt: new Date().toISOString() }),
      download: () => pdf(),
    });
    await executeFloodDrainageExport(ARGS, { ...FAST, fetchImpl: e.fetchImpl });
    const h = e.calls[0]!.headers;
    expect(h["x-hauska-package-id"]).toBe(FLOOD_DRAINAGE_PACKAGE_ID);
    expect(h["x-hauska-package-id"]).toBe("flood-drainage-report");
    expect(h["x-hauska-access-tier"]).toBe("public-paid");
    expect(h.Authorization).toBe("Bearer gate-key");
  });
});
