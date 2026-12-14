/**
 * Smart Site credits (Dec 6 build, PART A): the ledger, the charging rules and
 * the monthly billing, against a REAL Postgres.
 *
 * The suite builds its own schema from the migration file itself
 * (`drizzle/0118_smartsite_credits.sql`) plus a stub `users` table, so what is
 * under test is the shipped DDL, not an ORM's idea of it. Stripe is a fake that
 * honours idempotency keys the way Stripe does.
 *
 * Skips when no database is configured.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CONTINUE_CHARGE_CREDITS,
  FREE_GRANT_CREDITS,
  SAFETY_LIMIT_CREDITS,
  accountSummary,
  applyCheckoutCompleted,
  billMonthEnd,
  catalogDigestSource,
  charge,
  chargeSafetyLimit,
  chargeWatchDay,
  grantFree,
  grantPaid,
  isLookupPaid,
  isRunPaid,
  licensedOwnerCredits,
  periodBounds,
  periodOf,
  readState,
  REPORT_REUSE_WINDOW_DAYS,
  retryUnpaidBills,
  reverse,
  runMonthEndBilling,
  setCardOnFile,
  setMonthlyCap,
  type OffSessionChargeResult,
  type StripePort,
} from "../../smartsiteCredits";
import { createHash } from "node:crypto";

const URL_ = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const HAS_DB = Boolean(URL_);
const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(join(here, "..", "..", "..", "drizzle", "0118_smartsite_credits.sql"), "utf8");

/** A Stripe that, like the real one, returns the first result for a repeated idempotency key. */
function fakeStripe(opts: { decline?: () => boolean } = {}) {
  const byKey = new Map<string, OffSessionChargeResult>();
  const calls: Array<{ key: string; amountCents: number }> = [];
  let realCharges = 0;
  const port: StripePort = {
    async createContinueCheckout() {
      return { id: "cs_test_1", url: "https://checkout.test/cs_test_1" };
    },
    async createCardUpdateCheckout() {
      return { id: "cs_test_2", url: "https://checkout.test/cs_test_2" };
    },
    async retrievePaymentIntent(id) {
      return { id, customerId: "cus_test_1", paymentMethodId: "pm_test_1", amountCents: 1000, status: "succeeded" };
    },
    async retrieveSetupIntent(id) {
      return { id, customerId: "cus_test_1", paymentMethodId: "pm_test_new" };
    },
    async chargeOffSession(i) {
      calls.push({ key: i.idempotencyKey, amountCents: i.amountCents });
      const seen = byKey.get(i.idempotencyKey);
      if (seen) return seen;
      realCharges++;
      const res: OffSessionChargeResult = opts.decline?.()
        ? { ok: false, error: "card_declined", paymentIntentId: `pi_fail_${realCharges}` }
        : { ok: true, paymentIntentId: `pi_bill_${realCharges}` };
      byKey.set(i.idempotencyKey, res);
      return res;
    },
  };
  return { port, calls, realCharges: () => realCharges };
}

