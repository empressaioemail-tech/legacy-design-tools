import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { SERVER_NAME, LISTED_TOOLS, SMARTSITE_MCP_TOOLS } from "../src/constants.js";
import type { SmartsiteAuthContext } from "../src/request-context.js";
import { sanitizeAskTheMapErrorBody } from "../src/tool-honesty.js";
import { ANCHOR_BATCH_READ_CAP } from "../src/parcel-anchor.js";
import { registerTools, splitFindParcelHits } from "../src/tools.js";
import { VOCABULARY_MIME, VOCABULARY_RESOURCE_URI } from "../src/vocabulary.js";

const mockCortexFetch = vi.fn();
const CORTEX_TEST_CONFIG = { baseUrl: "http://cortex.test", serviceApiKey: "test-key" };
const mockLoadCortexConfig = vi.fn<() => typeof CORTEX_TEST_CONFIG | null>(
  () => CORTEX_TEST_CONFIG,
);
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => mockLoadCortexConfig(),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));

/**
 * Property Unlock (P-119, A-103) is a real DB lookup in production
 * (property-unlock.ts, mirroring api-server's hasPePropertyUnlock). Mocked
 * here the same way cortex-client is mocked above, so export_instrument's
 * gate tests never touch a real database — default false (no unlock)
 * unless a test explicitly grants one via mockResolvedValueOnce(true).
 */
const mockHasPropertyUnlock = vi.fn<() => Promise<boolean>>(() => Promise.resolve(false));
vi.mock("../src/property-unlock.js", () => ({
  hasPropertyUnlock: (...args: unknown[]) =>
    mockHasPropertyUnlock(...(args as [string, string])),
}));

afterEach(() => {
  mockHasPropertyUnlock.mockReset();
  mockHasPropertyUnlock.mockResolvedValue(false);
});

const defaultAuth: SmartsiteAuthContext = {
  userId: "user-test-1",
  email: "test@example.com",
  accessTier: "paid",
  subscriptionTier: "studio",
  devRole: false,
  hostSession: { clientName: "vitest", uiCapable: true },
};

let mockAuth: SmartsiteAuthContext = { ...defaultAuth };

vi.mock("../src/request-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/request-context.js")>();
  return {
    ...actual,
    requireAuthContext: () => mockAuth,
  };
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

type ListedTool = {
  name: string;
  annotations?: { readOnlyHint?: unknown; destructiveHint?: unknown };
};

/** Returns names that omit a boolean annotations.readOnlyHint. */
function namesMissingReadOnlyHint(tools: readonly ListedTool[]): string[] {
  return tools
    .filter((tool) => typeof tool.annotations?.readOnlyHint !== "boolean")
    .map((tool) => tool.name);
}

/** What a free account sees on a plan refusal that carries no sentence of its own. */
const FREE_REFUSAL_TEXT =
  "You are signed in as free@example.com on the Free plan. Reading this property needs Solo or above, or a 30-day unlock on this property ($15). Plans: https://smartsite.cloud/?plans=1";

const READ_ONLY_BY_NAME: Record<string, boolean> = {
  find_parcel: true,
  find_parcels: true,
  find_nearest_parcels: true,
  get_smart_site: true,
  list_my_properties: true,
  run_report: true,
  my_account: true,
  check_request: true,
  ask_the_map: true,
  export_instrument: false,
  request_records: false,
  create_screen: false,
  add_to_screen: false,
  list_screens: true,
  save_property: false,
  set_property_status: false,
  list_purchased_records: true,
  read_purchased_record: true,
};

/** The exact tool list a client sees, in registration order. Changing it is a deliberate edit here. */
const EXPECTED_LISTED_TOOL_NAMES = [
  "find_parcel",
  "find_parcels",
  "find_nearest_parcels",
  "get_smart_site",
  "list_my_properties",
  "run_report",
  "my_account",
  "export_instrument",
  "create_screen",
  "add_to_screen",
  "list_screens",
  "save_property",
  "set_property_status",
];

describe("smartsite-mcp tools/list", () => {
  it("lists exactly these thirteen tools, with my_account read-only and export_instrument never naming the retired kinds", async () => {
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(EXPECTED_LISTED_TOOL_NAMES);
      const account = tools.find((t) => t.name === "my_account");
      expect(account?.annotations?.readOnlyHint).toBe(true);
      const exp = tools.find((t) => t.name === "export_instrument");
      const kindEnum = (
        exp?.inputSchema as { properties?: { kind?: { enum?: string[] } } }
      ).properties?.kind?.enum;
      expect(kindEnum).toEqual(["xray", "flood", "terrain", "feasibility", "siteplan"]);
      expect(JSON.stringify(tools)).not.toMatch(/dossier|kind_not_available/i);
    });
  });

  it("registers exactly the listed tools with Smart Site server name", async () => {
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(LISTED_TOOLS.length);
      expect(tools.map((t) => t.name).sort()).toEqual(
        LISTED_TOOLS.map((t) => t.name).sort(),
      );
    });
  });
});

describe("smartsite-mcp tool annotations (P-91 item 1)", () => {
  it("fails when any of the eight tools omits annotations.readOnlyHint", () => {
    const fixture: ListedTool[] = SMARTSITE_MCP_TOOLS.map((tool, index) => ({
      name: tool.name,
      annotations: index === 0 ? {} : { readOnlyHint: true },
    }));
    expect(namesMissingReadOnlyHint(fixture)).toEqual([
      SMARTSITE_MCP_TOOLS[0].name,
    ]);
  });

  it("accepts a complete fixture covering every catalog tool", () => {
    const fixture: ListedTool[] = SMARTSITE_MCP_TOOLS.map((tool) => ({
      name: tool.name,
      annotations: { readOnlyHint: READ_ONLY_BY_NAME[tool.name] },
    }));
    expect(namesMissingReadOnlyHint(fixture)).toEqual([]);
  });

  it("listTools exposes annotations.readOnlyHint on every registered tool", async () => {
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(LISTED_TOOLS.length);
      expect(namesMissingReadOnlyHint(tools)).toEqual([]);
      for (const tool of tools) {
        expect(tool.annotations?.readOnlyHint).toBe(READ_ONLY_BY_NAME[tool.name]);
        if (tool.name === "request_records") {
          expect(tool.annotations?.destructiveHint).toBe(false);
        }
      }
    });
  });
});

describe("smartsite-mcp tool honesty", () => {
  const originalHauskaUrl = process.env.HAUSKA_MCP_BASE_URL;

  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
    delete process.env.HAUSKA_MCP_BASE_URL;
  });

  afterEach(() => {
    if (originalHauskaUrl === undefined) {
      delete process.env.HAUSKA_MCP_BASE_URL;
    } else {
      process.env.HAUSKA_MCP_BASE_URL = originalHauskaUrl;
    }
    vi.restoreAllMocks();
  });

  // Words C6: "dossier" is the one hidden alias of "xray", accepted forever and
  // never listed. Same gate, same path: with no export service configured it
  // reaches the same degraded answer as xray. "brief" is NOT an alias.
  it.each(["xray", "dossier"] as const)(
    "export_instrument kind %s behaves as the X-ray: gate cleared, same degraded not-configured answer",
    async (kind) => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input) => {
          throw new Error(`unexpected fetch: ${String(input)}`);
        });
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "export_instrument",
          arguments: { parcelNodeId: "4813500100100100100", kind },
        });
        expect(result.isError).toBe(true);
        const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
        expect(parsed).toMatchObject({
          status: "degraded",
          tool: "export_instrument",
          reason: "export_unavailable",
        });
        expect(parsed.message).toBe(
          "PDF export is temporarily unavailable. Everything else still works. Try again in a minute.",
        );
        expect(JSON.stringify(parsed)).not.toMatch(/Hauska MCP/);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(mockCortexFetch).not.toHaveBeenCalled();
      });
    },
  );

  it("export_instrument: tools/list shows the five-kind enum and no retired name", async () => {
    await withTestClient(async (client) => {
      const listed = (await client.listTools()).tools.find((t) => t.name === "export_instrument")!;
      const kind = (listed.inputSchema.properties as Record<string, { enum?: string[] }>).kind!;
      expect(kind.enum).toEqual(["xray", "flood", "terrain", "feasibility", "siteplan"]);
      expect(JSON.stringify(listed)).not.toMatch(/dossier|brief/i);
    });
  });

  it("export_instrument: brief is not an alias; it fails validation and reaches no service", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("unexpected fetch");
    });
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "export_instrument",
        arguments: { parcelNodeId: "48021:34137", kind: "brief" },
      });
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as { text: string }).text).toMatch(/xray/);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("export_instrument: an unknown kind is refused by the schema, and the message does not list a retired name", async () => {
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "export_instrument",
        arguments: { parcelNodeId: "48021:34137", kind: "nonsense" },
      });
      expect(result.isError).toBe(true);
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(/xray/);
      expect(text).not.toMatch(/dossier/i);
    });
  });

  // P-110: with no HAUSKA_MCP_BASE_URL configured (the default in this
  // suite's beforeEach), a Studio session's real kind clears the tier gate
  // and reaches the honest "not configured" degraded answer, not a
  // not_ready/blocked one — proving the readiness short-circuit is gone.
  it("studio session clears the tier gate for a real kind and gets the degraded not-configured answer", async () => {
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "export_instrument",
        arguments: {
          parcelNodeId: "4813500100100100100",
          kind: "terrain",
        },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toMatchObject({
        status: "degraded",
        tool: "export_instrument",
        reason: "export_unavailable",
      });
      expect(parsed.status).not.toBe("upgrade_required");
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("run_report flattens brief with synchronous honesty fields", async () => {
    const cortexBody = {
      runId: "r1-test",
      reportFamily: "R1",
      mode: "baked-facet-intel-v1",
      parcelNodeId: "4813500100100100100",
      brief: { sections: [], disclosure: [] },
      source: "baked-snapshot",
    };
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify(cortexBody), { status: 200 }),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "run_report",
        arguments: { parcelNodeId: "4813500100100100100" },
      });
      expect(result.isError).toBe(false);
      const text = result.content?.[0];
      const parsed = JSON.parse((text as { text: string }).text);
      expect(parsed).toMatchObject({
        reportKind: "R1-baked-snapshot",
        reportReadMode: "baked-snapshot-read",
        async: false,
        parcelNodeId: "4813500100100100100",
        runId: "r1-test",
        mode: "baked-facet-intel-v1",
        brief: { sections: [], disclosure: [] },
      });
      expect(parsed.brief).not.toHaveProperty("brief");
    });
  });

  it("list_my_properties strips snapshot chat blobs", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            id: "saved-1",
            parcelNodeId: "48021:34137",
            label: "908 PINE",
            updatedAt: "2026-08-27T12:00:00.000Z",
            snapshot: { chatThreads: [{ messages: ["secret"] }] },
          },
        ]),
        { status: 200 },
      ),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "list_my_properties",
        arguments: {},
      });
      expect(result.isError).toBe(false);
      const text = result.content?.[0];
      const parsed = JSON.parse((text as { text: string }).text);
      expect(parsed).toEqual([
        {
          id: "saved-1",
          parcelNodeId: "48021:34137",
          label: "908 PINE",
          situs: "present",
          stub: {
            situs: "unread",
            zoning: "unread",
            landUse: "unread",
            flood: "unread",
            drainage: "unread",
            envelope: "unread",
          },
          status: null,
          note: null,
          updatedAt: "2026-08-27T12:00:00.000Z",
        },
      ]);
    });
  });

  it("list_my_properties never returns a punctuation-only label", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            id: "saved-junk",
            parcelNodeId: "48021:25420",
            label: ", ,",
            updatedAt: "2026-08-27T12:00:00.000Z",
          },
        ]),
        { status: 200 },
      ),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "list_my_properties",
        arguments: {},
      });
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toEqual([
        {
          id: "saved-junk",
          parcelNodeId: "48021:25420",
          label: "48021:25420",
          situs: "unknown",
          stub: {
            situs: "unread",
            zoning: "unread",
            landUse: "unread",
            flood: "unread",
            drainage: "unread",
            envelope: "unread",
          },
          status: null,
          note: null,
          updatedAt: "2026-08-27T12:00:00.000Z",
        },
      ]);
    });
  });

  it("run_report description does not promise async jobs", () => {
    const runReport = SMARTSITE_MCP_TOOLS.find((t) => t.name === "run_report");
    const desc = runReport?.description.toLowerCase() ?? "";
    expect(desc).not.toMatch(/start an async|job id when|returns started/);
    expect(desc).toContain("right away");
  });
});

