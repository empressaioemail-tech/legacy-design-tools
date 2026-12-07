/**
 * Smart Site checkout and promotion codes (no database: a recording fake pool).
 *  - the $10 Checkout session accepts a promotion code
 *  - a discounted or 100%-off session still grants the full quoted credit, once
 *  - a tampered quote or an unsettled session grants nothing
 */
import { describe, expect, it } from "vitest";
import { applyCheckoutCompleted, makeStripePort, type StripePort } from "../smartsiteCredits";

describe("createContinueCheckout", () => {
  it("allows promotion codes on the $10 Checkout session only", async () => {
    const bodies: Record<string, string>[] = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      bodies.push(Object.fromEntries(new URLSearchParams(init.body)));
      return { ok: true, status: 200, json: async () => ({ id: "cs_1", url: "https://checkout.example/cs_1" }) };
    }) as unknown as typeof fetch;
    const port = makeStripePort({ secretKey: "sk_test_x", mode: "test", fetchImpl });
    await port.createContinueCheckout({ ownerUserId: "u1", amountCents: 1000, successUrl: "https://a/s", cancelUrl: "https://a/c" });
    await port.createCardUpdateCheckout({ ownerUserId: "u1", customerId: "cus_1", successUrl: "https://a/s", cancelUrl: "https://a/c" });
    expect(bodies[0].mode).toBe("payment");
    expect(bodies[0].allow_promotion_codes).toBe("true");
    expect(bodies[1].mode).toBe("setup");
    expect(bodies[1].allow_promotion_codes).toBeUndefined();
  });
});

function fakePool() {
  const inserts: unknown[][] = [];
  const seen = new Set<string>();
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      if (/INSERT INTO smartsite_credit_ledger/.test(sql)) {
        inserts.push(params);
        const ref = String(params[2]);
        if (seen.has(ref)) return { rows: [] };
        seen.add(ref);
        return { rows: [{ entry_id: 1 }] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };
  return { inserts, pool: { connect: async () => client, query: client.query } as never };
}

const stripe = {
  retrievePaymentIntent: async (id: string) => ({ id, customerId: "cus_1", paymentMethodId: "pm_1", amountCents: 1000, status: "succeeded" }),
} as unknown as StripePort;

const session = (over: Record<string, unknown>) => ({
  id: "cs_test_1",
  metadata: { checkout_kind: "ss_credits_continue", ss_owner_user_id: "u1" },
  customer: "cus_1",
  ...over,
});

describe("applyCheckoutCompleted with a promotion code", () => {
  it("a 100%-off code grants the full $10 once, with no payment intent", async () => {
    const { pool, inserts } = fakePool();
    const s = session({ payment_status: "no_payment_required", amount_subtotal: 1000, amount_total: 0, payment_intent: null });
    expect(await applyCheckoutCompleted(pool, stripe, s)).toEqual({ ok: true, kind: "ss_credits_continue", granted: true });
    expect(await applyCheckoutCompleted(pool, stripe, s)).toEqual({ ok: true, kind: "ss_credits_continue", granted: false });
    expect(inserts[0][1]).toBe(1000);
    expect(inserts[0][2]).toBe("cs:cs_test_1");
  });
  it("a partial code that was paid still grants the full $10, keyed on the payment", async () => {
    const { pool, inserts } = fakePool();
    const s = session({ payment_status: "paid", amount_subtotal: 1000, amount_total: 500, payment_intent: "pi_9" });
    expect(await applyCheckoutCompleted(pool, stripe, s)).toMatchObject({ ok: true, granted: true });
    expect(inserts[0][1]).toBe(1000);
    expect(inserts[0][2]).toBe("pi:pi_9");
  });
  it("refuses a tampered quote, an overpay and an unsettled session", async () => {
    const { pool, inserts } = fakePool();
    expect(await applyCheckoutCompleted(pool, stripe, session({ payment_status: "paid", amount_subtotal: 100, amount_total: 0 }))).toEqual({ ok: false, error: "quote_mismatch" });
    expect(await applyCheckoutCompleted(pool, stripe, session({ payment_status: "paid", amount_subtotal: 1000, amount_total: 1500, payment_intent: "pi_1" }))).toEqual({ ok: false, error: "quote_mismatch" });
    expect(await applyCheckoutCompleted(pool, stripe, session({ payment_status: "unpaid", amount_subtotal: 1000, amount_total: 500, payment_intent: "pi_1" }))).toEqual({ ok: false, error: "payment_not_settled" });
    expect(await applyCheckoutCompleted(pool, stripe, session({ payment_status: "unpaid", amount_subtotal: 1000, amount_total: 0 }))).toEqual({ ok: false, error: "payment_not_settled" });
    expect(inserts).toEqual([]);
  });
});

describe("promotion codes together with a real credit price", () => {
  it("keeps allow_promotion_codes when the $10 line is a Stripe price", async () => {
    const bodies: Record<string, string>[] = [];
    const fetchImpl = (async (url: string, init: { body?: string }) => {
      if (String(url).includes("/prices/")) return { ok: true, status: 200, json: async () => ({ active: true, type: "one_time", currency: "usd", unit_amount: 1000, recurring: null }) };
      bodies.push(Object.fromEntries(new URLSearchParams(init.body ?? "")));
      return { ok: true, status: 200, json: async () => ({ id: "cs_1", url: "https://checkout.example/cs_1" }) };
    }) as unknown as typeof fetch;
    const port = makeStripePort({ secretKey: "sk_live_x", mode: "live", creditPriceId: "price_x", fetchImpl });
    await port.createContinueCheckout({ ownerUserId: "u1", amountCents: 1000, successUrl: "https://a/s", cancelUrl: "https://a/c" });
    expect(bodies[0]["line_items[0][price]"]).toBe("price_x");
    expect(bodies[0].allow_promotion_codes).toBe("true");
  });
});
