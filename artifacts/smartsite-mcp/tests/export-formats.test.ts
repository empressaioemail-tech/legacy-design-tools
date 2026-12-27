import { afterEach, describe, expect, it, vi } from "vitest";

import { executeExportInstrument } from "../src/export-instrument.js";
import { buildFloodZonesGeoJson, executeFloodDrainageExport } from "../src/flood-drainage-export.js";
import { formatsFor, resolveExportFormat } from "../src/export-formats.js";
import { engineStreamRoutes } from "../src/export-link-routes.js";
import { verifyFileLink } from "../src/file-links.js";
import { engineRig } from "./export-engine-rig.js";
import { engineRig } from "./export-engine-rig.js";

// The REAL credits module (the shared setup stubs it for the tool tests).
const credits = await vi.importActual<typeof import("../src/credits.js")>("../src/credits.js");
const { beginToolCharge, settleToolCharge, planToolCharge, REPORT_RUN_WINDOW_MS } = credits;

afterEach(() => {
  delete process.env.SMARTSITE_FILE_LINK_SECRET;
  delete process.env.SMARTSITE_MCP_PUBLIC_URL;
});

const PID = "48053:22871";
const T0 = Date.parse("2026-12-13T19:06:15Z");
/** The real upstream shape: every answer is a read envelope. */
const env = (data: Record<string, unknown>) => ({ data, atoms: [], readContract: { kind: "catalog" }, meta: {} });
const b64 = (s: string) => Buffer.from(s).toString("base64");

const rig = (answers: Parameters<typeof engineRig>[0]) => engineRig(answers, T0);
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text);

describe("format words per kind", () => {
  it("each kind has exactly its own formats, default first", () => {
    const words = (k: Parameters<typeof formatsFor>[0]) => formatsFor(k).map((f) => f.word);
    expect(words("siteplan")).toEqual(["pdf", "dxf", "ifc"]);
    expect(words("terrain")).toEqual(["glb", "dxf-contour", "dxf-surface", "ifc", "pdf"]);
    const tp = resolveExportFormat("terrain", "PDF");
    expect(tp.ok && tp.spec).toMatchObject({ upstream: "pdf-terrain", contentType: "application/pdf", linkKind: "terrain-pdf" });
    expect(engineStreamRoutes().find((r) => r.kind === "terrain-pdf")!.enginePath("48021:1")).toContain("/terrain-export/download?format=pdf-terrain");
    expect(words("flood")).toEqual(["pdf", "csv", "geojson", "flood-study"]);
    expect(words("sitecontext")).toEqual(["site-context"]);
    expect(words("feasibility")).toEqual(["pdf"]);
  });

  it("maps the customer word to the upstream value (dxf-surface is the upstream dxf-3dface)", () => {
    const up = (k: Parameters<typeof resolveExportFormat>[0], w: string) => {
      const r = resolveExportFormat(k, w);
      return r.ok ? r.spec.upstream : null;
    };
    expect(up("siteplan", "dxf")).toBe("dxf-site-plan");
    expect(up("siteplan", "IFC ")).toBe("ifc-site-plan");
    expect(up("terrain", "dxf-surface")).toBe("dxf-3dface");
    expect(up("terrain", "dxf-contour")).toBe("dxf-contour");
    expect(up("flood", "csv")).toBe("csv-flood-drainage");
    expect(resolveExportFormat("siteplan", undefined)).toMatchObject({ ok: true, spec: { word: "pdf" } });
    expect(resolveExportFormat("terrain", undefined)).toMatchObject({ ok: true, spec: { word: "glb" } });
  });

  it("any other kind/format pair is a declared error that lists that kind's formats", () => {
    for (const [kind, bad, list] of [
      ["siteplan", "glb", "pdf, dxf, ifc"],
      ["terrain", "dxf-3dface", "glb, dxf-contour, dxf-surface, ifc"], // the upstream name is not a customer word
      ["flood", "ifc", "pdf, csv, geojson"],
      ["feasibility", "dxf", "pdf only"],
    ] as const) {
      const r = resolveExportFormat(kind, bad);
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.result.isError).toBe(true);
      const body = parse(r.result);
      expect(body).toMatchObject({ status: "error", tool: "export_instrument", kind, reason: "export_format_unknown" });
      expect(body.message).toContain(list);
    }
    // a non-string never reaches the upstream
    expect(resolveExportFormat("terrain", 7).ok).toBe(false);
  });
});