const ASK_THE_MAP_LEAK_TOKENS = [
  "workspaceDid",
  "personaBucket",
  "starterPromptId",
  "mls_id",
  "presentationMode",
] as const;

/** Cortex RESEARCH_CHAT_BODY 400 — the live leak this boundary must strip. */
const CORTEX_CHAT_VALIDATION_400 = {
  error: "invalid_request",
  message: "Invalid research chat body",
  details: {
    formErrors: [],
    fieldErrors: {
      runId: [
        "Provide runId, address, workspaceDid, or areaContext (scope=area or visibleParcels)",
      ],
    },
  },
  accepted: {
    required: ["message"],
    runSelector:
      "runId (uuid) OR address OR workspaceDid OR areaContext (scope=area or visibleParcels)",
    optional: [
      "history",
      "presentationMode",
      "starterPromptId",
      "personaBucket",
      "mls_id",
      "areaContext",
      "purpose",
    ],
  },
};

function assertNoAskTheMapLeakTokens(body: string): void {
  for (const token of ASK_THE_MAP_LEAK_TOKENS) {
    expect(body, `leak token ${token} must not appear`).not.toContain(token);
  }
}

describe("ask_the_map leak closed (P-91 item 10) and blocked (P-91 item 34)", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
  });

  it("parked tools are not listed, and calling one fails as an unknown tool (operator, 2026-10-05)", async () => {
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      for (const parked of ["ask_the_map", "request_records", "check_request", "list_purchased_records", "read_purchased_record"]) {
        expect(names).not.toContain(parked);
        let failed = false;
        try {
          const r = await client.callTool({ name: parked, arguments: {} });
          failed = r.isError === true;
        } catch {
          failed = true;
        }
        expect(failed, parked + " must not answer").toBe(true);
      }
    });
  });

  it("falsifier: the synthetic cortex 400 still carries every leak token", () => {
    const raw = JSON.stringify(CORTEX_CHAT_VALIDATION_400);
    for (const token of ASK_THE_MAP_LEAK_TOKENS) {
      expect(raw).toContain(token);
    }
  });

  it("scrub on the synthetic cortex 400 stays proven while the path is blocked", () => {
    const scrubbed = sanitizeAskTheMapErrorBody(
      JSON.stringify(CORTEX_CHAT_VALIDATION_400),
    );
    assertNoAskTheMapLeakTokens(scrubbed);
    expect(JSON.parse(scrubbed).accepted.optional).toEqual([
      "history",
      "areaContext",
      "purpose",
    ]);
  });

  it("MCP-side empty message plus leak fields still omits brokerage internals", async () => {
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "ask_the_map",
        arguments: {
          parcelNodeId: "48021:34137",
          message: "",
          workspaceDid: "did:hauska:property-workspace:leak",
          personaBucket: "owner_buyer",
          starterPromptId: "adu",
          mls_id: "MLS-LEAK",
          presentationMode: "consumer",
        },
      });
      expect(result.isError).toBe(true);
      assertNoAskTheMapLeakTokens(JSON.stringify(result));
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

});

describe("smartsite-mcp tier gates (P-87 item 11)", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
  });

  it("free session cannot run run_report (deep gate)", async () => {
    mockAuth = {
      userId: "user-free",
      email: "free@example.com",
      accessTier: "free",
      subscriptionTier: null,
      devRole: false,
    };

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "run_report",
        arguments: { parcelNodeId: "4813500100100100100" },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toMatchObject({
        status: "upgrade_required",
        reason: "property_export",
        tier: "free",
      });
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("run_report (X-ray summary): free with a property unlock on this parcel reads; free without one is refused", async () => {
    mockAuth = {
      userId: "user-free",
      email: "free@example.com",
      accessTier: "free",
      subscriptionTier: null,
      devRole: false,
    };
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ runId: "r1", brief: {} }), { status: 200 }),
    );
    mockHasPropertyUnlock.mockResolvedValue(true);
    await withTestClient(async (client) => {
      const ok = await client.callTool({ name: "run_report", arguments: { parcelNodeId: "48021:34137" } });
      expect(ok.isError).toBe(false);
      expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-free", "48021:34137");
      expect(mockCortexFetch).toHaveBeenCalled();
    });
    mockCortexFetch.mockClear();
    mockHasPropertyUnlock.mockResolvedValue(false);
    await withTestClient(async (client) => {
      const refused = await client.callTool({ name: "run_report", arguments: { parcelNodeId: "48021:34137" } });
      expect(refused.isError).toBe(true);
      const parsed = JSON.parse((refused.content?.[0] as { text: string }).text);
      expect(parsed).toMatchObject({ status: "upgrade_required", reason: "property_export", tier: "free" });
      expect(parsed.reasonDisplayText).toMatch(/The X-ray summary needs Solo or above, or a 30-day unlock on this property/);
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("studio session can run run_report", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ runId: "r1", brief: {} }), { status: 200 }),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "run_report",
        arguments: { parcelNodeId: "4813500100100100100" },
      });
      expect(result.isError).toBe(false);
      expect(mockCortexFetch).toHaveBeenCalled();
    });
  });

  // P-119 / OPS-16 A-103 full coverage matrix. The operator's final package
  // table: X-ray (dossier) is Solo+ or a property unlock (row 1 and the
  // Property Unlock row); site plan/terrain/feasibility are Studio/Team OR
  // a property unlock (Studio+Team rows and the Property Unlock row, which
  // lists all three). This corrects the connector's old, backwards dossier
  // gate (Studio/Team-only here while the web app has only ever required
  // Solo+ — A-068/A-074/A-099) and adds the Property Unlock door that
  // neither this connector nor (as of this fix) the web app's site-plan/
  // terrain/feasibility BFF routes had wired yet.
  function authFor(
    tier: "free" | "solo" | "studio" | "team",
  ): SmartsiteAuthContext {
    if (tier === "free") {
      return {
        userId: `user-${tier}`,
        email: `${tier}@example.com`,
        accessTier: "free",
        subscriptionTier: null,
        devRole: false,
      };
    }
    return {
      userId: `user-${tier}`,
      email: `${tier}@example.com`,
      accessTier: "paid",
      subscriptionTier: tier,
      devRole: false,
    };
  }

  /** True once the gate has cleared: never the declared upgrade_required envelope. */
  function expectGateCleared(result: { isError?: boolean; content?: unknown }): void {
    const parsed = JSON.parse((result.content as { text: string }[])[0].text);
    expect(parsed.status).not.toBe("upgrade_required");
  }

  function expectUpgradeRequired(
    result: { isError?: boolean; content?: unknown },
    reason: "studio_report" | "property_export",
  ): void {
    expect(result.isError).toBe(true);
    const parsed = JSON.parse((result.content as { text: string }[])[0].text);
    expect(parsed).toMatchObject({ status: "upgrade_required", reason });
  }

  describe("site plan / terrain / feasibility: Studio/Team OR a property unlock", () => {
    it.each(["siteplan", "terrain", "feasibility"] as const)(
      "%s: free refuses studio_report, never consults property-unlock or upstream",
      async (kind) => {
        mockAuth = authFor("free");
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "export_instrument",
            arguments: { parcelNodeId: "48021:34137", kind },
          });
          expectUpgradeRequired(result, "studio_report");
          expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-free", "48021:34137");
          expect(mockCortexFetch).not.toHaveBeenCalled();
        });
      },
    );

    it.each(["siteplan", "terrain", "feasibility"] as const)(
      "%s: Solo ALONE (no unlock) still refuses studio_report — Solo is not Studio",
      async (kind) => {
        mockAuth = authFor("solo");
        mockHasPropertyUnlock.mockResolvedValue(false);
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "export_instrument",
            arguments: { parcelNodeId: "48021:34137", kind },
          });
          expectUpgradeRequired(result, "studio_report");
          expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-solo", "48021:34137");
        });
      },
    );

    it.each(["siteplan", "terrain", "feasibility"] as const)(
      "%s: Studio clears the gate without ever querying property-unlock (cheap path first)",
      async (kind) => {
        mockAuth = authFor("studio");
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "export_instrument",
            arguments: { parcelNodeId: "48021:34137", kind },
          });
          expectGateCleared(result);
          expect(mockHasPropertyUnlock).not.toHaveBeenCalled();
        });
      },
    );

    it.each(["siteplan", "terrain", "feasibility"] as const)(
      "%s: Team clears the gate without ever querying property-unlock",
      async (kind) => {
        mockAuth = authFor("team");
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "export_instrument",
            arguments: { parcelNodeId: "48021:34137", kind },
          });
          expectGateCleared(result);
          expect(mockHasPropertyUnlock).not.toHaveBeenCalled();
        });
      },
    );

    it.each(["siteplan", "terrain", "feasibility"] as const)(
      "%s: Solo WITH a property unlock on this exact parcel clears the gate — the Property Unlock row (P-119)",
      async (kind) => {
        mockAuth = authFor("solo");
        mockHasPropertyUnlock.mockResolvedValue(true);
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "export_instrument",
            arguments: { parcelNodeId: "48021:34137", kind },
          });
          expectGateCleared(result);
          expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-solo", "48021:34137");
        });
      },
    );

    it.each(["siteplan", "terrain", "feasibility"] as const)(
      "%s: free WITH a property unlock on this exact parcel clears the gate too — unlock alone is sufficient, no subscription required",
      async (kind) => {
        mockAuth = authFor("free");
        mockHasPropertyUnlock.mockResolvedValue(true);
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "export_instrument",
            arguments: { parcelNodeId: "48021:34137", kind },
          });
          expectGateCleared(result);
        });
      },
    );
  });

  describe("dossier (X-ray): Solo+ OR a property unlock — corrected to match the web app (P-119, A-103)", () => {
    it("free refuses property_export, never studio_report — the corrected reason for this weaker gate", async () => {
      mockAuth = authFor("free");
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "export_instrument",
          arguments: { parcelNodeId: "48021:34137", kind: "dossier" },
        });
        expectUpgradeRequired(result, "property_export");
        expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-free", "48021:34137");
      });
    });

    it("Solo clears the gate on its own — the divergence this fix closes (was Studio-only)", async () => {
      mockAuth = authFor("solo");
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "export_instrument",
          arguments: { parcelNodeId: "48021:34137", kind: "dossier" },
        });
        expectGateCleared(result);
        // Solo is already "paid" (canRunDeepReport): no need to consult
        // property-unlock at all for this caller.
        expect(mockHasPropertyUnlock).not.toHaveBeenCalled();
      });
    });

    it("Studio clears the gate (a strict superset of Solo)", async () => {
      mockAuth = authFor("studio");
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "export_instrument",
          arguments: { parcelNodeId: "48021:34137", kind: "dossier" },
        });
        expectGateCleared(result);
      });
    });

    it("free WITH a property unlock clears the gate — the R1 line, matching resolveDossierExportAuth on the web", async () => {
      mockAuth = authFor("free");
      mockHasPropertyUnlock.mockResolvedValue(true);
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "export_instrument",
          arguments: { parcelNodeId: "48021:34137", kind: "dossier" },
        });
        expectGateCleared(result);
      });
    });
  });

  /**
   * P-220. get_smart_site and run_report both compose their response from
   * `/research/brief`, the same upstream body brokerageNodeFacets.ts's
   * `/node/:id/facets` route already strips ownerFact from correctly. This
   * server's own tool descriptions state twice that owner data is a separate
   * Studio/Team-gated read never carried at any depth; it was not stripped —
   * ownerFact rode through verbatim regardless of caller tier. Fixture is
   * the real shape measured live on Bastrop 48021:34137, 2026-09-15/16.
   */
  describe("get_smart_site / run_report ownerFact co-gate — Studio/Team OR a property unlock (P-220)", () => {
    const OWNER_FACT = {
      state: "present",
      source: "owner-fact",
      taxYear: 2025,
      ownerName: "SMITH, RICHARD P & SUSAN J",
      ownerMailingAddress: "908 PINE ST, BASTROP, TX 78602",
      exemptionFlags: {
        homestead: true,
        seniorOrDisability: true,
        agricultural: false,
        veteran: false,
      },
    };

    function mockOwnerBearingBrief(): void {
      mockCortexFetch.mockResolvedValue(
        new Response(
          JSON.stringify({
            runId: "r1-owner-test",
            parcelNodeId: "48021:34137",
            brief: { sections: [], disclosure: [] },
            structuralFact: { state: "present", taxYear: 2025, yearBuilt: 1910 },
            ownerFact: OWNER_FACT,
          }),
          { status: 200 },
        ),
      );
    }

    it.each(["free", "solo"] as const)(
      "%s tier, no property unlock: get_smart_site node depth never carries ownerFact",
      async (tier) => {
        mockAuth = authFor(tier);
        mockOwnerBearingBrief();
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "get_smart_site",
            arguments: { parcelNodeId: "48021:34137", depth: "node" },
          });
          // P-243: content[0] is now shaped prose, not raw JSON; the full
          // record (including ownerFact) lives in structuredContent.
          const text = (result.content?.[0] as { text: string }).text;
          expect(text).not.toContain("SMITH, RICHARD");
          expect(text).not.toContain("908 PINE ST");
          expect(text).not.toContain("seniorOrDisability");
          const parsed = (result as { structuredContent?: Record<string, unknown> }).structuredContent as {
            ownerFact?: { state?: string; code?: string };
          };
          if (parsed.ownerFact) {
            expect(parsed.ownerFact).toMatchObject({ state: "refused", code: "studio-gated" });
          }
          // Sibling fact with an unrelated taxYear of its own must survive.
          expect(parsed).toMatchObject({ structuralFact: { taxYear: 2025, yearBuilt: 1910 } });
        });
      },
    );

    it.each(["studio", "team"] as const)(
      "%s tier: get_smart_site node depth keeps ownerFact (entitled caller, unlock never queried)",
      async (tier) => {
        mockAuth = authFor(tier);
        mockOwnerBearingBrief();
        await withTestClient(async (client) => {
          const result = await client.callTool({
            name: "get_smart_site",
            arguments: { parcelNodeId: "48021:34137", depth: "node" },
          });
          // P-243: shaping never renders owner data in content[0] at any
          // tier (a deliberate choice, not a gate -- the co-gate above is
          // the actual security boundary and is untouched); it still lives
          // in structuredContent for an entitled caller.
          const text = (result.content?.[0] as { text: string }).text;
          expect(text).not.toContain("SMITH, RICHARD");
          const parsed = (result as { structuredContent?: Record<string, unknown> }).structuredContent as {
            ownerFact?: unknown;
          };
          expect(parsed.ownerFact).toEqual(OWNER_FACT);
          expect(mockHasPropertyUnlock).not.toHaveBeenCalled();
        });
      },
    );

    it("solo WITH a property unlock on this exact parcel: get_smart_site keeps ownerFact — parity with the server-side co-gate", async () => {
      mockAuth = authFor("solo");
      mockHasPropertyUnlock.mockResolvedValue(true);
      mockOwnerBearingBrief();
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "get_smart_site",
          arguments: { parcelNodeId: "48021:34137", depth: "node" },
        });
        const parsed = (result as { structuredContent?: Record<string, unknown> }).structuredContent as {
          ownerFact?: unknown;
        };
        expect(parsed.ownerFact).toEqual(OWNER_FACT);
        expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-solo", "48021:34137");
      });
    });

    it("solo tier, no unlock: run_report never carries ownerFact", async () => {
      mockAuth = authFor("solo");
      mockOwnerBearingBrief();
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "run_report",
          arguments: { parcelNodeId: "48021:34137" },
        });
        const text = (result.content?.[0] as { text: string }).text;
        expect(text).not.toContain("SMITH, RICHARD");
        const parsed = JSON.parse(text);
        expect(parsed.ownerFact).toMatchObject({ state: "refused", code: "studio-gated" });
      });
    });

    it("studio tier: run_report keeps ownerFact", async () => {
      mockAuth = authFor("studio");
      mockOwnerBearingBrief();
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "run_report",
          arguments: { parcelNodeId: "48021:34137" },
        });
        const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
        expect(parsed.ownerFact).toEqual(OWNER_FACT);
      });
    });

    it("solo, no unlock: a node-depth BATCH read never carries ownerFact on any row (account-wide narrowness, documented)", async () => {
      mockAuth = authFor("solo");
      mockCortexFetch.mockResolvedValue(
        new Response(
          JSON.stringify({
            parcels: [
              { parcelNodeId: "48021:34137", brief: { sections: [] }, ownerFact: OWNER_FACT },
              { parcelNodeId: "48453:289990", brief: { sections: [] }, ownerFact: OWNER_FACT },
            ],
            notFound: [],
          }),
          { status: 200 },
        ),
      );
      await withTestClient(async (client) => {
        const result = await client.callTool({
          name: "get_smart_site",
          arguments: { parcelNodeId: ["48021:34137", "48453:289990"], depth: "node" },
        });
        const text = (result.content?.[0] as { text: string }).text;
        expect(text).not.toContain("SMITH, RICHARD");
        const parsed = JSON.parse(text) as { parcels: Array<{ ownerFact?: { state?: string } }> };
        for (const row of parsed.parcels) {
          expect(row.ownerFact).toMatchObject({ state: "refused", code: "studio-gated" });
        }
      });
    });
  });
});

