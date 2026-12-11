/** The refusal Nick hit in Grok, end to end: find_parcels on a county with no search index. */
import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { SERVER_NAME } from "../src/constants.js";
import type { SmartsiteAuthContext } from "../src/request-context.js";
import { registerTools } from "../src/tools.js";

const mockCortexFetch = vi.fn();
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => ({ baseUrl: "http://cortex.test", serviceApiKey: "test-key" }),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));
const auth: SmartsiteAuthContext = { userId: "user-test-1", email: "test@example.com", accessTier: "paid", subscriptionTier: "studio", devRole: false };
vi.mock("../src/request-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/request-context.js")>();
  return { ...actual, requireAuthContext: () => auth };
});

describe("find_parcels refusal on the wire", () => {
  it("says it in a sentence in the text and keeps constraint_projection_missing in structuredContent only", async () => {
    mockCortexFetch.mockResolvedValue({
      ok: false,
      status: 422,
      text: async () =>
        JSON.stringify({ error: "constraint_projection_missing", errorClass: "serve_refused", message: "The constraint index for county 48491 is not built." }),
    });
    const server = new McpServer({ name: SERVER_NAME, version: "0.0.1" });
    registerTools(server);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await server.connect(st);
    await client.connect(ct);
    const result = (await client.callTool({
      name: "find_parcels",
      arguments: { countyFips: "48491", filters: [{ rail: "flood", op: "is_false" }] },
    })) as { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> };
    await client.close();
    await server.close();
    const text = result.content.map((p) => p.text ?? "").join("\n");
    expect(text).not.toContain("constraint_projection_missing");
    expect(text).toContain("Smart Site has not built its county-wide search for Williamson County yet. I can still look up a specific address or parcel.");
    expect(result.structuredContent).toMatchObject({ code: "constraint_projection_missing", reason: "constraint_projection_missing" });
  });
});
