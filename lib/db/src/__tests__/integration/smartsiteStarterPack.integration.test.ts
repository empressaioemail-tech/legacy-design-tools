/**
 * The Smart Site starter pack against a REAL Postgres, built from the shipped migrations (0118 + 0124) plus stub
 * users / identity tables. Skips when no database is configured.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  FREE_GRANT_CREDITS,
  charge,
  grantFree,
  grantSignupCredits,
  readStarterPack,
  readState,
} from "../../smartsiteCredits";

const URL_ = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const HAS_DB = Boolean(URL_);
const drizzle = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "drizzle");
const MIG_CREDITS = readFileSync(join(drizzle, "0118_smartsite_credits.sql"), "utf8");
const MIG_STARTER = readFileSync(join(drizzle, "0124_smartsite_starter_pack.sql"), "utf8");

describe.skipIf(!HAS_DB)("smartsite starter pack", () => {
  const schema = `ssp_${Date.now()}_${randomBytes(3).toString("hex")}`;
  let pool: pg.Pool;
  let admin: pg.Pool;
  let n = 0;

  async function account(identities: Array<{ provider?: string; subject?: string; email?: string; verified?: boolean }>) {
    const id = `user_${++n}`;
    await pool.query(`INSERT INTO users (id) VALUES ($1)`, [id]);
    for (const [i, ident] of identities.entries()) {
      await pool.query(`INSERT INTO pe_user_identities (user_id, provider, subject, email, email_verified) VALUES ($1,$2,$3,$4,$5)`, [
        id,
        ident.provider ?? "email",
        ident.subject ?? `${id}-${i}`,
        ident.email ?? `${id}@example.test`,
        ident.verified ?? true,
      ]);
    }
    return id;
  }
  const setAmount = (v: string) =>
    pool.query(
      `INSERT INTO smartsite_settings (key, value) VALUES ('starter_pack_credits', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [v],
    );
  const balance = async (id: string) => (await readState(pool, id)).balance;
  const count = async (table: string) => Number((await pool.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: URL_ });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: URL_, options: `-c search_path=${schema}`, max: 10 });
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(`CREATE TABLE pe_user_identities (user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, provider text NOT NULL,
      subject text NOT NULL, email text, email_verified boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now())`);
    await pool.query(MIG_CREDITS);
    await pool.query(MIG_STARTER);
    await pool.query(MIG_STARTER); // safe to run again
  });
  beforeEach(async () => {
    await pool.query(`TRUNCATE users, smartsite_settings, smartsite_signup_grant_keys CASCADE`);
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it("a new account gets the pack once; the row says why and the guard keys are hashed", async () => {
    await setAmount("500");
    const u = await account([{ provider: "google", subject: "g-1", email: "a@example.test" }]);
    expect(await grantSignupCredits(pool, { owner: u })).toEqual({ granted: true, program: "starter_pack", credits: 500 });
    expect(await grantSignupCredits(pool, { owner: u })).toEqual({ granted: false, reason: "already_granted" });
    expect(await balance(u)).toBe(500);
    expect(await readStarterPack(pool, u)).toEqual({ starterPackGranted: true, starterPackCredits: 500 });
    const row = (await pool.query(`SELECT kind, note, ref FROM smartsite_credit_ledger WHERE owner_user_id = $1`, [u])).rows;
    expect(row).toEqual([{ kind: "grant_free", note: "starter_pack", ref: "starter-pack" }]);
    const keys = (await pool.query(`SELECT key_kind, key_hash FROM smartsite_signup_grant_keys ORDER BY key_kind`)).rows;
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    expect(keys).toEqual([
      { key_kind: "email", key_hash: sha("email:a@example.test") },
      { key_kind: "google", key_hash: sha("google:g-1") },
    ]);
  });

  it("the amount is read at each grant: a change applies to the next account without a restart", async () => {
    await setAmount("100");
    const a = await account([{}]);
    await grantSignupCredits(pool, { owner: a });
    await setAmount("250");
    const b = await account([{}]);
    await grantSignupCredits(pool, { owner: b });
    expect([await balance(a), await balance(b)]).toEqual([100, 250]);
  });

  it("a second account with the same normalized email gets nothing", async () => {
    await setAmount("500");
    const a = await account([{ email: "john.smith@gmail.com" }]);
    const b = await account([{ email: "JohnSmith+again@GoogleMail.com" }]);
    await grantSignupCredits(pool, { owner: a });
    expect(await grantSignupCredits(pool, { owner: b })).toEqual({ granted: false, reason: "already_claimed" });
    expect(await balance(b)).toBe(0);
  });

  it("a repeat Google subject gets nothing, even after the first account is deleted", async () => {
    await setAmount("500");
    const a = await account([{ provider: "google", subject: "g-same", email: "one@example.test" }]);
    await grantSignupCredits(pool, { owner: a });
    await pool.query(`DELETE FROM users WHERE id = $1`, [a]);
    const b = await account([{ provider: "google", subject: "g-same", email: "two@example.test" }]);
    expect(await grantSignupCredits(pool, { owner: b })).toEqual({ granted: false, reason: "already_claimed" });
    expect(await balance(b)).toBe(0);
    // The refused attempt left no key behind for the new address.
    expect(await count("smartsite_signup_grant_keys")).toBe(2);
  });

  it("an email that already had the old free grant gets no starter pack", async () => {
    const a = await account([{ email: "old@example.test" }]);
    await grantFree(pool, { owner: a, email: "old@example.test", emailVerified: true });
    await setAmount("500");
    expect(await grantSignupCredits(pool, { owner: a })).toEqual({ granted: false, reason: "already_granted" });
    const b = await account([{ email: "old+2@example.test" }]);
    expect(await grantSignupCredits(pool, { owner: b })).toEqual({ granted: false, reason: "already_claimed" });
  });

  it("amount 0, or a value that is not a whole number, grants nothing", async () => {
    for (const v of ["0", "-5", "ten", "1.5", ""]) {
      await setAmount(v);
      const u = await account([{}]);
      expect(await grantSignupCredits(pool, { owner: u })).toEqual({ granted: false, reason: "disabled" });
      expect(await balance(u)).toBe(0);
    }
    expect(await count("smartsite_credit_ledger")).toBe(0);
    expect(await count("smartsite_signup_grant_keys")).toBe(0);
  });

  it("with no setting row nothing changes: the catalog's free grant, and no starter pack", async () => {
    const u = await account([{}]);
    expect(await grantSignupCredits(pool, { owner: u })).toEqual({ granted: true, program: "free" });
    expect(await balance(u)).toBe(FREE_GRANT_CREDITS);
    expect(await readStarterPack(pool, u)).toEqual({ starterPackGranted: false, starterPackCredits: 0 });
  });

  it("an unverified email earns nothing", async () => {
    await setAmount("500");
    const u = await account([{ verified: false }]);
    expect(await grantSignupCredits(pool, { owner: u })).toEqual({ granted: false, reason: "no_verified_email" });
  });

  it("concurrent first sign-ins grant once: the same account, and two accounts of one person", async () => {
    await setAmount("500");
    const u = await account([{ provider: "google", subject: "g-race" }]);
    const same = await Promise.all(Array.from({ length: 8 }, () => grantSignupCredits(pool, { owner: u })));
    expect(same.filter((r) => r.granted)).toHaveLength(1);
    expect(await balance(u)).toBe(500);

    const twins = [await account([{ email: "twin+1@example.test" }]), await account([{ email: "twin+2@example.test" }])];
    const both = await Promise.all(twins.map((owner) => grantSignupCredits(pool, { owner })));
    expect(both.filter((r) => r.granted)).toHaveLength(1);
    expect((await balance(twins[0]!)) + (await balance(twins[1]!))).toBe(500);
  });

  it("a paid action draws the starter balance down, and stops at zero", async () => {
    await setAmount("150");
    const u = await account([{}]);
    await grantSignupCredits(pool, { owner: u });
    const first = await charge(pool, { owner: u, action: "lookup", parcelNodeId: "48055:1", ref: "r1" });
    expect(first).toMatchObject({ ok: true, charged: true, credits: 100, balanceAfter: 50 });
    const second = await charge(pool, { owner: u, action: "lookup", parcelNodeId: "48055:2", ref: "r2" });
    expect(second).toMatchObject({ ok: false, error: "add_card" });
    expect(await balance(u)).toBe(50);
  });
});
