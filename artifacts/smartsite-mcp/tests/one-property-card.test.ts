/** One property card (Nick 12-27): with card v2 on, find_parcel and get_smart_site answer in text; the lists keep the old card, and place_my_plan draws the property card. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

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
import { APP_HOST_TOOLS, APP_RESOURCE_URI, parseToolResult } from "../src/card/panel-lib.js";
import { PROPERTY_CARD_V2_URI } from "../src/property-card-v2/resource.js";
import { TEXT_ONLY_CARD_CONTRACT, TEXT_ONLY_VOICE_LINE } from "../src/one-card.js";
import { runWithAuth } from "../src/request-context.js";
import { shapeSmartSiteNodeResult } from "../src/tools.js";
import { LIST_CONTRACT } from "../src/property-card-v2/list.js";
import { SMARTSITE_INSTRUCTIONS, SMARTSITE_INSTRUCTIONS_ONE_CARD, SMARTSITE_VOICE_LINE } from "../src/voice.js";

type Tool = { name: string; description?: string; _meta?: { ui?: { resourceUri?: string }; "openai/outputTemplate"?: string } };

async function connected() {
  const server = buildSmartsiteMcpServer();
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

async function listed(flag: string) {
  vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", flag);
  const tools = (await (await connected()).listTools()).tools as Tool[];
  return new Map(tools.map((t) => [t.name, t]));
}

const oldCard = (t: Tool | undefined) => t?._meta?.ui?.resourceUri === APP_RESOURCE_URI;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("one property card", () => {
  it("flag on: find_parcel and get_smart_site carry no card; the lists carry card v2; place_my_plan draws the property card", async () => {
    const tools = await listed("1");
    for (const name of ["find_parcel", "get_smart_site"]) {
      const t = tools.get(name)!;
      expect(t._meta?.ui?.resourceUri, name).toBeUndefined();
      expect(t._meta?.["openai/outputTemplate"], name).toBeUndefined();
      expect(t.description!.startsWith(TEXT_ONLY_VOICE_LINE), name).toBe(true);
      expect(t.description, name).toContain("open_property");
      expect(t.description, name).not.toMatch(/with a map card|the card shows|the card already shows/);
    }
    for (const name of ["find_parcels", "find_nearest_parcels", "create_screen", "list_screens", "compare_parcels"]) {
      const t = tools.get(name)!;
      expect(t._meta?.ui?.resourceUri, name).toBe(PROPERTY_CARD_V2_URI);
      expect(t._meta?.["openai/outputTemplate"], name).toBe(PROPERTY_CARD_V2_URI);
    }
    const plan = tools.get("place_my_plan")!;
    expect(plan._meta?.ui?.resourceUri).toBe(PROPERTY_CARD_V2_URI);
    expect(plan._meta?.["openai/outputTemplate"]).toBe(PROPERTY_CARD_V2_URI);
  });

  it("flag off: all seven keep the old card and their words, and there is no compare tool", async () => {
    const tools = await listed("");
    expect(tools.has("compare_parcels")).toBe(false);
    for (const name of APP_HOST_TOOLS.filter((n) => n !== "compare_parcels")) expect(oldCard(tools.get(name)), name).toBe(true);
    for (const name of ["find_parcel", "get_smart_site"]) expect(tools.get(name)!.description!.startsWith(SMARTSITE_VOICE_LINE)).toBe(true);
  });

  it("flag on: the instructions send one property to open_property", async () => {
    vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
    const text = (await connected()).getInstructions()!;
    expect(text).toContain("One property to look at: open_property.");
    expect(text).toContain("Several parcel ids to compare: compare_parcels");
    expect(text).not.toMatch(/candidates and the card|compare: get_smart_site|The inline card shows the map/);
    expect(SMARTSITE_INSTRUCTIONS_ONE_CARD).not.toBe(SMARTSITE_INSTRUCTIONS);
  });

  it.each([
    ["1", false],
    ["", true],
  ])("a find_parcel result with flag %j links the old card: %s", async (flag, drawsCard) => {
    vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", flag);
    vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
    vi.stubEnv("SERVICE_API_KEY", "k");
    vi.stubGlobal("fetch", async (url: string | URL) =>
      String(url).includes("situs-search")
        ? Response.json({ hits: [{ parcelNodeId: "48021:1" }, { parcelNodeId: "48021:2" }] })
        : new Response("{}", { status: 404 }),
    );
    await runWithAuth({ userId: "u1", email: null, devRole: false, hostSession: { clientName: "claude-ai", uiCapable: true } }, async () => {
      const out = await (await connected()).callTool({ name: "find_parcel", arguments: { query: "380 Woodlands" } });
      const content = out.content as Array<{ type: string; text?: string }>;
      const body = JSON.parse(content[0]!.text!) as Record<string, unknown>;
      expect(body.hits).toHaveLength(2);
      expect(content.some((p) => p.type === "resource_link")).toBe(drawsCard);
      expect(body.cardContractText === TEXT_ONLY_CARD_CONTRACT).toBe(!drawsCard);
      expect(body.answerGuidance).toBe(drawsCard ? SMARTSITE_VOICE_LINE : TEXT_ONLY_VOICE_LINE);
    });
  });

  it("the full read in text mode names no panel and links none", () => {
    const raw = JSON.stringify({ parcelNodeId: "48021:1", draw: { label: "1 Main St" } });
    const out = shapeSmartSiteNodeResult(raw, { textOnly: true });
    expect(out.content.map((p) => p.type)).toEqual(["text", "text"]);
    const prose = (out.content[0] as { text: string }).text;
    expect(prose).toContain(TEXT_ONLY_CARD_CONTRACT);
    expect(prose).not.toContain("panel");
    expect(shapeSmartSiteNodeResult(raw).content.map((p) => p.type)).toEqual(["text", "text", "resource_link"]);
  });
});

describe("compare_parcels", () => {
  const ids = ["48021:1", "48021:2"];
  const ring = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ];

  function stubCortex() {
    const briefs: unknown[] = [];
    vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
    vi.stubEnv("SERVICE_API_KEY", "k");
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      // The anchor read: with a coordinate per parcel the grid can put both on one map.
      if (String(url).includes("/facets")) return Response.json({ placement: { queryPoint: { latitude: 30.11, longitude: -97.31 } } });
      if (!String(url).includes("research/brief")) return new Response("{}", { status: 404 });
      briefs.push(JSON.parse(String(init?.body)));
      return Response.json({ parcels: ids.map((id) => ({ parcelNodeId: id, draw: { label: id, ring } })) });
    });
    return briefs;
  }

  async function call(flag: string, name: string, args: Record<string, unknown>) {
    vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", flag);
    charges.calls.length = 0;
    const briefs = stubCortex();
    const out = await runWithAuth(
      { userId: "u1", email: null, devRole: false, hostSession: { clientName: "claude-ai", uiCapable: true } },
      async () => (await connected()).callTool({ name, arguments: args }),
    );
    const content = out.content as Array<{ type: string; text?: string }>;
    // compare_parcels' text is a table; its records are in structuredContent.
    const source = name === "compare_parcels" ? (out.structuredContent as Record<string, unknown>) : (JSON.parse(content[0]!.text!) as Record<string, unknown>);
    const { mapRenderReport: _random, listCard: _rows, readId: _id, ...body } = source;
    return { body, text: content[0]!.text!, types: content.map((p) => p.type), briefs, charged: [...charges.calls] };
  }

  it("gives the list exactly what get_smart_site gives, bar the card words and rows, and charges the same way", async () => {
    const today = await call("", "get_smart_site", { parcelNodeId: ids, depth: "node" });
    const compare = await call("1", "compare_parcels", { parcelNodeIds: ids, depth: "node" });
    const { cardContractText: _listWords, parcels: _p, ...compared } = compare.body;
    const { cardContractText: _gridWords, parcels: _q, ...was } = today.body;
    expect(compared).toEqual(was);
    expect(compare.text.startsWith("| Address | Acres | Flood zone |")).toBe(true);
    // the table and the board link: no record dump and no vocabulary block
    expect(compare.types).toEqual(["text", "resource_link"]);
    expect(compare.types).toContain("resource_link");
    expect(compare.briefs).toEqual(today.briefs);
    expect(compare.charged).toEqual(["get_smart_site"]);
    expect(today.charged).toEqual(["get_smart_site"]);
    expect(compare.body.cardContract).toBe("parcel-set");
    const model = parseToolResult(JSON.stringify(compare.body));
    expect(LIST_CONTRACT).toContain("lists the properties");
    expect(model.kind).toBe("parcels");

    const text = await call("1", "get_smart_site", { parcelNodeId: ids, depth: "node" });
    expect(text.types).not.toContain("resource_link");
    expect(text.body.cardContract).toBe("none");
  });

  it("needs two ids", async () => {
    const out = await runWithAuth({ userId: "u1", email: null, devRole: false }, async () => {
      vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
      charges.calls.length = 0;
      return (await connected()).callTool({ name: "compare_parcels", arguments: { parcelNodeIds: ["48021:1"] } });
    });
    expect(out.isError).toBe(true);
    expect(charges.calls).toEqual([]);
  });
});
