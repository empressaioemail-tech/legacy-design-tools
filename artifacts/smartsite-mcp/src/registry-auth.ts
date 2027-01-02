import type { Express } from "express";

/**
 * The official MCP Registry's HTTP domain proof (registry docs, authentication.mdx, "HTTP Authentication").
 * `mcp-publisher login http --domain mcp.smartsite.cloud` makes the Registry GET
 * https://mcp.smartsite.cloud/.well-known/mcp-registry-auth (Accept: text/plain, User-Agent mcp-registry/1.0,
 * no redirects followed). It wants 200 with one record a line, "v=MCPv1; k=ed25519; p=<base64 public key>",
 * under 4096 bytes. HTTP proof grants `cloud.smartsite.mcp/*` only (no subdomains), which covers the
 * `cloud.smartsite.mcp/smart-site` name in server.json.
 *
 * SMARTSITE_MCP_REGISTRY_PUBKEY holds the base64 Ed25519 PUBLIC key (32 bytes, 44 characters), or several
 * separated by commas or new lines while a key is rotated. A full "v=MCPv1; k=ed25519; p=..." line is
 * accepted too. The private key never comes near this server or the repository (it is in 1Password,
 * infra-deploy, "MCP Registry signing key smartsite"). Nothing is served until the operator sets the
 * variable, so this route publishes nothing by itself. Same pattern as Naevus (smart-files #1230).
 */
export const REGISTRY_AUTH_PATH = "/.well-known/mcp-registry-auth";

const PROOF_PREFIX = /^v=MCPv1;\s*k=ed25519;\s*p=/;
const B64_32 = /^[A-Za-z0-9+/]{43}=$/;

/** The proof text, or null while the variable is unset or holds anything that is not a 32-byte public key. */
export function registryAuthText(env: NodeJS.ProcessEnv = process.env): string | null {
  const keys = String(env.SMARTSITE_MCP_REGISTRY_PUBKEY ?? "")
    .split(/\\n|[\n,]/)
    .map((k) => k.trim().replace(PROOF_PREFIX, "").trim())
    .filter(Boolean);
  if (
    keys.length === 0 ||
    !keys.every((k) => B64_32.test(k) && Buffer.from(k, "base64").length === 32)
  ) {
    return null;
  }
  const text = `${[...new Set(keys)].map((k) => `v=MCPv1; k=ed25519; p=${k}`).join("\n")}\n`;
  return Buffer.byteLength(text) < 4096 ? text : null;
}

/**
 * GET (and HEAD, which Express answers from the GET route) /.well-known/mcp-registry-auth:
 * 200 text/plain with the proof, never cached, so a rotated or removed key takes effect at once.
 * 404 text/plain, never cached, while the variable is unset or not a public key. The env is read
 * per request, so setting the variable needs no code change.
 */
export function registerRegistryAuth(app: Express, env: NodeJS.ProcessEnv = process.env): void {
  app.get(REGISTRY_AUTH_PATH, (_req, res) => {
    const text = registryAuthText(env);
    res.set({
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    if (!text) {
      res.status(404).send("Not found\n");
      return;
    }
    res.status(200).send(text);
  });
}