const GOLD_DRAW = {
  node: "48021:34137",
  kind: "parcel",
  label: "908 PINE, BASTROP, TX 78602",
  url: "https://smartsite.cloud/p/48021:34137",
  asOf: "2026-08-04",
  frame: {
    units: "ft",
    origin: "centroid",
    yAxis: "true-north",
    convertedFrom: "local-enu-m",
    factor: "us-survey-foot",
    quality: "gis-approximate",
  },
  ring: [
    [48.6, 83.94],
    [-50.37, 83.7],
    [-49.07, -84.28],
    [50.84, -83.36],
  ],
  ringOrder: "ccw",
  attrs: { zoning: { v: "SF-1", state: "present" } },
  overlays: [
    {
      id: "flood",
      label: "Zone X",
      draw: "tint-ring",
      state: "present",
      citations: [],
      citationsDegraded: true,
    },
    {
      id: "envelope",
      label: "Buildable envelope not computed",
      draw: "suppress-setback-line",
      state: "refused",
      reason: "atom_path_pending",
    },
  ],
  confidence: "seed",
};

function stubRow(id: string) {
  return {
    parcelNodeId: id,
    label: id === "48021:25420" ? id : `label-${id}`,
    url: `https://smartsite.cloud/p/${id}`,
    situs: id === "48021:25420" ? "unknown" : "present",
    zoning: "present",
    landUse: "unknown",
    flood: "unknown",
    drainage: "unread",
    envelope: "refused",
  };
}

describe("get_smart_site batch and depth (P-91 items 3–5)", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
  });

  it("A3: single-id node path keeps gold draw's own facts byte-identical; V3/V5 add reasonDisplayText and derivedFigures only", async () => {
    const cortexBody = {
      runId: "r1-gold",
      reportFamily: "R1",
      mode: "baked-facet-intel-v1",
      parcelNodeId: "48021:34137",
      brief: { sections: [], disclosure: [] },
      draw: GOLD_DRAW,
      source: "baked-snapshot",
    };
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify(cortexBody), { status: 200 }),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: "48021:34137" },
      });
      expect(result.isError).toBe(false);
      // P-243: single-id node reads shape content[0]; the full record
      // (including draw, byte-identical to before) moves to structuredContent.
      const parsed = (result as { structuredContent?: Record<string, unknown> }).structuredContent as {
        draw: typeof GOLD_DRAW;
      };
      // V3: the raw machine token on the envelope overlay's `reason` field
      // (this is the exact live-session bug: "atom_path_pending" reaching
      // the model with no display string) now carries the panel's own
      // translation beside it, unchanged and additive.
      expect(parsed.draw.overlays[1]).toEqual({
        ...GOLD_DRAW.overlays[1],
        reasonDisplayText: "Withheld, setbacks unruled",
      });
      expect(JSON.stringify(parsed.draw)).toBe(
        JSON.stringify({
          ...GOLD_DRAW,
          overlays: [
            GOLD_DRAW.overlays[0],
            { ...GOLD_DRAW.overlays[1], reasonDisplayText: "Withheld, setbacks unruled" },
          ],
          derivedFigures: {
            denies: ["area", "coverage_ratio", "lot_coverage_pct", "setback_distance", "buildable_area"],
            reason:
              "ring, edges, and overlays are for rendering only. Do not compute an area, a coverage ratio, a percentage, or a distance from them; use a brief section's own figure, or say the figure is not on record.",
          },
        }),
      );
      expect(mockCortexFetch.mock.calls[0]?.[2]).toMatchObject({
        body: JSON.stringify({ parcelNodeId: "48021:34137" }),
      });
    });
  });

  it("A1: thirteen-id stub is one call with five-state rails and no aggregates", async () => {
    const thirteen = [
      "48021:34137",
      "48021:34169",
      "48021:34121",
      "48021:33223",
      "48021:35073",
      "48021:25420",
      "48021:34073",
      "48021:34785",
      "48209:R12311",
      "48491:R062578",
      "48055:10068",
      "48453:280239",
      "48021:34161",
    ];
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          parcels: thirteen.map(stubRow),
          notFound: [],
        }),
        { status: 200 },
      ),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: thirteen, depth: "stub" },
      });
      expect(result.isError).toBe(false);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed.parcels).toHaveLength(13);
      expect(mockCortexFetch).toHaveBeenCalledTimes(1);
      for (const row of parsed.parcels) {
        expect(row).toHaveProperty("drainage");
        expect(row).not.toHaveProperty("coverage");
        expect(row).not.toHaveProperty("completeness");
      }
      expect(parsed.parcels.find((r: { parcelNodeId: string }) => r.parcelNodeId === "48021:25420")?.situs).toBe(
        "unknown",
      );
    });
  });

  it("A2: array with one invalid id returns rows plus notFound", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `48021:${34100 + i}`);
    const invalid = "not-a-parcel";
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          parcels: twelve.map(stubRow),
          notFound: [invalid],
        }),
        { status: 200 },
      ),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: {
          parcelNodeId: [...twelve, invalid],
          depth: "stub",
        },
      });
      expect(result.isError).toBe(false);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed.parcels).toHaveLength(12);
      expect(parsed.notFound).toEqual([invalid]);
      expect(parsed).not.toHaveProperty("error");
    });
  });

  it("refuses over-cap at the published schema without calling cortex or truncating", async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `48021:${10000 + i}`);
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === "get_smart_site");
      const parcelNodeId = (tool?.inputSchema as {
        properties?: { parcelNodeId?: { anyOf?: Array<Record<string, unknown>> } };
      }).properties?.parcelNodeId;
      const arrayBranch = parcelNodeId?.anyOf?.find((b) => b.type === "array");
      expect(arrayBranch, "array branch published in tools/list").toBeDefined();
      expect(arrayBranch?.maxItems).toBe(50);
      expect(arrayBranch?.minItems).toBe(1);

      const result = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: ids, depth: "stub" },
      });
      expect(result.isError).toBe(true);
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toContain("50");
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("refuses hop1 and subgraph as not_implemented", async () => {
    await withTestClient(async (client) => {
      const hop = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: "48021:34137", depth: "hop1" },
      });
      expect(hop.isError).toBe(true);
      expect(JSON.parse((hop.content?.[0] as { text: string }).text)).toEqual({
        status: "not_implemented",
        reason: "depth_not_implemented",
        depth: "hop1",
      });
      const sub = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: "48021:34137", depth: "subgraph" },
      });
      expect(JSON.parse((sub.content?.[0] as { text: string }).text)).toEqual({
        status: "not_implemented",
        reason: "depth_not_implemented",
        depth: "subgraph",
      });
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("A4 falsifier: unread drainage is not collapsed into unknown flood", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          parcels: [
            {
              ...stubRow("48021:34137"),
              flood: "unknown",
              drainage: "unread",
            },
          ],
          notFound: [],
        }),
        { status: 200 },
      ),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: {
          parcelNodeId: ["48021:34137"],
          depth: "stub",
        },
      });
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      const row = parsed.parcels[0];
      expect(row.flood).toBe("unknown");
      expect(row.drainage).toBe("unread");
      expect(row.flood).not.toBe(row.drainage);
    });
  });
});

