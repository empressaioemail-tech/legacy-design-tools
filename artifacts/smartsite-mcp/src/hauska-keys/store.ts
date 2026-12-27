/**
 * api_keys access on the `hauska_mcp` database (same table and columns
 * hauska-mcp-server uses: migrations 001/002/004/005/006 there). This module
 * reads and writes the existing schema; it never creates tables.
 *
 * The pool is built from HAUSKA_MCP_DATABASE_URL ONLY. It deliberately never
 * falls back to DATABASE_URL, which in this service is the legacy-design-tools
 * database, not the key store.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";

import { isTier, normalizeStoredProduct, type Product, type Tier } from "./tiers.js";

export type KeyStatus = "active" | "revoked" | "past_due" | "canceled";

export interface ApiKeyRow {
  key_id: string;
  key_hash: string;
  tier: Tier;
  product: Product;
  jurisdiction_tenant: string | null;
  platform_internal: boolean;
  owner_email: string;
  owner_name: string | null;
  created_at: Date;
  last_used_at: Date | null;
  status: KeyStatus;
  notes: string | null;
  stripe_customer_id: string | null;
}

/** Public-safe projection. Never includes key_hash. */
export interface ApiKeyPublic {
  key_id: string;
  tier: Tier;
  product: Product;
  jurisdiction_tenant: string | null;
  platform_internal: boolean;
  owner_email: string;
  owner_name: string | null;
  created_at: string;
  last_used_at: string | null;
  status: KeyStatus;
  notes: string | null;
  stripe_customer_id: string | null;
}

export interface InsertKeyParams {
  key_hash: string;
  tier: Tier;
  product: Product;
  jurisdiction_tenant?: string | null;
  platform_internal?: boolean;
  owner_email: string;
  owner_name?: string | null;
  notes?: string | null;
}

export interface UpdateKeyPatch {
  tier?: Tier;
  product?: Product;
  jurisdiction_tenant?: string | null;
  platform_internal?: boolean;
  status?: KeyStatus;
  notes?: string | null;
  stripe_customer_id?: string | null;
}

/** The seam tests inject; production uses pgKeyStore(). */
export interface KeyStore {
  findKeyByHash(hash: string): Promise<ApiKeyRow | null>;
  touchLastUsed(keyId: string): void;
  insertKey(params: InsertKeyParams): Promise<ApiKeyPublic>;
  listKeys(): Promise<ApiKeyPublic[]>;
  updateKey(keyId: string, patch: UpdateKeyPatch): Promise<ApiKeyPublic | null>;
  revokeKey(keyId: string): Promise<ApiKeyPublic | null>;
}

let pool: pg.Pool | null = null;

export function hauskaKeysDatabaseConfigured(): boolean {
  return Boolean(process.env.HAUSKA_MCP_DATABASE_URL?.trim());
}

