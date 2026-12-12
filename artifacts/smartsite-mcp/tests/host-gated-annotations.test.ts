/* Nick 12-12: the $1 full read asks the user through the host's own Allow prompt, except on Claude. */
import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { SERVER_NAME } from "../src/constants.js";
import { registerTools } from "../src/tools.js";
import { mcpHostKindForRequest, type McpHostKind } from "../src/mcp-host-kind.js";
import { noteMcpClientFromInitializeBody, resetMcpClientContextForTests } from "../src/mcp-client-context.js";

async function listTools(hostKind?: McpHostKind) {
  const server = new McpServer({ name: SERVER_NAME, version: "0.0.1" });
  if (hostKind) registerTools(server, hostKind);
  else registerTools(server);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await server.connect(st);
  await client.connect(ct);
  const { tools } = await client.listTools();
  await client.close();
  await server.close();
  return tools;
}

const init = (name: string) => ({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name, version: "1" } } });

describe("get_smart_site annotations per host", () => {
  it("Claude host keeps readOnlyHint true", async () => {
    const t = (await listTools("claude")).find((x) => x.name === "get_smart_site")!;
    expect(t.annotations?.readOnlyHint).toBe(true);
  });
  it.each([["chatgpt-like", "other"], ["grok-like", "other"]] as const)("%s host is not read-only", async (_n, kind) => {
    const t = (await listTools(kind)).find((x) => x.name === "get_smart_site")!;
    expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });
  it("unknown host (no argument) is not read-only", async () => {
    const t = (await listTools()).find((x) => x.name === "get_smart_site")!;
    expect(t.annotations?.readOnlyHint).toBe(false);
  });
  it("other read tools stay read-only on every host", async () => {
    const t = (await listTools("other")).find((x) => x.name === "find_parcel")!;
    expect(t.annotations?.readOnlyHint).toBe(true);
  });
  it("description states the $1 price near the start", async () => {
    const t = (await listTools("other")).find((x) => x.name === "get_smart_site")!;
    expect(t.description).toContain("$1");
    expect(t.description!.indexOf("$1")).toBeLessThan(600); // first sentence after the shared voice line
    expect(t.description).toContain("Full property read: $1 per property, good for 30 days");
  });
});

describe("mcpHostKindForRequest", () => {
  it("Anthropic user agent is claude", () => {
    expect(mcpHostKindForRequest({ userAgent: "Anthropic/ClaudeAI", body: { jsonrpc: "2.0", method: "tools/list" } })).toBe("claude");
  });
  it("ChatGPT, Grok and no signal are other", () => {
    expect(mcpHostKindForRequest({ userAgent: "openai-mcp/1.0.0", body: { method: "tools/list" } })).toBe("other");
    expect(mcpHostKindForRequest({ userAgent: "Grok-MCP/1", body: init("grok") })).toBe("other");
    expect(mcpHostKindForRequest({ body: { method: "tools/list" } })).toBe("other");
  });
  it("initialize clientInfo decides when present", () => {
    expect(mcpHostKindForRequest({ body: init("claude-ai") })).toBe("claude");
    expect(mcpHostKindForRequest({ userAgent: "Anthropic/ClaudeAI", body: init("openai-mcp") })).toBe("other");
  });
  it("a remembered Claude initialize does not grant read-only to a non-Claude request", () => {
    resetMcpClientContextForTests();
    noteMcpClientFromInitializeBody("u1", init("claude-ai"));
    expect(mcpHostKindForRequest({ userAgent: "openai-mcp/1.0.0", body: { method: "tools/list" } })).toBe("other");
    expect(mcpHostKindForRequest({ body: { method: "tools/list" } })).toBe("other");
    resetMcpClientContextForTests();
  });
});
