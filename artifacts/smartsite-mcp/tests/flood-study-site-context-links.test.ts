import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FILE_LINK_TTL_MS, LONG_LINK_TTL_MS, mintFileLink, verifyFileLink } from "../src/file-links.js";
import { executeFloodDrainageExport } from "../src/flood-drainage-export.js";
import { executeSiteContextExport, forgetSiteContextBuilds } from "../src/site-context-export.js";
import { siteContextRoutes } from "../src/export-link-routes.js";
import { withExportHandoff } from "../src/naevus-handoff.js";
import { createSmartsiteMcpApp } from "../src/app.js";
import { withHttpServer } from "./http-helper.js";

const CONFIG = { baseUrl: "https://engine.test", gateToken: "gate-key" };
const PARCEL = "48453:sample";
const BASE = `/v1/property-nodes/${encodeURIComponent(PARCEL)}/flood-drainage`;
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text);
const tokenOf = (url: string) => url.split("/").pop()!;

beforeEach(() => {
  forgetSiteContextBuilds();
  process.env.SMARTSITE_FILE_LINK_SECRET = "test-secret";
});
afterEach(() => {
  delete process.env.SMARTSITE_FILE_LINK_SECRET;
});

describe("file links: 30-day and ref-carrying links", () => {
  it("the default stays 15 minutes; a long link lives 30 days", () => {
    const a = mintFileLink("flood-study", PARCEL, 0)!;
    expect(verifyFileLink("flood-study", tokenOf(a.url), FILE_LINK_TTL_MS + 1)).toEqual({ refused: "expired" });
    const b = mintFileLink("flood-study", PARCEL, 0, undefined, { ttlMs: LONG_LINK_TTL_MS })!;
    expect(verifyFileLink("flood-study", tokenOf(b.url), 29 * 24 * 3600_000)).toEqual({ parcelNodeId: PARCEL });
    expect(verifyFileLink("flood-study", tokenOf(b.url), LONG_LINK_TTL_MS + 1)).toEqual({ refused: "expired" });
    expect(new Date(b.expiresAt).getTime()).toBe(LONG_LINK_TTL_MS);
  });
  it("a ref is signed into the link and cannot be swapped", () => {
    const l = mintFileLink("site-context-terrain", PARCEL, 0, undefined, { ttlMs: LONG_LINK_TTL_MS, ref: "memory://x/48453_sample/site-context-1-heights/0" })!;
    const v = verifyFileLink("site-context-terrain", tokenOf(l.url), 1);
    expect(v).toEqual({ parcelNodeId: PARCEL, ref: "memory://x/48453_sample/site-context-1-heights/0" });
    const [payload, sig] = tokenOf(l.url).split(".");
    const swapped = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString()), r: "memory://other" })).toString("base64url");
    expect(verifyFileLink("site-context-terrain", `${swapped}.${sig}`, 1)).toEqual({ refused: "invalid" });
    // a link signed for one part is refused as another
    expect(verifyFileLink("site-context-mesh", tokenOf(l.url), 1)).toEqual({ refused: "invalid" });
  });
  it("the existing links are byte-for-byte what they were (no ref key, same 15 minute expiry)", () => {
    const l = mintFileLink("feasibility", PARCEL, 1000)!;
    const body = JSON.parse(Buffer.from(tokenOf(l.url).split(".")[0]!, "base64url").toString());
    expect(body).toEqual({ k: "feasibility", p: PARCEL, e: 1000 + FILE_LINK_TTL_MS });
  });
});

const GRID = new Uint8Array([0, 0, 0, 0, 0, 0, 128, 63]);
const GRID_SHA = createHash("sha256").update(GRID).digest("hex");
const DOC = {
  schema: "flood-study/1",
  sha256: "d".repeat(64),
  study: { value: { id: `${PARCEL}@2026-12-24T11:00:00.000Z`, kind: "modelled" } },
  waterSurface: { value: { encoding: "float32le-raw-rowmajor-southfirst", file: { fileName: "g.f32", contentType: "application/octet-stream", byteLength: 8, sha256: GRID_SHA } } },
};