describe("site plan formats (one async job builds all three; download names the one asked)", () => {
  const fresh = () => ({ data: env({ parcelNodeId: PID, state: "ready", completedAt: new Date(T0 - 60_000).toISOString() }) });
  for (const [word, upstream, ext, type] of [
    ["pdf", "pdf-site-plan", "pdf", "application/pdf"],
    ["dxf", "dxf-site-plan", "dxf", "application/dxf"],
    ["ifc", "ifc-site-plan", "ifc", "application/x-step"],
  ] as const) {
    it(`${word}: a fresh ready drawing is downloaded in that format with no new refresh`, async () => {
      const r = rig({
        check_parcel_site_plan_export_status: [fresh()],
        download_parcel_site_plan_export: [{ data: env({ parcelNodeId: PID, download: { format: upstream, contentType: type, base64: b64("FILE-" + word), byteCount: 8 } }) }],
      });
      const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan", format: word }, r.deps);
      expect(res.isError).toBe(false);
      const out = parse(res);
      expect(out).toMatchObject({ status: "ok", requestedFormat: word, download: { format: upstream, contentType: type, byteCount: 8, fileName: `site-plan-48053_22871.${ext}` } });
      expect(out.download.base64).toBe(b64("FILE-" + word));
      expect(out.download.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.names()).toEqual(["check_parcel_site_plan_export_status", "download_parcel_site_plan_export"]);
      expect(r.calls[1]!.args).toEqual({ parcel_node_id: PID, format: upstream });
    });
  }

  it("with links configured the file is a signed link naming kind and format, with size and sha256 kept", async () => {
    process.env.SMARTSITE_FILE_LINK_SECRET = "test-secret";
    process.env.SMARTSITE_MCP_PUBLIC_URL = "https://mcp.test";
    const r = rig({
      check_parcel_site_plan_export_status: [fresh()],
      download_parcel_site_plan_export: [{ data: env({ parcelNodeId: PID, download: { format: "dxf-site-plan", contentType: "application/dxf", base64: b64("DXF-BYTES"), byteCount: 9 } }) }],
    });
    const out = parse(await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan", format: "dxf" }, r.deps));
    expect(out.download.base64).toBeUndefined();
    expect(out.download).toMatchObject({ byteCount: 9, contentType: "application/dxf", fileName: "site-plan-48053_22871.dxf", format: "dxf-site-plan" });
    expect(out.download.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(out.download.url).toMatch(/^https:\/\/mcp\.test\/files\/siteplan-dxf\//);
    const token = String(out.download.url).split("/").pop()!;
    expect(verifyFileLink("siteplan-dxf", token)).toEqual({ parcelNodeId: PID });
    // a link signed for one format opens only that format's route
    expect(verifyFileLink("siteplan-ifc", token)).toEqual({ refused: "invalid" });
    expect(verifyFileLink("terrain-glb", token)).toEqual({ refused: "invalid" });
  });

  it("a different format re-asked in the same state is a plain download, never a second refresh", async () => {
    const r = rig({
      check_parcel_site_plan_export_status: [fresh()],
      download_parcel_site_plan_export: [
        { data: env({ download: { format: "pdf-site-plan", contentType: "application/pdf", base64: b64("P"), byteCount: 1 } }) },
        { data: env({ download: { format: "ifc-site-plan", contentType: "application/x-step", base64: b64("I"), byteCount: 1 } }) },
      ],
    });
    await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan", format: "pdf" }, r.deps);
    await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "siteplan", format: "ifc" }, r.deps);
    expect(r.names().filter((n) => n.startsWith("refresh_"))).toEqual([]);
    expect(r.calls.filter((c) => c.name.startsWith("download_")).map((c) => c.args.format)).toEqual(["pdf-site-plan", "ifc-site-plan"]);
  });
});

describe("terrain formats (stored read, refresh, then the one format asked is downloaded)", () => {
  for (const [word, upstream, ext] of [
    ["glb", "glb", "glb"],
    ["dxf-contour", "dxf-contour", "dxf"],
    ["dxf-surface", "dxf-3dface", "dxf"],
    ["ifc", "ifc", "ifc"],
  ] as const) {
    it(`${word}: the refresh builds the terrain, then ${upstream} is downloaded and the file comes back`, async () => {
      const r = rig({
        refresh_parcel_terrain_export: [{ data: env({ parcelNodeId: PID, atom: {}, artifacts: {} }) }], download_parcel_terrain_export: [{ data: env({ download: { format: upstream, contentType: "x/y", base64: b64("T-" + word), byteCount: 5 } }) }],
      });
      const out = parse(await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain", format: word }, r.deps));
      expect(out).toMatchObject({ status: "ok", requestedFormat: word, download: { format: upstream } });
      expect(out.download.fileName.endsWith("." + ext)).toBe(true);
      expect(Buffer.from(out.download.base64, "base64").toString()).toBe("T-" + word);
      expect(r.names()).toEqual(["check_parcel_terrain_export_status", "refresh_parcel_terrain_export", "download_parcel_terrain_export"]);
      expect(r.calls[2]!.args).toEqual({ parcel_node_id: PID, format: upstream });
    });
  }

  it("dxf-contour and dxf-surface get different file names", async () => {
    const names: string[] = [];
    for (const word of ["dxf-contour", "dxf-surface"]) {
      const r = rig({ refresh_parcel_terrain_export: [{ data: env({ parcelNodeId: PID, atom: {}, artifacts: {} }) }], download_parcel_terrain_export: [{ data: env({ download: { base64: b64("x"), byteCount: 1 } }) }] });
      names.push(parse(await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain", format: word }, r.deps)).download.fileName);
    }
    expect(names).toEqual(["terrain-contours-48053_22871.dxf", "terrain-surface-48053_22871.dxf"]);
  });

  it("past the inline cap the engine reports only the size: that becomes a link with the size, and the bytes are not read", async () => {
    process.env.SMARTSITE_FILE_LINK_SECRET = "test-secret";
    const r = rig({
      refresh_parcel_terrain_export: [{ data: env({ parcelNodeId: PID, atom: {}, artifacts: {} }) }], download_parcel_terrain_export: [{ data: env({ download: { format: "ifc", contentType: "application/x-step", ref: "r1", byteCount: 5_000_000, downloadPath: `/v1/property-nodes/${PID}/terrain-export/download?format=ifc` } }) }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain", format: "ifc" }, r.deps);
    expect(res.isError).toBe(false);
    const out = parse(res);
    expect(out.download).toMatchObject({ byteCount: 5_000_000, format: "ifc", fileName: "terrain-48053_22871.ifc" });
    expect(out.download.url).toContain("/files/terrain-ifc/");
    expect(out.download.base64).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("downloadPath");
    expect(JSON.stringify(out)).not.toContain("terrain-export/download");
  });

  it("a too-large file with links not configured is a declared failure (given back), not an empty ok", async () => {
    const r = rig({
      refresh_parcel_terrain_export: [{ data: env({ parcelNodeId: PID, atom: {}, artifacts: {} }) }], download_parcel_terrain_export: [{ data: env({ download: { format: "ifc", ref: "r1", byteCount: 5_000_000, downloadPath: "/x" } }) }],
    });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain", format: "ifc" }, r.deps);
    expect(res.isError).toBe(true);
    expect(parse(res)).toMatchObject({ reason: "export_failed", cause: "too_large" });
  });

  it("the download names the engine format of the word asked", async () => {
    const r = rig({
      refresh_parcel_terrain_export: [{ data: env({ parcelNodeId: PID, atom: {}, artifacts: {} }) }],
      download_parcel_terrain_export: [{ data: env({ download: { format: "dxf-3dface", contentType: "application/dxf", base64: b64("D"), byteCount: 1 } }) }],
    });
    const out = parse(await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain", format: "dxf-surface" }, r.deps));
    expect(out.status).toBe("ok");
    expect(r.calls.at(-1)!.args).toEqual({ parcel_node_id: PID, format: "dxf-3dface" });
  });
});

describe("link routes stream from the engine under the upstream's own package ids", () => {
  it("one route per site plan and terrain format, with the engine download path and gate package", () => {
    const routes = engineStreamRoutes();
    const by = new Map(routes.map((r) => [r.kind, r]));
    expect([...by.keys()].sort()).toEqual(
      ["siteplan-pdf", "siteplan-dxf", "siteplan-ifc", "terrain-glb", "terrain-dxf-contour", "terrain-dxf-surface", "terrain-ifc", "terrain-pdf"].sort(),
    );
    const enc = encodeURIComponent(PID);
    expect(by.get("siteplan-dxf")).toMatchObject({ packageId: "site-plan-export", contentType: "application/dxf" });
    expect(by.get("siteplan-dxf")!.enginePath(PID)).toBe(`/v1/property-nodes/${enc}/site-plan-export/download?format=dxf-site-plan`);
    expect(by.get("terrain-dxf-surface")).toMatchObject({ packageId: "terrain-export" });
    expect(by.get("terrain-dxf-surface")!.enginePath(PID)).toBe(`/v1/property-nodes/${enc}/terrain-export/download?format=dxf-3dface`);
    expect(by.get("terrain-glb")!.contentType).toBe("model/gltf-binary");
  });
});

describe("flood formats", () => {
  const CONFIG = { baseUrl: "https://engine.test", gateToken: "gate-key" };
  const FLOOD = "48021:34137";
  const BASE = `/v1/property-nodes/${encodeURIComponent(FLOOD)}/flood-drainage`;
  const FAST = { loadConfig: () => CONFIG, sleepImpl: async () => {} };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const ready = () => ({ state: "ready", completedAt: new Date(Date.now() - 60_000).toISOString() });
  const STUDY = {
    data: {
      parcelNodeId: FLOOD,
      study: {
        catchmentGeoJson: { type: "FeatureCollection", features: [{ type: "Feature", id: "c1", geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { areaAcres: 2.5, source: "dem" } }] },
        drainageZonesGeoJson: { type: "FeatureCollection", features: [
          { type: "Feature", geometry: { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 0]]] }, properties: { zone: "A", layer: "should-be-replaced" } },
          { type: "Feature", geometry: { type: "Polygon", coordinates: [[[3, 3], [4, 3], [4, 4], [3, 3]]] }, properties: { zone: "B" } },
        ] },
        flowLinesGeoJson: { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] }, properties: {} }] },
      },
    },
  };

  function engine(opts: { study?: () => Response }) {
    const paths: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      paths.push(u.pathname + u.search);
      if (u.pathname === BASE) return json(ready());
      if (u.pathname === `${BASE}/study`) return opts.study ? opts.study() : json(STUDY);
      if (u.pathname === `${BASE}/download`) {
        const f = u.searchParams.get("format");
        if (f === "csv-flood-drainage") return new Response("figure,value\nacres,2.5\n", { status: 200, headers: { "content-type": "text/csv" } });
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200, headers: { "content-type": "application/pdf" } });
      }
      throw new Error("unexpected " + u.pathname);
    }) as typeof fetch;
    return { fetchImpl, paths };
  }
  const run = (format: string | undefined, e: ReturnType<typeof engine>) =>
    executeFloodDrainageExport({ parcelNodeId: FLOOD, callerTier: "public-paid", format }, { ...FAST, fetchImpl: e.fetchImpl });

  it("geojson: one FeatureCollection, features tagged by layer, payload properties kept, nothing invented", async () => {
    const e = engine({});
    const res = await run("geojson", e);
    expect(res.isError).toBe(false);
    const out = parse(res);
    expect(out).toMatchObject({ status: "ok", kind: "flood", requestedFormat: "geojson", download: { contentType: "application/geo+json", fileName: "flood-and-drainage-zones-48021_34137.geojson" } });
    const fc = JSON.parse(Buffer.from(out.download.base64, "base64").toString());
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features.map((f: { properties: { layer: string } }) => f.properties.layer)).toEqual(["catchment", "drainage_zone", "drainage_zone"]);
    expect(fc.features[0]).toMatchObject({ id: "c1", properties: { areaAcres: 2.5, source: "dem", layer: "catchment" } });
    expect(fc.features[1].properties).toEqual({ zone: "A", layer: "drainage_zone" }); // the tag is ours, never a payload value
    expect(out.download.byteCount).toBe(Buffer.from(out.download.base64, "base64").length);
    expect(out.download.sha256).toMatch(/^[0-9a-f]{64}$/);
    // flow lines are not part of the two layers asked for
    expect(fc.features).toHaveLength(3);
    // no PDF was fetched for a geojson ask
    expect(e.paths.some((p) => p.includes("/download"))).toBe(false);
  });

  it("geojson with links configured is a link to the flood-zones route", async () => {
    process.env.SMARTSITE_FILE_LINK_SECRET = "test-secret";
    const out = parse(await run("geojson", engine({})));
    expect(out.download.base64).toBeUndefined();
    expect(out.download.url).toContain("/files/flood-zones/");
    expect(verifyFileLink("flood-zones", String(out.download.url).split("/").pop()!)).toEqual({ parcelNodeId: FLOOD });
    expect(verifyFileLink("flood", String(out.download.url).split("/").pop()!)).toEqual({ refused: "invalid" });
  });

  it("geojson when the study is not ready is in_progress (not an error), exactly like the PDF", async () => {
    const e = engine({ study: () => json({ state: "running", pollAfterMs: 5000 }, 404) });
    const res = await run("geojson", e);
    expect(res.isError).toBe(false);
    expect(parse(res)).toMatchObject({ status: "in_progress", kind: "flood", state: "running" });
  });

  it("geojson when the study read fails is a declared failure that says nothing was charged", async () => {
    const res = await run("geojson", engine({ study: () => json({ error: "boom" }, 500) }));
    expect(res.isError).toBe(true);
    expect(parse(res)).toMatchObject({ reason: "study_unavailable" });
  });

  it("a study with no shapes is an empty collection with a plain note, never made-up zones", () => {
    const fc = buildFloodZonesGeoJson({ honestEmpty: true });
    expect(fc).toMatchObject({ type: "FeatureCollection", features: [] });
    expect(typeof fc.note).toBe("string");
  });

  it("csv: the data table is the file; the PDF is not fetched", async () => {
    const e = engine({});
    const out = parse(await run("csv", e));
    expect(out).toMatchObject({ status: "ok", requestedFormat: "csv", download: { format: "csv-flood-drainage", fileName: "flood-and-drainage-data-48021_34137.csv" } });
    expect(Buffer.from(out.download.base64, "base64").toString()).toContain("acres,2.5");
    expect(e.paths.filter((p) => p.includes("/download")).every((p) => p.includes("csv-flood-drainage"))).toBe(true);
  });

  it("pdf (default) is unchanged: the PDF, with the data-table rider, and a file name", async () => {
    const out = parse(await run(undefined, engine({})));
    expect(out).toMatchObject({ format: "pdf-flood-drainage", download: { contentType: "application/pdf", fileName: "flood-and-drainage-48021_34137.pdf", byteCount: 4 } });
    expect(out.dataCsv.format).toBe("csv-flood-drainage");
  });
});