describe("P-91 Wave B screen/save tools", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
  });

  it("tools/list is the listed set and omits get_screen, unsave_property, delete_screen", async () => {
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(LISTED_TOOLS.length);
      const names = tools.map((t) => t.name);
      expect(names).toContain("create_screen");
      expect(names).toContain("add_to_screen");
      expect(names).toContain("list_screens");
      expect(names).toContain("save_property");
      expect(names).toContain("set_property_status");
      expect(names).not.toContain("get_screen");
      expect(names).not.toContain("unsave_property");
      expect(names).not.toContain("delete_screen");
    });
  });

  it("list_my_properties accepting screenId refuses screen_id_not_accepted", async () => {
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "list_my_properties",
        arguments: { screenId: "should-refuse" },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toEqual({
        status: "refused",
        reason: "screen_id_not_accepted",
        error: "screen_id_not_accepted",
      });
    });
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("save_property POSTs /save and never PUTs snapshot", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          parcelNodeId: "48021:34137",
          status: "Watching",
          note: "keep",
        }),
        { status: 200 },
      ),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "save_property",
        arguments: {
          parcelNodeId: "48021:34137",
          status: "Watching",
          note: "keep",
        },
      });
      expect(result.isError).toBe(false);
    });
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    const [config, path, init] = mockCortexFetch.mock.calls[0] as [
      unknown,
      string,
      { method?: string; body?: string },
    ];
    void config;
    expect(path).toContain("/saved-properties/48021%3A34137/save");
    expect(init.method).toBe("POST");
    expect(path).not.toMatch(/saved-properties\/48021%3A34137$/);
    expect(JSON.parse(init.body ?? "{}")).not.toHaveProperty("snapshot");
  });

  it("create_screen map-selection passes the schema and reaches cortex", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ screen: { id: "scr-map", rows: [] } }), {
        status: 200,
      }),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "create_screen",
        arguments: {
          queries: ["48021:34137", "48021:34138"],
          source: "map-selection",
        },
      });
      expect(result.isError).toBe(false);
      expect(mockCortexFetch).toHaveBeenCalledTimes(1);
      const [, path, init] = mockCortexFetch.mock.calls[0] as [
        unknown,
        string,
        { body?: string },
      ];
      expect(path).toContain("/screens");
      expect(JSON.parse(init.body ?? "{}")).toMatchObject({
        source: "map-selection",
      });
    });
  });

  it("create_screen chrome is refused at the schema and never reaches cortex", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "intake_not_implemented" }), {
        status: 400,
      }),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "create_screen",
        arguments: {
          queries: ["111 Rainmaker Cv, Bastrop TX"],
          source: "chrome",
        },
      });
      expect(result.isError).toBe(true);
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toContain("pasted");
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });
});

describe("get_smart_site non-OK wire contract (P-91 build plan 4.1)", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
  });

  const ID = "48021:900099";

  function expectMissShape(
    text: string,
    id: string,
    reason: "parcel_not_found" | "baked_snapshot_not_found",
    parcelExists: boolean | "unmeasured",
  ): void {
    const parsed = JSON.parse(text);
    expect(parsed).toEqual({
      parcels: [],
      notFound: [id],
      reason,
      parcelExists,
    });
  }

  async function callSingle(status: number, body: unknown, id = ID) {
    mockCortexFetch.mockResolvedValue(
      new Response(
        typeof body === "string" ? body : JSON.stringify(body),
        { status },
      ),
    );
    let out: { isError?: boolean; text: string } | null = null;
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: id },
      });
      out = {
        isError: result.isError as boolean | undefined,
        text: (result.content?.[0] as { text: string }).text,
      };
    });
    return out!;
  }

  it("404 parcel_not_found is a declared absence with isError false", async () => {
    const res = await callSingle(404, {
      error: "parcel_not_found",
      message: "No parcel record for this node.",
      parcelNodeId: ID,
      parcelExists: false,
    });
    expect(res.isError).toBe(false);
    expectMissShape(res.text, ID, "parcel_not_found", false);
  });

  it("404 baked_snapshot_not_found carries cortex parcelExists when present", async () => {
    const res = await callSingle(404, {
      error: "baked_snapshot_not_found",
      message: "No baked facet snapshot exists for this parcel node.",
      parcelNodeId: ID,
      parcelExists: true,
    });
    expect(res.isError).toBe(false);
    expectMissShape(res.text, ID, "baked_snapshot_not_found", true);
  });

  it("404 baked_snapshot_not_found from an old cortex is parcelExists unmeasured, never a boolean", async () => {
    const res = await callSingle(404, {
      error: "baked_snapshot_not_found",
      message: "No baked facet snapshot exists for this parcel node.",
      parcelNodeId: ID,
    });
    expect(res.isError).toBe(false);
    expectMissShape(res.text, ID, "baked_snapshot_not_found", "unmeasured");
  });

  it("402 upgrade_required on one id is a refused row with isError false", async () => {
    mockAuth = { ...defaultAuth, email: "free@example.com", accessTier: "free", subscriptionTier: null };
    const res = await callSingle(402, {
      error: "upgrade_required",
      message: "Unlock this property or go Pro to run this report",
      tier: "free",
      property: { parcelNodeId: ID, unlocked: false },
    });
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.text)).toEqual({
      parcels: [],
      notFound: [],
      refused: [{ parcelNodeId: ID, reason: "upgrade_required", reasonDisplayText: FREE_REFUSAL_TEXT, plansUrl: "https://smartsite.cloud/?plans=1" }],
      reasonDisplayText: FREE_REFUSAL_TEXT,
      plansUrl: "https://smartsite.cloud/?plans=1",
    });
    expect(res.text).not.toContain("go Pro");
  });

  it("402 upgrade_required on an array refuses every id", async () => {
    mockAuth = { ...defaultAuth, email: "free@example.com", accessTier: "free", subscriptionTier: null };
    const ids = ["48021:34137", "48021:34169", "48021:34121"];
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "upgrade_required",
          message: "Paid deep access required for this route",
          tier: "free",
        }),
        { status: 402 },
      ),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: ids, depth: "stub" },
      });
      expect(result.isError).toBe(false);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toEqual({
        parcels: [],
        notFound: [],
        refused: ids.map((id) => ({ parcelNodeId: id, reason: "upgrade_required", reasonDisplayText: FREE_REFUSAL_TEXT, plansUrl: "https://smartsite.cloud/?plans=1" })),
        reasonDisplayText: FREE_REFUSAL_TEXT,
        plansUrl: "https://smartsite.cloud/?plans=1",
      });
    });
  });

  it("404 on an array is not rewritten into per-id absences", async () => {
    const ids = ["48021:34137", "48021:900099"];
    const body = {
      error: "baked_snapshot_not_found",
      message: "No baked facet snapshot exists for this parcel node.",
    };
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify(body), { status: 404 }),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: { parcelNodeId: ids, depth: "stub" },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toEqual({
        ...body,
        status: "error",
        reason: "baked_snapshot_not_found",
        upstreamStatus: 404,
      });
      expect(parsed).not.toHaveProperty("notFound");
    });
  });

  it("any other non-OK is declared: upstream keys kept, status error, reason, upstreamStatus (H1)", async () => {
    const res = await callSingle(500, { error: "internal", detail: "pool exhausted" });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.text)).toEqual({
      error: "internal",
      detail: "pool exhausted",
      status: "error",
      reason: "internal",
      upstreamStatus: 500,
    });

    const html = await callSingle(502, "<html>bad gateway</html>");
    expect(html.isError).toBe(true);
    expect(JSON.parse(html.text)).toEqual({
      status: "error",
      reason: "upstream_non_json",
      upstreamStatus: 502,
      brief: "<html>bad gateway</html>",
    });

    const auth = await callSingle(401, { error: "authentication_required" });
    expect(auth.isError).toBe(true);
    expect(JSON.parse(auth.text)).toEqual({
      error: "authentication_required",
      status: "error",
      reason: "authentication_required",
      upstreamStatus: 401,
    });
  });

  it("falsifier: a fixture with reason stripped fails the shape check", () => {
    const stripped = JSON.stringify({
      parcels: [],
      notFound: [ID],
      parcelExists: false,
    });
    expect(() =>
      expectMissShape(stripped, ID, "parcel_not_found", false),
    ).toThrow();
  });
});

describe("run_report honesty stamp only on res.ok (deep dive 4.1 row 4)", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
  });

  it("cortex 402 returns status error with the upstream body and no read stamp", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "upgrade_required",
          message: "Unlock this property or go Pro to run this report",
          tier: "free",
          property: { parcelNodeId: "48021:34137", unlocked: false },
        }),
        { status: 402 },
      ),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "run_report",
        arguments: { parcelNodeId: "48021:34137" },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed.status).toBe("error");
      expect(parsed.reason).toBe("upgrade_required");
      expect(parsed.upstreamStatus).toBe(402);
      expect(parsed.error).toBe("upgrade_required");
      expect(parsed.tier).toBe("free");
      expect(parsed).not.toHaveProperty("reportKind");
      expect(parsed).not.toHaveProperty("reportReadMode");
      expect(parsed).not.toHaveProperty("async");
    });
  });

  it("cortex 404 returns status error and no read stamp", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "baked_snapshot_not_found",
          message: "No baked facet snapshot exists for this parcel node.",
          parcelNodeId: "48021:900099",
        }),
        { status: 404 },
      ),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "run_report",
        arguments: { parcelNodeId: "48021:900099" },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toEqual({
        status: "error",
        reason: "baked_snapshot_not_found",
        upstreamStatus: 404,
        error: "baked_snapshot_not_found",
        message: "No baked facet snapshot exists for this parcel node.",
        parcelNodeId: "48021:900099",
      });
    });
  });

  it("non-JSON non-OK body lands under brief with status error", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response("upstream unavailable", { status: 502 }),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "run_report",
        arguments: { parcelNodeId: "48021:34137" },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(parsed).toEqual({
        status: "error",
        reason: "upstream_non_json",
        upstreamStatus: 502,
        brief: "upstream unavailable",
      });
    });
  });
});

describe("schemas as types (P-91 S2 item 5)", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
  });

  function propertySchema(
    tools: Array<{ name: string; inputSchema: unknown }>,
    tool: string,
    prop: string,
  ): Record<string, unknown> | undefined {
    const found = tools.find((t) => t.name === tool);
    const props = (found?.inputSchema as { properties?: Record<string, Record<string, unknown>> })
      ?.properties;
    return props?.[prop];
  }

  it("tools/list publishes the enums", async () => {
    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      expect(propertySchema(tools, "create_screen", "source")?.enum).toEqual([
        "pasted",
        "map-selection",
      ]);
      expect(propertySchema(tools, "add_to_screen", "source")?.enum).toEqual([
        "walk",
        "saved",
        "pasted",
      ]);
      expect(propertySchema(tools, "save_property", "status")?.enum).toEqual([
        "New",
        "Watching",
        "Chasing",
        "Passed",
      ]);
      expect(propertySchema(tools, "set_property_status", "status")?.enum).toEqual([
        "New",
        "Watching",
        "Chasing",
        "Passed",
      ]);
      const saveRequired = (tools.find((t) => t.name === "save_property")?.inputSchema as {
        required?: string[];
      }).required;
      expect(saveRequired).not.toContain("status");
    });
  });

  it("add_to_screen source outside walk|saved|pasted is refused at the schema", async () => {
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "add_to_screen",
        arguments: { screenId: "scr-1", parcelNodeId: "48021:34137", source: "chrome" },
      });
      expect(result.isError).toBe(true);
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("save_property lowercase status is refused at the schema; omitted status passes", async () => {
    await withTestClient(async (client) => {
      const refused = await client.callTool({
        name: "save_property",
        arguments: { parcelNodeId: "48021:34137", status: "watching" },
      });
      expect(refused.isError).toBe(true);
      expect(mockCortexFetch).not.toHaveBeenCalled();

      const ok = await client.callTool({
        name: "save_property",
        arguments: { parcelNodeId: "48021:34137", note: "keep" },
      });
      expect(ok.isError).toBe(false);
      expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    });
  });

  it("set_property_status outside the four statuses is refused at the schema", async () => {
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "set_property_status",
        arguments: { parcelNodeId: "48021:34137", status: "Closed" },
      });
      expect(result.isError).toBe(true);
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });
});

