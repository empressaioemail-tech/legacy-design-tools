import { afterEach, describe, expect, it, vi } from "vitest";

import { executeExportInstrument } from "../src/export-instrument.js";
import { executeFloodDrainageExport } from "../src/flood-drainage-export.js";
import { mintFileLink, verifyFileLink } from "../src/file-links.js";
import { checkProposedBuilding, proposedBuildingHash } from "../src/proposed-building-input.js";
import { refuseUnusableBuilding } from "../src/tools.js";

// the REAL credits module (the shared setup stubs it for the tool tests)
const { beginToolCharge, REPORT_RUN_WINDOW_MS } = await vi.importActual<typeof import("../src/credits.js")>("../src/credits.js");

// synthetic outline, nowhere real
const RING: Array<[number, number]> = [[-97.0001, 30.0001], [-97.0001, 30.0002], [-97.0002, 30.0002], [-97.0002, 30.0001]];
const HOUSE = { ring: RING, label: "Your building" };
const OTHER = { ring: RING.map(([x, y]) => [x + 0.0003, y] as [number, number]), label: "Your building" };
const KEY = "0123456789abcdef";

afterEach(() => {
  delete process.env.SMARTSITE_FILE_LINK_SECRET;
});

describe("checkProposedBuilding", () => {
  it("accepts a good open ring", () => {
    const r = checkProposedBuilding(HOUSE);
    expect(r).toEqual({ ok: true, value: HOUSE });
  });
  it("accepts a closed ring", () => {
    expect(checkProposedBuilding({ ring: [...RING, RING[0]!], label: "x" }).ok).toBe(true);
  });
  it("refuses 3 points and 201 points", () => {
    expect(checkProposedBuilding({ ring: RING.slice(0, 3), label: "x" })).toMatchObject({ ok: false, reason: "ring_too_short" });
    const big = Array.from({ length: 201 }, (_, i) => [-97 + i * 1e-5, 30] as [number, number]);
    expect(checkProposedBuilding({ ring: big, label: "x" })).toMatchObject({ ok: false, reason: "ring_too_long" });
  });
  it("refuses NaN and out-of-range points", () => {
    expect(checkProposedBuilding({ ring: [[NaN, 1], ...RING.slice(1)], label: "x" }).ok).toBe(false);
    expect(checkProposedBuilding({ ring: [[181, 1], ...RING.slice(1)], label: "x" })).toMatchObject({ reason: "ring_out_of_range" });
    expect(checkProposedBuilding({ ring: [[1, 91], ...RING.slice(1)], label: "x" })).toMatchObject({ reason: "ring_out_of_range" });
  });
  it("refuses a label that is too long or empty; strips control chars and trims", () => {
    expect(checkProposedBuilding({ ring: RING, label: "x".repeat(81) })).toMatchObject({ ok: false, reason: "label_too_long" });
    expect(checkProposedBuilding({ ring: RING, label: "  \u0001 " }).ok).toBe(false);
    const r = checkProposedBuilding({ ring: RING, label: "  Ho\u0000us\u001fe\n " });
    expect(r).toMatchObject({ ok: true, value: { label: "House" } });
  });
});

