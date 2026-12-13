/* 12-12 phone QA: the card on ChatGPT and Grok. One test per finding. */
import { describe, expect, it, vi, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { SERVER_NAME } from "../src/constants.js";
import { APP_RESOURCE_URI, buildAppHtml, registerMcpApp, resourceCspDomains, probeCspDomains } from "../src/mcp-app.js";
import { registerTools } from "../src/tools.js";
import { attachInlineCard, composeInlineCard } from "../src/inline-card.js";
import { GROUND_TILE_ORIGIN, groundPlan, parseToolResult } from "../src/card/panel-lib.js";
import type { SmartsiteAuthContext } from "../src/request-context.js";
import { isOpenAiRequest } from "../src/host-ui-capability.js";

const mockCortexFetch = vi.fn();
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => ({ baseUrl: "http://cortex.test", serviceApiKey: "test-key" }),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));
vi.mock("../src/property-unlock.js", () => ({ hasPropertyUnlock: () => Promise.resolve(false) }));

const mockAuth: SmartsiteAuthContext = {
  userId: "user-test-1",
  email: "test@example.com",
  devRole: false,
  hostSession: { clientName: "vitest", uiCapable: true },
};
vi.mock("../src/request-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/request-context.js")>();
  return { ...actual, requireAuthContext: () => mockAuth };
});

afterEach(() => {
  mockCortexFetch.mockReset();
  mockAuth.hostSession = { clientName: "vitest", uiCapable: true };
  mockAuth.openAiRequest = undefined;
});

async function withClient(fn: (c: Client) => Promise<void>): Promise<void> {
  const server = new McpServer({ name: SERVER_NAME, version: "0.0.1" });
  registerTools(server);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await server.connect(st);
  await client.connect(ct);
  await fn(client);
  await client.close();
  await server.close();
}

const stub = {
  hits: [{ parcelNodeId: "48053:49296", situsAddress: "1202 S WATER STREET , BURNET, TX 78611", countyFips: "48053" }],
  parcelNodeId: "48053:49296",
  label: "1202 S WATER STREET",
  url: "https://smartsite.cloud/p/48053:49296",
  situs: "present",
  zoning: "refused",
  landUse: "present",
  flood: "present",
  drainage: "unread",
  envelope: "unread",
  anchor: null,
  anchorRead: { status: "skipped", reason: "anchor_read_stub_depth" },
  cardContract: "single-parcel",
  draw: {
    node: "48053:49296",
    kind: "parcel",
    label: "1202 S WATER STREET",
    asOf: null,
    frame: { units: "ft", origin: "centroid", yAxis: "true-north", quality: "gis-approximate", anchor: { lat: 30.75, lng: -98.23 } },
    ring: [[-60, -70], [60, -70], [60, 70], [-60, 70]],
    ringOrder: "ccw",
    attrs: {},
    overlays: [],
    confidence: "seed",
  },
};

describe("1. aerial: ChatGPT reads openai/widgetCSP; the stub places its ground from the draw frame", () => {
  it("the widget resource declares the tile host in openai/widgetCSP (snake_case)", async () => {
    let meta: Record<string, unknown> | undefined;
    registerMcpApp({
      registerResource: (_n: string, uri: string, _c: Record<string, unknown>, h: (u: { href: string }) => Promise<{ contents: Array<{ _meta?: Record<string, unknown> }> }>) => {
        if (uri === APP_RESOURCE_URI) void h({ href: uri }).then((r) => (meta = r.contents[0]?._meta));
      },
    } as never);
    await new Promise((r) => setTimeout(r, 0));
    const csp = meta?.["openai/widgetCSP"] as { connect_domains?: string[]; resource_domains?: string[] } | undefined;
    expect(csp?.resource_domains).toContain(GROUND_TILE_ORIGIN);
    expect(csp?.resource_domains).toEqual([...resourceCspDomains()]);
    expect(csp?.connect_domains).toEqual([...probeCspDomains()]);
  });

  it("a free find_parcel stub (anchor lane skipped) still gets a ground plan from draw.frame.anchor", () => {
    const m = parseToolResult(JSON.stringify(attachInlineCard(stub as never, "https://smartsite.cloud/c/abc")));
    expect(m.anchor).toMatchObject({ lat: 30.75, lon: -98.23 });
    const out = groundPlan(m.ring, m.anchor, m.anchorRead);
    expect(out.reason).toBeNull();
    expect(out.plan?.tiles.length).toBeGreaterThan(0);
    expect(out.plan?.tiles[0]?.url).toContain("mcp.smartsite.cloud/tiles/aerial/");
  });

  it("a frame that is not centred on the centroid places nothing", () => {
    const bad = { ...stub, draw: { ...stub.draw, frame: { ...stub.draw.frame, origin: "corner" } } };
    const m = parseToolResult(JSON.stringify(bad));
    expect(m.anchor).toBeUndefined();
  });
});

