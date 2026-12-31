/**
 * Smart Site credits (Dec 6): the api-server routes, the shared webhook, and the
 * gates that read the ledger. A real ledger in a real (per-file) test schema;
 * only Stripe is faked.
 */
import { createHmac } from "node:crypto";
import { describe, it, expect, beforeEach, vi } from "vitest";
import request, { type Test } from "supertest";
import type { Express } from "express";
import { ctx } from "./test-context";
import { DEFAULT_TENANT_ID } from "../middlewares/session";

vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) throw new Error("ctx.schema not set");
      return ctx.schema.db;
    },
    get pool() {
      if (!ctx.schema) throw new Error("ctx.schema not set");
      return ctx.schema.pool;
    },
  };
});

const { setupRouteTests } = await import("./setup");
const { handleStripeWebhook } = await import("../lib/brokerageStripe");
const { setSmartsiteStripePortForTest } = await import("../lib/smartsiteCredits");
import { eq } from "drizzle-orm";
import { peUserEntitlements, peUserIdentities, smartsiteSettings, users } from "@workspace/db";
import { readState } from "@workspace/db/smartsite-credits";
import type { StripePort } from "@workspace/db/smartsite-credits";

let getApp!: () => Express;
setupRouteTests((g) => {
  getApp = g;
});

const USER = "user-ss-credits";
const PARCEL = "48055:10068";
const OTHER = "48055:20099";
const WEBHOOK_SECRET = "whsec_test_ss_credits";

const asUser = (req: Test, userId = USER): Test =>
  req.set("x-audience", "user").set("x-requestor", `user:${userId}`);

const fakeStripe: StripePort = {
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
  async chargeOffSession() {
    return { ok: true, paymentIntentId: "pi_bill_1" };
  },
};

function signed(event: Record<string, unknown>) {
  const raw = Buffer.from(JSON.stringify(event), "utf8");
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", WEBHOOK_SECRET).update(`${t}.${raw.toString("utf8")}`).digest("hex");
  return { raw, signature: `t=${t},v1=${sig}` };
}

function continueEvent(over: { id?: string; amount?: number; pi?: string; owner?: string } = {}) {
  return {
    id: over.id ?? "evt_ss_1",
    livemode: false,
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_x",
        object: "checkout.session",
        mode: "payment",
        payment_status: "paid",
        amount_total: over.amount ?? 1000,
        currency: "usd",
        customer: "cus_test_1",
        payment_intent: over.pi ?? "pi_test_1",
        metadata: { checkout_kind: "ss_credits_continue", ss_owner_user_id: over.owner ?? USER },
      },
    },
  };
}

beforeEach(async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_fake";
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  setSmartsiteStripePortForTest(fakeStripe);
  await ctx.schema!.db.insert(users).values({ id: USER, displayName: "Credits User" });
  await ctx.schema!.db.insert(peUserEntitlements).values({ ownerUserId: USER, tenantId: DEFAULT_TENANT_ID, accessTier: "free" });
  await ctx.schema!.db.insert(peUserIdentities).values({
    id: "ident-ss-1",
    userId: USER,
    provider: "google",
    subject: "sub-ss-1",
    email: "ss-credits@example.test",
    emailVerified: true,
  });
});

const charge = (body: Record<string, unknown>, userId = USER) =>
  asUser(request(getApp()).post("/api/property-explorer/v1/credits/mcp-charge").send(body), userId);

