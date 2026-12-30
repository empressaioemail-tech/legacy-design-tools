import { randomUUID } from "node:crypto";
import { SignJWT, UnsecuredJWT } from "jose";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resolve = vi.fn();
vi.mock("../src/identity.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/identity.js")>()),
  resolveSmartsiteUserFromClaims: (claims: unknown) => resolve(claims),
}));
const recorded = vi.fn();
vi.mock("../src/connection-record.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/connection-record.js")>()),
  recordMcpClientDetached: (...a: unknown[]) => recorded(...a),
}));

import { createSmartsiteMcpApp } from "../src/app.js";
import { buildMcpAuthMiddleware } from "../src/auth.js";
import { PROPERTY_CARD_V2_TOOLS } from "../src/property-card-v2/register.js";
import { PROPERTY_CARD_V2_URI } from "../src/property-card-v2/resource.js";
import { getAuthContext } from "../src/request-context.js";
import { consumeJti, resetWebAssertionReplayForTests, WEB_ASSERTION_TOOLS } from "../src/web-assertion.js";
import { withHttpServer } from "./http-helper.js";

const SECRET = "test-only-web-assertion-secret-0123456789";
const USER = "user_web_1";
const URI = PROPERTY_CARD_V2_URI;

const AUTH = {
  workosClientId: "client_test",
  workosIssuer: "https://happy-asteroid-26.authkit.app",
  jwksUri: "https://happy-asteroid-26.authkit.app/oauth2/jwks",
  devMode: false,
};

type Overrides = { claims?: Record<string, unknown>; alg?: string; secret?: string };

function mint({ claims = {}, alg = "HS256", secret = SECRET }: Overrides = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const all: Record<string, unknown> = {
    iss: "smartsite-web",
    aud: "smartsite-mcp",
    sub: USER,
    iat: now,
    exp: now + 60,
    jti: randomUUID(),
    purpose: "web-card",
    ...claims,
  };
  return new SignJWT(all).setProtectedHeader({ alg }).sign(new TextEncoder().encode(secret.padEnd(64, "x")));
}

const call = (name: string) => ({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: {} } });

/** The auth gate alone, answering with the context it set up. */
function gate() {
  const app = express();
  app.use(express.json());
  app.post("/mcp", buildMcpAuthMiddleware(AUTH), (_req, res) => {
    res.json({ ctx: getAuthContext() });
  });
  return app;
}

async function post(app: express.Express, headers: Record<string, string>, body: unknown = call("study_status")) {
  let out!: { status: number; body: any };
  await withHttpServer(app, async (base) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const data = text.startsWith("event:") || text.startsWith("data:") ? text.slice(text.indexOf("data: ") + 6) : text;
    out = { status: res.status, body: data ? JSON.parse(data) : null };
  });
  return out;
}

const assert_ = (token: string) => ({ "X-Smartsite-Web-Assertion": token });

