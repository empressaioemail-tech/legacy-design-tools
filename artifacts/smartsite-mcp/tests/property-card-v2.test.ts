import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const charges = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../src/credits.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/credits.js")>();
  return {
    ...actual,
    beginToolCharge: async (input: { tool: string }) => {
      charges.calls.push(input.tool);
      return { ok: true, charge: { refs: [], lookupPaid: true, paidParcels: [] } };
    },
    settleToolCharge: async () => undefined,
  };
});

import { buildSmartsiteMcpServer } from "../src/app.js";
import { LISTED_TOOLS } from "../src/constants.js";
import { SMARTSITE_INSTRUCTIONS, SMARTSITE_INSTRUCTIONS_ONE_CARD } from "../src/voice.js";
import { runWithAuth } from "../src/request-context.js";
import { liveBackend } from "../src/property-card-v2/live.js";
import { createPreviewApp, PreviewRefusedError, previewBackend, PREVIEW_STUDY_MS } from "../src/property-card-v2/preview.js";
import { PROPERTY_CARD_V2_TOOLS, registerPropertyCardV2 } from "../src/property-card-v2/register.js";
import { PROPERTY_CARD_V2_URI } from "../src/property-card-v2/resource.js";
import { pickParcel } from "../src/property-card-v2/open-outcome.js";
import { chunkPdf, REPORT_CHUNK_BYTES, study } from "../src/property-card-v2/shape.js";

// These suites start servers and build card payloads; under a loaded CI runner some take over 5 s.
vi.setConfig({ testTimeout: 20_000 });

const PARCEL = "48021:32342";

async function connected() {
  const server = buildSmartsiteMcpServer();
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  charges.calls.length = 0;
});

describe("property card v2: the flag", () => {
  it("off: the tool list, resources and instructions are unchanged", async () => {
    vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "");
    const client = await connected();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(LISTED_TOOLS.map((t) => t.name).sort());
    for (const name of PROPERTY_CARD_V2_TOOLS) expect(names).not.toContain(name);
    expect((await client.listResources()).resources.map((r) => r.uri)).not.toContain(PROPERTY_CARD_V2_URI);
    expect(client.getInstructions()).toBe(SMARTSITE_INSTRUCTIONS);
  });

  it("on: adds exactly the five tools, four of them for the card only, and keeps the old ones", async () => {
    vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
    const client = await connected();
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([...LISTED_TOOLS.map((t) => t.name), ...PROPERTY_CARD_V2_TOOLS, "compare_parcels"].sort());
    const appOnly = tools
      .filter((t) => (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility?.join() === "app")
      .map((t) => t.name)
      .sort();
    expect(appOnly).toEqual(["climate_facts", "flood_map", "get_report", "keep_plan", "licensed_item", "property_details", "run_study", "site_model", "study_status", "terrain_file"]);
    expect(client.getInstructions()!.startsWith(SMARTSITE_INSTRUCTIONS_ONE_CARD)).toBe(true);
    const res = await client.readResource({ uri: PROPERTY_CARD_V2_URI });
    const content = res.contents[0] as { mimeType: string; text: string; _meta: { ui: { csp: { resourceDomains: string[] } } } };
    expect(content.mimeType).toBe("text/html;profile=mcp-app");
    expect(content._meta.ui.csp.resourceDomains).toContain("https://mcp.smartsite.cloud");
    expect((content._meta.ui as { permissions?: unknown }).permissions).toEqual({ clipboardWrite: {} });
  });
});

