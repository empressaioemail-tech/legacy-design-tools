/**
 * hauska-mcp-server retirement: /auth/whoami and /admin/keys now served here.
 * Ports hauska-mcp-server tests/keys.test.ts, auth-whoami.test.ts and the
 * rate-limit tests, and adds HTTP-level contract tests for the exact wire shape
 * smartcity-dashboards parses (src/tenancy.mjs, resolveHauskaTenant).
 * Synthetic keys and an in-memory key store only: no database is touched.
 */
import { describe, expect, it, afterEach } from "vitest";

import { createSmartsiteMcpApp } from "../src/app.js";
import { buildAdminRouter } from "../src/hauska-keys/admin.js";
import { whoamiFromContext } from "../src/hauska-keys/auth.js";
import { constantTimeEquals, generateKey, hashKey, parseKey } from "../src/hauska-keys/keys.js";
import {
  checkRateLimit,
  MemoryRateLimitStore,
  PostgresRateLimitStore,
  ResilientRateLimitStore,
  type RateLimitStore,
} from "../src/hauska-keys/rate-limit.js";
import {
  castKeyRow,
  pgKeyStore,
  type ApiKeyPublic,
  type ApiKeyRow,
  type InsertKeyParams,
  type KeyStore,
  type UpdateKeyPatch,
} from "../src/hauska-keys/store.js";
import { limitsForTier, TIERS, type Tier } from "../src/hauska-keys/tiers.js";
import { withHttpServer } from "./http-helper.js";

// ---------------------------------------------------------------- fixtures

/** Synthetic, never a real credential. */
const PINNED_RAW = "hk_team_" + "A".repeat(43);
/** sha256 hex of PINNED_RAW, computed independently of the code under test (node:crypto, 2026-12-23). */
const PINNED_HASH = "a0b359accd0ac5e34a1f425d04db20ddcbb51ef589473e05ac485bc1d3c579a8";

function fakeRow(over: Partial<ApiKeyRow> & { raw: string }): ApiKeyRow {
  const { raw, ...rest } = over;
  return {
    key_id: "00000000-0000-4000-8000-000000000001",
    key_hash: hashKey(raw),
    tier: "team",
    product: "public",
    jurisdiction_tenant: "example_tx",
    platform_internal: false,
    owner_email: "synthetic@example.invalid",
    owner_name: null,
    created_at: new Date("2026-01-01T00:00:00Z"),
    last_used_at: null,
    status: "active",
    notes: null,
    stripe_customer_id: null,
    ...rest,
  };
}

function toPublic(r: ApiKeyRow): ApiKeyPublic {
  return {
    key_id: r.key_id,
    tier: r.tier,
    product: r.product,
    jurisdiction_tenant: r.jurisdiction_tenant,
    platform_internal: r.platform_internal,
    owner_email: r.owner_email,
    owner_name: r.owner_name,
    created_at: r.created_at.toISOString(),
    last_used_at: r.last_used_at ? r.last_used_at.toISOString() : null,
    status: r.status,
    notes: r.notes,
    stripe_customer_id: r.stripe_customer_id,
  };
}