export function getKeysPool(): pg.Pool {
  if (pool) return pool;
  const connectionString = process.env.HAUSKA_MCP_DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("HAUSKA_MCP_DATABASE_URL is not set. Cannot initialize the key-store pool.");
  }
  pool = new pg.Pool({
    connectionString,
    max: parseInt(process.env.HAUSKA_MCP_DATABASE_POOL_MAX ?? "5", 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  return pool;
}

export async function closeKeysPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

function rowToPublic(row: ApiKeyRow): ApiKeyPublic {
  return {
    key_id: row.key_id,
    tier: row.tier,
    product: row.product,
    jurisdiction_tenant: row.jurisdiction_tenant,
    platform_internal: row.platform_internal,
    owner_email: row.owner_email,
    owner_name: row.owner_name,
    created_at: row.created_at.toISOString(),
    last_used_at: row.last_used_at ? row.last_used_at.toISOString() : null,
    status: row.status,
    notes: row.notes,
    stripe_customer_id: row.stripe_customer_id,
  };
}

export function castKeyRow(raw: Record<string, unknown>): ApiKeyRow {
  const tier = raw.tier;
  if (typeof tier !== "string" || !isTier(tier)) {
    throw new Error(`api_keys row has invalid tier: ${String(tier)}`);
  }
  const productRaw = raw.product;
  const product: Product = typeof productRaw === "string" ? normalizeStoredProduct(productRaw) : "public";
  return {
    key_id: raw.key_id as string,
    key_hash: raw.key_hash as string,
    tier,
    product,
    jurisdiction_tenant: typeof raw.jurisdiction_tenant === "string" ? raw.jurisdiction_tenant : null,
    platform_internal: raw.platform_internal === true,
    owner_email: raw.owner_email as string,
    owner_name: (raw.owner_name as string | null) ?? null,
    created_at: raw.created_at as Date,
    last_used_at: (raw.last_used_at as Date | null) ?? null,
    status: raw.status as KeyStatus,
    notes: (raw.notes as string | null) ?? null,
    stripe_customer_id: typeof raw.stripe_customer_id === "string" ? raw.stripe_customer_id : null,
  };
}

const SELECT_COLS =
  "key_id, key_hash, tier, product, jurisdiction_tenant, platform_internal, owner_email, owner_name, created_at, last_used_at, status, notes, stripe_customer_id";

export function pgKeyStore(getPool: () => pg.Pool = getKeysPool): KeyStore {
  const store: KeyStore = {
    async findKeyByHash(hash) {
      const result = await getPool().query<Record<string, unknown>>(
        `SELECT ${SELECT_COLS} FROM api_keys WHERE key_hash = $1`,
        [hash],
      );
      const row = result.rows[0];
      return row ? castKeyRow(row) : null;
    },

    // Fire-and-forget: the auth path must not fail because of a stale-stat write.
    touchLastUsed(keyId) {
      try {
        getPool()
          .query("UPDATE api_keys SET last_used_at = NOW() WHERE key_id = $1", [keyId])
          .catch(() => {});
      } catch {
        // pool not configured: nothing to touch.
      }
    },

    async insertKey(params) {
      const result = await getPool().query<Record<string, unknown>>(
        `INSERT INTO api_keys (key_id, key_hash, tier, product, jurisdiction_tenant, platform_internal, owner_email, owner_name, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${SELECT_COLS}`,
        [
          randomUUID(),
          params.key_hash,
          params.tier,
          params.product,
          params.jurisdiction_tenant ?? null,
          params.platform_internal ?? false,
          params.owner_email,
          params.owner_name ?? null,
          params.notes ?? null,
        ],
      );
      if (!result.rows[0]) throw new Error("insertKey: INSERT returned no row.");
      return rowToPublic(castKeyRow(result.rows[0]));
    },

    async listKeys() {
      const result = await getPool().query<Record<string, unknown>>(
        `SELECT ${SELECT_COLS} FROM api_keys ORDER BY created_at DESC`,
      );
      return result.rows.map((r) => rowToPublic(castKeyRow(r)));
    },

    async updateKey(keyId, patch) {
      const sets: string[] = [];
      const values: unknown[] = [];
      let i = 1;
      const add = (col: string, v: unknown) => {
        sets.push(`${col} = $${i++}`);
        values.push(v);
      };
      if (patch.tier !== undefined) add("tier", patch.tier);
      if (patch.product !== undefined) add("product", patch.product);
      if (patch.jurisdiction_tenant !== undefined) add("jurisdiction_tenant", patch.jurisdiction_tenant);
      if (patch.platform_internal !== undefined) add("platform_internal", patch.platform_internal);
      if (patch.status !== undefined) add("status", patch.status);
      if (patch.notes !== undefined) add("notes", patch.notes);
      if (patch.stripe_customer_id !== undefined) add("stripe_customer_id", patch.stripe_customer_id);
      if (sets.length === 0) {
        const result = await getPool().query<Record<string, unknown>>(
          `SELECT ${SELECT_COLS} FROM api_keys WHERE key_id = $1`,
          [keyId],
        );
        const row = result.rows[0];
        return row ? rowToPublic(castKeyRow(row)) : null;
      }
      values.push(keyId);
      const result = await getPool().query<Record<string, unknown>>(
        `UPDATE api_keys SET ${sets.join(", ")} WHERE key_id = $${i} RETURNING ${SELECT_COLS}`,
        values,
      );
      const row = result.rows[0];
      return row ? rowToPublic(castKeyRow(row)) : null;
    },

    async revokeKey(keyId) {
      return store.updateKey(keyId, { status: "revoked" });
    },
  };
  return store;
}