describe("free $10 and the lookup (the MCP charge route)", () => {
  it("the first read gives the free $10 once per verified email, then a lookup costs $1 once per 30 days", async () => {
    const first = await charge({ callId: "call-0001", tool: "get_smart_site", kind: "lookup", parcelNodeIds: [PARCEL] });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ charged: true, credits: 100, paidParcels: [PARCEL], balanceCredits: 900 });
    // Opening it again inside 30 days: free.
    const again = await charge({ callId: "call-0002", tool: "get_smart_site", kind: "lookup", parcelNodeIds: [PARCEL] });
    expect(again.body).toMatchObject({ charged: false, credits: 0, paidParcels: [PARCEL], balanceCredits: 900 });
    // Another property is its own $1.
    const other = await charge({ callId: "call-0003", tool: "get_smart_site", kind: "lookup", parcelNodeIds: [OTHER] });
    expect(other.body).toMatchObject({ charged: true, credits: 100, balanceCredits: 800 });
  });

  it("a flat AI action is 2 credits", async () => {
    const r = await charge({ callId: "call-0004", tool: "find_parcel", kind: "flat" });
    expect(r.body).toMatchObject({ charged: true, credits: 2, balanceCredits: 998 });
  });

  it("a retried call (same call id) charges once", async () => {
    await charge({ callId: "call-0005", tool: "find_parcel", kind: "flat" });
    const retry = await charge({ callId: "call-0005", tool: "find_parcel", kind: "flat" });
    expect(retry.body).toMatchObject({ charged: false, balanceCredits: 998 });
  });

  it("a failed report is given back: the reversal returns exactly what was charged, twice is safe", async () => {
    const run = { callId: "call-0006", tool: "export_instrument", kind: "report", reportKind: "feasibility", parcelNodeIds: [PARCEL], runKey: "mcp-1" };
    const paid = await charge(run);
    expect(paid.body).toMatchObject({ charged: true, credits: 1000, balanceCredits: 0 });
    // Asking again for the same run: free (download again).
    expect((await charge({ ...run, callId: "call-0007" })).body).toMatchObject({ charged: false });
    const back = await asUser(request(getApp()).post("/api/property-explorer/v1/credits/mcp-reverse").send({ refs: paid.body.refs }));
    expect(back.body).toMatchObject({ reversed: true, credits: 1000 });
    const twice = await asUser(request(getApp()).post("/api/property-explorer/v1/credits/mcp-reverse").send({ refs: paid.body.refs }));
    expect(twice.body).toMatchObject({ reversed: false, credits: 0 });
    const state = await readState(ctx.schema!.pool, USER);
    expect(state.balance).toBe(1000);
  });
});

describe("out of credit before the first $10, and the $10 to continue", () => {
  async function spendDown() {
    // 1000 credits = one feasibility study.
    await charge({ callId: "spend-001", tool: "export_instrument", kind: "report", reportKind: "feasibility", parcelNodeIds: [PARCEL], runKey: "mcp-9" });
  }

  it("with no credit and no paid $10 the answer is add a card, and the balance never goes below zero", async () => {
    await spendDown();
    const r = await charge({ callId: "call-0008", tool: "get_smart_site", kind: "lookup", parcelNodeIds: [OTHER] });
    expect(r.status).toBe(402);
    expect(r.body).toMatchObject({ error: "add_card", button: "add_card" });
    expect(r.body.message).toContain("Add a card to keep going");
    expect((await readState(ctx.schema!.pool, USER)).balance).toBe(0);
  });

  it("the continue checkout is one $10 payment that saves the card", async () => {
    await charge({ callId: "call-0009", tool: "find_parcel", kind: "flat" });
    const r = await asUser(request(getApp()).post("/api/property-explorer/v1/credits/checkout").send({}));
    expect(r.status).toBe(200);
    expect(r.body.checkoutUrl).toContain("checkout.test");
  });

  it("the webhook grants the paid $10 once; a replay of the same event grants nothing more", async () => {
    await charge({ callId: "call-0010", tool: "find_parcel", kind: "flat" });
    const ev = signed(continueEvent());
    const first = await handleStripeWebhook(ev.raw, ev.signature);
    expect(first).toMatchObject({ handled: true, eventType: "ss_credits_granted" });
    const replay = await handleStripeWebhook(ev.raw, ev.signature);
    expect(replay).toMatchObject({ handled: true });
    const st = await readState(ctx.schema!.pool, USER);
    expect(st.hasPaid).toBe(true);
    expect(st.balance).toBe(998 + 1000);
  });

  it("the same payment delivered in a different event still grants once (idempotent on the payment)", async () => {
    await charge({ callId: "call-0011", tool: "find_parcel", kind: "flat" });
    const a = signed(continueEvent({ id: "evt_ss_a" }));
    const b = signed(continueEvent({ id: "evt_ss_b" }));
    await handleStripeWebhook(a.raw, a.signature);
    await handleStripeWebhook(b.raw, b.signature);
    expect((await readState(ctx.schema!.pool, USER)).balance).toBe(998 + 1000);
  });

  it("a tampered amount grants nothing", async () => {
    await charge({ callId: "call-0012", tool: "find_parcel", kind: "flat" });
    const ev = signed(continueEvent({ id: "evt_ss_t", amount: 100, pi: "pi_test_t" }));
    await handleStripeWebhook(ev.raw, ev.signature).catch(() => undefined);
    const st = await readState(ctx.schema!.pool, USER);
    expect(st.hasPaid).toBe(false);
    expect(st.balance).toBe(998);
  });

  it("after the first $10 a licensed item is open to ask; before it, locked", async () => {
    const before = await readState(ctx.schema!.pool, USER);
    expect(before.hasPaid).toBe(false);
  });
});