beforeEach(() => {
  vi.stubEnv("SMARTSITE_WEB_ASSERTION_SECRET", SECRET.padEnd(64, "x"));
  vi.stubEnv("SMARTSITE_MCP_DEV_MODE", "false");
  resetWebAssertionReplayForTests();
  recorded.mockReset();
  resolve.mockReset();
  resolve.mockImplementation(async (claims: { subject: string }) =>
    claims.subject === USER
      ? { ok: true, userId: USER, email: "web@example.com", entitlement: { devRole: false } }
      : { ok: false, reason: "no_identity_row" },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("web app assertion", () => {
  it("signs in as the named user, through the same user lookup", async () => {
    const res = await post(gate(), assert_(await mint()));
    expect(res.status).toBe(200);
    expect(resolve).toHaveBeenCalledWith({ subject: USER });
    expect(res.body.ctx).toMatchObject({
      userId: USER,
      email: null,
      accountEmail: "web@example.com",
      devRole: false,
      authVia: "web-assertion",
    });
  });

  const now = () => Math.floor(Date.now() / 1000);
  const bad: Array<[string, () => Promise<string>]> = [
    ["another HMAC alg", () => mint({ alg: "HS512" })],
    ["alg none", async () => new UnsecuredJWT({ iss: "smartsite-web", aud: "smartsite-mcp", sub: USER, iat: now(), exp: now() + 60, jti: "n1", purpose: "web-card" }).encode()],
    ["wrong aud", () => mint({ claims: { aud: "other" } })],
    ["aud as a list", () => mint({ claims: { aud: ["smartsite-mcp", "other"] } })],
    ["wrong iss", () => mint({ claims: { iss: "other" } })],
    ["wrong purpose", () => mint({ claims: { purpose: "other" } })],
    ["no purpose", () => mint({ claims: { purpose: undefined } })],
    ["no jti", () => mint({ claims: { jti: undefined } })],
    ["no sub", () => mint({ claims: { sub: undefined } })],
    ["no iat", () => mint({ claims: { iat: undefined } })],
    ["no exp", () => mint({ claims: { exp: undefined } })],
    ["anonymous owner", () => mint({ claims: { sub: "anon_1" } })],
    ["expired past the skew", () => mint({ claims: { iat: now() - 120, exp: now() - 40 } })],
    ["lifetime over 300 s", () => mint({ claims: { exp: now() + 301 } })],
    ["issued in the future", () => mint({ claims: { iat: now() + 120, exp: now() + 180 } })],
    ["bad signature", () => mint({ secret: "a-different-secret-a-different-secret-1234" })],
    ["not a token", async () => "nope"],
  ];
  it.each(bad)("refuses %s", async (_name, token) => {
    const res = await post(gate(), assert_(await token()));
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("invalid_web_assertion");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("allows 30 s of clock skew", async () => {
    const res = await post(gate(), assert_(await mint({ claims: { iat: now() - 80, exp: now() - 20 } })));
    expect(res.status).toBe(200);
  });

  it("refuses a replayed jti", async () => {
    const token = await mint();
    expect((await post(gate(), assert_(token))).status).toBe(200);
    const again = await post(gate(), assert_(token));
    expect(again.status).toBe(401);
    expect(again.body.reason).toBe("invalid_web_assertion");
  });

  it("keeps the replay list bounded without forgetting a live jti", () => {
    expect(consumeJti("a", 100, 10, 2)).toBe(true);
    expect(consumeJti("b", 20, 10, 2)).toBe(true);
    expect(consumeJti("c", 100, 10, 2)).toBe(false);
    expect(consumeJti("c", 100, 30, 2)).toBe(true);
    expect(consumeJti("a", 100, 30, 2)).toBe(false);
  });

  it("refuses a user who does not exist", async () => {
    const res = await post(gate(), assert_(await mint({ claims: { sub: "user_gone" } })));
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("no_identity_row");
  });

  it("refuses a request carrying a bearer as well", async () => {
    const res = await post(gate(), { ...assert_(await mint()), Authorization: "Bearer x" });
    expect(res.status).toBe(401);
  });

  it.each([
    ["unset", ""],
    ["too short", "short-secret"],
  ])("is off when the secret is %s: the header is not read", async (_name, value) => {
    const token = await mint();
    vi.stubEnv("SMARTSITE_WEB_ASSERTION_SECRET", value);
    const res = await post(gate(), assert_(token));
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("missing_bearer");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("does not take the assertion as a bearer token", async () => {
    const res = await post(gate(), { Authorization: `Bearer ${await mint()}` });
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("invalid_oauth_token");
  });

  it("allows exactly the card's tools", () => {
    // place_my_plan is registered by the tool list, not the card: the card calls it where there is no AI.
    expect([...WEB_ASSERTION_TOOLS].sort()).toEqual([...PROPERTY_CARD_V2_TOOLS, "place_my_plan"].sort());
  });

  it.each([
    ["another tool", call("get_smart_site")],
    ["a card link tool", call("create_card_link")],
    ["another resource", { jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: "ui://smartsite/board" } }],
    ["another method", { jsonrpc: "2.0", id: 7, method: "prompts/list" }],
    ["a batch with one bad call", [call("study_status"), call("export_instrument")]],
    ["an empty batch", []],
    ["no method", {}],
  ])("refuses %s", async (_name, body) => {
    const res = await post(gate(), assert_(await mint()), body);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toContain("Not allowed for a web app assertion");
  });

  it("serves initialize, tools/list and the card resource on the real app, recording no AI connection", async () => {
    vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
    const app = createSmartsiteMcpApp({ authConfig: AUTH });
    const init = await post(app, assert_(await mint()), {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "smartsite-web", version: "1" } },
    });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe("Smart Site");
    const list = await post(app, assert_(await mint()), { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.body.result.tools.map((t: { name: string }) => t.name);
    for (const name of WEB_ASSERTION_TOOLS) expect(names).toContain(name);
    const card = await post(app, assert_(await mint()), { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: URI } });
    expect(card.body.result.contents[0].uri).toBe(URI);
    expect(recorded).not.toHaveBeenCalled();
  });
});