describe("find_parcel hits carry parcel records only (P-91 QA 2026-08-30 D1)", () => {
  const live = JSON.stringify({
    hits: [
      { parcelNodeId: "48021:8720522", situsAddress: "111 RAINMAKER CV, BASTROP, TX 78602", countyFips: "48021", source: "parcel-situs" },
      { parcelNodeId: null, label: "111 Rainmaker Cv, Bastrop, TX 78602", countyFips: "48021", latitude: 30.1, longitude: -97.3, source: "address-point" },
    ],
  });

  it("drops the null-id address point when a parcel hit exists", () => {
    const out = JSON.parse(splitFindParcelHits(live)) as { hits: Array<{ parcelNodeId: unknown }>; located?: unknown };
    expect(out.hits).toHaveLength(1);
    expect(out.hits[0]?.parcelNodeId).toBe("48021:8720522");
    expect(out.located).toBeUndefined();
    for (const hit of out.hits) expect(typeof hit.parcelNodeId).toBe("string");
  });

  it("moves address points to located, typed and without a parcel id, when nothing binds", () => {
    const miss = JSON.stringify({
      hits: [
        { parcelNodeId: null, label: "9999 Nowhere Ln, Bastrop, TX", countyFips: "48021", latitude: 30.2, longitude: -97.4, source: "address-point" },
      ],
    });
    const out = JSON.parse(splitFindParcelHits(miss)) as {
      hits: unknown[];
      located?: Array<Record<string, unknown>>;
      missClass?: string;
    };
    expect(out.hits).toEqual([]);
    expect(out.located).toHaveLength(1);
    expect(out.located?.[0]).not.toHaveProperty("parcelNodeId");
    expect(out.located?.[0]).toMatchObject({ latitude: 30.2, longitude: -97.4, source: "address-point" });
    expect(out.missClass).toBe("located-unbound");
  });

  it("keeps a cortex missClass and passes non-JSON through", () => {
    const budget = JSON.stringify({ hits: [], missClass: "situs-search-budget" });
    expect(JSON.parse(splitFindParcelHits(budget))).toEqual({
      hits: [],
      missClass: "situs-search-budget",
    });
    expect(splitFindParcelHits("<html>500</html>")).toBe("<html>500</html>");
  });

  /**
   * P-107 (OPS-16 A-072). find_parcel used to collapse "outside Smart
   * Site's coverage" (e.g. Phoenix, AZ) and "in coverage, nothing on file"
   * into the same bare no-hit. searchPlaceByPrefix fires missClass
   * out_of_coverage BEFORE the store is ever searched, so there is never a
   * located row alongside it (the address-point ladder never ran); here we
   * only need to prove splitFindParcelHits enriches it with
   * missClassDisplayText and agentGuidance, and leaves no-hit /
   * located-unbound exactly as they were.
   */
  it("enriches out_of_coverage with missClassDisplayText and agentGuidance naming what is covered", () => {
    const outOfCoverage = JSON.stringify({
      hits: [],
      missClass: "out_of_coverage",
      outOfCoverageState: "AZ",
    });
    const out = JSON.parse(splitFindParcelHits(outOfCoverage)) as {
      hits: unknown[];
      missClass: string;
      outOfCoverageState: string;
      missClassDisplayText: string;
      agentGuidance: string;
      located?: unknown;
    };
    expect(out.hits).toEqual([]);
    expect(out.missClass).toBe("out_of_coverage");
    expect(out.outOfCoverageState).toBe("AZ");
    expect(out.located).toBeUndefined();
    expect(out.missClassDisplayText.length).toBeGreaterThan(0);
    expect(out.missClassDisplayText).not.toBe("out_of_coverage");
    expect(out.agentGuidance.toLowerCase()).toContain("texas");
    expect(out.agentGuidance).toContain("AZ");
  });

  it("does not attach missClassDisplayText or agentGuidance to no-hit or located-unbound (unenriched, as always)", () => {
    const noHit = JSON.parse(
      splitFindParcelHits(JSON.stringify({ hits: [], missClass: "no-hit" })),
    ) as Record<string, unknown>;
    expect(noHit.missClassDisplayText).toBeUndefined();
    expect(noHit.agentGuidance).toBeUndefined();

    const locatedUnbound = JSON.parse(
      splitFindParcelHits(
        JSON.stringify({
          hits: [
            {
              parcelNodeId: null,
              label: "9999 Nowhere Ln, Bastrop, TX",
              source: "address-point",
            },
          ],
        }),
      ),
    ) as Record<string, unknown>;
    expect(locatedUnbound.missClass).toBe("located-unbound");
    expect(locatedUnbound.missClassDisplayText).toBeUndefined();
    expect(locatedUnbound.agentGuidance).toBeUndefined();
  });
});

/**
 * P-91 v3 Q1. find_parcel gains `near` and `street`, both consuming the
 * cortex radius-search / street-search routes. The load-bearing distinction
 * this whole card turns on: a 422 serve_refused is a DECLARED REFUSAL
 * (status "refused", reason the code, reasonDisplayText the human word),
 * never folded into the generic H1 upstream-error envelope; a 400 is a
 * caller bug and does fold into it; and cap/received/truncated (radiusFt
 * too, for near) reach the caller unmodified on a 200.
 */