class MemoryKeyStore implements KeyStore {
  rows: ApiKeyRow[] = [];
  touched: string[] = [];
  failFind = false;
  async findKeyByHash(hash: string) {
    if (this.failFind) throw new Error("connection refused");
    return this.rows.find((r) => r.key_hash === hash) ?? null;
  }
  touchLastUsed(keyId: string) {
    this.touched.push(keyId);
  }
  async insertKey(p: InsertKeyParams) {
    const row = fakeRow({
      raw: "unused",
      key_id: `00000000-0000-4000-8000-${String(this.rows.length + 10).padStart(12, "0")}`,
      key_hash: p.key_hash,
      tier: p.tier,
      product: p.product,
      jurisdiction_tenant: p.jurisdiction_tenant ?? null,
      platform_internal: p.platform_internal ?? false,
      owner_email: p.owner_email,
      owner_name: p.owner_name ?? null,
      notes: p.notes ?? null,
    });
    this.rows.push(row);
    return toPublic(row);
  }
  async listKeys() {
    return this.rows.map(toPublic);
  }
  async updateKey(id: string, patch: UpdateKeyPatch) {
    const row = this.rows.find((r) => r.key_id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return toPublic(row);
  }
  async revokeKey(id: string) {
    return this.updateKey(id, { status: "revoked" });
  }
}

function appWith(keys: KeyStore, rateLimits: RateLimitStore = new MemoryRateLimitStore()) {
  return createSmartsiteMcpApp({
    authConfig: { workosClientId: "c", workosIssuer: "https://x.invalid", jwksUri: "https://x.invalid/jwks", devMode: false },
    hauskaKeys: { keys, rateLimits, log: () => {} },
  });
}

/**
 * The exact parse smartcity-dashboards runs on the response (src/tenancy.mjs,
 * resolveHauskaTenant): ok flag, then body.jurisdiction_tenant must be a
 * non-blank string, trimmed; anything else resolves to null.
 */
async function tenantAsSmartcityParsesIt(base: string, presented: string): Promise<string | null> {
  const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": presented, accept: "application/json" } });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { jurisdiction_tenant?: unknown } | null;
  const tenant = body?.jurisdiction_tenant;
  return typeof tenant === "string" && tenant.trim() ? tenant.trim() : null;
}

// ------------------------------------------------------------------- keys

describe("hauska keys (ported from hauska-mcp-server keys.test.ts)", () => {
  it("generateKey makes hk_<prefix>_<43> per tier with a sha256 hash", () => {
    for (const tier of TIERS) {
      const k = generateKey(tier);
      expect(k.tier).toBe(tier);
      expect(k.raw).toMatch(/^hk_(free|pro|team|emb)_[A-Za-z0-9_-]{43}$/);
      expect(k.hash).toBe(hashKey(k.raw));
      expect(k.hash).toHaveLength(64);
    }
  });

  it("generateKey is unique across many invocations", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 256; i++) {
      const k = generateKey("developer_pro");
      expect(seen.has(k.raw)).toBe(false);
      seen.add(k.raw);
    }
  });

  it("hash scheme is pinned: existing keys in api_keys keep resolving", () => {
    expect(hashKey(PINNED_RAW)).toBe(PINNED_HASH);
    expect(parseKey(PINNED_RAW)).toEqual({ tier: "team", hash: PINNED_HASH });
  });

  it("parseKey rejects garbage", () => {
    for (const bad of ["", "hk_free_", "hk_free_short", "hk_xxx_" + "A".repeat(43), "not-a-key", "hk_pro_" + "!".repeat(43), "hk_pro_" + "A".repeat(42), "hk_pro_" + "A".repeat(44)]) {
      expect(parseKey(bad)).toBeNull();
    }
  });

  it("constantTimeEquals", () => {
    expect(constantTimeEquals("abc", "abc")).toBe(true);
    expect(constantTimeEquals("abc", "abd")).toBe(false);
    expect(constantTimeEquals("abc", "abcd")).toBe(false);
  });
});

// -------------------------------------------------------------- tier limits

describe("tier limits (defaults unchanged from hauska-mcp-server)", () => {
  it("returns the same defaults", () => {
    expect(limitsForTier("free")).toEqual({ rpm: 120, daily: 10_000 });
    expect(limitsForTier("developer_pro")).toEqual({ rpm: 600, daily: 50_000 });
    expect(limitsForTier("team")).toEqual({ rpm: 3_000, daily: 500_000 });
    expect(limitsForTier("embedder")).toEqual({ rpm: 0, daily: 0 });
  });
});

// -------------------------------------------------------------- rate limit

