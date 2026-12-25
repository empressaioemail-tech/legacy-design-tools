/**
 * Tests for the Hauska substrate client (QA-17).
 *
 * Covers the mock client, the retrieval `GET /jurisdictions` client (against a
 * fake fetch), the response parser, the env-driven factory, and the boot
 * validator. The live retrieval API is not exercised here.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  MockHauskaSubstrateClient,
  RetrievalHauskaSubstrateClient,
  MOCK_SUBSTRATE_JURISDICTIONS,
  SubstrateError,
  parseJurisdictionsBody,
  getHauskaSubstrateClient,
  setHauskaSubstrateClient,
  validateHauskaSubstrateEnvAtBoot,
  __hauskaSubstrateClientIsFromEnvForTests,
} from "./hauskaSubstrateClient";

// --- env save/restore -------------------------------------------------------

const ENV_KEYS = [
  "HAUSKA_SUBSTRATE_MODE",
  "HAUSKA_RETRIEVAL_API_URL",
  "RETRIEVAL_API_URL",
  "BRIEF_RETRIEVAL_API_URL",
  "HAUSKA_RETRIEVAL_API_KEY",
  "RETRIEVAL_API_KEY",
  "BRIEF_RETRIEVAL_API_KEY",
  "HAUSKA_MCP_URL",
  "HAUSKA_MCP_KEY",
] as const;
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  setHauskaSubstrateClient(null);
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  setHauskaSubstrateClient(null);
});

// --- mock client ------------------------------------------------------------

describe("MockHauskaSubstrateClient", () => {
  it("returns the five-jurisdiction fixture catalog tagged source=mock", async () => {
    const catalog = await new MockHauskaSubstrateClient().listJurisdictions();
    expect(catalog.source).toBe("mock");
    expect(catalog.jurisdictions).toHaveLength(5);
    const free = catalog.jurisdictions.filter(
      (j) => j.accessPolicy === "public-free",
    );
    const internal = catalog.jurisdictions.filter(
      (j) => j.accessPolicy === "platform-internal",
    );
    // QA-17: two public-free, three partnership-pending platform-internal.
    expect(free).toHaveLength(2);
    expect(internal).toHaveLength(3);
  });

  it("the fixture carries Bastrop County, Elgin, and Hutto as platform-internal", () => {
    const internalKeys = MOCK_SUBSTRATE_JURISDICTIONS.filter(
      (j) => j.accessPolicy === "platform-internal",
    ).map((j) => j.key);
    expect(internalKeys).toEqual(
      expect.arrayContaining(["bastrop-county-tx", "elgin-tx", "hutto-tx"]),
    );
  });

  it("throws the configured error when failWith is set", async () => {
    const client = new MockHauskaSubstrateClient({
      failWith: new SubstrateError("substrate_unreachable", "boom"),
    });
    await expect(client.listJurisdictions()).rejects.toBeInstanceOf(
      SubstrateError,
    );
  });

  it("honors a pinned jurisdiction override", async () => {
    const client = new MockHauskaSubstrateClient({
      jurisdictions: [
        {
          key: "k",
          displayName: "K",
          atomCount: 1,
          accessPolicy: "public-free",
          qualityBar: "passing",
          driftStatus: "clean",
          lastRefreshedAt: null,
        },
      ],
    });
    const catalog = await client.listJurisdictions();
    expect(catalog.jurisdictions).toHaveLength(1);
    expect(catalog.jurisdictions[0].key).toBe("k");
  });
});

// --- response parser --------------------------------------------------------

describe("parseJurisdictionsBody", () => {
  it("maps a well-formed body and preserves accessPolicy", () => {
    const out = parseJurisdictionsBody({
      jurisdictions: [
        {
          jurisdictionTenant: "bastrop-tx",
          jurisdictionName: "Bastrop, TX",
          atomCount: 412,
          accessPolicy: "public-free",
          qualityBar: "passing",
          driftStatus: "clean",
          lastRefreshedAt: "2026-05-19T00:00:00.000Z",
        },
        {
          jurisdictionTenant: "elgin-tx",
          jurisdictionName: "Elgin, TX",
          atomCount: 268,
          accessPolicy: "platform-internal",
          qualityBar: "passing",
          driftStatus: "clean",
          lastRefreshedAt: null,
        },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ key: "bastrop-tx", atomCount: 412 });
    expect(out[1].accessPolicy).toBe("platform-internal");
  });

  it("defaults an absent accessPolicy to public-free (ADR-017)", () => {
    const out = parseJurisdictionsBody({
      jurisdictions: [{ jurisdictionTenant: "legacy-tx", atomCount: 10 }],
    });
    expect(out[0].accessPolicy).toBe("public-free");
    // displayName falls back to the key when the wire omits the name.
    expect(out[0].displayName).toBe("legacy-tx");
  });

  it("skips rows missing a jurisdiction tenant slug", () => {
    const out = parseJurisdictionsBody({
      jurisdictions: [{ jurisdictionName: "no key" }, { jurisdictionTenant: "ok-tx" }],
    });
    expect(out).toHaveLength(1);
    expect(out[0].key).toBe("ok-tx");
  });

  it("throws substrate_invalid_response when jurisdictions[] is missing", () => {
    for (const body of [{}, null, { jurisdictions: "x" }]) {
      try {
        parseJurisdictionsBody(body);
        throw new Error("expected a throw");
      } catch (err) {
        expect(err).toBeInstanceOf(SubstrateError);
        expect((err as SubstrateError).code).toBe("substrate_invalid_response");
      }
    }
  });
});

// --- retrieval client (fake fetch) -------------------------------------------

describe("RetrievalHauskaSubstrateClient", () => {
  const ROW = { jurisdictionTenant: "hutto-tx", atomCount: 1716, accessPolicy: "platform-internal" };

  it("GETs {base}/jurisdictions with a bearer key and no accessPolicies filter", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = new RetrievalHauskaSubstrateClient({
      baseUrl: "https://retrieval.example.test///",
      key: "k-123",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ jurisdictions: [ROW] }), { status: 200 });
      }) as typeof fetch,
    });
    const catalog = await client.listJurisdictions();
    expect(catalog.source).toBe("retrieval");
    expect(catalog.jurisdictions[0]).toMatchObject({ key: "hutto-tx", accessPolicy: "platform-internal" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://retrieval.example.test/jurisdictions");
    expect(calls[0].url).not.toContain("accessPolicies");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer k-123");
  });

  it("a non-2xx answer is substrate_rejected", async () => {
    const client = new RetrievalHauskaSubstrateClient({
      baseUrl: "https://retrieval.example.test",
      key: "bad",
      fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
    });
    await expect(client.listJurisdictions()).rejects.toMatchObject({ code: "substrate_rejected" });
  });

  it("a transport failure is substrate_unreachable", async () => {
    const client = new RetrievalHauskaSubstrateClient({
      baseUrl: "https://retrieval.example.test",
      key: "k",
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    });
    await expect(client.listJurisdictions()).rejects.toMatchObject({ code: "substrate_unreachable" });
  });

  it("a non-JSON 200 is substrate_invalid_response", async () => {
    const client = new RetrievalHauskaSubstrateClient({
      baseUrl: "https://retrieval.example.test",
      key: "k",
      fetchImpl: (async () => new Response("<html>", { status: 200 })) as typeof fetch,
    });
    await expect(client.listJurisdictions()).rejects.toMatchObject({ code: "substrate_invalid_response" });
  });
});

// --- env factory + boot validator ------------------------------------------

describe("getHauskaSubstrateClient / buildFromEnv", () => {
  it("defaults to the mock client when HAUSKA_SUBSTRATE_MODE is unset", async () => {
    const client = getHauskaSubstrateClient();
    const catalog = await client.listJurisdictions();
    expect(catalog.source).toBe("mock");
    expect(__hauskaSubstrateClientIsFromEnvForTests()).toBe(true);
  });

  it("falls back to mock for an unrecognized mode", async () => {
    process.env.HAUSKA_SUBSTRATE_MODE = "banana";
    const catalog = await getHauskaSubstrateClient().listJurisdictions();
    expect(catalog.source).toBe("mock");
  });

  it("throws when mode=retrieval but the retrieval URL/key are missing", () => {
    process.env.HAUSKA_SUBSTRATE_MODE = "retrieval";
    expect(() => getHauskaSubstrateClient()).toThrow(/HAUSKA_RETRIEVAL_API_URL/);
  });

  it("builds the retrieval client when mode=retrieval and the retrieval URL/key are set", () => {
    process.env.HAUSKA_SUBSTRATE_MODE = "retrieval";
    process.env.HAUSKA_RETRIEVAL_API_URL = "https://retrieval.example.test";
    process.env.HAUSKA_RETRIEVAL_API_KEY = "ctx-key";
    expect(() => getHauskaSubstrateClient()).not.toThrow();
  });

  it("the retired mode=mcp is an alias for retrieval and no longer reads HAUSKA_MCP_*", () => {
    process.env.HAUSKA_SUBSTRATE_MODE = "mcp";
    process.env.HAUSKA_MCP_URL = "https://mcp.example.test/mcp";
    process.env.HAUSKA_MCP_KEY = "ctx-key";
    expect(() => getHauskaSubstrateClient()).toThrow(/HAUSKA_RETRIEVAL_API_URL/);
    setHauskaSubstrateClient(null);
    process.env.RETRIEVAL_API_URL = "https://retrieval.example.test";
    process.env.RETRIEVAL_API_KEY = "ctx-key";
    expect(() => getHauskaSubstrateClient()).not.toThrow();
  });

  it("setHauskaSubstrateClient overrides the singleton and flips the from-env flag", async () => {
    const injected = new MockHauskaSubstrateClient();
    setHauskaSubstrateClient(injected);
    const catalog = await getHauskaSubstrateClient().listJurisdictions();
    expect(catalog.source).toBe("mock");
    expect(__hauskaSubstrateClientIsFromEnvForTests()).toBe(false);
  });
});

describe("validateHauskaSubstrateEnvAtBoot", () => {
  it("is a no-op in mock mode (the default)", () => {
    expect(() => validateHauskaSubstrateEnvAtBoot()).not.toThrow();
  });

  it("throws in retrieval mode when URL/key are missing", () => {
    process.env.HAUSKA_SUBSTRATE_MODE = "retrieval";
    expect(() => validateHauskaSubstrateEnvAtBoot()).toThrow(/HAUSKA_RETRIEVAL_API_KEY/);
  });

  it("passes in retrieval mode when URL/key are set", () => {
    process.env.HAUSKA_SUBSTRATE_MODE = "retrieval";
    process.env.HAUSKA_RETRIEVAL_API_URL = "https://retrieval.example.test";
    process.env.HAUSKA_RETRIEVAL_API_KEY = "ctx-key";
    expect(() => validateHauskaSubstrateEnvAtBoot()).not.toThrow();
  });
});
