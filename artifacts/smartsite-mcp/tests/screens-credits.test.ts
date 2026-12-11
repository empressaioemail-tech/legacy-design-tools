/**
 * Screens in the credits model (Dec 6): a screen costs credits (10 per parcel,
 * charged by the ledger at the api-server route) and is NOT gated by a plan.
 *
 * WHAT THIS FILE DOES AND DOES NOT PROVE.
 *
 * The charge and its refusals (add a card, out of credit, payment failed,
 * monthly cap) live on the api-server route and the ledger; their own proof is
 * in `artifacts/api-server/src/routes/__tests__/propertyExplorerScreensStubs.test.ts`,
 * `...ScreensLookup.test.ts` and the ledger integration tests. What this file
 * pins is the connector half: THE MCP GROWS NO PARALLEL GATE, and the route's
 * credit refusal reaches the connector intact. Both are falsifiable:
 *
 *   - add a local plan or credit check to `create_screen` in tools.ts and the
 *     "reaches cortex exactly once" cases fail, because a locally-gated tool
 *     never calls upstream;
 *   - swallow the 402 (return an empty board) and the refusal-shape cases fail.
 *
 * An account out of credit MUST reach cortex, because that is how it learns it
 * is refused; asserting `not.toHaveBeenCalled()` here would only pass if that
 * were violated. A 402 shaped like the ledger's refusal is reshaped (via
 * `mapScreensGateNonOk`, tool-honesty.ts) into the declared `credit_required`
 * envelope; any other 402 falls back to the generic declared upstream error.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { plainSentenceForCode } from "../src/plain-codes.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { SERVER_NAME } from "../src/constants.js";
import type { SmartsiteAuthContext } from "../src/request-context.js";
import { registerTools } from "../src/tools.js";
import { APP_RESOURCE_URI, APP_HOST_TOOLS } from "../src/mcp-app.js";

const mockCortexFetch = vi.fn();
const CORTEX_TEST_CONFIG = {
  baseUrl: "http://cortex.test",
  serviceApiKey: "test-key",
};
const mockLoadCortexConfig = vi.fn<() => typeof CORTEX_TEST_CONFIG | null>(
  () => CORTEX_TEST_CONFIG,
);
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => mockLoadCortexConfig(),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));

const CREDIT_AUTH: SmartsiteAuthContext = {
  userId: "user-credit-1",
  email: "credit@example.com",
  accessTier: "free",
  subscriptionTier: null,
  devRole: false,
};

const NO_CREDIT_AUTH: SmartsiteAuthContext = {
  userId: "user-nocredit-1",
  email: "nocredit@example.com",
  accessTier: "free",
  subscriptionTier: null,
  devRole: false,
};

let mockAuth: SmartsiteAuthContext = { ...CREDIT_AUTH };

vi.mock("../src/request-context.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/request-context.js")>();
  return { ...actual, requireAuthContext: () => mockAuth };
});

async function withTestClient(
  fn: (client: Client) => Promise<void>,
): Promise<void> {
  const server = new McpServer({ name: SERVER_NAME, version: "0.0.1" });
  registerTools(server);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  await fn(client);
  await client.close();
  await server.close();
}

/** The body the credits ledger returns when a screen cannot be charged (10c per parcel). */
const ROUTE_REFUSAL_BODY = JSON.stringify({
  error: "add_card",
  message: "You've used your free $10. Add a card and $10 of credit to keep going.",
  button: "Add a card",
  balanceCredits: 0,
  neededCredits: 10,
});

function refused402(): Response {
  return new Response(ROUTE_REFUSAL_BODY, { status: 402 });
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ text?: string }> }).content;
  return content?.[0]?.text ?? "";
}

