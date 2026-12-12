/**
 * Licensed data meter against a REAL Postgres. The suite builds its own schema
 * from the shipped migrations (0118 credits + 0120 meter) plus a stub `users`
 * table. The partner is the fake `sample` adapter. Skips when no database is set.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { grantFree, grantPaid, readState, setCardOnFile } from "../../smartsiteCredits";
import {
  LICENSED_MODULES,
  disableModule,
  enableModule,
  getModuleState,
  makeSampleProvider,
  priceCredits,
  quote,
  reconciliation,
  reconciliationCsv,
  resolveContract,
  run,
  setUserHidden,
  usageLedger,
} from "../../licensedData";

const URL_ = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const HAS_DB = Boolean(URL_);
const here = dirname(fileURLToPath(import.meta.url));
const drizzle = join(here, "..", "..", "..", "drizzle");
const MIG_CREDITS = readFileSync(join(drizzle, "0118_smartsite_credits.sql"), "utf8");
const MIG_METER = readFileSync(join(drizzle, "0120_licensed_data_meter.sql"), "utf8");

const MOD = "market_conditions";
const TERMS = LICENSED_MODULES[MOD]!.termsVersion;
const PROP = "48055:10068";
const T0 = new Date("2026-12-07T15:00:00Z");

describe("pricing math (no database)", () => {
  it("is cost x (1 + markup), rounded up to a whole credit", () => {
    expect(priceCredits(4, 1)).toBe(8);
    expect(priceCredits(5, 1)).toBe(10);
    expect(priceCredits(3, 0.5)).toBe(5); // 4.5 -> 5
    expect(priceCredits(5, 0.1)).toBe(6); // 5.5 -> 6, no float noise
    expect(priceCredits(10, 0.1)).toBe(11); // 11.000000000000002 must not become 12
    expect(priceCredits(0, 1)).toBe(0);
    expect(() => priceCredits(-1, 1)).toThrow();
  });

  it("markup defaults to 100% and the environment can change it", () => {
    expect(resolveContract("sample", {})!.markup).toBe(1);
    expect(resolveContract("sample", { LICENSED_DATA_MARKUP: "0.5" })!.markup).toBe(0.5);
    expect(resolveContract("sample", { LICENSED_DATA_MARKUP: "junk" })!.markup).toBe(1);
  });

  it("ships the contract switches off: no cache, no AI, no export, no bulk", () => {
    const c = resolveContract("sample", {})!;
    expect(c).toMatchObject({ cacheAllowed: false, ai: "none", export: false, bulk: false, killSwitch: false });
    expect(c.attributionLine.length).toBeGreaterThan(0);
  });

  it("quote lists the billable calls and the total before any call", () => {
    const c = resolveContract("sample", {})!;
    const q = quote({ module: MOD, product: "ownership_liens", propertyId: PROP }, makeSampleProvider(), c);
    if ("error" in q) throw new Error(q.error);
    expect(q.callCount).toBe(3);
    expect(q.calls.map((x) => x.kind)).toEqual(["ownership_record", "sale_history", "lien_record"]);
    expect(q.totalCredits).toBe(q.calls.reduce((s, x) => s + priceCredits(x.costCents, 1), 0));
    expect(quote({ module: MOD, product: "nope", propertyId: PROP }, makeSampleProvider(), c)).toEqual({ error: "unknown_product" });
  });
});

describe.skipIf(!HAS_DB)("licensed data meter", () => {
  const schema = `ldm_${Date.now()}_${randomBytes(3).toString("hex")}`;
  let pool: pg.Pool;
  let admin: pg.Pool;
  let n = 0;
  let acct = "";
  let req = 0;
  const reqId = () => `req-${++req}-${randomBytes(2).toString("hex")}`;

  async function newAccount(opts: { paid?: boolean; card?: boolean; enabled?: boolean } = {}): Promise<string> {
    const id = `user_${++n}_${randomBytes(2).toString("hex")}`;
    await pool.query(`INSERT INTO users (id) VALUES ($1)`, [id]);
    await grantFree(pool, { owner: id, email: `${id}@example.com`, emailVerified: true, now: T0 });
    if (opts.paid !== false) {
      await grantPaid(pool, { owner: id, paymentRef: `pi:${id}`, stripeCustomerId: "cus_1", paymentMethodId: opts.card === false ? undefined : "pm_1", now: T0 });
      if (opts.card === false) await pool.query(`UPDATE smartsite_credit_accounts SET stripe_customer_id = NULL, payment_method_id = NULL WHERE owner_user_id = $1`, [id]);
    }
    if (opts.enabled !== false) await enableModule(pool, { accountId: id, userId: id, module: MOD, termsVersion: TERMS, now: T0 });
    return id;
  }
  const go = (o: Partial<Parameters<typeof run>[2]> & { provider?: ReturnType<typeof makeSampleProvider>; env?: Record<string, string> } = {}) =>
    run(pool, { provider: o.provider ?? makeSampleProvider(), env: o.env ?? {} }, {
      accountId: acct,
      userId: acct,
      module: MOD,
      product: "ownership_liens",
      propertyId: PROP,
      requestId: reqId(),
      now: T0,
      ...o,
    });
  const events = async (a = acct) => (await pool.query(`SELECT * FROM licensed_data_events WHERE account_id = $1 ORDER BY call_seq, created_at`, [a])).rows;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: URL_ });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: URL_, options: `-c search_path=${schema}`, max: 10 });
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(MIG_CREDITS);
    await pool.query(MIG_METER);
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });
  beforeEach(async () => {
    acct = await newAccount();
  });

  it("applies the migration twice without error (idempotent DDL)", async () => {
    await expect(pool.query(MIG_METER)).resolves.toBeDefined();
  });

  it("is append-only by construction: no source updates or deletes meter events", () => {
    const dir = join(here, "..", "..", "licensedData");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(src, f).not.toMatch(/UPDATE\s+licensed_data_events/i);
      expect(src, f).not.toMatch(/DELETE\s+FROM\s+licensed_data_events/i);
    }
  });

  it("N billable calls make N events, with the full event schema", async () => {
    const r = await go({ product: "ownership_liens", userId: "member-7" });
    expect(r.ok).toBe(true);
    const ev = await events();
    expect(ev).toHaveLength(3);
    expect(ev.map((e) => e.provider_call_kind)).toEqual(["ownership_record", "sale_history", "lien_record"]);
    for (const e of ev) {
      expect(e).toMatchObject({ account_id: acct, user_id: "member-7", property_id: PROP, product: "ownership_liens", provider: "sample", billed: true, period: "2026-12" });
      expect(Number(e.markup)).toBe(1);
      expect(Number(e.price_credits)).toBe(priceCredits(Number(e.provider_cost_cents), 1));
      expect(e.request_id).toMatch(/^req-/);
      expect(e.created_at).toBeInstanceOf(Date);
    }
    // a one-call-kind-per-event product with two calls makes two, never one per view
    await go({ product: "valuation" });
    expect(await events()).toHaveLength(5);
  });

  it("a retry with the same request id is not charged twice and does not call the partner again", async () => {
    const calls: string[] = [];
    const provider = makeSampleProvider({ calls });
    const id = reqId();
    const a = await go({ requestId: id, provider });
    const balance1 = (await readState(pool, acct)).balance;
    const b = await go({ requestId: id, provider });
    expect(a.ok && b.ok).toBe(true);
    if (!b.ok) throw new Error("unreachable");
    expect(b.calls.every((c) => c.status === "already_billed" && c.credits === 0 && c.values === undefined)).toBe(true);
    expect(b.creditsCharged).toBe(0);
    expect((await readState(pool, acct)).balance).toBe(balance1);
    expect(await events()).toHaveLength(3);
    expect(calls).toHaveLength(3);
  });

  it("two retries racing on one request id charge once", async () => {
    const calls: string[] = [];
    const provider = makeSampleProvider({ calls });
    const id = reqId();
    await Promise.all([go({ requestId: id, provider }), go({ requestId: id, provider }), go({ requestId: id, provider })]);
    expect(calls).toHaveLength(3);
    expect((await events()).filter((e) => e.billed)).toHaveLength(3);
  });

  it("a failed partner call is recorded as not billed and its debit is reversed", async () => {
    const before = (await readState(pool, acct)).balance;
    const r = await go({ provider: makeSampleProvider({ failKinds: ["sale_history"] }) });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.partial).toBe(true);
    expect(r.calls.map((c) => c.status)).toEqual(["billed", "failed", "billed"]);
    const ev = await events();
    const failed = ev.find((e) => e.provider_call_kind === "sale_history")!;
    expect(failed.billed).toBe(false);
    expect(failed.failure_reason).toMatch(/sample partner failure/);
    expect(failed.ledger_ref).toBeNull();
    const q = quote({ module: MOD, product: "ownership_liens", propertyId: PROP }, makeSampleProvider(), resolveContract("sample", {})!);
    if ("error" in q) throw new Error(q.error);
    const paid = q.calls.filter((c) => c.kind !== "sale_history").reduce((s, c) => s + c.priceCredits, 0);
    expect(before - (await readState(pool, acct)).balance).toBe(paid);
    // the usage ledger lists it as not billed, 0 credits
    const u = await usageLedger(pool, acct);
    expect(u.events.find((e) => e.providerCallKind === "sale_history")).toMatchObject({ billed: false, credits: 0 });
  });

  it("quote equals debit", async () => {
    for (const product of ["valuation", "ownership_liens", "permits_risk"]) {
      const q = quote({ module: MOD, product, propertyId: PROP }, makeSampleProvider(), resolveContract("sample", {})!);
      if ("error" in q) throw new Error(q.error);
      const before = (await readState(pool, acct)).balance;
      const r = await go({ product });
      if (!r.ok) throw new Error(r.error);
      expect(r.creditsCharged).toBe(q.totalCredits);
      expect(before - (await readState(pool, acct)).balance).toBe(q.totalCredits);
      expect(r.quote.callCount).toBe(r.calls.length);
    }
  });

  it("markup changes the price, the event records the markup used", async () => {
    const r = await go({ product: "valuation", env: { LICENSED_DATA_MARKUP: "0.5" } });
    if (!r.ok) throw new Error(r.error);
    expect(r.creditsCharged).toBe(priceCredits(4, 0.5) + priceCredits(6, 0.5));
    expect(Number((await events())[0]!.markup)).toBe(0.5);
  });

  describe("refusals never reach the partner or write events", () => {
    const expectRefused = async (error: string, o: Parameters<typeof go>[0] = {}) => {
      const calls: string[] = [];
      const before = (await events(o.accountId ?? acct)).length;
      const r = await go({ ...o, provider: makeSampleProvider({ calls }) });
      expect(r).toMatchObject({ ok: false, error });
      expect(calls).toHaveLength(0);
      expect(await events(o.accountId ?? acct)).toHaveLength(before);
    };

    it("insufficient credits blocks the call: the same refusals as the paid lookup", async () => {
      // paid $10 + free $10 = 2000 credits. Drain it, no card -> out_of_credit.
      const a = await newAccount({ card: false });
      await pool.query(
        `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, action, ref) VALUES ($1, 'spend', -1995, 'licensed_owner', 'drain')`,
        [a],
      );
      await expectRefused("out_of_credit", { accountId: a, userId: a });
      // the free $10 alone is not a lock: an account that has not paid yet is refused only by the balance rules
      const f = await newAccount({ paid: false });
      expect((await readState(pool, f)).hasPaid).toBe(false);
    });

    it("a card on file lets use run past zero (billed monthly), like the paid lookup", async () => {
      await pool.query(`INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, action, ref) VALUES ($1, 'spend', -1995, 'licensed_owner', 'drain')`, [acct]);
      expect((await go()).ok).toBe(true);
      expect((await readState(pool, acct)).balance).toBeLessThan(0);
    });

    it("the account's monthly cap blocks before any call", async () => {
      await pool.query(`UPDATE smartsite_credit_accounts SET monthly_cap_credits = 1 WHERE owner_user_id = $1`, [acct]);
      const calls: string[] = [];
      const r = await go({ provider: makeSampleProvider({ calls }) });
      expect(r).toMatchObject({ ok: false, error: "monthly_cap" });
      expect(calls).toHaveLength(0);
    });

    it("the kill switch blocks the call", async () => {
      await expectRefused("kill_switch", { env: { LICENSED_DATA_KILL_SWITCH: "sample" } });
      await expectRefused("kill_switch", { env: { LICENSED_DATA_KILL_SWITCH: "all" } });
    });

    it("turn-on is required, and old terms need accepting again", async () => {
      const off = await newAccount({ enabled: false });
      await expectRefused("module_off", { accountId: off, userId: off });
      await pool.query(`UPDATE licensed_data_account_modules SET terms_version = 'older' WHERE account_id = $1`, [acct]);
      await expectRefused("terms_stale");
      await enableModule(pool, { accountId: acct, userId: acct, module: MOD, termsVersion: TERMS });
      expect((await go()).ok).toBe(true);
      await disableModule(pool, { accountId: acct, module: MOD });
      await expectRefused("module_off");
    });

    it("channels the contract does not allow are blocked: phone, model, export, bulk", async () => {
      for (const channel of ["phone", "mcp_model", "ai", "export", "bulk"] as const) await expectRefused("channel_blocked", { channel });
    });

    it("unknown module or product", async () => {
      await expectRefused("unknown_module", { module: "nope" });
      await expectRefused("unknown_product", { product: "nope" });
    });
  });

  describe("module state", () => {
    it("records who accepted, when and which terms; a user can hide it for themselves only", async () => {
      const a = await newAccount({ enabled: false });
      expect(await enableModule(pool, { accountId: a, userId: "member-1", module: MOD, termsVersion: "wrong" })).toEqual({ ok: false, error: "terms_version_mismatch" });
      expect(await enableModule(pool, { accountId: a, userId: "member-1", module: "nope", termsVersion: TERMS })).toEqual({ ok: false, error: "unknown_module" });
      await enableModule(pool, { accountId: a, userId: "member-1", module: MOD, termsVersion: TERMS, now: T0 });
      const s = await getModuleState(pool, a, "member-1", MOD);
      expect(s).toMatchObject({ enabled: true, acceptedByUserId: "member-1", acceptedAt: T0.toISOString(), acceptedTermsVersion: TERMS, termsStale: false, hiddenForUser: false, visible: true });
      await setUserHidden(pool, { accountId: a, userId: "member-1", module: MOD, hidden: true });
      expect((await getModuleState(pool, a, "member-1", MOD)).visible).toBe(false);
      expect((await getModuleState(pool, a, "member-2", MOD)).visible).toBe(true);
      // hiding does not stop the account's own metering rules; it only hides it for that user
      expect((await getModuleState(pool, a, "member-1", MOD)).enabled).toBe(true);
    });
  });

  describe("usage ledger and reconciliation", () => {
    it("lists events with a running total per month", async () => {
      await run(pool, { provider: makeSampleProvider(), env: {} }, { accountId: acct, userId: acct, module: MOD, product: "valuation", propertyId: PROP, requestId: reqId(), now: new Date("2026-11-20T15:00:00Z") });
      await go({ product: "valuation" });
      await go({ product: "permits_risk" });
      const u = await usageLedger(pool, acct);
      expect(u.events).toHaveLength(6);
      const dec = u.events.filter((e) => e.period === "2026-12").reverse();
      let sum = 0;
      for (const e of dec) {
        sum += e.credits;
        expect(e.runningMonthCredits).toBe(sum);
      }
      expect(u.months).toEqual([
        { period: "2026-12", billedCalls: 4, credits: sum },
        { period: "2026-11", billedCalls: 2, credits: priceCredits(4, 1) + priceCredits(6, 1) },
      ]);
    });

    it("the reconciliation export sums per month and call kind, billed only", async () => {
      const R0 = new Date("2027-03-05T15:00:00Z");
      const a = await newAccount();
      const b = await newAccount();
      for (const who of [a, b]) {
        await run(pool, { provider: makeSampleProvider(), env: {} }, { accountId: who, userId: who, module: MOD, product: "valuation", propertyId: PROP, requestId: reqId(), now: R0 });
      }
      await run(pool, { provider: makeSampleProvider({ failKinds: ["comparable_sales"] }), env: {} }, { accountId: a, userId: a, module: MOD, product: "valuation", propertyId: PROP, requestId: reqId(), now: R0 });
      await run(pool, { provider: makeSampleProvider(), env: {} }, { accountId: a, userId: a, module: MOD, product: "valuation", propertyId: PROP, requestId: reqId(), now: new Date("2027-02-03T15:00:00Z") });
      const dec = await reconciliation(pool, { period: "2027-03", provider: "sample" });
      const get = (k: string) => dec.find((r) => r.providerCallKind === k)!;
      // two accounts x 1 valuation_estimate + the failing run's valuation_estimate = 3 billed
      expect(get("valuation_estimate")).toMatchObject({ count: 3, providerCostCents: 12, priceCredits: 24, notBilledAttempts: 0 });
      // comparable_sales: 2 billed, 1 failed attempt is listed but not summed
      expect(get("comparable_sales")).toMatchObject({ count: 2, providerCostCents: 12, priceCredits: 24, notBilledAttempts: 1 });
      const nov = await reconciliation(pool, { period: "2027-02" });
      expect(nov.map((r) => [r.providerCallKind, r.count])).toEqual([["comparable_sales", 1], ["valuation_estimate", 1]]);
      // totals agree with the meter events
      const total = (await reconciliation(pool)).reduce((s, r) => s + r.priceCredits, 0);
      const seen = (await pool.query(`SELECT COALESCE(SUM(price_credits) FILTER (WHERE billed),0)::int AS s FROM licensed_data_events`)).rows[0].s;
      expect(total).toBe(seen);
      const csv = reconciliationCsv(dec);
      expect(csv.split("\n")[0]).toBe("period,provider,provider_call_kind,billed_count,provider_cost_cents,price_credits,not_billed_attempts");
      expect(csv).toContain("2027-03,sample,valuation_estimate,3,12,24,0");
    });
  });
});
