/** One property card (Nick 12-27): with card v2 on, find_parcel and get_smart_site answer in text; the lists and place_my_plan keep the old card. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("../src/credits.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/credits.js")>();
  return {
    ...actual,
    beginToolCharge: async () => ({ ok: true, charge: { refs: [], lookupPaid: true, paidParcels: [] } }),
    settleToolCharge: async () => undefined,
  };
});

import { buildSmartsiteMcpServer } from "../src/app.js";
import { APP_HOST_TOOLS, APP_RESOURCE_URI } from "../src/card/panel-lib.js";
import { TEXT_ONLY_CARD_CONTRACT, TEXT_ONLY_VOICE_LINE } from "../src/one-card.js";
import { runWithAuth } from "../src/request-context.js";
import { shapeSmartSiteNodeResult } from "../src/tools.js";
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
  it("flag on: find_parcel and get_smart_site carry no card; the lists and place_my_plan keep the old one", async () => {
    const tools = await listed("1");
    for (const name of ["find_parcel", "get_smart_site"]) {
      const t = tools.get(name)!;
      expect(t._meta?.ui?.resourceUri, name).toBeUndefined();
      expect(t._meta?.["openai/outputTemplate"], name).toBeUndefined();
      expect(t.description!.startsWith(TEXT_ONLY_VOICE_LINE), name).toBe(true);
      expect(t.description, name).toContain("open_property");
      expect(t.description, name).not.toMatch(/with a map card|the card shows|the card already shows/);
    }
    for (const name of ["find_parcels", "find_nearest_parcels", "create_screen", "list_screens", "place_my_plan"]) {
      expect(oldCard(tools.get(name)), name).toBe(true);
    }
  });

  it("flag off: all seven keep the old card and their words", async () => {
    const tools = await listed("");
    for (const name of APP_HOST_TOOLS) expect(oldCard(tools.get(name)), name).toBe(true);
    for (const name of ["find_parcel", "get_smart_site"]) expect(tools.get(name)!.description!.startsWith(SMARTSITE_VOICE_LINE)).toBe(true);
  });

  it("flag on: the instructions send one property to open_property", async () => {
    vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
    const text = (await connected()).getInstructions()!;
    expect(text).toContain("One property to look at: open_property.");
    expect(text).not.toMatch(/candidates and the card|the card shows them as a grid|The inline card shows the map/);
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