describe("2. the free card shows the public VALUES the stub carries (Nick 12-12)", () => {
  const withValues = { ...stub, zoning: "present", values: { zoning: "R-1", landUse: "Single family residence", flood: "Zone X" } };
  it("prints zoning district, land use and flood zone, not \"On record\"", () => {
    const card = composeInlineCard(withValues as never, null, () => null)!;
    const by = Object.fromEntries(card.facts.map((f) => [f.label, f.value]));
    expect(by.Zoning).toBe("R-1");
    expect(by["Land use"]).toBe("Single family residence");
    expect(by.Flood).toBe("Zone X");
  });
  it("a present rail with no value keeps \"On record\" as the last resort; refused and absent keep their words", () => {
    const card = composeInlineCard({ ...stub, landUse: "absent" } as never, null, () => null)!;
    const by = Object.fromEntries(card.facts.map((f) => [f.label, f.value]));
    expect(by.Flood).toBe("On record");
    expect(by.Zoning).toBe("Not confirmed yet");
    expect(by["Land use"]).toBe("Not on record");
  });
});

describe("3. the card reports its height to every host dialect", () => {
  it("posts the MCP-UI resize message and calls notifyIntrinsicHeight, besides ui/notifications/size-changed", () => {
    const html = buildAppHtml();
    expect(html).toContain("ui/notifications/size-changed");
    expect(html).toContain("ui-size-change");
    expect(html).toContain("notifyIntrinsicHeight");
  });
});

describe("4. ChatGPT Open goes through window.openai.openExternal, never a chat message", () => {
  it("the served script calls openExternal for links and for the stub Open", () => {
    const html = buildAppHtml();
    expect(html).toContain("openExternal");
    expect(html).toMatch(/function openExternalAi/);
    expect(html).toMatch(/cardPage&&openExternalAi\(cardPage\)/);
  });
});

describe("5. ChatGPT gets no resource_link (file attachment) and binds by openai/outputTemplate", () => {
  const body = { hits: [{ parcelNodeId: "48053:49296", label: "1202 S WATER STREET" }] };
  it("find_parcel keeps the link for Claude and drops it for ChatGPT", async () => {
    mockCortexFetch.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));
    await withClient(async (client) => {
      const claude = (await client.callTool({ name: "find_parcel", arguments: { query: "1202 S WATER ST" } })) as { content: Array<{ type: string }> };
      expect(claude.content.some((c) => c.type === "resource_link")).toBe(true);
      mockAuth.hostSession = { clientName: "openai-mcp", uiCapable: true };
      const gpt = (await client.callTool({ name: "find_parcel", arguments: { query: "1202 S WATER ST" } })) as { content: Array<{ type: string }> };
      expect(gpt.content.some((c) => c.type === "resource_link")).toBe(false);
      const tools = (await client.listTools()).tools;
      const meta = tools.find((t) => t.name === "find_parcel")?._meta as Record<string, unknown> | undefined;
      expect(meta?.["openai/outputTemplate"]).toBe(APP_RESOURCE_URI);
    });
  });
});

describe("5b. ChatGPT is read from THIS request, not a guessed session (QA 12-12: Allow file materialization)", () => {
  const body = { hits: [{ parcelNodeId: "48053:49296", label: "1202 S WATER STREET" }] };
  it("drops the link when the remembered session is Claude's but the request is ChatGPT's", async () => {
    mockCortexFetch.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));
    await withClient(async (client) => {
      mockAuth.hostSession = { clientName: "claude-ai", uiCapable: true };
      mockAuth.openAiRequest = true;
      const gpt = (await client.callTool({ name: "find_parcel", arguments: { query: "1202 S WATER ST" } })) as { content: Array<{ type: string }> };
      expect(gpt.content.some((c) => c.type === "resource_link")).toBe(false);
      mockAuth.openAiRequest = false;
      const claude = (await client.callTool({ name: "find_parcel", arguments: { query: "1202 S WATER ST" } })) as { content: Array<{ type: string }> };
      expect(claude.content.some((c) => c.type === "resource_link")).toBe(true);
    });
  });
  it("isOpenAiRequest reads the User-Agent or openai/* keys in params._meta", () => {
    expect(isOpenAiRequest("openai-mcp/1.0.0", {})).toBe(true);
    expect(isOpenAiRequest(undefined, { method: "tools/call", params: { name: "find_parcel", _meta: { "openai/userAgent": "x" } } })).toBe(true);
    expect(isOpenAiRequest(undefined, [{ method: "tools/call", params: { _meta: { "openai/locale": "en-US" } } }])).toBe(true);
    expect(isOpenAiRequest("Claude-User/1.0", { method: "tools/call", params: { _meta: { progressToken: 1 } } })).toBe(false);
    expect(isOpenAiRequest(undefined, null)).toBe(false);
  });
});

