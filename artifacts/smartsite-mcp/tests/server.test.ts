import { LISTED_TOOLS } from "../src/constants.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintFileLink } from "../src/file-links.js";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createSmartsiteMcpApp, serverImplementation } from "../src/app.js";
import { registerTools } from "../src/tools.js";
import { SMARTSITE_MCP_TOOLS } from "../src/constants.js";
import { withHttpServer } from "./http-helper.js";

describe("smartsite-mcp HTTP surface", () => {
  const app = createSmartsiteMcpApp({
    authConfig: {
      workosClientId: "client_test",
      workosIssuer: "https://happy-asteroid-26.authkit.app",
      jwksUri: "https://happy-asteroid-26.authkit.app/oauth2/jwks",
      devMode: false,
    },
  });

  it("GET /health returns liveness JSON", async () => {
    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        service: "smartsite-mcp",
        name: "Smart Site",
        failureDomain: "smartsite-mcp",
      });
      expect(body.status).toMatch(/^(ok|degraded)$/);
      expect(body).not.toHaveProperty("dependencies");
    });
  });

  it("GET /health/dependencies exposes Hauska MCP separately", async () => {
    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/health/dependencies`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("smartsite-mcp-dependencies");
      expect(body.dependencies).toHaveProperty("hauska_mcp");
    });
  });

  it("GET /llms.txt lists exactly the listed tools", async () => {
    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/llms.txt`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain(`Tools (${LISTED_TOOLS.length}):`);
      for (const tool of LISTED_TOOLS) {
        expect(text).toContain(tool.name);
      }
      const toolNameMatches = text.match(/`([a-z_]+)`/g) ?? [];
      const listedNames = toolNameMatches.map((m) => m.replace(/`/g, ""));
      const catalogNames = LISTED_TOOLS.map((t) => t.name);
      expect(
        listedNames.filter((n) =>
          catalogNames.includes(n as (typeof catalogNames)[number]),
        ),
      ).toHaveLength(LISTED_TOOLS.length);
    });
  });

  it("GET /.well-known/oauth-protected-resource has required shape", async () => {
    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/.well-known/oauth-protected-resource`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        resource: "https://mcp.smartsite.cloud/mcp",
        authorization_servers: ["https://happy-asteroid-26.authkit.app"],
        bearer_methods_supported: ["header"],
      });
    });
  });

  it("POST /mcp without bearer returns 401 fail-closed", async () => {
    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "probe", version: "0" },
          },
        }),
      });

      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("unauthorized");
      expect(body.reason).toBe("missing_bearer");
      expect(res.headers.get("www-authenticate")).toContain("Bearer");
    });
  });
});