describe("site plan with a building", () => {
  const PID = "48021:99001";
  const env = (data: Record<string, unknown>) => ({ data, atoms: [], readContract: {}, meta: {} });
  const T0 = Date.parse("2026-12-13T19:00:00Z");
  function rig(answers: Record<string, Array<{ data: unknown; isError?: boolean }>>) {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let t = T0;
    const deps = {
      loadConfig: () => ({ baseUrl: "https://hauska-mcp.test", serviceKey: "k" }),
      probeHealth: async () => ({ state: "ok" as const, latency_ms: 1, detail: "ok" }),
      callTool: async (_c: unknown, name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        const q = answers[name];
        if (!q || q.length === 0) throw new Error(`unexpected call ${name}`);
        const next = q.length > 1 ? q.shift()! : q[0]!;
        return { data: next.data as Record<string, unknown>, isError: next.isError === true };
      },
      sleep: async (ms: number) => { t += ms; },
      now: () => t,
    };
    return { deps, calls, names: () => calls.map((c) => c.name) };
  }
  const file = { data: env({ download: { format: "pdf-site-plan", contentType: "application/pdf", base64: Buffer.from("%PDF x").toString("base64") } }) };
  const readyRecent = { data: env({ state: "ready", completedAt: new Date(T0 - 1000).toISOString() }) };

  it("refreshes with proposed_footprint even when a plain ready job exists, and passes footprint_key on status and download", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [readyRecent],
      refresh_parcel_site_plan_export: [{ data: env({ state: "queued", footprintKey: KEY, pollAfterMs: 2000 }) }],
      download_parcel_site_plan_export: [file],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan", proposedBuilding: HOUSE }, r.deps);
    expect(res.isError).toBe(false);
    expect(r.names()[0]).toBe("refresh_parcel_site_plan_export");
    expect(r.calls[0]!.args).toEqual({ parcel_node_id: PID, proposed_footprint: { ring: RING, label: "Your building" } });
    const rest = r.calls.slice(1);
    expect(rest.length).toBeGreaterThan(1);
    for (const c of rest) expect(c.args.footprint_key).toBe(KEY);
    expect(r.calls.at(-1)).toMatchObject({ name: "download_parcel_site_plan_export", args: { format: "pdf-site-plan", footprint_key: KEY } });
  });

  it("the file link of a with-building run carries the footprintKey", async () => {
    process.env.SMARTSITE_FILE_LINK_SECRET = "s3cret";
    const r = rig({
      refresh_parcel_site_plan_export: [{ data: env({ state: "ready", footprintKey: KEY }) }],
      download_parcel_site_plan_export: [file],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan", proposedBuilding: HOUSE }, r.deps);
    const url: string = JSON.parse(res.content[0]!.text).download.url;
    const token = url.split("/").pop()!;
    expect(verifyFileLink("siteplan-pdf", token)).toEqual({ parcelNodeId: PID, variant: KEY });
  });

  it("a refresh reply with no footprintKey is refused, never served as the plain plan", async () => {
    const r = rig({ refresh_parcel_site_plan_export: [{ data: env({ state: "queued" }) }] });
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan", proposedBuilding: HOUSE }, r.deps);
    expect(res.isError).toBe(true);
    expect(r.names()).toEqual(["refresh_parcel_site_plan_export"]);
  });

  it("without a building the call sequence is the plain one: status first, no footprint anywhere", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [readyRecent],
      download_parcel_site_plan_export: [file],
    });
    await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan" }, r.deps);
    expect(r.names()).toEqual(["check_parcel_site_plan_export_status", "download_parcel_site_plan_export"]);
    for (const c of r.calls) expect(JSON.stringify(c.args)).not.toMatch(/footprint/);
  });
});

describe("flood with a building", () => {
  const PARCEL = "48021:34137";
  const BASE = `/v1/property-nodes/${encodeURIComponent(PARCEL)}/flood-drainage`;
  const CONFIG = { baseUrl: "https://engine.test", gateToken: "g" };
  function engine() {
    const calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname + url.search;
      calls.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.pathname === `${BASE}/refresh`) return new Response(JSON.stringify({ state: "queued", scenarioKey: KEY }), { status: 202 });
      if (url.pathname === `${BASE}/download`) {
        if (url.searchParams.get("format") === "csv-flood-drainage") return new Response("no", { status: 404 });
        return new Response(new Uint8Array([0x25, 0x50]), { status: 200, headers: { "content-type": "application/pdf" } });
      }
      if (url.pathname === `${BASE}/study`) {
        return new Response(JSON.stringify({ data: { study: { existing: {}, proposed: { catchmentGeoJson: { type: "Point", coordinates: [0, 0] } } } } }), { status: 200 });
      }
      if (url.pathname === BASE) return new Response(JSON.stringify({ state: "ready", completedAt: new Date().toISOString() }), { status: 200 });
      throw new Error("unexpected " + path);
    }) as typeof fetch;
    return { fetchImpl, calls };
  }
  const deps = (e: ReturnType<typeof engine>) => ({ loadConfig: () => CONFIG, sleepImpl: async () => {}, fetchImpl: e.fetchImpl });

  it("refresh body has proposedBuildings; the scenario is passed on status and download", async () => {
    const e = engine();
    const res = await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", proposedBuilding: HOUSE }, deps(e));
    expect(res.isError).toBe(false);
    expect(e.calls[0]).toMatchObject({ method: "POST", path: `${BASE}/refresh` });
    expect(e.calls[0]!.body).toMatchObject({ proposedBuildings: [{ ring: RING, label: "Your building" }] });
    const reads = e.calls.slice(1);
    expect(reads.some((c) => c.path === `${BASE}?scenario=${KEY}`)).toBe(true);
    for (const c of reads) expect(c.path).toContain(`scenario=${KEY}`);
    expect(reads.some((c) => c.path.includes("/download?format=pdf-flood-drainage&scenario=" + KEY))).toBe(true);
  });

  it("the zones file reads the study with the scenario", async () => {
    const e = engine();
    const res = await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", format: "geojson", proposedBuilding: HOUSE }, deps(e));
    expect(res.isError).toBe(false);
    expect(e.calls.some((c) => c.path === `${BASE}/study?scenario=${KEY}`)).toBe(true);
  });

  it("without a building nothing mentions a scenario and the plain status is read first", async () => {
    const e = engine();
    await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid" }, deps(e));
    expect(e.calls[0]).toMatchObject({ method: "GET", path: BASE });
    for (const c of e.calls) expect(c.path).not.toMatch(/scenario/);
  });

  it("an unusable building is refused before any engine call", async () => {
    const e = engine();
    const res = await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", proposedBuilding: { ring: RING.slice(0, 2), label: "x" } }, deps(e));
    expect(res.isError).toBe(true);
    expect(e.calls).toHaveLength(0);
    expect(JSON.stringify(res)).not.toMatch(/-97|30\.0/);
  });
});

