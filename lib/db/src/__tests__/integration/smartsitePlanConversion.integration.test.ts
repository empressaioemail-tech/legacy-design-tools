/**
 * Smart Site plan conversion against a REAL Postgres, Stripe faked.
 * Builds its schema from migration 0118 itself plus stub users / entitlement /
 * identity tables carrying the columns the job reads and writes.
 * Skips when no database is configured.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FREE_GRANT_CREDITS,
  convertPlanAccounts,
  conversionRef,
  readState,
  type ConversionPaidInvoice,
  type ConversionSubscription,
  type PlanConversionStripePort,
} from "../../smartsiteCredits";

const URL_ = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const HAS_DB = Boolean(URL_);
const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(join(here, "..", "..", "..", "drizzle", "0118_smartsite_credits.sql"), "utf8");

const DAY = 86_400_000;
const NOW = new Date("2026-12-16T12:00:00Z");
// A 30-day period with 15 days left, $49.00 paid: 2450 credits unused.
const MID = { start: new Date(NOW.getTime() - 15 * DAY), end: new Date(NOW.getTime() + 15 * DAY), paid: 4900 };

function fakeStripe() {
  const subs = new Map<string, ConversionSubscription[]>();
  const invoices = new Map<string, ConversionPaidInvoice | null>();
  const calls: string[] = [];
  const failCancel = new Set<string>();
  const failRead = new Set<string>();
  const port: PlanConversionStripePort = {
    async listSubscriptions(customerId) {
      calls.push(`list:${customerId}`);
      if (failRead.has(customerId)) throw new Error("stripe_subscriptions_unreadable");
      return subs.get(customerId) ?? [];
    },
    async latestPaidInvoice(subscriptionId) {
      calls.push(`invoice:${subscriptionId}`);
      return invoices.get(subscriptionId) ?? null;
    },
    async cancelAtPeriodEnd(subscriptionId) {
      calls.push(`cancel_at_period_end:${subscriptionId}`);
      if (failCancel.has(subscriptionId)) throw new Error("stripe_cancel_at_period_end_failed");
      for (const list of subs.values()) for (const s of list) if (s.id === subscriptionId) s.cancelAtPeriodEnd = true;
      return { cancelAtPeriodEnd: true };
    },
  };
  return {
    port,
    calls,
    failCancel,
    failRead,
    addSub(customerId: string, subId: string, o: { status?: string; cancelAtPeriodEnd?: boolean; invoice?: { start: Date; end: Date; paid: number } | null } = {}) {
      subs.set(customerId, [{ id: subId, status: o.status ?? "active", cancelAtPeriodEnd: o.cancelAtPeriodEnd ?? false }]);
      const i = o.invoice === undefined ? MID : o.invoice;
      invoices.set(subId, i ? { id: `in_${subId}`, amountPaidCents: i.paid, periodStart: i.start, periodEnd: i.end } : null);
    },
    cancels: () => calls.filter((c) => c.startsWith("cancel_at_period_end")).length,
  };
}

describe.skipIf(!HAS_DB)("smartsite plan conversion", () => {
  const schema = `spc_${Date.now()}_${randomBytes(3).toString("hex")}`;
  let pool: pg.Pool;
  let admin: pg.Pool;
  let n = 0;

  async function account(o: { source: string | null; tier?: string | null; verifiedEmail?: boolean; customer?: boolean }) {
    const id = `user_${++n}_${randomBytes(2).toString("hex")}`;
    await pool.query(`INSERT INTO users (id) VALUES ($1)`, [id]);
    await pool.query(
      `INSERT INTO pe_user_entitlements (owner_user_id, access_tier, entitlement_source, subscription_tier, seats_purchased, billing_interval, stripe_customer_id)
       VALUES ($1, 'paid', $2, $3, 3, 'month', $4)`,
      [id, o.source, o.tier ?? null, o.customer === false ? null : `cus_${id}`],
    );
    if (o.verifiedEmail !== false) {
      await pool.query(`INSERT INTO pe_user_identities (user_id, email, email_verified) VALUES ($1, $2, true)`, [id, `${id}@example.com`]);
    }
    return id;
  }
  const row = async (id: string) => (await pool.query(`SELECT * FROM pe_user_entitlements WHERE owner_user_id = $1`, [id])).rows[0];
  const ledger = async (id: string) => (await pool.query(`SELECT kind, delta_credits::int AS d, ref FROM smartsite_credit_ledger WHERE owner_user_id = $1 ORDER BY created_at, kind`, [id])).rows;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: URL_ });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: URL_, options: `-c search_path=${schema}`, max: 5 });
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(`CREATE TABLE pe_user_entitlements (
      owner_user_id text PRIMARY KEY REFERENCES users(id), access_tier text NOT NULL DEFAULT 'free', dev_role boolean NOT NULL DEFAULT false,
      entitlement_source text, stripe_customer_id text, subscription_tier text, seats_purchased integer, billing_interval text,
      updated_at timestamptz NOT NULL DEFAULT now())`);
    await pool.query(`CREATE TABLE pe_user_identities (user_id text NOT NULL REFERENCES users(id), provider text NOT NULL DEFAULT 'email', subject text, email text, email_verified boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now())`);
    await pool.query(MIGRATION);
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  // Each test reads only its own accounts, so other tests' rows (already converted, or left paid on purpose) are ignored.
  const mine = (results: Awaited<ReturnType<typeof convertPlanAccounts>>, ids: string[]) => results.filter((r) => ids.includes(r.userId));

  it("subscriber: cancel at period end once, prorated credits, free $10, old row stops granting", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_sub", tier: "solo" });
    fs.addSub(`cus_${u}`, `sub_${u}`);
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [u]);
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ action: "convert_subscriber", cancelScheduled: true, credits: 2450, freeGrant: "granted" });
    expect(fs.calls.filter((c) => c.includes(u))).toEqual([`list:cus_${u}`, `invoice:sub_${u}`, `cancel_at_period_end:sub_${u}`]);
    const rows = await ledger(u);
    expect(rows).toEqual(expect.arrayContaining([{ kind: "grant_free", d: FREE_GRANT_CREDITS, ref: "free-first-10" }, { kind: "grant_conversion", d: 2450, ref: conversionRef(u) }]));
    const st = await readState(pool, u, NOW);
    expect(st.balance).toBe(FREE_GRANT_CREDITS + 2450);
    expect(st.hasPaid).toBe(false); // a conversion credit is not "the first $10 was paid"
    expect(await row(u)).toMatchObject({ access_tier: "free", subscription_tier: null, seats_purchased: null, billing_interval: null, entitlement_source: null });
  });

  it("a rerun grants nothing twice and does not call cancel twice (even if the row is restored to paid)", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_sub", tier: "studio" });
    fs.addSub(`cus_${u}`, `sub_${u}`);
    await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW });
    expect(fs.cancels()).toBe(1);
    const before = await ledger(u);
    // 1) the plain rerun: the converted row is no longer a paid row.
    expect(mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: new Date(NOW.getTime() + DAY) }), [u])).toHaveLength(0);
    // 2) a webhook put the row back to paid: the ledger key and the subscription flag still hold.
    await pool.query(`UPDATE pe_user_entitlements SET access_tier = 'paid', entitlement_source = 'stripe_sub', subscription_tier = 'studio' WHERE owner_user_id = $1`, [u]);
    const again = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: new Date(NOW.getTime() + 2 * DAY) }), [u]);
    expect(again[0]).toMatchObject({ alreadyConverted: true, credits: 0, cancelAlreadySet: true, cancelScheduled: false, freeGrant: "already_granted" });
    expect(fs.cancels()).toBe(1);
    expect(await ledger(u)).toEqual(before);
    expect((await row(u)).access_tier).toBe("free");
  });

  it("dry run writes nothing and never asks Stripe to cancel", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_sub", tier: "solo" });
    fs.addSub(`cus_${u}`, `sub_${u}`);
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: false, now: NOW }), [u]);
    expect(res[0]).toMatchObject({ action: "convert_subscriber", cancelScheduled: true, credits: 2450, freeGrant: "would_grant" });
    expect(fs.cancels()).toBe(0);
    expect(await ledger(u)).toEqual([]);
    expect((await row(u)).access_tier).toBe("paid");
  });

  it("period already ended: no credits, still cancels at period end and gets the free $10", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_sub", tier: "solo" });
    fs.addSub(`cus_${u}`, `sub_${u}`, { invoice: { start: new Date(NOW.getTime() - 31 * DAY), end: new Date(NOW.getTime() - DAY), paid: 4900 } });
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [u]);
    expect(res[0]).toMatchObject({ credits: 0, freeGrant: "granted" });
    expect((await ledger(u)).map((r) => r.kind)).toEqual(["grant_free"]);
  });

  it("subscription already set to cancel: no Stripe write, credits still granted", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_sub", tier: "solo" });
    fs.addSub(`cus_${u}`, `sub_${u}`, { cancelAtPeriodEnd: true });
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [u]);
    expect(res[0]).toMatchObject({ cancelAlreadySet: true, cancelScheduled: false, credits: 2450 });
    expect(fs.cancels()).toBe(0);
  });

  it("promo accounts get only the free $10: no Stripe call, no conversion credit", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_promo", tier: "studio" });
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [u]);
    expect(res[0]).toMatchObject({ action: "convert_promo", credits: 0, cancelScheduled: false, freeGrant: "granted" });
    expect(fs.calls.filter((c) => c.includes(u))).toEqual([]);
    expect((await ledger(u)).map((r) => r.kind)).toEqual(["grant_free"]);
    expect((await readState(pool, u, NOW)).balance).toBe(FREE_GRANT_CREDITS);
    expect(await row(u)).toMatchObject({ access_tier: "free", subscription_tier: null });
    // rerun: nothing to find
    expect(mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [u])).toHaveLength(0);
  });

  it("an unknown or other paid source is skipped with its reason and left untouched", async () => {
    const fs = fakeStripe();
    const dev = await account({ source: "dev" });
    const unlock = await account({ source: "stripe_unlock" });
    const none = await account({ source: null });
    const weird = await account({ source: "mystery_source" });
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [dev, unlock, none, weird]);
    expect(res.every((r) => r.action === "skip" && r.cancelScheduled === false && r.credits === 0)).toBe(true);
    const reasons = Object.fromEntries(res.map((r) => [r.userId, r.skipReason]));
    expect(reasons).toEqual({ [dev]: "source_dev", [unlock]: "source_stripe_unlock", [none]: "source_missing", [weird]: "source_unknown" });
    for (const id of [dev, unlock, none, weird]) {
      expect((await row(id)).access_tier).toBe("paid");
      expect(await ledger(id)).toEqual([]);
    }
    expect(fs.calls.filter((c) => [dev, unlock, none, weird].some((id) => c.includes(id)))).toEqual([]);
  });

  it("a Stripe error on cancel leaves no ledger grant and the row paid; other accounts still convert; a retry succeeds", async () => {
    const fs = fakeStripe();
    const bad = await account({ source: "stripe_sub", tier: "solo" });
    const good = await account({ source: "stripe_promo", tier: "studio" });
    fs.addSub(`cus_${bad}`, `sub_${bad}`);
    fs.failCancel.add(`sub_${bad}`);
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [bad, good]);
    expect(res.find((r) => r.userId === bad)?.error).toMatch(/cancel_at_period_end_failed/);
    expect(res.find((r) => r.userId === good)?.error).toBeUndefined();
    expect(await ledger(bad)).toEqual([]);
    expect((await row(bad)).access_tier).toBe("paid");
    fs.failCancel.clear();
    const retry = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [bad]);
    expect(retry[0]).toMatchObject({ credits: 2450, freeGrant: "granted" });
    expect(fs.cancels()).toBe(2); // one failed attempt, one that went through
  });

  it("a Stripe error on read leaves no ledger grant", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_sub", tier: "solo" });
    fs.addSub(`cus_${u}`, `sub_${u}`);
    fs.failRead.add(`cus_${u}`);
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [u]);
    expect(res[0]!.error).toMatch(/unreadable/);
    expect(await ledger(u)).toEqual([]);
    expect((await row(u)).access_tier).toBe("paid");
  });

  it("subscriber cases the job will not guess at are skipped, not converted", async () => {
    const fs = fakeStripe();
    const noCust = await account({ source: "stripe_sub", tier: "solo", customer: false });
    const ended = await account({ source: "stripe_sub", tier: "solo" });
    fs.addSub(`cus_${ended}`, `sub_${ended}`, { status: "canceled" });
    const noInv = await account({ source: "stripe_sub", tier: "solo" });
    fs.addSub(`cus_${noInv}`, `sub_${noInv}`, { invoice: null });
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [noCust, ended, noInv]);
    expect(Object.fromEntries(res.map((r) => [r.userId, r.skipReason]))).toEqual({
      [noCust]: "no_stripe_customer",
      [ended]: "no_live_subscription",
      [noInv]: "no_paid_invoice",
    });
    expect(fs.cancels()).toBe(0);
    for (const id of [noCust, ended, noInv]) expect(await ledger(id)).toEqual([]);
  });

  it("no verified email: converts, the free $10 is left for the first sign-in claim", async () => {
    const fs = fakeStripe();
    const u = await account({ source: "stripe_promo", tier: "studio", verifiedEmail: false });
    const res = mine(await convertPlanAccounts(pool, fs.port, { apply: true, now: NOW }), [u]);
    expect(res[0]).toMatchObject({ action: "convert_promo", freeGrant: "pending_no_verified_email" });
    expect(await ledger(u)).toEqual([]);
  });

  it("the conversion row kind accepts only a positive amount", async () => {
    const u = await account({ source: "stripe_promo" });
    await expect(pool.query(`INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, ref) VALUES ($1, 'grant_conversion', -5, 'x')`, [u])).rejects.toThrow();
  });
});