describe("property card v2: preview", () => {
  it("refuses to start while DATABASE_URL is set", () => {
    vi.stubEnv("DATABASE_URL", "postgres://x@127.0.0.1/x");
    expect(() => createPreviewApp({ pdfDir: null, baseUrl: "http://localhost:1" })).toThrow(PreviewRefusedError);
  });

  it("open_property on 1305 Fayette matches the committed contract example", async () => {
    const out = await previewBackend({ pdfDir: null, baseUrl: "http://localhost:8788" }).open("1305 Fayette St, Bastrop");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/property-card-v2-open-1305-fayette.json", import.meta.url), "utf8"));
    expect(out.payload).toEqual(fixture);
    expect(out.payload.parcel).toMatchObject({ id: PARCEL, city: "BASTROP", county: "Bastrop", zoning: "SF-1", acres: null });
    expect(out.payload.parcel.center).toEqual([-97.31228, 30.11426]);
    const [w, s, e, n] = out.payload.parcel.bbox!;
    expect(w).toBeLessThan(-97.31228);
    expect(e).toBeGreaterThan(-97.31228);
    expect(s).toBeLessThan(30.11426);
    expect(n).toBeGreaterThan(30.11426);
    expect(out.payload.flood).toEqual({ zone: "A", readAt: null, share: null });
    // The free lookup never carries owner or dollar values.
    expect(JSON.stringify(out.payload)).not.toMatch(/owner|market|appraisal/i);
  });

  it("a study prepares, becomes ready when a sample exists, and fails when none does", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ss-v2-"));
    try {
      writeFileSync(join(dir, "48021-32342_siteplan.pdf"), Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(REPORT_CHUNK_BYTES, 7)]));
      let clock = 1_000_000;
      const b = previewBackend({ pdfDir: dir, baseUrl: "http://localhost:8788", now: () => clock });
      const sc = async (p: Promise<{ structuredContent?: unknown }>) => (await p).structuredContent as Record<string, any>;
      expect((await sc(b.runStudy(PARCEL, "siteplan"))).state).toBe("preparing");
      expect((await sc(b.runStudy(PARCEL, "flood"))).message).toBe("failed: no sample");
      clock += PREVIEW_STUDY_MS;
      const studies = (await sc(b.studyStatus(PARCEL))).studies;
      expect(studies.map((s: { state: string }) => s.state)).toEqual(["ready", "not_started", "failed"]);
      const first = await sc(b.report(PARCEL, "siteplan", 0));
      const second = await sc(b.report(PARCEL, "siteplan", first.next));
      expect(second.next).toBeNull();
      expect(Buffer.from(first.base64 + second.base64, "base64")).toEqual(readFileSync(join(dir, "48021-32342_siteplan.pdf")));
      expect((await sc(b.report(PARCEL, "flood", 0))).state).toBe("failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("property card v2: what open_property tells the model", () => {
  it("carries the study states the card shows, with no price or credits link, from the same source as the card data", async () => {
    const readyAt = "2026-12-26T15:00:00Z";
    const preview = previewBackend({ pdfDir: null, baseUrl: "http://localhost:8788" });
    const server = new McpServer({ name: "t", version: "0" });
    registerPropertyCardV2(
      server,
      {
        ...preview,
        // As live.ts opens a card: a paid study is "unknown" until study_status reads it.
        async open(query) {
          const out = await preview.open(query);
          if (!out.ok) return out;
          out.payload.studies = [study("siteplan", "not_started"), study("feasibility", "unknown", { paid: true }), study("flood", "unknown", { paid: true })];
          out.payload.account.creditsUrl = "https://credits.test.invalid";
          out.payload.preview = false; // a live open
          return out;
        },
        async studyStatus(parcelId) {
          const studies = [study("siteplan", "not_started"), study("feasibility", "preparing", { paid: true }), { ...study("flood", "ready", { paid: true, readyAt }), headline: "Suggested minimum floor elevation: 412.3 ft NAVD88." }];
          return { content: [], structuredContent: { parcelId, studies }, isError: false };
        },
      },
      { resourceMeta: {}, autoStart: false },
    );
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const res = await client.callTool({ name: "open_property", arguments: { query: "1305 Fayette St, Bastrop" } });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(JSON.parse(text).studies).toEqual([
      { kind: "siteplan", state: "not_started" },
      { kind: "feasibility", state: "preparing" },
      { kind: "flood", state: "ready", readyAt, headline: "Suggested minimum floor elevation: 412.3 ft NAVD88." },
    ]);
    expect(text).not.toMatch(/creditsUrl|credits\.test|priceLabel|\$/);
    const card = res.structuredContent as { studies: Array<{ state: string }> };
    expect(card.studies.map((s) => s.state)).toEqual(["not_started", "preparing", "ready"]);
    // The public card page, for a host that cannot draw the card (Grok, 12-27).
    expect(JSON.parse(text).cardPageLink).toBe(`https://mcp.smartsite.cloud/card/p/${JSON.parse(text).parcelId}`);
  });
});

describe("property card v2: shaping", () => {
  it("chunks are at most 900 KB of base64 and concatenate to the file", { timeout: 20_000 }, () => {
    const bytes = Buffer.alloc(REPORT_CHUNK_BYTES * 2 + 5);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    let offset: number | null = 0;
    let joined = "";
    let n = 0;
    while (offset !== null) {
      const c = chunkPdf(bytes, offset, { parcelId: PARCEL, kind: "flood", fileName: "f.pdf", url: null });
      expect(c.base64.length).toBeLessThanOrEqual(900 * 1024);
      expect(c.total).toBe(bytes.length);
      joined += c.base64;
      offset = c.next;
      n++;
    }
    expect(n).toBe(3);
    expect(Buffer.from(joined, "base64")).toEqual(bytes);
  });

  it("several matches list candidates and fill no card", () => {
    const out = pickParcel({ hits: [{ parcelNodeId: "48021:1" }, { parcelNodeId: "48021:2" }] });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.result.content[0]).toMatchObject({ type: "text" });
  });
});