function floodEngine(doc: unknown = DOC, docStatus = 200) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    if (url.pathname === BASE) return new Response(JSON.stringify({ state: "ready", completedAt: new Date().toISOString() }));
    if (url.pathname === `${BASE}/download`) {
      const f = url.searchParams.get("format");
      if (f === "json-flood-study-1") return new Response(JSON.stringify(doc), { status: docStatus });
      if (f === "bin-flood-study-1-grid") return new Response(GRID, { status: 200 });
    }
    throw new Error(`unexpected ${url.pathname}${url.search}`);
  }) as typeof fetch;
  return { fetchImpl, calls };
}
const FAST = { loadConfig: () => CONFIG, sleepImpl: async () => {} };

describe("export_instrument flood format flood-study", () => {
  it("returns the document and the water-surface file each as a 30-day link; the document sha256 is the engine's own", async () => {
    const e = floodEngine();
    const r = await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", format: "flood-study" }, { ...FAST, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(false);
    const b = parse(r);
    expect(b).toMatchObject({ status: "ok", kind: "flood", requestedFormat: "flood-study", format: "json-flood-study-1" });
    expect(b.floodStudy).toEqual({ id: DOC.study.value.id, kind: "modelled", sha256: DOC.sha256 });
    expect(b.download.url).toMatch(/\/files\/flood-study\//);
    expect(b.download.documentSha256).toBe(DOC.sha256);
    expect(b.waterSurfaceFile).toMatchObject({ fileName: "g.f32", byteCount: 8, byteLength: 8, sha256: GRID_SHA, encoding: "float32le-raw-rowmajor-southfirst" });
    expect(b.waterSurfaceFile.url).toMatch(/\/files\/flood-study-grid\//);
    expect(verifyFileLink("flood-study-grid", tokenOf(b.waterSurfaceFile.url))).toEqual({ parcelNodeId: PARCEL, sha256: GRID_SHA });
    // the links are NOT in the hashed document: the document the engine served is unchanged
    expect(JSON.stringify(DOC)).not.toContain("/files/");
    expect(Date.parse(b.download.expiresAt) - Date.now()).toBeGreaterThan(29 * 24 * 3600_000);
  });
  it("a study with no grid has no waterSurfaceFile", async () => {
    const e = floodEngine({ ...DOC, waterSurface: { value: null, status: "not_on_record" } });
    const b = parse(await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", format: "flood-study" }, { ...FAST, fetchImpl: e.fetchImpl }));
    expect(b.waterSurfaceFile).toBeUndefined();
    expect(e.calls.some((c) => c.includes("bin-flood-study-1-grid"))).toBe(false);
  });
  it("without a link secret the document and the grid come back inline, never dropped", async () => {
    delete process.env.SMARTSITE_FILE_LINK_SECRET;
    const b = parse(await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", format: "flood-study" }, { ...FAST, fetchImpl: floodEngine().fetchImpl }));
    expect(JSON.parse(Buffer.from(b.download.base64, "base64").toString()).sha256).toBe(DOC.sha256);
    expect(Buffer.from(b.waterSurfaceFile.base64, "base64").equals(Buffer.from(GRID))).toBe(true);
  });
  it("a refused record is a declared error, not a document", async () => {
    const e = floodEngine({ error: "record_unavailable" }, 503);
    const r = await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", format: "flood-study" }, { ...FAST, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(true);
    expect(parse(r).reason).toBe("record_unavailable");
  });
});

const FACTS = JSON.stringify({
  schema: "site-facts/1",
  facts: {
    referencePoint: { status: "on_record", value: { lon: -97.74, lat: 30.27 } },
    parcelPolygon: { status: "on_record", value: { ring: [[-97.7401, 30.2697], [-97.7398, 30.2697], [-97.7398, 30.2703], [-97.7401, 30.2703]] } },
  },
});
const SC_DOC_SHA = "e".repeat(64);
function scEngine(status = 201) {
  const seen: { path: string; body: any; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body ?? "{}")), headers: init?.headers as Record<string, string> });
    const file = (part: string, ref: string, ct: string) => ({ part, ref, fileName: `f.${part}`, contentType: ct, byteCount: 10, sha256: "a".repeat(64) });
    return new Response(
      JSON.stringify(
        status === 201
          ? {
              document: { schema: "site-context/1", parcelId: PARCEL, sha256: SC_DOC_SHA },
              documentFile: file("document", `mem://${PARCEL}/site-context-1-document/0`, "application/json"),
              // as engine-api answers it: files[] repeats the document
              files: [file("document", `mem://${PARCEL}/site-context-1-document/0`, "application/json"), file("terrain", `mem://${PARCEL}/site-context-1-heights/1`, "application/octet-stream"), file("orthophoto", `mem://${PARCEL}/site-context-1-ortho/2`, "image/png")],
            }
          : { error: "site_context_failed", message: "no 3DEP" },
      ),
      { status },
    );
  }) as typeof fetch;
  return { fetchImpl, seen };
}