describe.skipIf(!HAS_DB)("smartsite credits ledger", () => {
  const schema = `ssc_${Date.now()}_${randomBytes(3).toString("hex")}`;
  let pool: pg.Pool;
  let admin: pg.Pool;
  let n = 0;
  let owner = "";

  async function newOwner(): Promise<string> {
    const id = `user_${++n}_${randomBytes(2).toString("hex")}`;
    await pool.query(`INSERT INTO users (id) VALUES ($1)`, [id]);
    return id;
  }
  /** Free $10, then the $10 charge to continue with a saved card. */
  const EARLY = new Date("2026-10-01T15:00:00Z");
  /** Free $10, then the $10 charge to continue with a saved card (2,000 credits in all). */
  async function paidAccount(o: string, now: Date = EARLY) {
    await grantFree(pool, { owner: o, email: `${o}@example.com`, emailVerified: true, now });
    await grantPaid(pool, { owner: o, paymentRef: `pi:${o}`, stripeCustomerId: "cus_test_1", paymentMethodId: "pm_test_1", now });
  }
  async function use(o: string, credits: number, ref: string, now?: Date) {
    const r = await charge(pool, { owner: o, action: "licensed_owner", credits, ref, now });
    expect(r.ok).toBe(true);
  }
  /** Uses everything held and `extra` credits more: the account ends `extra` past zero. */
  async function spendDown(o: string, extra: number, ref: string, now?: Date) {
    const bal = (await readState(pool, o)).balance;
    const r = await charge(pool, { owner: o, action: "licensed_owner", credits: bal + extra, ref, now });
    expect(r.ok).toBe(true);
  }

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: URL_ });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: URL_, options: `-c search_path=${schema}`, max: 20 });
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(MIGRATION);
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });
  beforeEach(async () => {
    owner = await newOwner();
  });

  it("applies the migration twice without error (idempotent DDL)", async () => {
    await expect(pool.query(MIGRATION)).resolves.toBeDefined();
  });

  describe("the ledger", () => {
    it("is append-only by construction: no source file updates or deletes ledger rows", () => {
      const dir = join(here, "..", "..", "smartsiteCredits");
      for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
        const src = readFileSync(join(dir, f), "utf8");
        expect(src, f).not.toMatch(/UPDATE\s+smartsite_credit_ledger/i);
        expect(src, f).not.toMatch(/DELETE\s+FROM\s+smartsite_credit_ledger/i);
      }
    });

    it("refuses a row whose sign does not fit its kind", async () => {
      await grantFree(pool, { owner, email: "a@example.com", emailVerified: true });
      await expect(
        pool.query(`INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits) VALUES ($1, 'spend', 50)`, [owner]),
      ).rejects.toThrow(/sign_chk/);
    });

    it("the free $10 is once per account and once per verified email, and never for an unverified one", async () => {
      const a = await grantFree(pool, { owner, email: "First.Last+x@gmail.com", emailVerified: true });
      expect(a.granted).toBe(true);
      expect((await grantFree(pool, { owner, email: "first.last@gmail.com", emailVerified: true })).granted).toBe(false);
      const other = await newOwner();
      expect((await grantFree(pool, { owner: other, email: "FIRSTLAST@gmail.com", emailVerified: true })).granted).toBe(false);
      const third = await newOwner();
      expect(await grantFree(pool, { owner: third, email: "x@example.com", emailVerified: false })).toEqual({ granted: false, reason: "email_not_verified" });
      expect((await readState(pool, owner)).balance).toBe(FREE_GRANT_CREDITS);
    });

    it("sums the balance, never stores it: grant, spend, reversal", async () => {
      await grantFree(pool, { owner, email: "b@example.com", emailVerified: true });
      await charge(pool, { owner, action: "feasibility_study", ref: "run-1" });
      expect((await readState(pool, owner)).balance).toBe(0);
      await reverse(pool, { owner, ref: "run-1" });
      expect((await readState(pool, owner)).balance).toBe(1000);
    });
  });

  describe("proof: a lookup is charged once in 30 days", () => {
    it("charges 100 once, free again inside 30 days, charged again after", async () => {
      await grantFree(pool, { owner, email: "c@example.com", emailVerified: true });
      const t0 = new Date("2026-12-01T15:00:00Z");
      const first = await charge(pool, { owner, action: "lookup", parcelNodeId: "48021:R1", ref: "lookup:R1:a", now: t0 });
      expect(first).toMatchObject({ ok: true, charged: true, credits: 100, balanceAfter: 900 });
      const again = await charge(pool, { owner, action: "lookup", parcelNodeId: "48021:R1", ref: "lookup:R1:b", now: new Date(t0.getTime() + 29 * 86_400_000) });
      expect(again).toMatchObject({ ok: true, charged: false, reason: "already_paid", balanceAfter: 900 });
      // a different property is a different lookup
      const other = await charge(pool, { owner, action: "lookup", parcelNodeId: "48021:R2", ref: "lookup:R2:a", now: t0 });
      expect(other).toMatchObject({ ok: true, charged: true, balanceAfter: 800 });
      const later = await charge(pool, { owner, action: "lookup", parcelNodeId: "48021:R1", ref: "lookup:R1:c", now: new Date(t0.getTime() + 31 * 86_400_000) });
      expect(later).toMatchObject({ ok: true, charged: true, credits: 100 });
      expect(await isLookupPaid(pool, owner, "48021:R1", t0)).toBe(true);
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id=$1 AND kind='spend' AND parcel_node_id='48021:R1'`, [owner]);
      expect(rows[0].n).toBe(2);
    });

    it("two overlapping lookups of one property charge once", async () => {
      await grantFree(pool, { owner, email: "d@example.com", emailVerified: true });
      const results = await Promise.all(
        [1, 2, 3, 4].map((i) => charge(pool, { owner, action: "lookup", parcelNodeId: "48021:R9", ref: `lookup:R9:${i}` })),
      );
      expect(results.filter((r) => r.ok && r.charged).length).toBe(1);
      expect((await readState(pool, owner)).balance).toBe(900);
    });

    it("a lookup that failed (reversed) is not 'paid' and may be charged again", async () => {
      await grantFree(pool, { owner, email: "e@example.com", emailVerified: true });
      await charge(pool, { owner, action: "lookup", parcelNodeId: "48021:R3", ref: "lookup:R3:a" });
      await reverse(pool, { owner, ref: "lookup:R3:a" });
      expect(await isLookupPaid(pool, owner, "48021:R3")).toBe(false);
      const r = await charge(pool, { owner, action: "lookup", parcelNodeId: "48021:R3", ref: "lookup:R3:b" });
      expect(r).toMatchObject({ ok: true, charged: true });
    });
  });

  describe("proof: a failed report is reversed", () => {
    it("reversal gives the credits back once; a re-download of a paid run is free", async () => {
      await grantFree(pool, { owner, email: "f@example.com", emailVerified: true });
      const r = await charge(pool, { owner, action: "flood_drainage", ref: "run-flood-1" });
      expect(r).toMatchObject({ ok: true, charged: true, credits: 700, balanceAfter: 300 });
      // downloading the same PDF again is free
      expect(await isRunPaid(pool, owner, "run-flood-1")).toBe(true);
      expect(await charge(pool, { owner, action: "flood_drainage", ref: "run-flood-1" })).toMatchObject({ ok: true, charged: false, reason: "already_paid", balanceAfter: 300 });
      // the report fails: reverse it, twice (the second is a no-op)
      expect(await reverse(pool, { owner, ref: "run-flood-1", note: "report failed" })).toEqual({ reversed: true, credits: 700 });
      expect(await reverse(pool, { owner, ref: "run-flood-1" })).toEqual({ reversed: false, credits: 0 });
      expect((await readState(pool, owner)).balance).toBe(1000);
      expect(await isRunPaid(pool, owner, "run-flood-1")).toBe(false);
      // a reversed reference is never silently re-used as 'already paid'
      expect(await charge(pool, { owner, action: "flood_drainage", ref: "run-flood-1" })).toMatchObject({ ok: false, error: "ref_reused" });
    });
  });

  describe("a paid report run also opens the 30-day lookup for its parcel", () => {
    const P = "48021:RPT1";
    const lookupSpends = async (o: string, parcel: string) =>
      (await pool.query(`SELECT count(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id=$1 AND kind='spend' AND action='lookup' AND parcel_node_id=$2`, [o, parcel])).rows[0].n as number;

    it("a report run opens the lookup and no separate lookup is charged", async () => {
      await grantFree(pool, { owner, email: "rpt1@example.com", emailVerified: true });
      const r = await charge(pool, { owner, action: "feasibility_study", parcelNodeId: P, ref: "feasibility_study:" + P + ":run1" });
      expect(r).toMatchObject({ ok: true, charged: true, credits: 1000 });
      expect(await isLookupPaid(pool, owner, P)).toBe(true);
      // the lookup itself is now free, and writes no row of its own
      expect(await charge(pool, { owner, action: "lookup", parcelNodeId: P, ref: "lookup:" + P + ":x" })).toMatchObject({ ok: true, charged: false, reason: "already_paid" });
      expect(await lookupSpends(owner, P)).toBe(0);
      expect((await readState(pool, owner)).balance).toBe(0);
    });

    it("a report after a paid lookup charges only the report", async () => {
      await grantFree(pool, { owner, email: "rpt2@example.com", emailVerified: true });
      await charge(pool, { owner, action: "lookup", parcelNodeId: P, ref: "lookup:" + P + ":a" });
      const r = await charge(pool, { owner, action: "site_plan", parcelNodeId: P, ref: "site_plan:" + P + ":run1" });
      expect(r).toMatchObject({ ok: true, charged: true, credits: 700, balanceAfter: 200 });
      expect(await lookupSpends(owner, P)).toBe(1);
    });

    it("reversing a failed report takes the lookup it opened away", async () => {
      await grantFree(pool, { owner, email: "rpt3@example.com", emailVerified: true });
      const ref = "flood_drainage:" + P + ":run1";
      await charge(pool, { owner, action: "flood_drainage", parcelNodeId: P, ref });
      expect(await isLookupPaid(pool, owner, P)).toBe(true);
      await reverse(pool, { owner, ref });
      expect(await isLookupPaid(pool, owner, P)).toBe(false);
      expect((await readState(pool, owner)).balance).toBe(1000);
    });

    it("reversing a failed report keeps a lookup that was bought on its own", async () => {
      await grantFree(pool, { owner, email: "rpt4@example.com", emailVerified: true });
      await charge(pool, { owner, action: "lookup", parcelNodeId: P, ref: "lookup:" + P + ":a" });
      const ref = "terrain_export:" + P + ":run1";
      await charge(pool, { owner, action: "terrain_export", parcelNodeId: P, ref });
      await reverse(pool, { owner, ref });
      expect(await isLookupPaid(pool, owner, P)).toBe(true);
      expect((await readState(pool, owner)).balance).toBe(900);
    });
  });

  describe("proof: one paid MCP report run covers every format of it for 30 days (reuseWithinDays)", () => {
    const P = "48021:RUSE1";
    const T0 = new Date("2026-12-01T15:00:00Z");
    const days = (n: number) => new Date(T0.getTime() + n * 86_400_000);
    const spends = async (o: string, action: string) =>
      (await pool.query(`SELECT count(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id=$1 AND kind='spend' AND action=$2 AND parcel_node_id=$3`, [o, action, P])).rows[0].n as number;
    const run = (o: string, window: string, now: Date) =>
      charge(pool, { owner: o, action: "flood_drainage", parcelNodeId: P, ref: "flood_drainage:" + P + ":" + window, reuseWithinDays: REPORT_REUSE_WINDOW_DAYS, now });

    it("a new run window inside 30 days is free; the 31st day charges again", async () => {
      await grantFree(pool, { owner, email: "ruse1@example.com", emailVerified: true, now: T0 });
      expect(await run(owner, "mcp-1", T0)).toMatchObject({ ok: true, charged: true, credits: 700 });
      // day 20: a later window, another format of the same study: free, no row written
      expect(await run(owner, "mcp-2", days(20))).toMatchObject({ ok: true, charged: false, reason: "already_paid", balanceAfter: 300 });
      expect(await spends(owner, "flood_drainage")).toBe(1);
      // 31 days after the first run the window is closed: balance 300 cannot buy 700 before a first paid top-up
      expect(await run(owner, "mcp-3", days(31))).toMatchObject({ ok: false, error: "add_card" });
    });

    it("without the reuse window the same call charges (the web keeps its own rules)", async () => {
      await grantFree(pool, { owner, email: "ruse2@example.com", emailVerified: true, now: T0 });
      await charge(pool, { owner, action: "flood_drainage", parcelNodeId: P, ref: "flood_drainage:" + P + ":a", now: T0 });
      const r = await charge(pool, { owner, action: "flood_drainage", parcelNodeId: P, ref: "flood_drainage:" + P + ":b", now: days(2) });
      expect(r).toMatchObject({ ok: false, error: "add_card" });
    });

    it("a with-building run is its own unlock: a plain run does not cover it, nor the reverse, nor another building", async () => {
      await grantFree(pool, { owner, email: "ruse-b@example.com", emailVerified: true, now: T0 });
      const B1 = "0123456789abcdef";
      const B2 = "fedcba9876543210";
      const runB = (window: string, hash: string, now: Date) =>
        charge(pool, { owner, action: "flood_drainage", parcelNodeId: P, ref: "flood_drainage:" + P + ":" + window + "~b" + hash, reuseWithinDays: REPORT_REUSE_WINDOW_DAYS, reuseVariant: hash, now });
      expect(await run(owner, "mcp-1", T0)).toMatchObject({ ok: true, charged: true, credits: 700 });
      // balance is 300: a with-building run must be charged (refused for want of credit), not handed the plain run's unlock
      expect(await runB("mcp-2", B1, days(1))).toMatchObject({ ok: false, error: "add_card" });
      expect(await run(owner, "mcp-3", days(2))).toMatchObject({ ok: true, charged: false, reason: "already_paid" });
    });

    it("a paid with-building run covers the same building only", async () => {
      await grantFree(pool, { owner, email: "ruse-c@example.com", emailVerified: true, now: T0 });
      const B1 = "0123456789abcdef";
      const B2 = "fedcba9876543210";
      const runB = (window: string, hash: string, now: Date) =>
        charge(pool, { owner, action: "flood_drainage", parcelNodeId: P, ref: "flood_drainage:" + P + ":" + window + "~b" + hash, reuseWithinDays: REPORT_REUSE_WINDOW_DAYS, reuseVariant: hash, now });
      expect(await runB("mcp-1", B1, T0)).toMatchObject({ ok: true, charged: true, credits: 700 });
      expect(await runB("mcp-2", B1, days(3))).toMatchObject({ ok: true, charged: false, reason: "already_paid" });
      expect(await runB("mcp-3", B2, days(3))).toMatchObject({ ok: false, error: "add_card" });
      // the plain report is not covered by the with-building run
      expect(await run(owner, "mcp-4", days(3))).toMatchObject({ ok: false, error: "add_card" });
    });

    it("a reversed (failed) run never counts as paid, and the retry is a new run that charges", async () => {
      await grantFree(pool, { owner, email: "ruse3@example.com", emailVerified: true, now: T0 });
      await run(owner, "mcp-1", T0);
      await reverse(pool, { owner, ref: "flood_drainage:" + P + ":mcp-1" });
      // the reversed ref itself is refused (the connector then walks to the next run key)
      expect(await run(owner, "mcp-1", days(0))).toMatchObject({ ok: false, error: "ref_reused" });
      expect(await run(owner, "mcp-1-r1", days(0))).toMatchObject({ ok: true, charged: true, credits: 700 });
      // and that retry, once paid, covers a later window
      expect(await run(owner, "mcp-9", days(5))).toMatchObject({ ok: true, charged: false, reason: "already_paid" });
    });

    it("another report kind, or another parcel, is its own charge", async () => {
      await paidAccount(owner, T0);
      await run(owner, "mcp-1", T0);
      const terrain = await charge(pool, { owner, action: "terrain_export", parcelNodeId: P, ref: "terrain_export:" + P + ":mcp-1", reuseWithinDays: REPORT_REUSE_WINDOW_DAYS, now: T0 });
      expect(terrain).toMatchObject({ ok: true, charged: true });
      const other = await charge(pool, { owner, action: "flood_drainage", parcelNodeId: "48021:RUSE2", ref: "flood_drainage:48021:RUSE2:mcp-1", reuseWithinDays: REPORT_REUSE_WINDOW_DAYS, now: T0 });
      expect(other).toMatchObject({ ok: true, charged: true });
    });
  });

  describe("proof: the free $10 can buy a licensed-data lookup", () => {
    it("charges the licensed owner record against the free grant with no first-paid lock", async () => {
      await grantFree(pool, { owner, email: "g@example.com", emailVerified: true });
      const cost = licensedOwnerCredits(12.4); // our cost x 3, rounded up
      expect(cost).toBe(38);
      const before = await readState(pool, owner);
      expect(before.hasPaid).toBe(false);
      const bought = await charge(pool, { owner, action: "licensed_owner", credits: cost, parcelNodeId: "48021:R5", ref: "lic-1" });
      expect(bought).toMatchObject({ ok: true, charged: true, credits: 38 });
      expect((await readState(pool, owner)).balance).toBe(before.balance - 38);
    });
  });

  describe("proof: two concurrent spends of the last credit, only one wins", () => {
    it("really overlaps: both spends are blocked on the account lock at the same time, then exactly one wins", async () => {
      await grantFree(pool, { owner, email: "h@example.com", emailVerified: true });
      await charge(pool, { owner, action: "feasibility_study", credits: 900, ref: "burn" }); // 100 credits left: one screen-sized spend
      expect((await readState(pool, owner)).balance).toBe(100);

      // Hold the account lock so both spends are in flight and waiting together.
      const holder = await pool.connect();
      await holder.query("BEGIN");
      await holder.query(`SELECT 1 FROM smartsite_credit_accounts WHERE owner_user_id = $1 FOR UPDATE`, [owner]);
      const a = charge(pool, { owner, action: "lookup", parcelNodeId: "p:A", ref: "race-a" });
      const b = charge(pool, { owner, action: "lookup", parcelNodeId: "p:B", ref: "race-b" });
      // Wait until Postgres reports BOTH waiting on the lock.
      let waiting = 0;
      for (let i = 0; i < 100 && waiting < 2; i++) {
        const w = await admin.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%smartsite_credit_accounts%FOR UPDATE%' AND pid <> pg_backend_pid()`,
        );
        waiting = w.rows[0].n;
        if (waiting < 2) await new Promise((r) => setTimeout(r, 25));
      }
      expect(waiting).toBe(2);
      await holder.query("COMMIT");
      holder.release();
      const [ra, rb] = await Promise.all([a, b]);
      const wins = [ra, rb].filter((r) => r.ok && r.charged);
      const losses = [ra, rb].filter((r) => !r.ok);
      expect(wins.length).toBe(1);
      expect(losses.length).toBe(1);
      expect(losses[0]).toMatchObject({ ok: false, error: "add_card" });
      expect((await readState(pool, owner)).balance).toBe(0);
    });

    it("a burst of 12 concurrent spends against 3 credits' worth lets exactly 3 through", async () => {
      await grantFree(pool, { owner, email: "i@example.com", emailVerified: true });
      await charge(pool, { owner, action: "feasibility_study", credits: 970, ref: "burn2" }); // 30 left = three 10-credit screens
      const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => charge(pool, { owner, action: "screen_parcel", ref: `screen-${i}` })));
      expect(rs.filter((r) => r.ok && r.charged).length).toBe(3);
      expect(rs.filter((r) => !r.ok).length).toBe(9);
      expect((await readState(pool, owner)).balance).toBe(0);
    });
  });

  describe("the first $10 and the rules around it", () => {
    it("before the first paid $10 the balance cannot go below zero; after it, usage runs past zero onto the card", async () => {
      await grantFree(pool, { owner, email: "j@example.com", emailVerified: true });
      await charge(pool, { owner, action: "feasibility_study", ref: "r1" });
      expect(await charge(pool, { owner, action: "screen_parcel", ref: "r2" })).toMatchObject({ ok: false, error: "add_card" });
      await grantPaid(pool, { owner, paymentRef: "pi:j", stripeCustomerId: "cus_test_1", paymentMethodId: "pm_test_1" });
      expect((await readState(pool, owner)).balance).toBe(CONTINUE_CHARGE_CREDITS);
      const big = await charge(pool, { owner, action: "licensed_owner", credits: 1500, ref: "past-zero" });
      expect(big).toMatchObject({ ok: true, charged: true, balanceAfter: -500, owedAfter: 500 });
      const s = await accountSummary(pool, owner, new Date("2026-12-10T12:00:00Z"));
      expect(s.meter).toEqual({ kind: "used_this_month", credits: 500, billedOn: "2026-12-31" });
    });

    it("a replayed grant_paid grants once; a tampered amount grants nothing", async () => {
      const fs = fakeStripe();
      const session = { metadata: { checkout_kind: "ss_credits_continue", ss_owner_user_id: owner }, payment_status: "paid", amount_total: 1000, payment_intent: "pi_x1", customer: "cus_test_1" };
      expect(await applyCheckoutCompleted(pool, fs.port, session)).toMatchObject({ ok: true, granted: true });
      expect(await applyCheckoutCompleted(pool, fs.port, session)).toMatchObject({ ok: true, granted: false });
      expect((await readState(pool, owner)).balance).toBe(1000);
      const other = await newOwner();
      expect(await applyCheckoutCompleted(pool, fs.port, { ...session, metadata: { checkout_kind: "ss_credits_continue", ss_owner_user_id: other }, amount_total: 100000, payment_intent: "pi_x2" })).toEqual({ ok: false, error: "quote_mismatch" });
      expect(await applyCheckoutCompleted(pool, fs.port, { ...session, metadata: { checkout_kind: "ss_credits_continue", ss_owner_user_id: other }, payment_status: "unpaid", payment_intent: "pi_x3" })).toEqual({ ok: false, error: "payment_not_settled" });
      expect((await readState(pool, other)).balance).toBe(0);
      const st = await readState(pool, owner);
      expect(st.hasCard).toBe(true);
    });

    it("the customer's monthly cap stops paid actions at the cap", async () => {
      await paidAccount(owner);
      await setMonthlyCap(pool, owner, 1500);
      expect(await charge(pool, { owner, action: "feasibility_study", ref: "c1" })).toMatchObject({ ok: true, charged: true }); // 1000 used
      expect(await charge(pool, { owner, action: "terrain_export", ref: "c2" })).toMatchObject({ ok: true, charged: true }); // 1500 used
      expect(await charge(pool, { owner, action: "screen_parcel", ref: "c3" })).toMatchObject({ ok: false, error: "monthly_cap" });
    });

    it("the watch is one row a day for all watched properties and totals count x 10 over the month", async () => {
      await paidAccount(owner);
      let total = 0;
      for (let d = 1; d <= 30; d++) {
        const r = await chargeWatchDay(pool, { owner, day: `2026-11-${String(d).padStart(2, "0")}`, watchedCount: 3, daysInMonth: 30, dayOfMonth: d });
        if (r.ok && r.charged) total += r.credits;
      }
      expect(total).toBe(30);
      const rows = await pool.query(`SELECT count(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id=$1 AND action='watch_property'`, [owner]);
      expect(rows.rows[0].n).toBe(30);
    });
  });

  describe("billing: month end", () => {
    const DEC_SPEND = new Date("2026-12-15T18:00:00Z");
    
    it("proof: a month under $10 is not charged and rolls into the next bill", async () => {
      const fs = fakeStripe();
      await paidAccount(owner);
      await spendDown(owner, 400, "nov-1", new Date("2026-11-10T18:00:00Z")); // 400 past zero in November
      const nov = await billMonthEnd(pool, fs.port, owner, new Date("2026-12-01T12:00:00Z"));
      expect(nov).toEqual({ status: "rolls_over", owedCredits: 400 });
      expect(fs.calls.length).toBe(0);
      expect((await pool.query(`SELECT count(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id=$1 AND kind='monthly_bill'`, [owner])).rows[0].n).toBe(0);
      // December adds 700 more: the January bill is 1100, one charge
      await use(owner, 700, "dec-1", DEC_SPEND);
      const dec = await billMonthEnd(pool, fs.port, owner, new Date("2027-01-01T12:00:00Z"));
      expect(dec).toMatchObject({ status: "paid", credits: 1100 });
      expect(fs.calls).toEqual([{ key: expect.stringContaining(`ss-bill:${owner}:monthend:2026-12`), amountCents: 1100 }]);
      expect((await readState(pool, owner)).balance).toBe(0);
    });

    it("proof: a replayed month-end job charges once", async () => {
      const fs = fakeStripe();
      await paidAccount(owner);
      await spendDown(owner, 2500, "nov-big", new Date("2026-11-10T18:00:00Z"));
      const first = await billMonthEnd(pool, fs.port, owner, new Date("2026-12-01T09:00:00Z"));
      expect(first).toMatchObject({ status: "paid", credits: 2500 });
      const replay = await billMonthEnd(pool, fs.port, owner, new Date("2026-12-01T09:05:00Z"));
      expect(replay).toMatchObject({ status: "already_paid" });
      // the whole job, replayed twice and overlapping, still charges once
      const jobs = await Promise.all([runMonthEndBilling(pool, fs.port, new Date("2026-12-01T10:00:00Z")), runMonthEndBilling(pool, fs.port, new Date("2026-12-01T10:00:01Z"))]);
      expect(jobs.length).toBe(2);
      // other accounts in this schema may be billed by the job; this account is charged once
      const mine = fs.calls.filter((c) => c.key.includes(owner));
      expect(mine.length).toBe(1);
      const bills = await pool.query(`SELECT count(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id=$1 AND kind IN ('monthly_bill','bill_payment')`, [owner]);
      expect(bills.rows[0].n).toBe(2); // one bill row, one payment row
      expect((await readState(pool, owner)).balance).toBe(0);
    });

    it("usage after the month ended is not in that month's bill", async () => {
      const fs = fakeStripe();
      await paidAccount(owner);
      await spendDown(owner, 1500, "nov-a", new Date("2026-11-20T18:00:00Z"));
      await use(owner, 900, "dec-early", new Date("2026-12-01T07:00:00Z")); // 1:00 am Central, Dec 1
      const r = await billMonthEnd(pool, fs.port, owner, new Date("2026-12-01T12:00:00Z"));
      expect(r).toMatchObject({ status: "paid", credits: 1500 });
    });

    it("a failed charge leaves the bill unpaid and pauses paid actions only; a new card retries it", async () => {
      let decline = true;
      const fs = fakeStripe({ decline: () => decline });
      await paidAccount(owner);
      await spendDown(owner, 3000, "nov-f", new Date("2026-11-10T18:00:00Z"));
      const out = await billMonthEnd(pool, fs.port, owner, new Date("2026-12-01T12:00:00Z"));
      expect(out).toMatchObject({ status: "failed", credits: 3000, error: "card_declined" });
      const st = await readState(pool, owner, new Date("2026-12-02T12:00:00Z"));
      expect(st.paused).toBe(true);
      expect(await charge(pool, { owner, action: "feasibility_study", ref: "while-paused", now: new Date("2026-12-02T12:00:00Z") })).toMatchObject({ ok: false, error: "payment_failed" });
      // free things are untouched: a lookup the account already paid for is still 'paid'
      // (reads never consult the pause) and nothing was deleted
      expect((await pool.query(`SELECT count(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id=$1`, [owner])).rows[0].n).toBeGreaterThan(3);
      // the customer updates the card (setup checkout) and the bill is retried on it
      decline = false;
      const upd = await applyCheckoutCompleted(pool, fs.port, { metadata: { checkout_kind: "ss_credits_card", ss_owner_user_id: owner }, setup_intent: "seti_1", customer: "cus_test_1" });
      expect(upd).toEqual({ ok: true, kind: "ss_credits_card", retried: 1 });
      const after = await readState(pool, owner, new Date("2026-12-02T12:00:00Z"));
      expect(after.paused).toBe(false);
      expect(after.balance).toBe(0);
      expect(await charge(pool, { owner, action: "screen_parcel", ref: "after-fix", now: new Date("2026-12-02T12:00:00Z") })).toMatchObject({ ok: true, charged: true });
      expect(await retryUnpaidBills(pool, fs.port, owner)).toEqual([]);
    });
  });

  describe("billing: the mid-month safety limit", () => {
    it("proof: owed reaching the limit is charged then, not at month end; below it is not", async () => {
      const fs = fakeStripe();
      await paidAccount(owner);
      const mid = new Date("2026-12-12T18:00:00Z");
      expect(await chargeSafetyLimit(pool, fs.port, owner, mid)).toEqual({ status: "nothing_owed" });
      const r1 = await charge(pool, { owner, action: "licensed_owner", credits: 2000 + 24000, ref: "big-1", now: mid });
      expect(r1).toMatchObject({ ok: true, charged: true, owedAfter: 24000, safetyLimitReached: false });
      expect(await chargeSafetyLimit(pool, fs.port, owner, mid)).toEqual({ status: "below_safety_limit", owedCredits: 24000 });
      expect(fs.calls.length).toBe(0);
      const r2 = await charge(pool, { owner, action: "licensed_owner", credits: 1500, ref: "big-2", now: mid });
      expect(r2).toMatchObject({ ok: true, charged: true, owedAfter: 25500, safetyLimitReached: true });
      const lim = await chargeSafetyLimit(pool, fs.port, owner, mid);
      expect(lim).toMatchObject({ status: "paid", credits: 25500 });
      expect(fs.calls).toEqual([{ key: expect.stringContaining(`limit:2026-12:1`), amountCents: 25500 }]);
      expect((await readState(pool, owner, mid)).balance).toBe(0);
      // the same moment replayed charges nothing more
      expect(await chargeSafetyLimit(pool, fs.port, owner, mid)).toEqual({ status: "nothing_owed" });
      expect(fs.realCharges()).toBe(1);
      expect(SAFETY_LIMIT_CREDITS).toBe(25000);
    });
  });

  describe("billing months follow America/Chicago", () => {
    it("11:30 pm Central on the 31st is still that month", () => {
      expect(periodOf(new Date("2026-12-01T05:30:00Z"))).toBe("2026-11"); // 11:30 pm CST Nov 30
      expect(periodOf(new Date("2026-12-01T06:00:00Z"))).toBe("2026-12"); // midnight CST
      expect(periodBounds("2026-12").start.toISOString()).toBe("2026-12-01T06:00:00.000Z");
      expect(periodBounds("2026-06").start.toISOString()).toBe("2026-06-01T05:00:00.000Z"); // CDT
    });
  });

  describe("the catalog", () => {
    it("pins its digest (hauska-map pins the same literal)", () => {
      const digest = createHash("sha256").update(catalogDigestSource()).digest("hex");
      expect(digest).toBe(CATALOG_DIGEST);
    });
  });
});

// Pinned. Change the catalog, then update this literal AND hauska-map's copy + its pinned literal.
const CATALOG_DIGEST = "fae583fd6350f3489d5caf565320b294d22c6f215eb16182109e91affdd576fc";
