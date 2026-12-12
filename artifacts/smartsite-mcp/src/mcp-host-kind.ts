/**
 * Nick 12-12. Which kind of MCP host is calling, for tool annotations only.
 *
 * Claude hosts get `readOnlyHint: true` on the $1 full read (Claude has its own
 * flow). Every other host, and any host we cannot identify, gets the
 * not-read-only hint so the host shows its own Allow prompt (fail toward asking).
 *
 * The server is stateless: every POST builds a fresh McpServer, and tools/list
 * carries no clientInfo (only `initialize` does). So the signals, in order, are:
 *   1. clientInfo.name in THIS request body (an initialize), if present;
 *   2. the User-Agent header of this request ("Anthropic/ClaudeAI" for Claude);
 *   3. the host last named by this user's initialize (in-process memory, so it
 *      does not survive a restart or cross pods).
 * Only a positive Claude signal yields "claude".
 */

import { readClientIdentity } from "./connection-record.js";
import { renderHostKeyForUser } from "./mcp-client-context.js";
import { mcpRenderHostKeyFromClientName } from "./mcp-host-key.js";

export type McpHostKind = "claude" | "other";

function isClaudeUserAgent(userAgent: string | undefined): boolean {
  const ua = (userAgent ?? "").trim().toLowerCase();
  return ua.startsWith("anthropic/") || ua.startsWith("claude") || ua.includes("claudeai");
}

export function mcpHostKindForRequest(input: {
  userAgent?: string | undefined;
  body?: unknown;
  userId?: string | undefined;
}): McpHostKind {
  const identity = readClientIdentity(input.body);
  if (identity) {
    return mcpRenderHostKeyFromClientName(identity.name) === "other" ? "other" : "claude";
  }
  if (isClaudeUserAgent(input.userAgent)) return "claude";
  if (input.userId && renderHostKeyForUser(input.userId) !== "other") return "claude";
  return "other";
}