describe("export_instrument kind sitecontext", () => {
  const args = { parcelNodeId: PARCEL, readSiteFacts: async () => ({ ok: true as const, text: FACTS }) };
  it("passes the site-facts referencePoint and ring to the engine and returns one 30-day link per part", async () => {
    const e = scEngine();
    const r = await executeSiteContextExport(args, { loadConfig: () => CONFIG, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(false);
    expect(e.seen[0]!.path).toBe(`/v1/property-nodes/${encodeURIComponent(PARCEL)}/site-context-1/refresh`);
    expect(e.seen[0]!.body.referencePoint).toEqual({ lon: -97.74, lat: 30.27 });
    expect(e.seen[0]!.body.lotRing).toHaveLength(4);
    const b = parse(r);
    expect(b.documentSha256).toBe(SC_DOC_SHA);
    expect(b.files.map((f: any) => f.part)).toEqual(["document", "terrain", "orthophoto"]);
    for (const f of b.files) {
      expect(f.url).toMatch(new RegExp(`/files/site-context-${f.part}/`));
      expect(Date.parse(f.expiresAt) - Date.now()).toBeGreaterThan(29 * 24 * 3600_000);
    }
    // the ref rides signed inside the link, not in the clear
    const v = verifyFileLink("site-context-terrain", tokenOf(b.files[1].url)) as { ref: string };
    expect(v.ref).toBe(`mem://${PARCEL}/site-context-1-heights/1`);
    expect(b.files[1].url).not.toContain("mem://");
  });
  it("the engine paths the file routes call carry the part and the signed ref", () => {
    const route = siteContextRoutes().find((x) => x.kind === "site-context-terrain")!;
    expect(route.enginePath(PARCEL, undefined, "mem://a b")).toBe(`/v1/property-nodes/${encodeURIComponent(PARCEL)}/site-context-1/download?part=terrain&ref=mem%3A%2F%2Fa%20b`);
    expect(siteContextRoutes().map((x) => x.kind)).toEqual(["site-context-document", "site-context-terrain", "site-context-mesh", "site-context-orthophoto", ...[2, 10, 25, 100, 500].map((y) => `site-context-ponding-${y}yr`)]);
  });
  it("a record with no placement point or outline is declined, and the engine is never called", async () => {
    const e = scEngine();
    const noPoint = JSON.stringify({ facts: { referencePoint: { status: "not_on_record", value: null }, parcelPolygon: { status: "not_on_record", value: null } } });
    const r = await executeSiteContextExport({ ...args, readSiteFacts: async () => ({ ok: true, text: noPoint }) }, { loadConfig: () => CONFIG, fetchImpl: e.fetchImpl });
    expect(r.isError).toBe(true);
    expect(parse(r).reason).toBe("site_context_needs_outline");
    expect(e.seen).toHaveLength(0);
  });
  it("an engine refusal is declared as it is", async () => {
    const r = await executeSiteContextExport(args, { loadConfig: () => CONFIG, fetchImpl: scEngine(422).fetchImpl });
    expect(r.isError).toBe(true);
    expect(parse(r)).toMatchObject({ reason: "site_context_failed", engineMessage: "no 3DEP" });
  });
  it("a failed site-facts read is passed through untouched", async () => {
    const failed = { content: [{ type: "text" as const, text: '{"status":"credit_required"}' }], isError: true };
    const e = scEngine();
    const r = await executeSiteContextExport({ ...args, readSiteFacts: async () => ({ ok: false, result: failed }) }, { loadConfig: () => CONFIG, fetchImpl: e.fetchImpl });
    expect(r).toBe(failed);
    expect(e.seen).toHaveLength(0);
  });
  it("no engine config: degraded, no fetch", async () => {
    const r = await executeSiteContextExport(args, { loadConfig: () => null });
    expect(parse(r).reason).toBe("engine_api_not_configured");
  });
});

describe("export_instrument kind sitecontext: buildings and ponding", () => {
  const args = { parcelNodeId: PARCEL, readSiteFacts: async () => ({ ok: true as const, text: FACTS }) };
  /** an engine that serves the two optional parts */
  function sceneEngine(opts: { buildings?: unknown; ponding?: unknown; files?: string[] } = {}) {
    const seen: any[] = [];
    const file = (part: string) => ({ part, ref: `mem://${PARCEL}/site-context-1-${part}/0`, fileName: `f.${part}.f32`, contentType: "application/octet-stream", byteLength: 40, sha256: part === "document" ? SC_DOC_SHA : "a".repeat(64) });
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({
          document: { schema: "site-context/1", parcelId: PARCEL, sha256: SC_DOC_SHA, ...(opts.buildings ? { buildings: opts.buildings } : {}), ...(opts.ponding ? { ponding: opts.ponding } : {}) },
          documentFile: file("document"),
          files: ["document", "terrain", ...(opts.files ?? [])].map(file),
        }),
        { status: 201 },
      );
    }) as typeof fetch;
    return { fetchImpl, seen };
  }
  const run = async (e: ReturnType<typeof sceneEngine>, paid?: () => Promise<boolean | null>) =>
    parse(await executeSiteContextExport({ ...args, ...(paid ? { floodStudyPaid: paid } : {}) }, { loadConfig: () => CONFIG, fetchImpl: e.fetchImpl }));
  const status = (b: any, part: string) => b.parts.find((p: any) => p.part === part);

  it("asks for ponding only when the flood study is paid for", async () => {
    for (const [paid, asked] of [
      [async () => true, "include"],
      [async () => false, "not_run"],
      [async () => null, "unchecked"],
      [async () => { throw new Error("ledger down"); }, "unchecked"],
      [undefined, "unchecked"],
    ] as const) {
      forgetSiteContextBuilds();
      const e = sceneEngine();
      await run(e, paid);
      expect(e.seen[0]).toMatchObject({ includeBuildings: true, ponding: asked });
    }
  });

  it("lists both parts on record and links each ponding file with its sha256 and byteLength", async () => {
    forgetSiteContextBuilds();
    const b = await run(
      sceneEngine({ buildings: { status: "on_record" }, ponding: { status: "derived" }, files: ["ponding-2yr", "ponding-100yr"] }),
      async () => true,
    );
    expect(status(b, "buildings")).toEqual({ part: "buildings", status: "on_record" });
    expect(status(b, "ponding")).toEqual({ part: "ponding", status: "on_record" });
    const f = b.files.find((x: any) => x.part === "ponding-100yr");
    expect(f).toMatchObject({ byteLength: 40, byteCount: 40, sha256: "a".repeat(64), fileName: "f.ponding-100yr.f32" });
    expect(f.url).toMatch(/\/files\/site-context-ponding-100yr\//);
    expect((verifyFileLink("site-context-ponding-100yr", tokenOf(f.url)) as { ref: string }).ref).toBe(`mem://${PARCEL}/site-context-1-ponding-100yr/0`);
    const route = siteContextRoutes().find((x) => x.kind === "site-context-ponding-100yr")!;
    expect(route.filename(PARCEL)).toBe(`site-context-1-${PARCEL}.ponding-100yr.f32`);
  });

  it("gives the document's reason when a part is not on record, and the rest of the answer is whole", async () => {
    forgetSiteContextBuilds();
    const why = "the flood and drainage study has not been run for this property";
    const b = await run(
      sceneEngine({ buildings: { status: "not_on_record", reason: "no building footprint is mapped on or next to this lot" }, ponding: { status: "not_on_record", reason: why } }),
      async () => false,
    );
    expect(b.status).toBe("ok");
    expect(status(b, "ponding")).toEqual({ part: "ponding", status: "not_on_record", reason: why });
    expect(status(b, "buildings").reason).toMatch(/no building footprint/);
    expect(status(b, "terrain").status).toBe("on_record");
  });

  it("an engine that does not serve the parts yet still answers", async () => {
    forgetSiteContextBuilds();
    const b = await run(sceneEngine(), async () => true);
    expect(b.status).toBe("ok");
    for (const part of ["buildings", "ponding"]) expect(status(b, part)).toMatchObject({ status: "not_on_record", reason: expect.any(String) });
  });
});

