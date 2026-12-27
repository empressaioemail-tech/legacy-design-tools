import { describe, expect, it, vi } from "vitest";

import {
  buildExportDegradedPayload,
  executeExportInstrument,
  exportDegradedResult,
  shapeExportSuccess,
} from "../src/export-instrument.js";
import { engineRig } from "./export-engine-rig.js";

/** WDLL P-87 item 17 export-degraded fixture: the export service not available, Smart Site otherwise healthy. */
export const EXPORT_DEGRADED_FIXTURE = {
  health: {
    state: "down" as const,
    latency_ms: 12,
    detail: "ECONNREFUSED",
  },
  expectedPayload: {
    status: "degraded" as const,
    tool: "export_instrument" as const,
    reason: "export_unavailable" as const,
    dependency: "export-service" as const,
    message:
      "PDF export is temporarily unavailable. Everything else still works. Try again in a minute.",
    exportService: { state: "down" as const },
  },
};

describe("export-degraded fixture (P-87 item 17)", () => {
  it("buildExportDegradedPayload matches the canonical fixture", () => {
    const payload = buildExportDegradedPayload(EXPORT_DEGRADED_FIXTURE.health);
    expect(payload).toEqual(EXPORT_DEGRADED_FIXTURE.expectedPayload);
  });

  it("exportDegradedResult is tool-scoped, not server-wide down", () => {
    const result = exportDegradedResult(EXPORT_DEGRADED_FIXTURE.health);
    expect(result.isError).toBe(true);
    const parsed = JSON.parse(result.content[0]!.text);
    expect(parsed).toEqual(EXPORT_DEGRADED_FIXTURE.expectedPayload);
    expect(parsed).not.toHaveProperty("service");
    expect(parsed.tool).toBe("export_instrument");
  });

  it("executeExportInstrument returns the degraded answer when engine-api is not configured, and makes no call", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("no call may be made when the engine is not configured");
    }) as unknown as typeof fetch;
    for (const kind of ["siteplan", "terrain"] as const) {
      const result = await executeExportInstrument({ parcelNodeId: "48021:34137", kind, callerTier: "public-paid" }, { loadConfig: () => null, fetchImpl });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse(result.content[0]!.text);
      expect(parsed).toEqual({ ...EXPORT_DEGRADED_FIXTURE.expectedPayload, exportService: { state: "skipped" } });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // ---- Bug 2026-12-13 (parcel 48053:22871): Site plan charged $7, answered status ok with download {}. Two causes: the
  // upstream file sits under the read envelope's data, and refresh only starts a job (P-240), so download ran before the file
  // existed. The fixtures below keep the read-envelope shape { data, atoms, readContract, meta }; engine-api answers the bare body and the code reads both.
  const PID = "48053:22871";
  const PDF_B64 = Buffer.from("%PDF-1.7 site plan").toString("base64");
  const env = (data: Record<string, unknown>) => ({ data, atoms: [], readContract: { kind: "catalog" }, meta: {} });
  const T0 = Date.parse("2026-12-13T19:06:15Z");
  const rig = (answers: Parameters<typeof engineRig>[0]) => engineRig(answers, T0);
  const readyDownload = { data: env({ parcelNodeId: PID, download: { format: "pdf-site-plan", contentType: "application/pdf", base64: PDF_B64, byteCount: 18 } }) };

  it("site plan: refresh starts the job, status is polled to ready, then the file comes back with size and sha256", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [
        { data: env({ parcelNodeId: PID, state: "never-requested" }) },
        { data: env({ parcelNodeId: PID, state: "running", pollAfterMs: 3000 }) },
        { data: env({ parcelNodeId: PID, state: "ready", completedAt: new Date(T0).toISOString() }) },
      ],
      refresh_parcel_site_plan_export: [{ data: env({ parcelNodeId: PID, state: "queued", jobRef: "j1", pollAfterMs: 3000 }) }],
      download_parcel_site_plan_export: [readyDownload],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan" }, r.deps);
    expect(res.isError).toBe(false);
    const out = JSON.parse(res.content[0]!.text);
    expect(out.status).toBe("ok");
    expect(out.download).toMatchObject({ format: "pdf-site-plan", contentType: "application/pdf", base64: PDF_B64, byteCount: 18, fileName: "site-plan-48053_22871.pdf" });
    expect(out.download.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.names()).toEqual([
      "check_parcel_site_plan_export_status",
      "refresh_parcel_site_plan_export",
      "check_parcel_site_plan_export_status",
      "check_parcel_site_plan_export_status",
      "download_parcel_site_plan_export",
    ]);
    // refresh takes no format (P-240); download names the PDF
    expect(r.calls[1]!.args).toEqual({ parcel_node_id: PID });
    expect(r.calls.at(-1)!.args).toEqual({ parcel_node_id: PID, format: "pdf-site-plan" });
  });

  it("site plan: a recent ready drawing is served without a new refresh (asking again is free and returns the file)", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [{ data: env({ state: "ready", completedAt: new Date(T0 - 60_000).toISOString() }) }],
      download_parcel_site_plan_export: [readyDownload],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan" }, r.deps);
    expect(JSON.parse(res.content[0]!.text).download.base64).toBe(PDF_B64);
    expect(r.names()).not.toContain("refresh_parcel_site_plan_export");
  });

  it("site plan: still drawing when the wait runs out answers in_progress, not an error and not ok", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [{ data: env({ state: "running", pollAfterMs: 5000 }) }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan" }, r.deps);
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ status: "in_progress", kind: "siteplan", state: "running" });
    expect(r.names()).not.toContain("download_parcel_site_plan_export");
  });

  it("the old bug: ok with an empty download is impossible; no file is a declared failure (so the charge is given back)", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [{ data: env({ state: "ready", completedAt: new Date(T0).toISOString() }) }],
      download_parcel_site_plan_export: [{ data: env({ parcelNodeId: PID }) }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan" }, r.deps);
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ status: "error", reason: "export_failed", cause: "no_file" });
    expect(res.content[0]!.text).toContain("Nothing was charged");
  });

  it("the old bug, read straight: the file under the envelope's data is found (it used to come back as download {})", () => {
    const shaped = shapeExportSuccess("siteplan", PID, readyDownload.data);
    expect(shaped.download).toMatchObject({ base64: PDF_B64, contentType: "application/pdf" });
  });

  it("site plan: a failed drawing is a declared failure that says why", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [{ data: env({ state: "failed", errorClass: "EngineError" }) }],
      refresh_parcel_site_plan_export: [{ data: env({ state: "queued" }) }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan" }, r.deps);
    expect(res.isError).toBe(true);
    // the old failed job is not reused: a new one was started, and it failed too
    expect(r.names()[1]).toBe("refresh_parcel_site_plan_export");
    expect(JSON.parse(res.content[0]!.text).cause).toBe("drawing_failed");
    expect(res.content[0]!.text).not.toMatch(/EngineError/);
  });

  it("terrain: stored read, refresh, download: the file comes back", async () => {
    const GLB = Buffer.from("glTF....").toString("base64");
    const r = rig({
      refresh_parcel_terrain_export: [{ data: env({ parcelNodeId: PID, atom: {}, artifacts: {} }) }], download_parcel_terrain_export: [{ data: env({ download: { format: "glb", contentType: "model/gltf-binary", base64: GLB, byteCount: 8 } }) }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain" }, r.deps);
    expect(JSON.parse(res.content[0]!.text).download).toMatchObject({ base64: GLB, fileName: "terrain-48053_22871.glb" });
    expect(r.names()).toEqual(["check_parcel_terrain_export_status", "refresh_parcel_terrain_export", "download_parcel_terrain_export"]);
    expect(r.calls[2]!.args).toEqual({ parcel_node_id: PID, format: "glb" });
  });

  it("terrain: a refusal says why in plain words, never the upstream text", async () => {
    const r = rig({
      refresh_parcel_terrain_export: [{ data: { raw: "Engine API request timed out after 30000ms. The engine may be cold-starting" }, isError: true }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain" }, r.deps);
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ cause: "timed_out", reason: "export_failed" });
    expect(res.content[0]!.text).toContain("took too long");
    expect(res.content[0]!.text).not.toMatch(/Engine API|30000|cold/);
  });

  it("an unreachable engine is the plain declared failure, no hosts or status lines", async () => {
    for (const kind of ["terrain", "siteplan"] as const) {
      const result = await executeExportInstrument(
        { parcelNodeId: PID, kind, callerTier: "public-paid" },
        {
          loadConfig: () => ({ baseUrl: "https://engine.test", gateToken: "g" }),
          fetchImpl: (async () => {
            throw new Error("connect ECONNREFUSED 10.0.0.9:443 engine.test");
          }) as unknown as typeof fetch,
          sleep: async () => {},
        },
      );
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({ status: "error", reason: "export_failed", kind });
      expect(result.content[0]!.text).not.toMatch(/ECONNREFUSED|10\.0\.0\.9|engine\.test|Engine API/i);
    }
  });
});