describe("rate limiter (ported)", () => {
  it("trips rpm, then resets next minute", async () => {
    const store = new MemoryRateLimitStore();
    const t0 = Date.UTC(2026, 0, 1, 12, 0, 5);
    for (let i = 0; i < 3; i++) expect((await checkRateLimit(store, "key:a", { rpm: 3, daily: 0 }, t0)).allowed).toBe(true);
    const over = await checkRateLimit(store, "key:a", { rpm: 3, daily: 0 }, t0);
    expect(over).toMatchObject({ allowed: false, reason: "rpm", remaining_rpm: 0 });
    expect((await checkRateLimit(store, "key:a", { rpm: 3, daily: 0 }, t0 + 60_000)).allowed).toBe(true);
  });

  it("trips daily before rpm and unmetered axes report -1", async () => {
    const store = new MemoryRateLimitStore();
    const t0 = Date.UTC(2026, 0, 1, 12, 0, 5);
    await checkRateLimit(store, "key:b", { rpm: 0, daily: 1 }, t0);
    const over = await checkRateLimit(store, "key:b", { rpm: 0, daily: 1 }, t0);
    expect(over).toEqual({ allowed: false, reason: "daily", remaining_rpm: -1, remaining_daily: 0 });
    expect(await checkRateLimit(store, "key:c", { rpm: 0, daily: 0 }, t0)).toEqual({ allowed: true, reason: "ok", remaining_rpm: -1, remaining_daily: -1 });
  });

  it("uses the same counter_key format as hauska-mcp-server", async () => {
    const seen: string[] = [];
    const spy: RateLimitStore = { incrWithTtl: async (k) => (seen.push(k), 1) };
    await checkRateLimit(spy, "key:abc", { rpm: 5, daily: 5 }, Date.UTC(2026, 11, 23, 1, 2, 3));
    expect(seen[0]).toBe("rl:daily:key:abc:20261223");
    expect(seen[1]).toMatch(/^rl:rpm:key:abc:\d+$/);
  });

  it("Postgres store upserts into rate_limit_counters", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = { query: async (sql: string, params: unknown[]) => (calls.push({ sql, params }), { rows: [{ count: "7" }] }) };
    const n = await new PostgresRateLimitStore(() => pool as never).incrWithTtl("k", 60);
    expect(n).toBe(7);
    expect(calls[0]!.sql).toContain("INSERT INTO rate_limit_counters");
    expect(calls[0]!.params).toEqual(["k", 60]);
  });

  it("resilient store degrades to memory (never throws) and recovers after the retry window", async () => {
    let healthy = false;
    const primary: RateLimitStore = { incrWithTtl: async () => { if (!healthy) throw new Error("down"); return 42; } };
    const store = new ResilientRateLimitStore(primary);
    let now = 1_000_000;
    store.setClock(() => now);
    expect(await store.incrWithTtl("k", 60)).toBe(1);
    expect(store.degraded).toBe(true);
    expect(await store.incrWithTtl("k", 60)).toBe(2);
    healthy = true;
    now += 61_000;
    expect(await store.incrWithTtl("k", 60)).toBe(42);
    expect(store.degraded).toBe(false);
  });
});

// ------------------------------------------------------------- pg store SQL

describe("pg key store reads the hauska_mcp api_keys table by sha256 hash", () => {
  it("findKeyByHash queries api_keys.key_hash and maps the row", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const row = {
      key_id: "k1", key_hash: PINNED_HASH, tier: "team", product: "cortex", jurisdiction_tenant: "example_tx",
      platform_internal: false, owner_email: "s@example.invalid", owner_name: null, created_at: new Date(0),
      last_used_at: null, status: "active", notes: null, stripe_customer_id: null,
    };
    const pool = { query: async (sql: string, params: unknown[]) => (calls.push({ sql, params }), { rows: [row] }) };
    const found = await pgKeyStore(() => pool as never).findKeyByHash(PINNED_HASH);
    expect(calls[0]!.sql).toMatch(/FROM api_keys WHERE key_hash = \$1/);
    expect(calls[0]!.params).toEqual([PINNED_HASH]);
    expect(found?.product).toBe("reporting"); // legacy cortex normalised, as in hauska-mcp-server
    expect(found?.jurisdiction_tenant).toBe("example_tx");
  });

  it("castKeyRow rejects an invalid tier", () => {
    expect(() => castKeyRow({ tier: "gold" })).toThrow(/invalid tier/);
  });
});

// ----------------------------------------------------------------- whoami