describe("the data-room handoff fields on the two by-reference kinds", () => {
  const handoffKeys = ["contentType", "expectedSha256", "expiresAt", "fileName", "url"];

  it("flood-study: readId, and download carries the served file's own hash", async () => {
    const r = await executeFloodDrainageExport({ parcelNodeId: PARCEL, callerTier: "public-paid", format: "flood-study" }, { ...FAST, fetchImpl: floodEngine().fetchImpl });
    const b = parse(withExportHandoff(r) as never);
    expect(b.readId).toBe(`flood:${PARCEL}:sha256-${b.download.sha256}`);
    for (const k of [...handoffKeys, "byteCount"]) expect(b.download[k]).toBeTruthy();
    expect(b.download.expectedSha256).toBe(b.download.sha256);
    expect(b.download.fileName).toBe("flood-study-1-48453_sample.json");
    expect(b.floodStudy.sha256).toBe(DOC.sha256);
  });

  it("sitecontext: readId and download name the document part; files[] keeps its shape", async () => {
    const r = await executeSiteContextExport(
      { parcelNodeId: PARCEL, readSiteFacts: async () => ({ ok: true, text: FACTS }) },
      { loadConfig: () => CONFIG, fetchImpl: scEngine().fetchImpl },
    );
    const b = parse(withExportHandoff(r) as never);
    const doc = b.files[0];
    expect(b.download).toEqual({
      contentType: doc.contentType,
      fileName: doc.fileName,
      byteCount: doc.byteCount,
      url: doc.url,
      expiresAt: doc.expiresAt,
      expectedSha256: doc.sha256,
    });
    expect(b.readId).toBe(`sitecontext:${PARCEL}:sha256-${doc.sha256}`);
    expect(Object.keys(doc).sort()).toEqual(["byteCount", "byteLength", "contentType", "expiresAt", "fileName", "part", "sha256", "url"]);
  });

  it("sitecontext without a link secret carries no download block", async () => {
    delete process.env.SMARTSITE_FILE_LINK_SECRET;
    const r = await executeSiteContextExport(
      { parcelNodeId: PARCEL, readSiteFacts: async () => ({ ok: true, text: FACTS }) },
      { loadConfig: () => CONFIG, fetchImpl: scEngine().fetchImpl },
    );
    expect(parse(r).download).toBeUndefined();
  });
});