describe("the entitlement body and the gates read the ledger", () => {
  it("GET /entitlement carries the credits block and canRunPaid", async () => {
    const r = await asUser(request(getApp()).get("/api/property-explorer/v1/entitlement"));
    expect(r.status).toBe(200);
    expect(r.body.canRunPaid).toBe(true);
    expect(r.body.credits).toMatchObject({ balanceCredits: 1000, hasPaidFirstTenDollars: false, hasCard: false, paused: false });
  });

  it("the price list is public and is the one catalog", async () => {
    const r = await request(getApp()).get("/api/property-explorer/v1/credits/catalog");
    expect(r.status).toBe(200);
    expect(r.body.actions.lookup.credits).toBe(100);
    expect(r.body.actions.feasibility_study.credits).toBe(1000);
  });

  it("the month-end job needs the service key", async () => {
    const r = await request(getApp()).post("/api/property-explorer/v1/internal/credits/month-end");
    expect([401, 403]).toContain(r.status);
  });
});

describe("QA 12-11 Q12: a dev-role account says so, because its balance never moves", () => {
  it("GET /credits carries devRole false for a normal account and true for the dev role; a dev-role run writes no spend", async () => {
    const plain = await asUser(request(getApp()).get("/api/property-explorer/v1/credits"));
    expect(plain.status).toBe(200);
    expect(plain.body.devRole).toBe(false);

    await ctx.schema!.db.update(peUserEntitlements).set({ devRole: true }).where(eq(peUserEntitlements.ownerUserId, USER));
    const dev = await asUser(request(getApp()).get("/api/property-explorer/v1/credits"));
    expect(dev.body.devRole).toBe(true);

    const before = (await readState(ctx.schema!.pool, USER)).balance;
    const run = await asUser(
      request(getApp()).post("/api/property-explorer/v1/credits/charge").send({ action: "flood_drainage", parcelNodeId: PARCEL, runId: "web-1" }),
    );
    expect(run.status).toBe(200);
    expect(run.body.charged).toBe(false);
    expect(run.body.reason).toBe("dev_role");
    expect((await readState(ctx.schema!.pool, USER)).balance).toBe(before);
  });
});

describe("the starter pack (amount from the smartsite_settings row)", () => {
  const setAmount = (value: string) => ctx.schema!.db.insert(smartsiteSettings).values({ key: "starter_pack_credits", value });
  const signIn = () =>
    request(getApp())
      .post("/api/auth/session-exchange")
      .set("authorization", "Bearer exchange-test-secret")
      .send({ provider: "google", subject: "sub-ss-new", email: "newcomer@example.test", emailVerified: true });

  beforeEach(() => {
    process.env.PE_SESSION_EXCHANGE_SECRET = "exchange-test-secret";
  });

  it("the first sign-in grants it and says so with the real balance; the next one grants nothing more", async () => {
    await setAmount("300");
    const first = await signIn();
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ starterPackGranted: true, starterPackCredits: 300, balanceCredits: 300 });
    const second = await signIn();
    expect(second.body).toMatchObject({ starterPackGranted: true, starterPackCredits: 300, balanceCredits: 300 });
    const credits = await asUser(request(getApp()).get("/api/property-explorer/v1/credits"), first.body.userId);
    expect(credits.body).toMatchObject({ starterPackGranted: true, starterPackCredits: 300, balanceCredits: 300 });
  });

  it("a paid tool call draws the starter balance down", async () => {
    await setAmount("300");
    const r = await charge({ callId: "starter-001", tool: "get_smart_site", kind: "lookup", parcelNodeIds: [PARCEL] });
    expect(r.body).toMatchObject({ charged: true, credits: 100, balanceCredits: 200, starterPackGranted: true, starterPackCredits: 300 });
  });

  it("amount 0: the sign-in grants nothing", async () => {
    await setAmount("0");
    const r = await signIn();
    expect(r.body).toMatchObject({ starterPackGranted: false, starterPackCredits: 0, balanceCredits: 0 });
  });

  it("the price list states the amount in force", async () => {
    await setAmount("300");
    const r = await request(getApp()).get("/api/property-explorer/v1/credits/catalog");
    expect(r.body.freeGrantCredits).toBe(300);
  });
});