describe("whoamiFromContext (ported from auth-whoami.test.ts)", () => {
  it("anonymous has no tenant and no key material", () => {
    const body = whoamiFromContext({ tier: "free_anonymous" });
    expect(body).toEqual({ anonymous: true, jurisdiction_tenant: null });
  });
  it("identified returns the tenant and never key material", () => {
    const body = whoamiFromContext({ tier: "free", key_id: "key-fixture", jurisdiction_tenant: "fixture-city" });
    expect(body).toEqual({ anonymous: false, jurisdiction_tenant: "fixture-city" });
    expect(JSON.stringify(body)).not.toMatch(/key-fixture/);
  });
  it("identified without a tenant binding returns null tenant", () => {
    expect(whoamiFromContext({ tier: "free", key_id: "key-open", jurisdiction_tenant: "  " })).toEqual({ anonymous: false, jurisdiction_tenant: null });
  });
});

describe("GET /auth/whoami over HTTP (wire contract for smartcity-dashboards tenancy.mjs)", () => {
  it("a real-shaped tenant key resolves to its tenant, byte-exact body", async () => {
    const keys = new MemoryKeyStore();
    keys.rows.push(fakeRow({ raw: PINNED_RAW, jurisdiction_tenant: "example_tx" }));
    await withHttpServer(appWith(keys), async (base) => {
      const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": PINNED_RAW } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/application\/json/);
      expect(await res.text()).toBe('{"anonymous":false,"jurisdiction_tenant":"example_tx"}');
      expect(await tenantAsSmartcityParsesIt(base, PINNED_RAW)).toBe("example_tx");
    });
    expect(keys.touched).toHaveLength(2);
  });

  it("a trimmed header and a padded tenant both resolve as tenancy.mjs expects", async () => {
    const keys = new MemoryKeyStore();
    keys.rows.push(fakeRow({ raw: PINNED_RAW, jurisdiction_tenant: " example_tx " }));
    await withHttpServer(appWith(keys), async (base) => {
      const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": `  ${PINNED_RAW}  ` } });
      expect(await res.json()).toEqual({ anonymous: false, jurisdiction_tenant: "example_tx" });
    });
  });

  it("key with no tenant -> null tenant -> smartcity resolves to null (no pack unlock)", async () => {
    const keys = new MemoryKeyStore();
    keys.rows.push(fakeRow({ raw: PINNED_RAW, jurisdiction_tenant: null }));
    await withHttpServer(appWith(keys), async (base) => {
      const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": PINNED_RAW } });
      expect(await res.text()).toBe('{"anonymous":false,"jurisdiction_tenant":null}');
      expect(await tenantAsSmartcityParsesIt(base, PINNED_RAW)).toBeNull();
    });
  });

  it("anonymous call answers anonymous:true", async () => {
    await withHttpServer(appWith(new MemoryKeyStore()), async (base) => {
      const res = await fetch(`${base}/auth/whoami`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('{"anonymous":true,"jurisdiction_tenant":null}');
    });
  });

  it("bad shape -> 401 -32001 Invalid API key format.", async () => {
    await withHttpServer(appWith(new MemoryKeyStore()), async (base) => {
      const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": "not-a-key" } });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ jsonrpc: "2.0", error: { code: -32001, message: "Invalid API key format." }, id: null });
      expect(await tenantAsSmartcityParsesIt(base, "not-a-key")).toBeNull();
    });
  });

  it("unknown key -> 401 -32001 Unknown API key.", async () => {
    await withHttpServer(appWith(new MemoryKeyStore()), async (base) => {
      const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": PINNED_RAW } });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ jsonrpc: "2.0", error: { code: -32001, message: "Unknown API key." }, id: null });
    });
  });

  it("revoked key -> 403 -32003, smartcity resolves null", async () => {
    const keys = new MemoryKeyStore();
    keys.rows.push(fakeRow({ raw: PINNED_RAW, status: "revoked" }));
    await withHttpServer(appWith(keys), async (base) => {
      const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": PINNED_RAW } });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ jsonrpc: "2.0", error: { code: -32003, message: 'API key status is "revoked". Contact support@hauska.dev.' }, id: null });
      expect(await tenantAsSmartcityParsesIt(base, PINNED_RAW)).toBeNull();
      expect(keys.touched).toHaveLength(0);
    });
  });

  it("db error -> 503 -32002 (no key material in the body)", async () => {
    const keys = new MemoryKeyStore();
    keys.failFind = true;
    await withHttpServer(appWith(keys), async (base) => {
      const res = await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": PINNED_RAW } });
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ jsonrpc: "2.0", error: { code: -32002, message: "Auth backend unavailable." }, id: null });
      expect(text).not.toContain(PINNED_RAW);
    });
  });

  it("keyed rate limit -> 429 -32000 with band and tier", async () => {
    const keys = new MemoryKeyStore();
    keys.rows.push(fakeRow({ raw: PINNED_RAW, tier: "free" as Tier }));
    const saved = process.env.HAUSKA_FREE_KEY_RPM;
    process.env.HAUSKA_FREE_KEY_RPM = "2";
    try {
      await withHttpServer(appWith(keys), async (base) => {
        const hit = () => fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": PINNED_RAW } });
        expect((await hit()).status).toBe(200);
        expect((await hit()).status).toBe(200);
        const over = await hit();
        expect(over.status).toBe(429);
        expect(await over.json()).toEqual({
          jsonrpc: "2.0",
          error: { code: -32000, message: 'Rate limit exceeded for tier "free" on band "rpm".', data: { band: "rpm", tier: "free" } },
          id: null,
        });
        expect(await tenantAsSmartcityParsesIt(base, PINNED_RAW)).toBeNull();
      });
    } finally {
      if (saved === undefined) delete process.env.HAUSKA_FREE_KEY_RPM;
      else process.env.HAUSKA_FREE_KEY_RPM = saved;
    }
  });

  it("anonymous IP rate limit -> 429 with the free-tier message", async () => {
    const saved = process.env.HAUSKA_FREE_IP_RPM;
    process.env.HAUSKA_FREE_IP_RPM = "1";
    try {
      await withHttpServer(appWith(new MemoryKeyStore()), async (base) => {
        expect((await fetch(`${base}/auth/whoami`)).status).toBe(200);
        const over = await fetch(`${base}/auth/whoami`);
        expect(over.status).toBe(429);
        expect(((await over.json()) as { error: { message: string } }).error.message).toBe(
          "Rate limit exceeded for the free tier. Request an API key at hauska.dev for higher limits.",
        );
      });
    } finally {
      if (saved === undefined) delete process.env.HAUSKA_FREE_IP_RPM;
      else process.env.HAUSKA_FREE_IP_RPM = saved;
    }
  });

  it("a rate-limit store failure never blocks the caller (fail-open, as before)", async () => {
    const keys = new MemoryKeyStore();
    keys.rows.push(fakeRow({ raw: PINNED_RAW }));
    const broken: RateLimitStore = { incrWithTtl: async () => { throw new Error("redis down"); } };
    await withHttpServer(appWith(keys, broken), async (base) => {
      expect(await tenantAsSmartcityParsesIt(base, PINNED_RAW)).toBe("example_tx");
    });
  });
});