describe("screens are charged by the route, not gated here", () => {
  beforeEach(() => {
    mockAuth = { ...CREDIT_AUTH };
    mockCortexFetch.mockReset();
    mockLoadCortexConfig.mockReturnValue(CORTEX_TEST_CONFIG);
  });

  it("create_screen with no credit left: reaches cortex ONCE and surfaces the ledger refusal as a declared credit_required", async () => {
    mockAuth = { ...NO_CREDIT_AUTH };
    mockCortexFetch.mockResolvedValue(refused402());

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "create_screen",
        arguments: { name: "walk", queries: ["48021:34137"], source: "pasted" },
      });
      expect(result.isError).toBe(true);
      // No local gate: the tool asked upstream, which is the only place the
      // balance is known. Exactly one call, so it did not retry past the refusal.
      expect(mockCortexFetch).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(textOf(result));
      // The declared credit_required envelope, reshaped from the ledger's own 402
      // body (no generic `error` or `upstreamStatus` key).
      expect(parsed).toMatchObject({
        status: "credit_required",
        reason: plainSentenceForCode("add_card"),
        message: "You've used your free $10. Add a card and $10 of credit to keep going.",
        creditsUrl: "https://smartsite.cloud/?account=credits",
      });
      expect(String(parsed.reasonDisplayText)).toContain("https://smartsite.cloud/?account=credits");
      // The sentence survives the hop; the connector does not have to invent one.
      expect(parsed.message).toMatch(/card/i);
    });
  });

  it("add_to_screen with no credit left: same, and the screen id is not echoed as a success", async () => {
    mockAuth = { ...NO_CREDIT_AUTH };
    mockCortexFetch.mockResolvedValue(refused402());

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "add_to_screen",
        arguments: {
          screenId: "s-1",
          parcelNodeId: "48021:34137",
          source: "walk",
        },
      });
      expect(result.isError).toBe(true);
      expect(mockCortexFetch).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(textOf(result));
      expect(parsed).toMatchObject({
        status: "credit_required",
        reason: plainSentenceForCode("add_card"),
      });
      expect(parsed).not.toHaveProperty("screenId");
      expect(parsed).not.toHaveProperty("upstreamStatus");
    });
  });

  it("a 402 NOT shaped like the ledger refusal falls back to the generic declared envelope, never fabricated", async () => {
    mockAuth = { ...NO_CREDIT_AUTH };
    // Same status, different (and incomplete) body: no `message`, and a
    // `reason` the ledger never emits. mapScreensGateNonOk must decline
    // rather than guess a message it never read.
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "some_other_error", reason: plainSentenceForCode("some_other_gate") }), {
        status: 402,
      }),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "create_screen",
        arguments: { name: "walk", queries: ["48021:34137"], source: "pasted" },
      });
      expect(result.isError).toBe(true);
      const parsed = JSON.parse(textOf(result));
      // The generic upstream-error shape, not the credit_required envelope:
      // falling back is honest about what it actually read.
      expect(parsed).toMatchObject({
        status: "error",
        reason: plainSentenceForCode("some_other_gate"),
        upstreamStatus: 402,
      });
    });
  });

  it("create_screen with credit: not refused, reaches cortex, returns the screen", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ screen: { id: "s-1", name: "walk", rows: [] } }),
        { status: 200 },
      ),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "create_screen",
        arguments: { name: "walk", queries: ["48021:34137"], source: "pasted" },
      });
      expect(result.isError).toBe(false);
      expect(mockCortexFetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse(textOf(result))).toMatchObject({
        screen: { id: "s-1" },
      });
    });
  });

  it("add_to_screen with credit: not refused", async () => {
    mockCortexFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ screenId: "s-1", row: { query: "48021:34137" } }),
        { status: 200 },
      ),
    );

    await withTestClient(async (client) => {
      const result = await client.callTool({
        name: "add_to_screen",
        arguments: {
          screenId: "s-1",
          parcelNodeId: "48021:34137",
          source: "walk",
        },
      });
      expect(result.isError).toBe(false);
      expect(JSON.parse(textOf(result))).toMatchObject({ screenId: "s-1" });
    });
  });
});

/**
 * The panel still mounts for an account with no credit left.
 *
 * `create_screen` and `list_screens` are two of the `APP_HOST_TOOLS`.
 * `list_screens` is a 2-credit read that stays open to the connector, so an
 * account that cannot afford a screen still has a panel entry point: it gets a
 * 200 and an empty list, and the tool carries the panel resource.
 */
describe("the panel still mounts for an account with no credit left", () => {
  beforeEach(() => {
    mockAuth = { ...NO_CREDIT_AUTH };
    mockCortexFetch.mockReset();
    mockLoadCortexConfig.mockReturnValue(CORTEX_TEST_CONFIG);
  });

  it("list_screens is one of the panel-mounting tools and is NOT gated", async () => {
    expect(APP_HOST_TOOLS).toContain("list_screens");
    mockCortexFetch.mockResolvedValue(
      new Response(JSON.stringify({ screens: [] }), { status: 200 }),
    );

    await withTestClient(async (client) => {
      const { tools } = await client.listTools();
      const listed = tools.find((t) => t.name === "list_screens");
      expect(listed).toBeDefined();
      expect(
        (listed as { _meta?: { ui?: { resourceUri?: string } } })._meta?.ui
          ?.resourceUri,
      ).toBe(APP_RESOURCE_URI);

      const result = await client.callTool({
        name: "list_screens",
        arguments: {},
      });
      expect(result.isError).toBe(false);
      expect(JSON.parse(textOf(result))).toMatchObject({
        screens: [],
        cardContract: "screen-list",
      });
    });
  });

  it("an account with no credit is not left with zero panel entry points: create_screen refuses, list_screens serves", async () => {
    mockCortexFetch.mockImplementation(
      async (_config: unknown, path: string, init?: { method?: string }) => {
        if (init?.method === "POST") return refused402();
        return new Response(JSON.stringify({ screens: [] }), { status: 200 });
      },
    );

    await withTestClient(async (client) => {
      const refused = await client.callTool({
        name: "create_screen",
        arguments: { name: "walk", queries: ["48021:34137"], source: "pasted" },
      });
      expect(refused.isError).toBe(true);

      const served = await client.callTool({
        name: "list_screens",
        arguments: {},
      });
      expect(served.isError).toBe(false);
    });
  });
});
