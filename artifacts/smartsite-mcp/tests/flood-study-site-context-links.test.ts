import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FILE_LINK_TTL_MS, LONG_LINK_TTL_MS, mintFileLink, verifyFileLink } from "../src/file-links.js";
import { executeFloodDrainageExport } from "../src/flood-drainage-export.js";
import { executeSiteContextExport } from "../src/site-context-export.js";
import { siteContextRoutes } from "../src/export-link-routes.js";
import { withExportHandoff } from "../src/naevus-handoff.js";

const CONFIG = { baseUrl: "https://engine.test", gateToken: "gate-key" };
const PARCEL = "48453:sample";
const BASE = `/v1/property-nodes/${encodeURIComponent(PARCEL)}/flood-drainage`;
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text);
const tokenOf = (url: string) => url.split("/").pop()!;

beforeEach(() => {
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
    expect(verifyFileLink("flood-study-grid", tokenOf(b.waterSurfaceFile.url))).toEqual({ parcelNodeId: PARCEL });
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
    expect(siteContextRoutes().map((x) => x.kind)).toEqual(["site-context-document", "site-context-terrain", "site-context-mesh", "site-context-orthophoto"]);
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
