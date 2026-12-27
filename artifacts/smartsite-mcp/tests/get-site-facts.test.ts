import { describe, expect, it, vi, beforeEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { MCP_TOOL_COSTS } from "@workspace/db/smartsite-credits";
import { SERVER_NAME, LISTED_TOOLS } from "../src/constants.js";
import type { SmartsiteAuthContext } from "../src/request-context.js";
import { registerTools } from "../src/tools.js";

const mockCortexFetch = vi.fn();
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => ({ baseUrl: "http://cortex.test", serviceApiKey: "test-key" }),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));

const mockBeginCharge = vi.fn();
const mockSettleCharge = vi.fn();
vi.mock("../src/credits.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/credits.js")>();
  return {
    ...actual,
    beginToolCharge: (...args: unknown[]) => mockBeginCharge(...args),
    settleToolCharge: (...args: unknown[]) => mockSettleCharge(...args),
  };
});
const credits = await vi.importActual<typeof import("../src/credits.js")>("../src/credits.js");

const auth: SmartsiteAuthContext = { userId: "user-test-1", email: "test@example.com", devRole: false, hostSession: { clientName: "vitest", uiCapable: true } };
vi.mock("../src/request-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/request-context.js")>();
  return { ...actual, requireAuthContext: () => auth };
});

beforeEach(() => {
  mockCortexFetch.mockReset();
  mockBeginCharge.mockReset();
  mockSettleCharge.mockReset();
  mockBeginCharge.mockResolvedValue({ ok: true, charge: { refs: ["ref-1"], lookupPaid: true, paidParcels: [] } });
  mockSettleCharge.mockResolvedValue(undefined);
});

async function withTestClient(
  fn: (client: Client) => Promise<void>,
): Promise<void> {
  const server = new McpServer({
    name: SERVER_NAME,
    version: "0.0.1",
  });
  registerTools(server);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  await fn(client);

  await client.close();
  await server.close();
}


const DOC = {
  schema: "site-facts/1",
  parcelId: "48021:90001",
  retrievedAt: "2026-12-23T00:00:00.000Z",
  sha256: "0".repeat(64),
  facts: { parcelId: { value: "48021:90001", status: "on_record", source: "one-door record", asOf: null } },
};