describe("property card v2: live study_status and get_report never charge", () => {
  const auth = { userId: "u1", email: null, devRole: false };

  function stubUpstream(entries: unknown[]) {
    const seen: string[] = [];
    vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
    vi.stubEnv("SERVICE_API_KEY", "k");
    vi.stubEnv("HAUSKA_ENGINE_API_URL", "https://engine.test.invalid");
    vi.stubEnv("HAUSKA_ENGINE_API_KEY", "g");
    vi.stubEnv("HAUSKA_MCP_BASE_URL", "");
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      seen.push(`${init?.method ?? "GET"} ${u}`);
      if (u.endsWith("/credits/activity")) return Response.json({ entries });
      if (u.includes("/download")) return new Response("%PDF-1.7 sample");
      return Response.json({ state: "ready", completedAt: "2026-12-01T00:00:00Z" });
    });
    return seen;
  }
  const spend = { kind: "spend", credits: -700, action: "flood_drainage", parcelNodeId: PARCEL, at: new Date().toISOString() };

  it("reads only; a paid study is ready and served, an unpaid one is not", async () => {
    const seen = stubUpstream([spend]);
    await runWithAuth(auth, async () => {
      const b = liveBackend();
      const status = (await b.studyStatus(PARCEL)).structuredContent as { studies: Array<{ kind: string; state: string; usesCredits: boolean }> };
      expect(status.studies.map((s) => [s.kind, s.state])).toEqual([["siteplan", "not_started"], ["feasibility", "not_started"], ["flood", "ready"]]);
      expect(status.studies[2]!.usesCredits).toBe(false);
      expect((await b.report(PARCEL, "flood", 0)).structuredContent).toMatchObject({ mime: "application/pdf", next: null });
      expect((await b.report(PARCEL, "siteplan", 0)).structuredContent).toMatchObject({ state: "not_started" });
    });
    expect(charges.calls).toEqual([]);
    expect(seen.filter((s) => s.startsWith("POST"))).toEqual([]);
  });

  it("a reversed spend is not paid", async () => {
    stubUpstream([spend, { ...spend, kind: "reversal", credits: 700 }]);
    await runWithAuth(auth, async () => {
      expect((await liveBackend().report(PARCEL, "flood", 0)).structuredContent).toMatchObject({ state: "not_started" });
    });
  });
});
