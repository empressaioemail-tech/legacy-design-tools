import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSmartsiteMcpApp } from "../src/app.js";
import { buildHealthReport } from "../src/health.js";
import { withHttpServer } from "./http-helper.js";

describe("P-87 item 17 health split", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CORTEX_API_BASE_URL = "https://cortex.test";
    process.env.SERVICE_API_KEY = "svc-test";
    process.env.WORKOS_CLIENT_ID = "client_test";
    process.env.WORKOS_ISSUER = "https://authkit.test";
    process.env.WORKOS_JWKS_URI = "https://authkit.test/jwks";
    process.env.HAUSKA_ENGINE_API_URL = "https://engine.test";
    process.env.HAUSKA_ENGINE_API_KEY = "gate-token-for-tests";
    delete process.env.SMARTSITE_MCP_DEV_MODE;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("health agrees with the /mcp gate: WORKOS_ISSUER unset reports degraded", () => {
    delete process.env.WORKOS_ISSUER;
    const report = buildHealthReport();
    expect(report.authConfigured).toBe(false);
    expect(report.status).toBe("degraded");
  });

  it("revision is the build's commit (SOURCE_REVISION), else the old Cloud Run name, else local", () => {
    delete process.env.K_REVISION;
    delete process.env.SOURCE_REVISION;
    expect(buildHealthReport().revision).toBe("local");
    process.env.K_REVISION = "smartsite-mcp-00042";
    expect(buildHealthReport().revision).toBe("smartsite-mcp-00042");
    process.env.SOURCE_REVISION = "a57d790759268f7a29c87fb7d48de5a7b792cbfe";
    expect(buildHealthReport().revision).toBe("a57d790759268f7a29c87fb7d48de5a7b792cbfe");
    process.env.SOURCE_REVISION = "";
    expect(buildHealthReport().revision).toBe("smartsite-mcp-00042");
  });

  it("health agrees with the /mcp gate: WORKOS_CLIENT_ID unset alone does not degrade", () => {
    delete process.env.WORKOS_CLIENT_ID;
    const report = buildHealthReport();
    expect(report.authConfigured).toBe(true);
    expect(report.status).toBe("ok");
  });

  it("health agrees with the /mcp gate: both derive from the same predicate", async () => {
    delete process.env.WORKOS_ISSUER;
    const app = createSmartsiteMcpApp();
    await withHttpServer(app, async (base) => {
      const health = await (await fetch(`${base}/health`)).json();
      const mcp = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer x" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      expect(mcp.status).toBe(503);
      expect(health.status).toBe("degraded");
      expect(health.authConfigured).toBe(false);
    });
  });

  it("GET /health stays ok when the engine-api probe would fail", async () => {
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("engine.test")) {
        throw new Error("ECONNREFUSED");
      }
      return originalFetch(input, init);
    });

    const report = buildHealthReport();
    expect(report.status).toBe("ok");
    expect(report.failureDomain).toBe("smartsite-mcp");
    expect(report).not.toHaveProperty("dependencies");

    const app = createSmartsiteMcpApp({
      authConfig: {
        workosClientId: "client_test",
        workosIssuer: "https://authkit.test",
        jwksUri: "https://authkit.test/jwks",
        devMode: false,
      },
    });

    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("ok");
      expect(body.service).toBe("smartsite-mcp");
      expect(body).not.toHaveProperty("dependencies");
    });
  });

  it("GET /health/dependencies reports engine-api down separately", async () => {
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("engine.test")) {
        throw new Error("ECONNREFUSED");
      }
      return originalFetch(input, init);
    });

    const app = createSmartsiteMcpApp({
      authConfig: {
        workosClientId: "client_test",
        workosIssuer: "https://authkit.test",
        jwksUri: "https://authkit.test/jwks",
        devMode: false,
      },
    });

    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/health/dependencies`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("smartsite-mcp-dependencies");
      expect(body.dependencies.engine_api.state).toBe("down");
      expect(body.dependencies.engine_api.detail).toContain("ECONNREFUSED");
    });
  });

  it("GET /health/dependencies marks engine-api skipped when unset", async () => {
    delete process.env.HAUSKA_ENGINE_API_URL;
    delete process.env.ENGINE_API_URL;

    const app = createSmartsiteMcpApp({
      authConfig: {
        workosClientId: "client_test",
        workosIssuer: "https://authkit.test",
        jwksUri: "https://authkit.test/jwks",
        devMode: false,
      },
    });

    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/health/dependencies`);
      const body = await res.json();
      expect(body.dependencies.engine_api.state).toBe("skipped");
    });
  });
});