describe("get_site_facts (site-facts/1)", () => {
  it("is a listed, read-only tool with a strict schema (the parcel, and an optional saveToRoom and job) and no price label", async () => {
    const t = LISTED_TOOLS.find((x) => x.name === "get_site_facts");
    expect(t?.readiness).toBe("live");
    expect(t?.description).not.toMatch(/\$\s?\d|\d\s?(¢|cents|credits)|Allow\b/);
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      const tool = tools.find((x) => x.name === "get_site_facts");
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      const schema = tool?.inputSchema as { properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown };
      expect(Object.keys(schema.properties ?? {})).toEqual(["parcelNodeId", "saveToRoom", "job"]);
      expect(schema.required).toEqual(["parcelNodeId"]);
      expect(schema.additionalProperties).toBe(false);
    });
  });

  it("reads the site-facts route as the caller and returns the document text byte for byte (the hash stays checkable)", async () => {
    const text = JSON.stringify(DOC);
    mockCortexFetch.mockResolvedValue(new Response(text, { status: 200 }));
    await withTestClient(async (client) => {
      const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:90001" } });
      expect(res.isError).toBeFalsy();
      expect((res.content as Array<{ text: string }>)[0]!.text).toBe(text);
    });
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    const [, path, init] = mockCortexFetch.mock.calls[0]!;
    expect(path).toBe("/api/property-explorer/v1/research/site-facts");
    expect(JSON.parse(init.body)).toEqual({ parcelNodeId: "48021:90001" });
    expect(init.userId).toBe("user-test-1");
    expect(mockBeginCharge.mock.calls[0]![0]).toMatchObject({ tool: "get_site_facts", args: { parcelNodeId: "48021:90001" } });
  });

  it("stays byte for byte with the card-link secret set, as in production (Hauska 12-27: the sha256 failed)", async () => {
    // Production signs card links. The answer shaping used to write cardPageLink into the document and re-serialize it,
    // after the document's own sha256 was computed, so no copy an AI received could pass the check.
    vi.stubEnv("PE_MCP_CARD_SECRET", "test-card-secret");
    // Realistic leaves the customer-wording pass would rewrite or drop: a snake_case source, a camelCase method, a pipeline word.
    const text = JSON.stringify({
      ...DOC,
      facts: {
        ...DOC.facts,
        lotAreaSqFt: { value: 376975, status: "derived", source: "bastrop_cad", method: "ellipsoid area of parcelOutline", asOf: null },
        zoning: { value: null, status: "not_on_record", reason: "county does not zone (rail absent)" },
      },
    });
    mockCortexFetch.mockResolvedValue(new Response(text, { status: 200 }));
    try {
      await withTestClient(async (client) => {
        const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:90001" } });
        const content = res.content as Array<{ type: string; text?: string }>;
        expect(content[0]!.text).toBe(text);
        expect(content.some((c) => c.type === "text" && c.text !== text && c.text?.includes("cardPageLink"))).toBe(false);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("an unknown argument is refused by the schema and nothing is read", async () => {
    await withTestClient(async (client) => {
      const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:90001", depth: "node" } });
      expect(res.isError).toBe(true);
    });
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("a parcel with no record is a declared miss, not an error and not a document", async () => {
    mockCortexFetch.mockResolvedValue(new Response(JSON.stringify({ error: "parcel_not_found", parcelNodeId: "48021:1", parcelExists: false }), { status: 404 }));
    await withTestClient(async (client) => {
      const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:1" } });
      const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
      expect(parsed.schema).toBeUndefined();
      expect(parsed.notFound ?? parsed.parcels).toBeDefined();
    });
  });

  it("a call that fails after the charge is given back", async () => {
    mockCortexFetch.mockResolvedValue(new Response("{}", { status: 503 }));
    await withTestClient(async (client) => {
      const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:90001" } });
      expect(res.isError).toBe(true);
    });
    expect(mockSettleCharge).toHaveBeenCalledTimes(1);
    expect(mockSettleCharge.mock.calls[0]![0].result.isError).toBe(true);
  });
});

describe("get_site_facts: the saved-file form (saveToRoom)", () => {
  const SHA = "ab12cd34".repeat(8);
  const text = JSON.stringify({ ...DOC, sha256: SHA });
  const room = { id: "room-1", name: "Example room", role: "owner", archived: false, client_ref: "ss1;p=48021:90001", access: "own" };
  let calls: Array<{ url: string; method: string; body?: unknown; name?: string }> = [];
  function stubRooms(opts: { add?: () => Response } = {}) {
    calls = [];
    vi.stubEnv("SS_ROOMS_ENABLED", "1");
    vi.stubEnv("NAEVUS_B1_BASE_URL", "https://b1.test");
    vi.stubEnv("NAEVUS_B1_APP_KEY", "test-app-key");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit & { headers: Record<string, string> }) => {
      const path = url.replace("https://b1.test", "");
      calls.push({ url: path, method: init.method ?? "GET", body: init.body, name: init.headers["X-Naevus-File-Name"] });
      if (path === "/v1/end-users") return new Response(JSON.stringify({ id: "eu_1" }), { status: 200 });
      if (path.startsWith("/v1/rooms?") || path === "/v1/rooms") return new Response(JSON.stringify({ rooms: [room] }), { status: 200 });
      if (path.endsWith("/files")) return opts.add ? opts.add() : new Response(JSON.stringify({ id: "file-1" }), { status: 200 });
      return new Response("{}", { status: 404 });
    }));
  }
  const afterEachCleanup = () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  };

  it("without saveToRoom nothing is filed and the result is the document alone", async () => {
    stubRooms();
    mockCortexFetch.mockResolvedValue(new Response(text, { status: 200 }));
    await withTestClient(async (client) => {
      const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:90001" } });
      expect((res.content as unknown[]).length).toBe(1);
    });
    expect(calls).toEqual([]);
    afterEachCleanup();
  });

  it("with saveToRoom the document stays first, byte for byte, and the same bytes are filed in the lot's room", async () => {
    stubRooms();
    mockCortexFetch.mockResolvedValue(new Response(text, { status: 200 }));
    await withTestClient(async (client) => {
      const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:90001", saveToRoom: true } });
      expect(res.isError).toBeFalsy();
      const content = res.content as Array<{ text: string }>;
      expect(content[0]!.text).toBe(text);
      const file = JSON.parse(content[1]!.text).siteFactsFile;
      expect(file).toMatchObject({ status: "saved", fileName: "site-facts-48021_90001-ab12cd34.json", sha256: SHA, rereadCostsNothing: true });
    });
    const add = calls.find((c) => c.url.endsWith("/files") && c.method === "POST")!;
    expect(add.name).toBe("site-facts-48021_90001-ab12cd34.json");
    expect(new TextDecoder().decode(add.body as Uint8Array)).toBe(text);
    // saving is not a second lookup: one charge request, one read of the property
    expect(mockBeginCharge).toHaveBeenCalledTimes(1);
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    afterEachCleanup();
  });

  it("a save that fails does not fail the read: the document is returned and the answer says it was not saved", async () => {
    stubRooms({ add: () => new Response(JSON.stringify({ error: "role_too_low" }), { status: 403 }) });
    mockCortexFetch.mockResolvedValue(new Response(text, { status: 200 }));
    await withTestClient(async (client) => {
      const res = await client.callTool({ name: "get_site_facts", arguments: { parcelNodeId: "48021:90001", saveToRoom: true } });
      expect(res.isError).toBeFalsy();
      const content = res.content as Array<{ text: string }>;
      expect(content[0]!.text).toBe(text);
      expect(JSON.parse(content[1]!.text).siteFactsFile).toMatchObject({ status: "not_saved", reason: "room_role_too_low" });
    });
    afterEachCleanup();
  });

  it("saveToRoom does not change the charge the tool plans (still the one lookup)", () => {
    expect(credits.planToolCharge("get_site_facts", { parcelNodeId: "48021:90001", saveToRoom: true })).toEqual({ kind: "lookup", parcelNodeIds: ["48021:90001"] });
  });
});

describe("get_site_facts billing: the full read's own lookup, never a second price", () => {
  it("its catalog entry is exactly get_smart_site's, and find_parcel is untouched (2c flat)", () => {
    expect(MCP_TOOL_COSTS.get_site_facts).toEqual(MCP_TOOL_COSTS.get_smart_site);
    expect(MCP_TOOL_COSTS.find_parcel).toEqual({ kind: "flat", credits: 2 });
  });

  it("plans the same per-property lookup as the full read", () => {
    expect(credits.planToolCharge("get_site_facts", { parcelNodeId: "48021:90001" })).toEqual(credits.planToolCharge("get_smart_site", { parcelNodeId: "48021:90001" }));
    expect(credits.planToolCharge("get_site_facts", { parcelNodeId: "48021:90001" })).toEqual({ kind: "lookup", parcelNodeIds: ["48021:90001"] });
    expect(credits.planToolCharge("find_parcel", { query: "x" })).toEqual({ kind: "flat" });
  });

  it("sends the ledger the identical charge request as the full read (so the 30-day window is shared), differing only in the tool name", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async (_c: unknown, _p: string, init?: { body?: string }) => {
      sent.push(JSON.parse(init!.body!));
      return new Response(JSON.stringify({ charged: false, credits: 0, refs: [], paidParcels: ["48021:90001"] }), { status: 200 });
    });
    const cfg = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
    for (const tool of ["get_smart_site", "get_site_facts"]) {
      const out = await credits.beginToolCharge({ userId: "u1", devRole: false, tool, args: { parcelNodeId: "48021:90001" } }, { loadConfig: () => cfg, fetchImpl: fetchImpl as never, newCallId: () => "call-1" });
      expect(out.ok).toBe(true);
    }
    const { tool: a, ...restA } = sent[0]!;
    const { tool: b, ...restB } = sent[1]!;
    expect([a, b]).toEqual(["get_smart_site", "get_site_facts"]);
    expect(restB).toEqual(restA);
    expect(restB.kind).toBe("lookup");
  });
});