describe("flood-study/1 links are pinned to what was handed out", () => {
  it("the link carries the engine's store ref and the file's hash; every export of one study agrees", async () => {
    const e = floodEngine();
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await e.fetchImpl(input, init);
      if (!String(input).includes("json-flood-study-1")) return res;
      return new Response(await res.text(), { headers: { "x-flood-study-ref": "spaces://b/doc", "x-flood-study-grid-ref": "spaces://b/grid" } });
    }) as typeof fetch;
    const args = { parcelNodeId: PARCEL, callerTier: "public-paid" as const, format: "flood-study" };
    const a = parse(await executeFloodDrainageExport(args, { ...FAST, fetchImpl }));
    const b = parse(await executeFloodDrainageExport(args, { ...FAST, fetchImpl }));
    const fileSha = createHash("sha256").update(JSON.stringify(DOC)).digest("hex");
    for (const x of [a, b]) {
      expect([x.download.sha256, x.download.expectedSha256]).toEqual([fileSha, fileSha]);
      expect([x.download.documentSha256, x.floodStudy.sha256]).toEqual([DOC.sha256, DOC.sha256]);
    }
    expect(verifyFileLink("flood-study", tokenOf(a.download.url))).toEqual({ parcelNodeId: PARCEL, ref: "spaces://b/doc", sha256: fileSha });
    expect(verifyFileLink("flood-study-grid", tokenOf(a.waterSurfaceFile.url))).toEqual({ parcelNodeId: PARCEL, ref: "spaces://b/grid", sha256: GRID_SHA });
  });

  it("the download route asks the engine for that ref and serves only bytes with that hash", async () => {
    process.env.HAUSKA_ENGINE_API_URL = CONFIG.baseUrl;
    process.env.HAUSKA_ENGINE_API_KEY = CONFIG.gateToken;
    const real = globalThis.fetch;
    let served = "the bytes handed out";
    const asked: string[] = [];
    const sha = createHash("sha256").update(served).digest("hex");
    try {
      await withHttpServer(createSmartsiteMcpApp(), async (origin) => {
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
          if (!String(input).startsWith(CONFIG.baseUrl)) return real(input, init);
          asked.push(String(input));
          return new Response(served);
        });
        const link = mintFileLink("flood-study", PARCEL, Date.now(), undefined, { ref: "spaces://b/doc", sha256: sha })!;
        const url = `${origin}${new URL(link.url).pathname}`;
        const ok = await fetch(url);
        expect([ok.status, await ok.text()]).toEqual([200, "the bytes handed out"]);
        expect(asked[0]).toContain("format=json-flood-study-1&ref=spaces%3A%2F%2Fb%2Fdoc");
        served = "other bytes";
        expect((await fetch(url)).status).toBe(409);
      });
    } finally {
      vi.restoreAllMocks();
      delete process.env.HAUSKA_ENGINE_API_URL;
      delete process.env.HAUSKA_ENGINE_API_KEY;
    }
  });
});