describe("4b. ChatGPT primary button opens the signed-in full details page (MONEY: charges credits)", () => {
  it("opens the card page with ?full=1 before the token hash, and only on the ChatGPT path", () => {
    const html = buildAppHtml();
    expect(html).toMatch(/var cardPage=model\.inlineCard\?fullDetailsPageUrl\(httpsHref\(model\.inlineCard\.shareUrl\)\):null/);
    const m = /function fullDetailsPageUrl\(u\)\{[\s\S]*?\+hash\}/.exec(html);
    expect(m).not.toBeNull();
    const fn = new Function(`${m![0]}; return fullDetailsPageUrl;`)() as (u: string | null) => string | null;
    expect(fn("https://smartsite.cloud/card#abc.def")).toBe("https://smartsite.cloud/card?full=1#abc.def");
    expect(fn("https://smartsite.cloud/card?x=1#abc.def")).toBe("https://smartsite.cloud/card?x=1&full=1#abc.def");
    expect(fn("https://smartsite.cloud/card?full=1#abc.def")).toBe("https://smartsite.cloud/card?full=1#abc.def");
    expect(fn(null)).toBeNull();
    // Claude and Grok never reach this line: it sits after the `data-url` branch and is used only when openExternalAi succeeds.
    expect(html).toMatch(/if\(cardPage&&openExternalAi\(cardPage\)\)return;var label=/);
  });
});

describe("4c. Prefill hosts (Grok) are told to press Send; only an auto-send host says Asking", () => {
  it("picks the line from the handshake's hostInfo.name", async () => {
    const { OPEN_SENT, OPEN_PREFILLED, AUTO_SEND_HOST } = await import("../src/card/panel-lib");
    const html = buildAppHtml();
    expect(html).toContain(OPEN_PREFILLED);
    expect(html).toContain(OPEN_SENT);
    expect(AUTO_SEND_HOST.test("Claude")).toBe(true);
    expect(AUTO_SEND_HOST.test("claude-ai")).toBe(true);
    expect(AUTO_SEND_HOST.test("Grok")).toBe(false);
    expect(AUTO_SEND_HOST.test("")).toBe(false);
    expect(OPEN_PREFILLED).not.toMatch(/\$/);
  });
});

describe("4d. Plan fit button (Nick 12-12, card board Ev1d1eo6): own row, gated, opens the fit tool", () => {
  it("is off by default and on only with SS_CARD_PLAN_FIT=1", async () => {
    const prev = process.env.SS_CARD_PLAN_FIT;
    try {
      delete process.env.SS_CARD_PLAN_FIT;
      expect(buildAppHtml()).toMatch(/"planFit":false/);
      process.env.SS_CARD_PLAN_FIT = "1";
      expect(buildAppHtml()).toMatch(/"planFit":true/);
      process.env.SS_CARD_PLAN_FIT = "true";
      expect(buildAppHtml()).toMatch(/"planFit":false/);
    } finally {
      if (prev === undefined) delete process.env.SS_CARD_PLAN_FIT;
      else process.env.SS_CARD_PLAN_FIT = prev;
    }
  });
  it("renders its own row under the main button only when enabled, linking sign-in then the fits tool; no price", async () => {
    const mod = await import("../src/card/answer-first-html");
    expect(mod.planFitHref("48053:22885")).toBe(
      "https://smartsite.cloud/?signin=1&returnTo=" +
        encodeURIComponent("/map?parcelNodeId=48053%3A22885&tool=fits&intent=plan-fit"),
    );
    expect(mod.PLAN_FIT_LABEL).toBe("Find a plan that fits this lot");
    expect(mod.PLAN_FIT_LABEL).not.toMatch(/\$/);
  });
});