describe("billing: format never changes the charge (decision F1)", () => {
  const CONFIG = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
  const t = 5 * REPORT_RUN_WINDOW_MS + 1000;

  it("the charge plan ignores format: same kind, parcel and window is the same run for every format", async () => {
    expect(planToolCharge("export_instrument", { parcelNodeId: PID, kind: "terrain", format: "ifc" })).toEqual(
      planToolCharge("export_instrument", { parcelNodeId: PID, kind: "terrain", format: "glb" }),
    );
    // a tiny ledger keyed by ref: a second format in the window lands on the paid ref and is free
    const paid = new Set<string>();
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_c: unknown, _p: string, init?: { body?: string }) => {
      const body = JSON.parse(init!.body!);
      bodies.push(body);
      const ref = `terrain_export:${body.parcelNodeIds[0]}:${body.runKey}`;
      if (paid.has(ref)) return new Response(JSON.stringify({ charged: false, refs: [], paidParcels: [] }), { status: 200 });
      paid.add(ref);
      return new Response(JSON.stringify({ charged: true, credits: 500, refs: [ref], paidParcels: [PID] }), { status: 200 });
    }) as never;
    const ask = (format: string) =>
      beginToolCharge({ userId: "u1", devRole: false, tool: "export_instrument", args: { parcelNodeId: PID, kind: "terrain", format } }, { loadConfig: () => CONFIG, fetchImpl, now: () => t });
    const first = await ask("glb");
    const second = await ask("dxf-contour");
    const third = await ask("ifc");
    expect(first.ok && first.charge.refs.length).toBe(1);
    expect(second.ok && second.charge.refs).toEqual([]);
    expect(third.ok && third.charge.refs).toEqual([]);
    expect(new Set(bodies.map((b) => b.runKey)).size).toBe(1);
    expect(bodies.every((b) => !("format" in b))).toBe(true);
  });

  it("terrain pdf rides the terrain run: inside the window it charges nothing extra, and the charge body never names the format", async () => {
    expect(planToolCharge("export_instrument", { parcelNodeId: PID, kind: "terrain", format: "pdf" })).toEqual(
      planToolCharge("export_instrument", { parcelNodeId: PID, kind: "terrain", format: "glb" }),
    );
    const paid = new Set<string>();
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_c: unknown, _p: string, init?: { body?: string }) => {
      const body = JSON.parse(init!.body!);
      bodies.push(body);
      const ref = `terrain_export:${body.parcelNodeIds[0]}:${body.runKey}`;
      if (paid.has(ref)) return new Response(JSON.stringify({ charged: false, refs: [], paidParcels: [] }), { status: 200 });
      paid.add(ref);
      return new Response(JSON.stringify({ charged: true, credits: 500, refs: [ref], paidParcels: [PID] }), { status: 200 });
    }) as never;
    const ask = (format: string) =>
      beginToolCharge({ userId: "u1", devRole: false, tool: "export_instrument", args: { parcelNodeId: PID, kind: "terrain", format } }, { loadConfig: () => CONFIG, fetchImpl, now: () => t });
    const glb = await ask("glb");
    const pdf = await ask("pdf");
    expect(glb.ok && glb.charge.refs.length).toBe(1);
    expect(pdf.ok && pdf.charge.refs).toEqual([]);
    // the same request body as glb's: the ledger's 30-day reuse is keyed on the report and parcel, never the format
    const { callId: _a, ...b0 } = bodies[0]!;
    const { callId: _b, ...b1 } = bodies[1]!;
    expect(b1).toEqual(b0);
  });

  it("a failed run is given back; a successful one is not", async () => {
    const reversed: string[][] = [];
    const fetchImpl = (async (_c: unknown, p: string, init?: { body?: string }) => {
      if (p.endsWith("/mcp-reverse")) reversed.push(JSON.parse(init!.body!).refs);
      return new Response("{}", { status: 200 });
    }) as never;
    const charge = { refs: ["terrain_export:x:mcp-1"], lookupPaid: false, paidParcels: [] };
    const okResult = { content: [{ type: "text" as const, text: "{}" }], isError: false };
    const failed = { content: [{ type: "text" as const, text: "{}" }], isError: true };
    await settleToolCharge({ userId: "u1", charge, result: okResult }, { loadConfig: () => CONFIG, fetchImpl });
    expect(reversed).toEqual([]);
    await settleToolCharge({ userId: "u1", charge, result: failed }, { loadConfig: () => CONFIG, fetchImpl });
    expect(reversed).toEqual([["terrain_export:x:mcp-1"]]);
  });

  it("a too-large file with no link is a failed result, so its charge is given back", async () => {
    const r = rig({ refresh_parcel_terrain_export: [{ data: env({ parcelNodeId: PID, atom: {}, artifacts: {} }) }], download_parcel_terrain_export: [{ data: env({ download: { ref: "r", downloadPath: "/x", byteCount: 9e6 } }) }] });
    const res = await executeExportInstrument({ parcelNodeId: PID, callerTier: "public-paid", kind: "terrain", format: "glb" }, r.deps);
    expect(res.isError).toBe(true);
  });
});
