/**
 * Nick 12-12. Which kind of MCP host is calling, for tool annotations only.
 *
 * Claude hosts get `readOnlyHint: true` on the $1 full read (Claude has its own
 * flow). Every other host, and any host we cannot identify, gets the
 * not-read-only hint so the host shows its own Allow prompt (fail toward asking).
 *
 * The server is stateless: every POST builds a fresh McpServer, and tools/list
 * carries no clientInfo (only `initialize` does). Only a positive Claude signal
 * on THIS request grants read-only: clientInfo.name in this body, or the
 * User-Agent header ("Anthropic/ClaudeAI"). A remembered host from an earlier
 * initialize is deliberately NOT used: it can fail open when the same user
 * switches to ChatGPT. Everything else asks.
 */

import { readClientIdentity } from "./connection-record.js";
import { mcpRenderHostKeyFromClientName } from "./mcp-host-key.js";

export type McpHostKind = "claude" | "other";

function isClaudeUserAgent(userAgent: string | undefined): boolean {
  const ua = (userAgent ?? "").trim().toLowerCase();
  return ua.startsWith("anthropic/") || ua.startsWith("claude") || ua.includes("claudeai");
}

export function mcpHostKindForRequest(input: {
  userAgent?: string | undefined;
  body?: unknown;
}): McpHostKind {
  const identity = readClientIdentity(input.body);
  if (identity) {
    return mcpRenderHostKeyFromClientName(identity.name) === "other" ? "other" : "claude";
  }
  if (isClaudeUserAgent(input.userAgent)) return "claude";
  return "other";
}