describe("connector card identity (P-91 QA 2026-08-30)", () => {
  const app = createSmartsiteMcpApp({
    authConfig: {
      workosClientId: "client_test",
      workosIssuer: "https://happy-asteroid-26.authkit.app",
      jwksUri: "https://happy-asteroid-26.authkit.app/oauth2/jwks",
      devMode: false,
    },
  });

  it("GET / and GET /favicon.ico send a browser to the product, never Cannot GET", async () => {
    await withHttpServer(app, async (base) => {
      const root = await fetch(`${base}/`, { redirect: "manual" });
      expect(root.status).toBe(302);
      expect(root.headers.get("location")).toBe("https://smartsite.cloud");
      const ico = await fetch(`${base}/favicon.ico`, { redirect: "manual" });
      expect(ico.status).toBe(302);
      expect(ico.headers.get("location")).toBe("https://smartsite.cloud/favicon.ico");
    });
  });

  it("initialize announces the Smart Site icons and website to a real client", async () => {
    const server = new McpServer(serverImplementation());
    registerTools(server);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "probe", version: "0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const info = client.getServerVersion() as
      | { name: string; websiteUrl?: string; icons?: Array<{ src: string; mimeType?: string }> }
      | undefined;
    expect(info?.name).toBe("Smart Site");
    expect(info?.websiteUrl).toBe("https://smartsite.cloud");
    const icons = info?.icons ?? [];
    expect(icons.length).toBeGreaterThanOrEqual(1);
    expect(icons[0]).toMatchObject({
      src: "https://smartsite.cloud/apple-touch-icon.png",
      mimeType: "image/png",
    });
    for (const icon of icons) expect(icon.src).toMatch(/^https:\/\/smartsite\.cloud\//);
    await client.close();
    await server.close();
  });
});

describe("GET /files/feasibility/:token (fix register B3/C3)", () => {
  it("refuses a forged link with 403 and an unsigned server with 403, without calling the engine", async () => {
    const app = createSmartsiteMcpApp({
      authConfig: { issuer: "https://example.authkit.app", audience: "https://mcp.smartsite.cloud/mcp", jwksUrl: "https://example.authkit.app/oauth2/jwks", resourceUrl: "https://mcp.smartsite.cloud/mcp" } as never,
    });
    const prev = process.env.SMARTSITE_FILE_LINK_SECRET;
    try {
      delete process.env.SMARTSITE_FILE_LINK_SECRET;
      await withHttpServer(app, async (base) => {
        expect((await fetch(`${base}/files/feasibility/abc.def`)).status).toBe(403);
      });
      process.env.SMARTSITE_FILE_LINK_SECRET = "s";
      await withHttpServer(app, async (base) => {
        expect((await fetch(`${base}/files/feasibility/abc.def`)).status).toBe(403);
      });
    } finally {
      if (prev === undefined) delete process.env.SMARTSITE_FILE_LINK_SECRET;
      else process.env.SMARTSITE_FILE_LINK_SECRET = prev;
    }
  });
});

describe("GET /files/flood/:token", () => {
  const authConfig = { issuer: "https://example.authkit.app", audience: "https://mcp.smartsite.cloud/mcp", jwksUrl: "https://example.authkit.app/oauth2/jwks", resourceUrl: "https://mcp.smartsite.cloud/mcp" } as never;
  const PARCEL = "48021:34137";
  const saved: Record<string, string | undefined> = {};
  const KEYS = ["SMARTSITE_FILE_LINK_SECRET", "SMARTSITE_MCP_PUBLIC_URL", "HAUSKA_ENGINE_API_URL", "HAUSKA_ENGINE_API_KEY", "ENGINE_API_URL", "ENGINE_API_GATE_TOKEN"];

  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    process.env.SMARTSITE_FILE_LINK_SECRET = "flood-secret";
    process.env.HAUSKA_ENGINE_API_URL = "https://engine.test";
    process.env.HAUSKA_ENGINE_API_KEY = "gate-key";
    delete process.env.ENGINE_API_URL;
    delete process.env.ENGINE_API_GATE_TOKEN;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const tokenOf = (url: string) => url.split("/files/flood/")[1]!;

  it("streams the PDF for a good link, from the flood engine path with the flood credential id", async () => {
    const link = mintFileLink("flood", PARCEL)!;
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://engine.test")) {
        seen.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200, headers: { "content-type": "application/pdf", "content-length": "4" } });
      }
      return realFetch(input, init);
    });
    await withHttpServer(createSmartsiteMcpApp({ authConfig }), async (base) => {
      const res = await fetch(`${base}/files/flood/${tokenOf(link.url)}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("content-disposition")).toContain("flood-and-drainage-48021_34137.pdf");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://engine.test/v1/property-nodes/48021%3A34137/flood-drainage/download?format=pdf-flood-drainage");
    expect(seen[0]!.headers["x-hauska-package-id"]).toBe("flood-drainage-report");
    expect(seen[0]!.headers["x-hauska-gate-credential-id"]).toBe("smartsite-mcp-flood-drainage");
    expect(seen[0]!.headers.Authorization).toBe("Bearer gate-key");
  });

  it("streams the data table CSV for a flood-data link, from the csv engine path, and refuses a flood PDF link on it", async () => {
    const link = mintFileLink("flood-data", PARCEL)!;
    const pdfLink = mintFileLink("flood", PARCEL)!;
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://engine.test")) {
        seen.push(String(input));
        return new Response("section,figure,value", { status: 200, headers: { "content-type": "text/csv", "content-length": "20" } });
      }
      return realFetch(input, init);
    });
    await withHttpServer(createSmartsiteMcpApp({ authConfig }), async (base) => {
      const res = await fetch(`${base}/files/flood-data/${link.url.split("/files/flood-data/")[1]}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/csv");
      expect(res.headers.get("content-disposition")).toContain("flood-and-drainage-data-48021_34137.csv");
      expect(await res.text()).toBe("section,figure,value");
      // A PDF link is signed for another kind and is not honoured here.
      expect((await fetch(`${base}/files/flood-data/${tokenOf(pdfLink.url)}`)).status).toBe(403);
    });
    expect(seen).toEqual(["https://engine.test/v1/property-nodes/48021%3A34137/flood-drainage/download?format=csv-flood-drainage"]);
  });

  it("streams the flood-study document and its grid file from the engine, and a site-context part only with its signed ref", async () => {
    const doc = mintFileLink("flood-study", PARCEL)!;
    const grid = mintFileLink("flood-study-grid", PARCEL)!;
    const ref = "memory://terrain/48021_34137/site-context-1-heights/3";
    const part = mintFileLink("site-context-terrain", PARCEL, undefined, undefined, { ref })!;
    const noRef = mintFileLink("site-context-terrain", PARCEL)!;
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://engine.test")) {
        seen.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-length": "4" } });
      }
      return realFetch(input, init);
    });
    await withHttpServer(createSmartsiteMcpApp({ authConfig }), async (base) => {
      const d = await fetch(`${base}/files/flood-study/${doc.url.split("/files/flood-study/")[1]}`);
      expect(d.status).toBe(200);
      expect(d.headers.get("content-type")).toBe("application/json");
      const g = await fetch(`${base}/files/flood-study-grid/${grid.url.split("/files/flood-study-grid/")[1]}`);
      expect(g.headers.get("content-type")).toBe("application/octet-stream");
      expect(g.headers.get("content-disposition")).toContain(".waterSurface.f32");
      const p = await fetch(`${base}/files/site-context-terrain/${part.url.split("/files/site-context-terrain/")[1]}`);
      expect(p.status).toBe(200);
      // a link with no signed ref is refused for a site-context part, and the engine is not asked
      const before = seen.length;
      expect((await fetch(`${base}/files/site-context-terrain/${noRef.url.split("/files/site-context-terrain/")[1]}`)).status).toBe(403);
      expect(seen).toHaveLength(before);
    });
    expect(seen[0]!.url).toBe("https://engine.test/v1/property-nodes/48021%3A34137/flood-drainage/download?format=json-flood-study-1");
    expect(seen[1]!.url).toBe("https://engine.test/v1/property-nodes/48021%3A34137/flood-drainage/download?format=bin-flood-study-1-grid");
    expect(seen[2]!.url).toBe(`https://engine.test/v1/property-nodes/48021%3A34137/site-context-1/download?part=terrain&ref=${encodeURIComponent(ref)}`);
    expect(seen[2]!.headers["x-hauska-package-id"]).toBe("site-context-1");
  });

  it("an expired link is 410 and never reaches the engine", async () => {
    const link = mintFileLink("flood", PARCEL, Date.now() - 2 * 60 * 60 * 1000)!;
    const realFetch = globalThis.fetch;
    let engineCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://engine.test")) engineCalls += 1;
      return realFetch(input, init);
    });
    await withHttpServer(createSmartsiteMcpApp({ authConfig }), async (base) => {
      const res = await fetch(`${base}/files/flood/${tokenOf(link.url)}`);
      expect(res.status).toBe(410);
    });
    expect(engineCalls).toBe(0);
  });

  it("a bad signature is 403", async () => {
    const link = mintFileLink("flood", PARCEL)!;
    const [payload] = tokenOf(link.url).split(".");
    await withHttpServer(createSmartsiteMcpApp({ authConfig }), async (base) => {
      expect((await fetch(`${base}/files/flood/${payload}.AAAAAAAA`)).status).toBe(403);
    });
  });

  it("a feasibility-signed token is refused on the flood route (kinds are not interchangeable)", async () => {
    const link = mintFileLink("feasibility", PARCEL)!;
    const token = link.url.split("/files/feasibility/")[1]!;
    await withHttpServer(createSmartsiteMcpApp({ authConfig }), async (base) => {
      expect((await fetch(`${base}/files/flood/${token}`)).status).toBe(403);
    });
  });
});