describe("the reuse ledger keys a with-building run apart from the plain run", () => {
  const CFG = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
  const T = 7 * REPORT_RUN_WINDOW_MS + 5;
  async function runKeyFor(args: Record<string, unknown>): Promise<string> {
    let key = "";
    const fetchImpl = (async (_c: unknown, _p: string, init?: { body?: string }) => {
      key = JSON.parse(init!.body!).runKey;
      return new Response(JSON.stringify({ charged: true, credits: 700, refs: [key], paidParcels: [] }), { status: 200 });
    }) as never;
    await beginToolCharge({ userId: "u", devRole: false, tool: "export_instrument", args }, { loadConfig: () => CFG, fetchImpl, now: () => T });
    return key;
  }
  const base = { parcelNodeId: "48021:1", kind: "flood" };

  it("plain keeps its exact key; with-building adds ~b<hash>; same building same key; another building another key", async () => {
    const plain = await runKeyFor(base);
    expect(plain).toBe("mcp-7");
    const a = await runKeyFor({ ...base, proposedBuilding: HOUSE });
    const a2 = await runKeyFor({ ...base, proposedBuilding: { ...HOUSE } });
    const b = await runKeyFor({ ...base, proposedBuilding: OTHER });
    expect(a).toBe(`mcp-7~b${proposedBuildingHash(HOUSE)}`);
    expect(a).toMatch(/^mcp-7~b[0-9a-f]{16}$/);
    expect(a2).toBe(a);
    expect(b).not.toBe(a);
    expect(b).not.toBe(plain);
    // siteplan too; terrain ignores a building (the tool layer refuses it earlier)
    expect(await runKeyFor({ ...base, kind: "siteplan", proposedBuilding: HOUSE })).toBe(a);
    expect(await runKeyFor({ ...base, kind: "terrain", proposedBuilding: HOUSE })).toBe("mcp-7");
  });

  it("the price is unchanged: the same charge body, only the run key differs", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_c: unknown, _p: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init!.body!));
      return new Response(JSON.stringify({ charged: true, credits: 700, refs: ["r"], paidParcels: [] }), { status: 200 });
    }) as never;
    for (const proposedBuilding of [undefined, HOUSE]) {
      await beginToolCharge({ userId: "u", devRole: false, tool: "export_instrument", args: { ...base, proposedBuilding } }, { loadConfig: () => CFG, fetchImpl, now: () => T });
    }
    const { runKey: _a, callId: _c1, ...p } = bodies[0]!;
    const { runKey: _b, callId: _c2, ...w } = bodies[1]!;
    expect(w).toEqual(p);
  });
});

describe("tool layer and links", () => {
  it("a building on terrain or feasibility, or an unusable one, is refused before charging; none is fine", () => {
    expect(refuseUnusableBuilding("terrain", HOUSE)?.isError).toBe(true);
    expect(refuseUnusableBuilding("feasibility", HOUSE)?.isError).toBe(true);
    expect(refuseUnusableBuilding("siteplan", { ring: [], label: "x" })?.isError).toBe(true);
    expect(refuseUnusableBuilding("flood", HOUSE)).toBeNull();
    expect(refuseUnusableBuilding("terrain", undefined)).toBeNull();
  });
  it("a plain link is byte-for-byte the old shape (no variant field)", () => {
    process.env.SMARTSITE_FILE_LINK_SECRET = "s3cret";
    const l = mintFileLink("flood", "48021:1", 1_000)!;
    const payload = l.url.split("/").pop()!.split(".")[0]!;
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({ k: "flood", p: "48021:1", e: 1_000 + 15 * 60 * 1000 });
    expect(verifyFileLink("flood", l.url.split("/").pop()!, 2_000)).toEqual({ parcelNodeId: "48021:1" });
  });
});