describe("find_parcel near/street (P-91 v3 Q1)", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
    mockLoadCortexConfig.mockReturnValue(CORTEX_TEST_CONFIG);
  });

  function callResponses(
    ...bodies: Array<{ status: number; body: unknown }>
  ): void {
    for (const { status, body } of bodies) {
      mockCortexFetch.mockResolvedValueOnce(
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
        }),
      );
    }
  }

  async function callFindParcel(args: Record<string, unknown>) {
    let out: { isError?: boolean; text: string } | null = null;
    await withTestClient(async (client) => {
      const result = await client.callTool({ name: "find_parcel", arguments: args });
      out = {
        isError: result.isError as boolean | undefined,
        text: (result.content?.[0] as { text: string }).text,
      };
    });
    return out!;
  }

  const RADIUS_HITS_BODY = {
    cap: 10,
    received: 2,
    truncated: false,
    radiusFt: 1000,
    hits: [
      { parcelNodeId: "48021:1", situsAddress: "1 PINE ST", countyFips: "48021", distanceFt: 12 },
      { parcelNodeId: "48021:2", situsAddress: "2 PINE ST", countyFips: "48021", distanceFt: 40 },
    ],
  };

  it("near with a free-text address: geocodes via place/resolve, then radius-searches, passing cap/received/truncated/radiusFt/hits through verbatim", async () => {
    callResponses(
      { status: 200, body: { placeKey: "coord:30.1:-97.3", geocode: { lat: 30.1, lng: -97.3, city: "Bastrop", state: "TX", confidence: "high" } } },
      { status: 200, body: RADIUS_HITS_BODY },
    );
    const res = await callFindParcel({ near: { query: "123 Main St, Bastrop TX", radiusFt: 1000, cap: 10 } });
    expect(res.isError).toBe(false);
    const parsed = JSON.parse(res.text) as Record<string, unknown>;
    expect(parsed.hits).toEqual(RADIUS_HITS_BODY.hits);
    expect(parsed.cap).toBe(RADIUS_HITS_BODY.cap);
    expect(parsed.cardContract).toBe("screen-board");
    expect(mockCortexFetch).toHaveBeenCalledTimes(2);
    const [firstCall, secondCall] = mockCortexFetch.mock.calls as Array<
      [unknown, string, RequestInit & { userId?: string }]
    >;
    expect(firstCall[1]).toBe("/api/brokerage/v1/place/resolve");
    expect(firstCall[2]?.method).toBe("POST");
    expect(JSON.parse(String(firstCall[2]?.body))).toEqual({ address: "123 Main St, Bastrop TX" });
    expect(secondCall[1]).toContain("/api/brokerage/v1/place/radius-search?");
    const qs = new URLSearchParams(secondCall[1].split("?")[1]);
    expect(qs.get("lat")).toBe("30.1");
    expect(qs.get("lng")).toBe("-97.3");
    expect(qs.get("radiusFt")).toBe("1000");
    expect(qs.get("cap")).toBe("10");
  });

  it("near with a parcel node id: reads the same facets route M-1's anchor reads, never place/resolve", async () => {
    callResponses(
      { status: 200, body: { cityLimitsFact: { queryPoint: { longitude: -97.35, latitude: 30.15 } } } },
      { status: 200, body: { ...RADIUS_HITS_BODY, received: 1, hits: [RADIUS_HITS_BODY.hits[0]] } },
    );
    const res = await callFindParcel({ near: { query: "48021:34137", radiusFt: 500 } });
    expect(res.isError).toBe(false);
    expect(mockCortexFetch).toHaveBeenCalledTimes(2);
    const [firstCall, secondCall] = mockCortexFetch.mock.calls as Array<[unknown, string]>;
    expect(firstCall[1]).toBe("/api/brokerage/v1/place/node/48021%3A34137/facets");
    const qs = new URLSearchParams(secondCall[1].split("?")[1]);
    expect(qs.get("lat")).toBe("30.15");
    expect(qs.get("lng")).toBe("-97.35");
  });

  it("near: an upstream failure on the centre-point read (facets 502) is the ordinary H1 declared error, radius-search never called", async () => {
    callResponses({ status: 502, body: "<html>bad gateway</html>" });
    const res = await callFindParcel({ near: { query: "48021:34137", radiusFt: 500 } });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.text)).toEqual({
      status: "error",
      reason: "upstream_non_json",
      upstreamStatus: 502,
      brief: "<html>bad gateway</html>",
    });
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
  });

  it("near: a parcel with no centre point on file (facets 200, no cityLimitsFact) is a declared refusal, not an error, radius-search never called", async () => {
    callResponses({ status: 200, body: { someOtherField: true } });
    const res = await callFindParcel({ near: { query: "48021:34137", radiusFt: 500 } });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expect(parsed).toMatchObject({
      status: "refused",
      reason: "near_center_absent",
      parcelNodeId: "48021:34137",
    });
    expect(parsed.anchorRead).toMatchObject({ status: "absent", reason: "city_limits_fact_absent" });
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
  });

  it("near: place/resolve's own geocode_miss 422 is the ordinary H1 declared error (status error), NOT a place-search refusal — that shape is reserved for radius-search/street-search's five codes", async () => {
    callResponses({
      status: 422,
      body: { errorClass: "geocode_miss", error: "geocode_miss", message: "Could not geocode the provided address" },
    });
    const res = await callFindParcel({ near: { query: "not a real address at all", radiusFt: 500 } });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expect(parsed.status).toBe("error");
    expect(parsed).not.toHaveProperty("reasonDisplayText");
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
  });

  it("near: radius-search's 422 radius_unbounded is a DECLARED REFUSAL (status refused, reasonDisplayText present), never folded into the generic upstream-error envelope", async () => {
    callResponses(
      { status: 200, body: { geocode: { lat: 30.1, lng: -97.3 } } },
      {
        status: 422,
        body: {
          error: "radius_unbounded",
          errorClass: "serve_refused",
          message: "Candidate set exceeded 2000. Refusing rather than returning a silently short neighbourhood.",
        },
      },
    );
    const res = await callFindParcel({ near: { query: "123 Main St", radiusFt: 5000 } });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expect(parsed.status).toBe("refused");
    expect(parsed.reason).toBe("radius_unbounded");
    expect(parsed.message).toContain("Candidate set exceeded 2000");
    expect(typeof parsed.reasonDisplayText).toBe("string");
    expect(parsed.reasonDisplayText.length).toBeGreaterThan(0);
    // Never the upstream-error shape.
    expect(parsed).not.toHaveProperty("upstreamStatus");
  });

  it("near: radius-search's 400 (a caller bug) is the ordinary H1 declared error", async () => {
    callResponses(
      { status: 200, body: { geocode: { lat: 30.1, lng: -97.3 } } },
      {
        status: 400,
        body: { error: "invalid_request", errorClass: "validation_error", message: "radiusFt max 5280" },
      },
    );
    const res = await callFindParcel({ near: { query: "123 Main St", radiusFt: 999999 } });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expect(parsed.status).toBe("error");
    expect(parsed.reason).toBe("invalid_request");
    expect(parsed.upstreamStatus).toBe(400);
  });

  it("street: success passes cap/received/truncated/hits through verbatim, q/cap/countyFips reach the query string", async () => {
    const streetBody = { cap: 25, received: 3, truncated: true, hits: [{ parcelNodeId: "48021:9", situsAddress: "9 PINE ST", countyFips: "48021" }] };
    callResponses({ status: 200, body: streetBody });
    const res = await callFindParcel({ street: { query: "Pine St", cap: 25, countyFips: "48021" } });
    expect(res.isError).toBe(false);
    const parsed = JSON.parse(res.text) as Record<string, unknown>;
    expect(parsed.hits).toEqual(streetBody.hits);
    expect(parsed.truncated).toBe(true);
    expect(parsed.cardContract).toBe("single-parcel");
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    const [call] = mockCortexFetch.mock.calls as Array<[unknown, string]>;
    const qs = new URLSearchParams(call[1].split("?")[1]);
    expect(qs.get("q")).toBe("Pine St");
    expect(qs.get("cap")).toBe("25");
    expect(qs.get("countyFips")).toBe("48021");
  });

  it("street: bare_street_unbounded is a DECLARED REFUSAL, never an error", async () => {
    callResponses({
      status: 422,
      body: {
        error: "bare_street_unbounded",
        errorClass: "serve_refused",
        message: "Bare street search requires a city, ZIP, or countyFips. Refusing an unbounded contains.",
      },
    });
    const res = await callFindParcel({ street: { query: "Pine St" } });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expect(parsed.status).toBe("refused");
    expect(parsed.reason).toBe("bare_street_unbounded");
    expect(typeof parsed.reasonDisplayText).toBe("string");
  });

  it("street: bare_street_not_a_street is a DECLARED REFUSAL, never an error", async () => {
    callResponses({
      status: 422,
      body: {
        error: "bare_street_not_a_street",
        errorClass: "serve_refused",
        message: "q is not a bare street. A house-number-prefixed query belongs on situs-search.",
      },
    });
    const res = await callFindParcel({ street: { query: "908 Pine St", countyFips: "48021" } });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    // `reason` alone is not meaning-shaped here: declareUpstreamNonOk's
    // fold-through would ALSO set reason to body.error when body.reason is
    // absent (see declareUpstreamNonOk's `nonEmptyString(rest.error)`
    // branch), so a reason-only check cannot tell the two paths apart —
    // caught by literally running this exact mutation. `status` and
    // `reasonDisplayText` are what only the correct path produces.
    expect(parsed.status).toBe("refused");
    expect(parsed.reason).toBe("bare_street_not_a_street");
    expect(typeof parsed.reasonDisplayText).toBe("string");
    expect(parsed.reasonDisplayText.length).toBeGreaterThan(0);
  });

  it("street: a 400 is the ordinary H1 declared error", async () => {
    callResponses({
      status: 400,
      body: { error: "invalid_request", errorClass: "validation_error", message: "countyFips must be 5 digits" },
    });
    const res = await callFindParcel({ street: { query: "Pine St", countyFips: "48021" } });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expect(parsed.status).toBe("error");
    expect(parsed.upstreamStatus).toBe(400);
  });

  it("mode missing: no query, near, or street is a declared refusal, zero cortex calls", async () => {
    const res = await callFindParcel({});
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.text)).toEqual({
      status: "refused",
      reason: "find_parcel_mode_missing",
      message: "Provide one of query, near, or street.",
    });
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("mode ambiguous: more than one of query/near/street is a declared refusal, zero cortex calls", async () => {
    const combos: Array<Record<string, unknown>> = [
      { query: "908 Pine", near: { query: "908 Pine", radiusFt: 500 } },
      { query: "908 Pine", street: { query: "Pine St" } },
      { near: { query: "908 Pine", radiusFt: 500 }, street: { query: "Pine St" } },
    ];
    for (const args of combos) {
      const res = await callFindParcel(args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(JSON.parse(res.text)).toEqual({
        status: "refused",
        reason: "find_parcel_mode_ambiguous",
        message: "Provide exactly one of query, near, or street, not more than one.",
      });
    }
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("near/street reject an unrecognised key at the schema, before any cortex call (strict object)", async () => {
    const res = await callFindParcel({ near: { query: "908 Pine", radiusFt: 500, bogus: true } });
    expect(res.isError).toBe(true);
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("near.cap and street.cap above the local max (50) are rejected at the schema, before any cortex call", async () => {
    const overCap = await callFindParcel({ near: { query: "908 Pine", radiusFt: 500, cap: 51 } });
    expect(overCap.isError).toBe(true);
    const overCapStreet = await callFindParcel({ street: { query: "Pine St", cap: 51 } });
    expect(overCapStreet.isError).toBe(true);
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("near.radiusFt carries NO local bound: an absurdly large value still reaches cortex rather than being schema-rejected, so radius_exceeds_max stays reachable through this tool", async () => {
    callResponses(
      { status: 200, body: { geocode: { lat: 30.1, lng: -97.3 } } },
      {
        status: 422,
        body: {
          error: "radius_exceeds_max",
          errorClass: "serve_refused",
          message: "radiusFt 999999999 exceeds the stated max",
        },
      },
    );
    const res = await callFindParcel({ near: { query: "123 Main St", radiusFt: 999999999 } });
    expect(mockCortexFetch).toHaveBeenCalledTimes(2);
    const parsed = JSON.parse(res.text);
    expect(parsed.status).toBe("refused");
    expect(parsed.reason).toBe("radius_exceeds_max");
  });

  it("plain query is unaffected: still hits situs-search and still splits address-point hits (regression)", async () => {
    callResponses({
      status: 200,
      body: {
        hits: [
          { parcelNodeId: "48021:8720522", situsAddress: "111 RAINMAKER CV", countyFips: "48021", source: "parcel-situs" },
          { parcelNodeId: null, label: "9999 Nowhere Ln", countyFips: "48021", latitude: 30.2, longitude: -97.4, source: "address-point" },
        ],
      },
    });
    const res = await callFindParcel({ query: "908 Pine" });
    expect(res.isError).toBe(false);
    const parsed = JSON.parse(res.text);
    expect(parsed.hits).toHaveLength(1);
    expect(parsed.hits[0].parcelNodeId).toBe("48021:8720522");
    const [call] = mockCortexFetch.mock.calls as Array<[unknown, string]>;
    expect(call[1]).toContain("/api/brokerage/v1/place/situs-search?q=");
  });
});

/**
 * H2 (measured 2026-08-30): a node body averages 4,711 chars (largest 5,549);
 * a 50-id node batch is about 235,000 chars, past the roughly 150,000 at which
 * the host writes the result to a file and hands the panel a pointer. Node
 * arrays cap at 25; stub keeps 50. The schema cannot express a depth-dependent
 * cap, so the array stays max(50) and the node rule lives in the handler.
 */
describe("H2: node-depth array cap 25", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ parcels: [], notFound: [] }), { status: 200 }),
    );
  });

  const idsOf = (n: number) => Array.from({ length: n }, (_, i) => `48021:${20000 + i}`);

  async function call(parcelNodeId: string[], depth?: "stub" | "node") {
    let out: { isError?: boolean; text: string } | null = null;
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "get_smart_site",
        arguments: depth ? { parcelNodeId, depth } : { parcelNodeId },
      });
      out = {
        isError: result.isError as boolean | undefined,
        text: (result.content?.[0] as { text: string }).text,
      };
    });
    return out!;
  }

  /* M-4: a node array now issues the brief AND up to ANCHOR_BATCH_READ_CAP
   * facets reads, so counting every cortex call no longer measures "one brief
   * went out". Split by path: the brief count is the H2 assertion, the facets
   * count is the anchor fan, and each is asserted against its own bound. */
  const BRIEF_PATH = "/api/property-explorer/v1/research/brief";
  function callsTo(path: string): unknown[][] {
    return mockCortexFetch.mock.calls.filter((c) => String(c[1]).startsWith(path));
  }
  function briefCalls(): unknown[][] {
    return callsTo(BRIEF_PATH);
  }
  function facetsCalls(): unknown[][] {
    return callsTo("/api/brokerage/v1/place/node/");
  }

  function cortexBodySent(): Record<string, unknown> {
    const init = briefCalls()[0]?.[2] as { body?: string } | undefined;
    return JSON.parse(init?.body ?? "{}");
  }

  it("26 ids at depth node refuse with parcel_batch_cap, cap 25, depth node, and never reach cortex", async () => {
    const res = await call(idsOf(26), "node");
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.text)).toEqual({
      status: "refused",
      reason: "parcel_batch_cap",
      cap: 25,
      received: 26,
      depth: "node",
    });
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("25 ids at depth node pass to cortex with depth node", async () => {
    const res = await call(idsOf(25), "node");
    expect(res.isError).toBe(false);
    expect(briefCalls()).toHaveLength(1);
    expect(cortexBodySent()).toMatchObject({ depth: "node" });
    expect((cortexBodySent().parcelNodeId as string[]).length).toBe(25);
  });

  it("a 25 id node array fans anchors to the cap and declares the truncation", async () => {
    const res = await call(idsOf(25), "node");
    expect(facetsCalls()).toHaveLength(ANCHOR_BATCH_READ_CAP);
    expect(JSON.parse(res.text).anchorBatch).toEqual({
      cap: ANCHOR_BATCH_READ_CAP,
      received: 25,
      attempted: ANCHOR_BATCH_READ_CAP,
      notAttempted: 25 - ANCHOR_BATCH_READ_CAP,
      reason: "anchor_read_batch_cap",
    });
  });

  it("a stub array reads no facets at any length, and declares why", async () => {
    const res = await call(idsOf(50), "stub");
    expect(facetsCalls()).toHaveLength(0);
    expect(JSON.parse(res.text).anchorRead).toEqual({
      status: "skipped",
      reason: "anchor_read_stub_depth",
    });
    expect(JSON.parse(res.text)).not.toHaveProperty("anchorBatch");
  });

  it("26 ids at depth stub pass to cortex", async () => {
    const res = await call(idsOf(26), "stub");
    expect(res.isError).toBe(false);
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    expect(briefCalls()).toHaveLength(1);
    expect((cortexBodySent().parcelNodeId as string[]).length).toBe(26);
  });

  it("26 ids with no depth (array default is stub) pass to cortex without a depth key", async () => {
    const res = await call(idsOf(26));
    expect(res.isError).toBe(false);
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    expect(cortexBodySent()).not.toHaveProperty("depth");
  });

  it("50 ids at depth stub pass to cortex", async () => {
    const res = await call(idsOf(50), "stub");
    expect(res.isError).toBe(false);
    expect(mockCortexFetch).toHaveBeenCalledTimes(1);
    expect((cortexBodySent().parcelNodeId as string[]).length).toBe(50);
  });

  it("51 ids at any depth refuse at the published schema (max 50) before the handler", async () => {
    for (const depth of ["node", "stub", undefined] as const) {
      const res = await call(idsOf(51), depth);
      expect(res.isError, `depth ${depth}`).toBe(true);
      expect(res.text, `depth ${depth}`).toContain("50");
      expect(res.text, `depth ${depth}`).not.toContain("parcel_batch_cap");
    }
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });
});