// ------------------------------------------------------------------ admin

describe("/admin/keys (ported mint endpoint)", () => {
  const ADMIN = "synthetic-admin-bootstrap-not-real";
  const savedAdmin = process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY;
  afterEach(() => {
    if (savedAdmin === undefined) delete process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY;
    else process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY = savedAdmin;
  });
  const adminHeaders = { "x-hauska-admin-key": ADMIN, "content-type": "application/json" };

  it("503 while HAUSKA_ADMIN_BOOTSTRAP_KEY is unset, 401 on a wrong or missing key", async () => {
    delete process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY;
    await withHttpServer(appWith(new MemoryKeyStore()), async (base) => {
      const off = await fetch(`${base}/admin/keys`, { headers: adminHeaders });
      expect(off.status).toBe(503);
      expect(await off.json()).toEqual({ error: "Admin endpoints disabled: HAUSKA_ADMIN_BOOTSTRAP_KEY not set." });
      process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY = ADMIN;
      const bad = await fetch(`${base}/admin/keys`, { headers: { "x-hauska-admin-key": "wrong" } });
      expect(bad.status).toBe(401);
      expect(await bad.json()).toEqual({ error: "Invalid admin bootstrap key." });
      expect((await fetch(`${base}/admin/keys`)).status).toBe(401);
    });
  });

  it("mints a key: 201, raw_key once, stored hash matches, and the minted key then resolves on whoami", async () => {
    process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY = ADMIN;
    const keys = new MemoryKeyStore();
    await withHttpServer(appWith(keys), async (base) => {
      const res = await fetch(`${base}/admin/keys`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ tier: "team", jurisdiction_tenant: "example_tx", owner_email: "synthetic@example.invalid", notes: "synthetic" }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(
        ["created_at", "jurisdiction_tenant", "key_id", "last_used_at", "notes", "owner_email", "owner_name", "platform_internal", "product", "raw_key", "status", "stripe_customer_id", "tier", "warning"],
      );
      expect(body.warning).toBe("The raw_key field is shown only on creation. Store it now; it cannot be retrieved later.");
      expect(body.product).toBe("public");
      expect(String(body.raw_key)).toMatch(/^hk_team_[A-Za-z0-9_-]{43}$/);
      expect(keys.rows[0]!.key_hash).toBe(hashKey(String(body.raw_key)));
      expect("key_hash" in body).toBe(false);
      expect(await tenantAsSmartcityParsesIt(base, String(body.raw_key))).toBe("example_tx");
    });
  });

  it("400 on a bad body with flattened details", async () => {
    process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY = ADMIN;
    await withHttpServer(appWith(new MemoryKeyStore()), async (base) => {
      const res = await fetch(`${base}/admin/keys`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ tier: "gold" }) });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; details: { fieldErrors: Record<string, unknown> } };
      expect(body.error).toBe("Invalid body");
      expect(Object.keys(body.details.fieldErrors).sort()).toEqual(["owner_email", "tier"]);
    });
  });

  it("lists without raw key or hash, patches, revokes, 404s", async () => {
    process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY = ADMIN;
    const keys = new MemoryKeyStore();
    keys.rows.push(fakeRow({ raw: PINNED_RAW }));
    await withHttpServer(appWith(keys), async (base) => {
      const list = await (await fetch(`${base}/admin/keys`, { headers: adminHeaders })).text();
      expect(list).not.toContain(PINNED_HASH);
      expect(list).not.toContain("key_hash");
      expect(JSON.parse(list).keys).toHaveLength(1);

      const id = keys.rows[0]!.key_id;
      const patched = await fetch(`${base}/admin/keys/${id}`, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ notes: "n" }) });
      expect(patched.status).toBe(200);
      expect(((await patched.json()) as { notes: string }).notes).toBe("n");

      const empty = await fetch(`${base}/admin/keys/${id}`, { method: "PATCH", headers: adminHeaders, body: "{}" });
      expect(empty.status).toBe(400);

      const gone = await fetch(`${base}/admin/keys/nope`, { method: "DELETE", headers: adminHeaders });
      expect(gone.status).toBe(404);
      expect(await gone.json()).toEqual({ error: "Key not found." });

      const revoked = await fetch(`${base}/admin/keys/${id}`, { method: "DELETE", headers: adminHeaders });
      expect(((await revoked.json()) as { status: string }).status).toBe("revoked");
      expect((await fetch(`${base}/auth/whoami`, { headers: { "x-hauska-key": PINNED_RAW } })).status).toBe(403);
    });
  });

  it("store failures answer the declared 500 bodies", async () => {
    process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY = ADMIN;
    const boom = async () => { throw new Error("db down"); };
    const keys = Object.assign(new MemoryKeyStore(), { insertKey: boom, listKeys: boom });
    await withHttpServer(appWith(keys), async (base) => {
      const mint = await fetch(`${base}/admin/keys`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ tier: "free", owner_email: "a@example.invalid" }) });
      expect(mint.status).toBe(500);
      expect(await mint.json()).toEqual({ error: "Mint failed." });
      const list = await fetch(`${base}/admin/keys`, { headers: adminHeaders });
      expect(await list.json()).toEqual({ error: "List failed." });
    });
  });

  it("buildAdminRouter is exported for reuse", () => {
    expect(typeof buildAdminRouter).toBe("function");
  });
});