describe("export_instrument kind sitecontext, a slow or flaky engine", () => {
  const args = { parcelNodeId: PARCEL, readSiteFacts: async () => ({ ok: true as const, text: FACTS }) };
  const file = (part: string) => ({ part, ref: `mem://${part}`, fileName: `f.${part}`, contentType: "x", byteLength: 1, sha256: "a".repeat(64) });
  const answer = (parts: string[], lost: Record<string, string> = {}) =>
    new Response(
      JSON.stringify({
        document: { schema: "site-context/1", sha256: SC_DOC_SHA, buildings: { status: "on_record" }, ...Object.fromEntries(Object.entries(lost).map(([p, reason]) => [p, { status: "not_on_record", reason }])) },
        documentFile: file("document"),
        files: ["document", ...parts].map(file),
      }),
      { status: 201 },
    );
  const ALL = ["terrain", "mesh", "orthophoto", "ponding-100yr"];
  const PART_NAMES = ["terrain", "mesh", "orthophoto", "buildings", "ponding"];

  it("answers in_progress past the budget; a repeat ask joins the same build and gets every part", async () => {
    let calls = 0;
    let finish!: (r: Response) => void;
    const fetchImpl = (async () => {
      calls += 1;
      return new Promise<Response>((r) => (finish = r));
    }) as typeof fetch;
    const deps = { loadConfig: () => CONFIG, fetchImpl, budgetMs: 5 };
    const first = parse(await executeSiteContextExport(args, deps));
    expect(first).toMatchObject({ status: "in_progress", kind: "sitecontext" });
    expect(parse(await executeSiteContextExport(args, deps)).status).toBe("in_progress");
    finish(answer(ALL));
    const done = parse(await executeSiteContextExport(args, deps));
    expect(done.files.map((f: any) => f.part)).toEqual(["document", ...ALL]);
    expect(done.parts).toEqual(PART_NAMES.map((part) => ({ part, status: "on_record" })));
    expect(parse(await executeSiteContextExport(args, deps)).documentSha256).toBe(done.documentSha256);
    expect(calls).toBe(1);
  });

  it("composes again when a part was lost to a passing failure", async () => {
    let calls = 0;
    const fetchImpl = (async () => (++calls === 1 ? answer(["orthophoto"], { terrain: "the 3DEP read failed this run: 3DEP identify HTTP 502" }) : answer(ALL))) as typeof fetch;
    const b = parse(await executeSiteContextExport(args, { loadConfig: () => CONFIG, fetchImpl }));
    expect(calls).toBe(2);
    expect(b.parts.every((p: any) => p.status === "on_record")).toBe(true);
  });

  it("a part that still cannot be read is listed with its reason, never dropped", async () => {
    const reason = "the NAIP read failed this run: NAIP service HTTP 504";
    const fetchImpl = (async () => answer(["terrain", "mesh"], { orthophoto: reason })) as typeof fetch;
    const b = parse(await executeSiteContextExport(args, { loadConfig: () => CONFIG, fetchImpl }));
    expect(b.status).toBe("ok");
    expect(b.parts).toContainEqual({ part: "orthophoto", status: "not_on_record", reason });
  });
});
