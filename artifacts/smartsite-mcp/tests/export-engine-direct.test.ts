import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { executeExportInstrument } from "../src/export-instrument.js";
import { engineRig, ENGINE_BASE } from "./export-engine-rig.js";

/**
 * Site plan and terrain call engine-api directly (the way flood and feasibility already do). hauska-mcp-server is not in
 * the path: no HAUSKA_MCP_* setting is read, no /mcp JSON-RPC is spoken, and the gate headers go straight to the engine.
 */
const PID = "48021:34137";
const T0 = Date.parse("2026-12-13T19:06:15Z");
const b64 = (s: string) => Buffer.from(s).toString("base64");
const MCP_ENV = ["HAUSKA_MCP_BASE_URL", "HAUSKA_MCP_SERVICE_KEY"] as const;

afterEach(() => {
  for (const k of MCP_ENV) delete process.env[k];
});

describe("export_instrument site plan and terrain: direct to engine-api", () => {
  it("site plan: status, refresh, status, download are engine-api routes under the gate package and credential, with a bearer token", async () => {
    for (const k of MCP_ENV) process.env[k] = "must-not-be-used";
    const r = engineRig(
      {
        check_parcel_site_plan_export_status: [
          { data: { state: "never-requested" } },
          { data: { state: "ready", completedAt: new Date(T0 + 4_000).toISOString() } },
        ],
        refresh_parcel_site_plan_export: [{ data: { state: "queued", jobRef: "j1", pollAfterMs: 2000 } }],
        download_parcel_site_plan_export: [{ data: { download: { base64: b64("%PDF-1.7"), contentType: "application/pdf" } } }],
      },
      T0,
    );
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan", callerTier: "public-paid" }, r.deps);
    expect(res.isError).toBe(false);
    const enc = encodeURIComponent(PID);
    expect(r.calls.map((c) => `${c.method} ${c.url.replace(ENGINE_BASE, "")}`)).toEqual([
      `GET /v1/property-nodes/${enc}/site-plan-export`,
      `POST /v1/property-nodes/${enc}/site-plan-export/refresh`,
      `GET /v1/property-nodes/${enc}/site-plan-export`,
      `GET /v1/property-nodes/${enc}/site-plan-export/download?format=pdf-site-plan`,
    ]);
    for (const c of r.calls) {
      expect(c.url.startsWith(`${ENGINE_BASE}/v1/`)).toBe(true);
      expect(c.url).not.toMatch(/\/mcp\b|hauska-mcp|mcp\.hauska/);
      expect(c.headers.authorization).toBe("Bearer gate-token-for-tests");
      expect(c.headers["x-hauska-package-id"]).toBe("site-plan-export");
      expect(c.headers["x-hauska-gate-credential-id"]).toBe("smartsite-mcp-site-plan");
      expect(c.headers["x-hauska-access-tier"]).toBe("public-paid");
      expect(c.headers["x-hauska-request-id"]).toBeTruthy();
      expect(c.headers["x-hauska-service-key"]).toBeUndefined();
      expect(c.headers["x-hauska-key"]).toBeUndefined();
    }
  });

  it("terrain: stored read, refresh, download are engine-api routes under the terrain gate package and credential", async () => {
    for (const k of MCP_ENV) process.env[k] = "must-not-be-used";
    const r = engineRig({
      check_parcel_terrain_export_status: [{ data: { error: "not_found" }, status: 404 }],
      refresh_parcel_terrain_export: [{ data: { atom: {}, artifacts: {} } }],
      download_parcel_terrain_export: [{ data: { download: { base64: b64("glTF"), contentType: "model/gltf-binary" } } }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "terrain", format: "dxf-surface", callerTier: "public-paid" }, r.deps);
    expect(res.isError).toBe(false);
    const enc = encodeURIComponent(PID);
    expect(r.calls.map((c) => `${c.method} ${c.url.replace(ENGINE_BASE, "")}`)).toEqual([
      `GET /v1/property-nodes/${enc}/terrain-export`,
      `POST /v1/property-nodes/${enc}/terrain-export/refresh`,
      `GET /v1/property-nodes/${enc}/terrain-export/download?format=dxf-3dface`,
    ]);
    for (const c of r.calls) {
      expect(c.headers.authorization).toBe("Bearer gate-token-for-tests");
      expect(c.headers["x-hauska-package-id"]).toBe("terrain-export");
      expect(c.headers["x-hauska-gate-credential-id"]).toBe("smartsite-mcp-terrain");
    }
  });

  it("the engine's own answer that the drawing is still being made is a declared wait, not a failure", async () => {
    const r = engineRig({
      check_parcel_site_plan_export_status: [{ data: { state: "ready", completedAt: new Date(T0).toISOString() } }],
      download_parcel_site_plan_export: [{ data: { error: "export_in_progress", state: "running", pollAfterMs: 4000 }, status: 404 }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan", callerTier: "public-paid" }, r.deps);
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ status: "in_progress", kind: "siteplan", state: "running", pollAfterMs: 4000 });
  });

  it("a stale stored drawing is regenerated (refresh), never served", async () => {
    const r = engineRig(
      {
        check_parcel_site_plan_export_status: [{ data: { state: "stale", staleReason: "older-export-schema" } }, { data: { state: "ready", completedAt: new Date(T0).toISOString() } }],
        refresh_parcel_site_plan_export: [{ data: { state: "queued", pollAfterMs: 2000 } }],
        download_parcel_site_plan_export: [{ data: { download: { base64: b64("PDF"), contentType: "application/pdf" } } }],
      },
      T0,
    );
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan", callerTier: "public-paid" }, r.deps);
    expect(res.isError).toBe(false);
    expect(r.names()).toContain("refresh_parcel_site_plan_export");
  });

  it("an engine refusal is a plain declared failure with no engine text", async () => {
    const r = engineRig({
      check_parcel_site_plan_export_status: [{ data: { state: "never-requested" } }],
      refresh_parcel_site_plan_export: [{ data: { raw: "internal stack trace at engine-7f3" }, isError: true }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, kind: "siteplan", callerTier: "public-paid" }, r.deps);
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ reason: "export_failed", cause: "refresh_refused" });
    expect(res.content[0]!.text).not.toMatch(/stack trace|engine-7f3/);
  });
});

describe("no hauska-mcp-server dependency is left in smartsite-mcp's source", () => {
  it("no source file reads HAUSKA_MCP_* or speaks to a hauska-mcp host", () => {
    const root = join(__dirname, "..", "src");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []));
    // Outbound only: no hauska-mcp host URL or service key, no client, no tool call. The inbound key gate
    // ported from hauska-mcp-server (src/hauska-keys/, /auth/whoami and /admin/keys) legitimately reads the
    // api_keys table (HAUSKA_MCP_DATABASE_URL) and the X-Hauska-Key header callers send; that is not a hop.
    const outbound = /HAUSKA_MCP_BASE_URL|HAUSKA_MCP_SERVICE_KEY|hauska-client|callHauskaMcpTool/;
    const keyGateDir = join(root, "hauska-keys");
    const offenders = walk(root).filter((f) => {
      const text = readFileSync(f, "utf8");
      if (outbound.test(text)) return true;
      return !f.startsWith(keyGateDir) && /X-Hauska-Key/.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