describe("H1 wire half: every non-OK or refused body carries a machine-readable status and reason", () => {
  const originalHauskaUrl = process.env.HAUSKA_MCP_BASE_URL;

  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
    delete process.env.HAUSKA_MCP_BASE_URL;
  });

  afterEach(() => {
    if (originalHauskaUrl === undefined) delete process.env.HAUSKA_MCP_BASE_URL;
    else process.env.HAUSKA_MCP_BASE_URL = originalHauskaUrl;
    vi.restoreAllMocks();
  });

  /** Meaning-shaped: status and reason are both non-empty strings. */
  function expectDeclared(parsed: unknown): void {
    const rec = parsed as Record<string, unknown>;
    expect(typeof rec.status, "status is a string").toBe("string");
    expect((rec.status as string).length, "status non-empty").toBeGreaterThan(0);
    expect(typeof rec.reason, "reason is a string").toBe("string");
    expect((rec.reason as string).length, "reason non-empty").toBeGreaterThan(0);
  }

  async function callRaw(name: string, args: Record<string, unknown>) {
    let out: { isError?: boolean; text: string } | null = null;
    await withTestClient(async (client) => {
      const result = await client.callTool({ name, arguments: args });
      out = {
        isError: result.isError as boolean | undefined,
        text: (result.content?.[0] as { text: string }).text,
      };
    });
    return out!;
  }

  it("falsifier: expectDeclared rejects a body missing status, missing reason, or carrying an empty one", () => {
    expect(() => expectDeclared({ status: "error" })).toThrow();
    expect(() => expectDeclared({ reason: "x" })).toThrow();
    expect(() => expectDeclared({ status: "", reason: "x" })).toThrow();
    expect(() => expectDeclared({ status: "error", reason: "" })).toThrow();
    expect(() => expectDeclared({ status: "error", reason: 7 })).toThrow();
    expect(() => expectDeclared({ status: "error", reason: "x" })).not.toThrow();
  });

  it("not_implemented (hop1, subgraph) carries reason depth_not_implemented", async () => {
    for (const depth of ["hop1", "subgraph"]) {
      const res = await callRaw("get_smart_site", { parcelNodeId: "48021:34137", depth });
      expect(res.isError).toBe(true);
      const parsed = JSON.parse(res.text);
      expectDeclared(parsed);
      expect(parsed).toEqual({ status: "not_implemented", reason: "depth_not_implemented", depth });
    }
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("the batch-cap refuse carries status, reason, cap, received, depth", async () => {
    const res = await callRaw("get_smart_site", {
      parcelNodeId: Array.from({ length: 26 }, (_, i) => `48021:${30000 + i}`),
      depth: "node",
    });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expectDeclared(parsed);
    expect(parsed).toMatchObject({
      status: "refused",
      reason: "parcel_batch_cap",
      cap: 25,
      received: 26,
      depth: "node",
    });
  });

  it("list_my_properties screenId refuse carries status refused and reason screen_id_not_accepted", async () => {
    const res = await callRaw("list_my_properties", { screenId: "x" });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expectDeclared(parsed);
    expect(parsed).toEqual({
      status: "refused",
      reason: "screen_id_not_accepted",
      error: "screen_id_not_accepted",
    });
  });

  it("degradedResult: cortex not configured carries status degraded and reason cortex_not_configured", async () => {
    mockLoadCortexConfig.mockReturnValueOnce(null);
    const res = await callRaw("find_parcel", { query: "908 Pine" });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expectDeclared(parsed);
    expect(parsed).toMatchObject({ status: "degraded", reason: "cortex_not_configured" });
    expect(typeof parsed.message).toBe("string");
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  it("upgradeRequiredResult carries status upgrade_required and a gate reason", async () => {
    mockAuth = { ...defaultAuth, accessTier: "free", subscriptionTier: null };
    const report = JSON.parse((await callRaw("run_report", { parcelNodeId: "48021:34137" })).text);
    expectDeclared(report);
    expect(report).toMatchObject({ status: "upgrade_required", reason: "property_export" });
    // P-110: export_instrument is live again and reaches the Studio gate
    // exactly like run_report above (readiness no longer short-circuits it).
    const studio = JSON.parse(
      (await callRaw("export_instrument", { parcelNodeId: "48021:34137", kind: "siteplan" })).text,
    );
    expectDeclared(studio);
    expect(studio).toMatchObject({ status: "upgrade_required", reason: "studio_report" });
    expect(mockCortexFetch).not.toHaveBeenCalled();
  });

  /** Every cortex-backed tool with legal arguments. */
  const CORTEX_CALLS: Array<[string, Record<string, unknown>]> = [
    ["find_parcel", { query: "908 Pine" }],
    // P-91 v3 Q1: both new find_parcel modes fail on their FIRST cortex
    // call under a uniform non-OK mock (near's centre-point read for a
    // parcel-node-id query; street's single street-search call), so both
    // conform to the default expectedCortexCalls of 1 below.
    ["find_parcel", { near: { query: "48021:34137", radiusFt: 500 } }],
    ["find_parcel", { street: { query: "Pine St", countyFips: "48021" } }],
    ["get_smart_site", { parcelNodeId: "48021:34137" }],
    ["get_smart_site", { parcelNodeId: ["48021:34137", "48021:34169"], depth: "stub" }],
    ["list_my_properties", {}],
    ["run_report", { parcelNodeId: "48021:34137" }],
    ["create_screen", { queries: ["111 Rainmaker Cv"], source: "pasted" }],
    ["add_to_screen", { screenId: "scr-1", parcelNodeId: "48021:34137", source: "walk" }],
    ["list_screens", {}],
    ["list_screens", { screenId: "scr-1" }],
    ["save_property", { parcelNodeId: "48021:34137", status: "Watching" }],
    ["set_property_status", { parcelNodeId: "48021:34137", status: "Passed" }],
  ];

  /**
   * P-91 v3 M-1: a single-id node get_smart_site issues a second, concurrent
   * cortex call for the parcel anchor. Every other entry still reaches cortex
   * exactly once, which is what this count is guarding.
   */
  function expectedCortexCalls(
    name: string,
    args: Record<string, unknown>,
  ): number {
    return name === "get_smart_site" && typeof args.parcelNodeId === "string"
      ? 2
      : 1;
  }

  it("an opaque (HTML) upstream non-OK is wrapped as upstream_non_json with the HTTP status, on every cortex-backed tool", async () => {
    for (const [name, args] of CORTEX_CALLS) {
      mockCortexFetch.mockReset();
      mockCortexFetch.mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));
      const res = await callRaw(name, args);
      expect(res.isError, `${name} isError`).toBe(true);
      const parsed = JSON.parse(res.text);
      expectDeclared(parsed);
      expect(parsed, name).toEqual({
        status: "error",
        reason: "upstream_non_json",
        upstreamStatus: 502,
        brief: "<html>bad gateway</html>",
      });
      expect(mockCortexFetch, `${name} reached cortex`).toHaveBeenCalledTimes(
        expectedCortexCalls(name, args),
      );
    }
  });

  it("a JSON upstream non-OK keeps its keys and gains status error, reason from error, and the HTTP status, on every cortex-backed tool", async () => {
    for (const [name, args] of CORTEX_CALLS) {
      mockCortexFetch.mockReset();
      mockCortexFetch.mockResolvedValue(
        new Response(JSON.stringify({ error: "internal", detail: "pool exhausted" }), {
          status: 500,
        }),
      );
      const res = await callRaw(name, args);
      expect(res.isError, `${name} isError`).toBe(true);
      const parsed = JSON.parse(res.text);
      expectDeclared(parsed);
      expect(parsed, name).toEqual({
        error: "internal",
        detail: "pool exhausted",
        status: "error",
        reason: "internal",
        upstreamStatus: 500,
      });
    }
  });

  it("meaning check: upstreamStatus in the body agrees with the HTTP status the mock served", async () => {
    for (const status of [400, 403, 409, 429, 503]) {
      mockCortexFetch.mockReset();
      mockCortexFetch.mockResolvedValue(new Response("nope", { status }));
      const parsed = JSON.parse(
        (await callRaw("create_screen", { queries: ["x"], source: "pasted" })).text,
      );
      expect(parsed.upstreamStatus).toBe(status);
    }
  });

  it("an upstream JSON body with its own status and reason: status moves to upstreamBodyStatus, reason is kept", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ status: "queued", reason: "rate_limited" }), { status: 429 }),
    );
    const parsed = JSON.parse((await callRaw("list_screens", {})).text);
    expect(parsed).toEqual({
      status: "error",
      reason: "rate_limited",
      upstreamStatus: 429,
      upstreamBodyStatus: "queued",
    });
  });

  it("list_my_properties: a 200 that is not JSON is declared upstream_non_json with upstreamStatus 200, isError true", async () => {
    mockCortexFetch.mockResolvedValue(new Response("<html>login</html>", { status: 200 }));
    const res = await callRaw("list_my_properties", {});
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.text)).toEqual({
      status: "error",
      reason: "upstream_non_json",
      upstreamStatus: 200,
      brief: "<html>login</html>",
    });
  });

  it("OK bodies are untouched: a 200 JSON pass-through gains no status or reason", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ id: "scr-1", rows: [] }), { status: 200 }),
    );
    const res = await callRaw("list_screens", { screenId: "scr-1" });
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.text)).toMatchObject({
      id: "scr-1",
      rows: [],
      cardContract: "screen-board",
    });
  });

  // P-110. Was: "a Hauska non-OK pass-through is declared", exercised
  // against a MOCK of POST /tools/export_instrument, a route that exists in
  // no server; the fixture was the only thing keeping that contract looking
  // real. The tool is live again against the real two-hop contract, but
  // "brief" still has no upstream counterpart, so its declared body is
  // kind_not_available and no upstream is reached at all.
  it("export_instrument: the hidden alias dossier reaches the declared degraded body, never a bare error", async () => {
    process.env.HAUSKA_MCP_BASE_URL = "https://hauska-mcp.test";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => {
        throw new Error("unexpected fetch");
      });
    const res = await callRaw("export_instrument", { parcelNodeId: "48021:34137", kind: "dossier" });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expectDeclared(parsed);
    expect(parsed).toMatchObject({ tool: "export_instrument" });
    expect(fetchSpy).toHaveBeenCalled();
  });

  // P-110: a real kind, reachable Hauska, both hops succeed — proving the
  // full case-handler wiring (Studio gate cleared, real MCP JSON-RPC
  // handshake, both hops attempted, download payload returned unwrapped by
  // ensureDeclaredError) through the public MCP surface, not just
  // executeExportInstrument in isolation (covered separately, including the
  // refresh-error and thrown-error paths, in export-degraded.fixture.test.ts).
  it("export_instrument: a live two-hop call reaches Hauska through global fetch", async () => {
    process.env.HAUSKA_MCP_BASE_URL = "https://hauska-mcp.test";
    let call = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      call += 1;
      // executeExportInstrument health-probes GET .../health before ever
      // speaking JSON-RPC (unchanged pre-existing behavior) — answer that
      // separately from the POST /mcp JSON-RPC body below.
      if (!init?.body) {
        expect(String(input)).toContain("/health");
        return new Response("", { status: 200 });
      }
      const body = JSON.parse(String((init as { body?: string } | undefined)?.body ?? "{}"));
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }),
          { status: 200, headers: { "mcp-session-id": "sess-1" } },
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      // P-110 LIVE BUG (2026-09-04, real hauska-mcp-server): download_
      // parcel_site_plan_export rejected a call with no `format` (MCP
      // error -32602, "Required" at ["format"]) — refresh had succeeded
      // WITHOUT it. Enforce the same required-field strictness here so
      // this integration test — not just the unit-level one in
      // export-degraded.fixture.test.ts — would fail if that regresses.
      if (body.method === "tools/call" && body.params?.name?.startsWith("refresh_")) {
        expect(body.params.arguments).toEqual({
          parcel_node_id: "48021:34137",
          format: "glb",
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] },
          }),
          { status: 200 },
        );
      }
      if (body.method === "tools/call" && body.params?.name?.startsWith("download_")) {
        if (!body.params.arguments?.format) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              error: {
                code: -32602,
                message:
                  'Input validation error: Invalid arguments for tool download_parcel_terrain_export: [{"expected":"format","received":"undefined","code":"invalid_type","path":["format"],"message":"Required"}]',
              },
            }),
            { status: 200 },
          );
        }
        expect(body.params.arguments).toEqual({
          parcel_node_id: "48021:34137",
          format: "glb",
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ exportId: "exp-live", base64: "AA==" }),
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected MCP call: ${JSON.stringify(body)}`);
    });

    const res = await callRaw("export_instrument", { parcelNodeId: "48021:34137", kind: "terrain" });
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.text)).toEqual({
      status: "ok",
      tool: "export_instrument",
      kind: "terrain",
      parcelNodeId: "48021:34137",
      download: { exportId: "exp-live", base64: "AA==" },
    });
    expect(call).toBeGreaterThanOrEqual(4);
  });
});

describe("P-91 v3 V2: standing vocabulary block and resource", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
  });

  it("every successful tool result carries the standing vocabulary block as an additional content entry; content[0] is untouched", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ hits: [] }), { status: 200 }),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "find_parcel",
        arguments: { query: "908 pine" },
      });
      expect(result.isError).toBe(false);
      expect(result.content!.length).toBeGreaterThanOrEqual(2);
      const first = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(first.hits).toEqual([]);
      expect(first.cardContract).toBe("note");
      // Finding 6: a lookup miss carries structuredContent too.
      expect((result as { structuredContent?: Record<string, unknown> }).structuredContent).toMatchObject({ hits: [] });
      const second = JSON.parse((result.content?.[1] as { text: string }).text) as {
        smartSiteVocabulary: Array<{ token: string; displayText: string; meaning: string }>;
        resource: string;
      };
      expect(second.resource).toBe(VOCABULARY_RESOURCE_URI);
      expect(second.smartSiteVocabulary.length).toBeGreaterThanOrEqual(15);
      expect(second.smartSiteVocabulary.some((e) => e.token === "unknown")).toBe(true);
    });
  });

  it("a cortex timeout is a declared upstream_timeout, never a raw abort (fix register B1)", async () => {
    mockCortexFetch.mockRejectedValue(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
    await withTestClient(async (client) => {
      const result = await client.callTool({ name: "find_parcel", arguments: { query: "1301 Water St, Bastrop, TX" } });
      const first = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(first).toMatchObject({ status: "degraded", reason: "upstream_timeout" });
    });
  });

  it("an error result carries no vocabulary block (fix register B4)", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "internal" }), { status: 500 }),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "find_parcel",
        arguments: { query: "908 pine" },
      });
      expect(result.isError).toBe(true);
      expect(result.content).toHaveLength(1);
    });
  });

  it("falsifier: a naive caller reading content[0] as the vocabulary block would fail — it never carries smartSiteVocabulary", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ hits: [] }), { status: 200 }),
    );
    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "find_parcel",
        arguments: { query: "x" },
      });
      const first = JSON.parse((result.content?.[0] as { text: string }).text);
      expect(first).not.toHaveProperty("smartSiteVocabulary");
    });
  });

  it("registers the vocabulary resource on a real server, readable via readResource", async () => {
    await withTestClient(async (client) => {
      const resources = await client.listResources();
      const uris = resources.resources.map((r) => r.uri);
      expect(uris).toContain(VOCABULARY_RESOURCE_URI);
      const read = await client.readResource({ uri: VOCABULARY_RESOURCE_URI });
      const body = read.contents[0];
      expect(body?.mimeType).toBe(VOCABULARY_MIME);
      if (body && "text" in body && typeof body.text === "string") {
        const parsed = JSON.parse(body.text) as { vocabulary: Array<{ token: string }> };
        expect(parsed.vocabulary.length).toBeGreaterThanOrEqual(15);
      } else {
        throw new Error("resource text missing");
      }
    });
  });
});

describe("Flood and Drainage export and my_account through the public MCP surface", () => {
  beforeEach(() => {
    mockAuth = { ...defaultAuth };
    mockCortexFetch.mockReset();
    mockHasPropertyUnlock.mockReset();
    mockHasPropertyUnlock.mockResolvedValue(false);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function authOf(tier: "free" | "solo" | "studio"): SmartsiteAuthContext {
    return tier === "free"
      ? { userId: "user-free", email: "free@example.com", accessTier: "free", subscriptionTier: null, devRole: false }
      : { userId: `user-${tier}`, email: `${tier}@example.com`, accessTier: "paid", subscriptionTier: tier, devRole: false };
  }

  async function call(name: string, args: Record<string, unknown>) {
    let out!: { isError?: boolean; body: Record<string, unknown> };
    await withTestClient(async (client) => {
      const r = await client.callTool({ name, arguments: args });
      out = { isError: r.isError as boolean | undefined, body: JSON.parse((r.content?.[0] as { text: string }).text) };
    });
    return out;
  }

  it("free, no unlock: Flood and Drainage is refused with the account, the plan, what is needed, and the link", async () => {
    mockAuth = authOf("free");
    const r = await call("export_instrument", { parcelNodeId: "48021:34137", kind: "flood" });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ status: "upgrade_required", reason: "property_export", plansUrl: "https://smartsite.cloud/?plans=1" });
    expect(r.body.reasonDisplayText).toBe(
      "You are signed in as free@example.com on the Free plan. The Flood and Drainage study needs Solo or above, or a 30-day unlock on this property ($15). Plans: https://smartsite.cloud/?plans=1",
    );
    expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-free", "48021:34137");
  });

  it("free refusal for Terrain names Studio; Solo refusal for Terrain names the Solo plan", async () => {
    mockAuth = authOf("solo");
    const r = await call("export_instrument", { parcelNodeId: "48021:34137", kind: "terrain" });
    expect(r.body.reasonDisplayText).toBe(
      "You are signed in as solo@example.com on the Solo plan. The Terrain export needs Studio or Team, or a 30-day unlock on this property ($15). Plans: https://smartsite.cloud/?plans=1",
    );
  });

  it("the retired name dossier is refused exactly like xray, naming the X-ray", async () => {
    mockAuth = authOf("free");
    const a = await call("export_instrument", { parcelNodeId: "48021:34137", kind: "dossier" });
    const b = await call("export_instrument", { parcelNodeId: "48021:34137", kind: "xray" });
    expect(a.body).toEqual(b.body);
    expect(a.body.reasonDisplayText).toContain("The X-ray needs Solo or above");
  });

  it("Solo clears the gate for flood and reaches the study (engine not configured here: declared degraded, never upgrade_required)", async () => {
    mockAuth = authOf("solo");
    const prev = { u: process.env.HAUSKA_ENGINE_API_URL, k: process.env.HAUSKA_ENGINE_API_KEY, a: process.env.ENGINE_API_URL, g: process.env.ENGINE_API_GATE_TOKEN };
    delete process.env.HAUSKA_ENGINE_API_URL;
    delete process.env.HAUSKA_ENGINE_API_KEY;
    delete process.env.ENGINE_API_URL;
    delete process.env.ENGINE_API_GATE_TOKEN;
    try {
      const r = await call("export_instrument", { parcelNodeId: "48021:34137", kind: "flood" });
      expect(r.body).toMatchObject({ status: "degraded", kind: "flood", reason: "engine_api_not_configured" });
      expect(mockHasPropertyUnlock).not.toHaveBeenCalled();
    } finally {
      if (prev.u !== undefined) process.env.HAUSKA_ENGINE_API_URL = prev.u;
      if (prev.k !== undefined) process.env.HAUSKA_ENGINE_API_KEY = prev.k;
      if (prev.a !== undefined) process.env.ENGINE_API_URL = prev.a;
      if (prev.g !== undefined) process.env.ENGINE_API_GATE_TOKEN = prev.g;
    }
  });

  function withEngineEnv<T>(fn: () => Promise<T>): Promise<T> {
    const prev = { u: process.env.HAUSKA_ENGINE_API_URL, k: process.env.HAUSKA_ENGINE_API_KEY, l: process.env.SMARTSITE_FILE_LINK_SECRET };
    process.env.HAUSKA_ENGINE_API_URL = "https://engine.test";
    process.env.HAUSKA_ENGINE_API_KEY = "gate-key";
    delete process.env.SMARTSITE_FILE_LINK_SECRET;
    return fn().finally(() => {
      for (const [k, v] of [["HAUSKA_ENGINE_API_URL", prev.u], ["HAUSKA_ENGINE_API_KEY", prev.k], ["SMARTSITE_FILE_LINK_SECRET", prev.l]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
  }

  it("free WITH a property unlock clears the flood gate and gets the study file (success shape, not only 'not refused')", async () => {
    mockAuth = authOf("free");
    mockHasPropertyUnlock.mockResolvedValue(true);
    const paths: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input));
      paths.push(url.pathname);
      if (url.pathname.endsWith("/download")) {
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200, headers: { "content-type": "application/pdf" } });
      }
      return new Response(JSON.stringify({ state: "ready", completedAt: new Date().toISOString() }), { status: 200 });
    });
    const r = await withEngineEnv(() => call("export_instrument", { parcelNodeId: "48021:34137", kind: "flood" }));
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({
      status: "ok",
      tool: "export_instrument",
      kind: "flood",
      parcelNodeId: "48021:34137",
      download: { format: "pdf-flood-drainage", contentType: "application/pdf", base64: "JVBERg==", byteCount: 4 },
    });
    expect(mockHasPropertyUnlock).toHaveBeenCalledWith("user-free", "48021:34137");
    expect(paths.some((p) => p.endsWith("/refresh"))).toBe(false);
  });

  it("a fresh Flood and Drainage study is started with the property's address and county, read as the caller", async () => {
    mockAuth = authOf("solo");
    mockCortexFetch.mockImplementation(async () =>
      new Response(JSON.stringify({ draw: { label: "1305 Fayette St, Bastrop, TX 78602" }, onRecord: { countyName: "Bastrop" } }), { status: 200 }),
    );
    const refreshBodies: unknown[] = [];
    let statusReads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/refresh")) {
        refreshBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ state: "queued", jobRef: "j1", pollAfterMs: 3000 }), { status: 202 });
      }
      if (url.pathname.endsWith("/download")) {
        return new Response(new Uint8Array([0x25]), { status: 200, headers: { "content-type": "application/pdf" } });
      }
      statusReads += 1;
      return new Response(JSON.stringify(statusReads === 1 ? { state: "never-requested" } : { state: "ready", completedAt: new Date().toISOString() }), { status: 200 });
    });
    const r = await withEngineEnv(() => call("export_instrument", { parcelNodeId: "48021:34137", kind: "flood" }));
    expect(r.body.status).toBe("ok");
    expect(refreshBodies).toEqual([
      { address: "1305 Fayette St, Bastrop, TX 78602", countyName: "Bastrop", liveViewUrl: "/?parcelNodeId=48021%3A34137" },
    ]);
    expect((mockCortexFetch.mock.calls[0]![2] as { userId: string }).userId).toBe("user-solo");
  });

  it("my_account takes no input: an unexpected field is a validation error, not silently dropped", async () => {
    mockAuth = authOf("solo");
    await withTestClient(async (client) => {
      const r = await client.callTool({ name: "my_account", arguments: { userId: "someone-else" } });
      expect(r.isError).toBe(true);
      expect(mockCortexFetch).not.toHaveBeenCalled();
    });
  });

  it("my_account answers for the signed-in caller from the auth context, reading the three routes as that user", async () => {
    mockAuth = authOf("solo");
    mockCortexFetch.mockImplementation(async (_c: unknown, path: string) => {
      if (path.endsWith("/subscription"))
        return new Response(JSON.stringify({ hasSubscription: true, currentPeriodEnd: "2026-12-23T15:00:00Z", cancelAtPeriodEnd: false }), { status: 200 });
      if (path.endsWith("/entitlement/unlocks")) return new Response(JSON.stringify({ unlocks: [] }), { status: 200 });
      return new Response(JSON.stringify({ connections: [] }), { status: 200 });
    });
    const r = await call("my_account", {});
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ status: "ok", tool: "my_account", plan: "Solo", renews: "Dec 23, 2026" });
    expect((r.body.account as { email: string }).email).toBe("solo@example.com");
    for (const c of mockCortexFetch.mock.calls) {
      expect((c[2] as { userId: string }).userId).toBe("user-solo");
    }
  });
});
