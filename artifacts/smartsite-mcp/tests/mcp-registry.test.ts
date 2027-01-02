import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSmartsiteMcpApp } from "../src/app.js";
import { SERVER_ICONS, SERVER_NAME, SERVER_VERSION, SERVER_WEBSITE_URL } from "../src/constants.js";
import { buildHealthReport } from "../src/health.js";
import { mcpResourceUrl } from "../src/oauth-metadata.js";
import { REGISTRY_AUTH_PATH, registryAuthText } from "../src/registry-auth.js";
import { withHttpServer } from "./http-helper.js";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const serverJson = JSON.parse(readFileSync(join(PKG, "server.json"), "utf8")) as {
  $schema: string;
  name: string;
  title: string;
  description: string;
  version: string;
  websiteUrl: string;
  icons: Array<{ src: string; mimeType: string; sizes: string[] }>;
  remotes: Array<{ type: string; url: string }>;
};

function publicKeyB64(): string {
  const { publicKey } = generateKeyPairSync("ed25519");
  return publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
}

function privateSeedHex(): string {
  const { privateKey } = generateKeyPairSync("ed25519");
  return privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("hex");
}

describe("MCP Registry listing file (server.json) never drifts from the live server", () => {
  const originalEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("uses the registry's current schema and stays inside its limits", () => {
    expect(serverJson.$schema).toBe(
      "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
    );
    expect(serverJson.description.length).toBeLessThanOrEqual(100);
    expect(serverJson.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("version, title, website and icons are what initialize and /health report", () => {
    expect(serverJson.version).toBe(SERVER_VERSION);
    expect(serverJson.title).toBe(SERVER_NAME);
    expect(serverJson.websiteUrl).toBe(SERVER_WEBSITE_URL);
    expect(serverJson.icons).toEqual(SERVER_ICONS.map((i) => ({ ...i, sizes: [...i.sizes] })));
    expect(buildHealthReport().version).toBe(serverJson.version);
  });

  it("the one remote is the production /mcp resource", () => {
    delete process.env.SMARTSITE_MCP_PUBLIC_URL;
    delete process.env.SMARTSITE_MCP_RESOURCE;
    expect(serverJson.remotes).toEqual([{ type: "streamable-http", url: mcpResourceUrl() }]);
    expect(serverJson.remotes[0]?.url).toBe("https://mcp.smartsite.cloud/mcp");
  });

  it("the name sits in the namespace HTTP proof on the remote's host grants (no subdomains)", () => {
    const host = new URL(serverJson.remotes[0]!.url).hostname;
    const namespace = host.split(".").reverse().join(".");
    expect(serverJson.name).toBe(`${namespace}/smart-site`);
  });

  it("there is exactly one server.json in the package", () => {
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name === "server.json") found.push(relative(PKG, p).replace(/\\/g, "/"));
      }
    };
    walk(PKG);
    expect(found).toEqual(["server.json"]);
  });

  it("the listing file never holds key material", () => {
    const raw = readFileSync(join(PKG, "server.json"), "utf8");
    expect(raw).not.toMatch(/[0-9a-f]{64}/i);
    expect(raw).not.toMatch(/PRIVATE KEY/);
  });
});

describe("registryAuthText", () => {
  it("is null while unset, empty, a private key, the wrong length or junk", () => {
    expect(registryAuthText({})).toBeNull();
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: "  " })).toBeNull();
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: privateSeedHex() })).toBeNull();
    expect(
      registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEI\n-----END PRIVATE KEY-----" }),
    ).toBeNull();
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: Buffer.alloc(31).toString("base64") })).toBeNull();
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: `${publicKeyB64()},not-a-key` })).toBeNull();
  });

  it("serves one record for a key, and accepts the full record form", () => {
    const k = publicKeyB64();
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: k })).toBe(`v=MCPv1; k=ed25519; p=${k}\n`);
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: `v=MCPv1; k=ed25519; p=${k}` })).toBe(
      `v=MCPv1; k=ed25519; p=${k}\n`,
    );
  });

  it("serves several records while a key is rotated, duplicates once", () => {
    const a = publicKeyB64();
    const b = publicKeyB64();
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: `${a}, ${b}\n${a}` })).toBe(
      `v=MCPv1; k=ed25519; p=${a}\nv=MCPv1; k=ed25519; p=${b}\n`,
    );
    expect(registryAuthText({ SMARTSITE_MCP_REGISTRY_PUBKEY: `${a}\\n${b}` })).toBe(
      `v=MCPv1; k=ed25519; p=${a}\nv=MCPv1; k=ed25519; p=${b}\n`,
    );
  });
});

describe("GET /.well-known/mcp-registry-auth on the real app", () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    process.env.CORTEX_API_BASE_URL = "https://cortex.test";
    process.env.SERVICE_API_KEY = "svc-test";
    process.env.WORKOS_CLIENT_ID = "client_test";
    process.env.WORKOS_ISSUER = "https://authkit.test";
    process.env.WORKOS_JWKS_URI = "https://authkit.test/jwks";
    delete process.env.SMARTSITE_MCP_REGISTRY_PUBKEY;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  // The request the Registry sends (internal/api/handlers/v0/auth/http.go).
  const registryGet = (base: string, method = "GET") =>
    fetch(`${base}${REGISTRY_AUTH_PATH}`, {
      method,
      redirect: "manual",
      headers: { accept: "text/plain", "user-agent": "mcp-registry/1.0" },
    });

  it("answers 404, plain text, never cached, while the key is unset", async () => {
    await withHttpServer(createSmartsiteMcpApp(), async (base) => {
      const res = await registryGet(base);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });
  });

  it("answers 404 when a private key is put in the variable by mistake", async () => {
    process.env.SMARTSITE_MCP_REGISTRY_PUBKEY = privateSeedHex();
    await withHttpServer(createSmartsiteMcpApp(), async (base) => {
      const res = await registryGet(base);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("Not found\n");
    });
  });

  it("answers 200 with the proof, no redirect, never cached, once the public key is set (read per request)", async () => {
    const k = publicKeyB64();
    await withHttpServer(createSmartsiteMcpApp(), async (base) => {
      expect((await registryGet(base)).status).toBe(404);
      process.env.SMARTSITE_MCP_REGISTRY_PUBKEY = k;
      const res = await registryGet(base);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).toBe(`v=MCPv1; k=ed25519; p=${k}\n`);
      const head = await registryGet(base, "HEAD");
      expect(head.status).toBe(200);
    });
  });
});
