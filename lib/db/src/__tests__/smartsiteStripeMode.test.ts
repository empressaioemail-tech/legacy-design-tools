/** Live or test is explicit and fail-closed: STRIPE_MODE must be set and agree with the key. */
import { describe, expect, it } from "vitest";
import { assertStripeKey, creditPriceProblem, makeStripePort, readStripeMode } from "../smartsiteCredits";

describe("readStripeMode", () => {
  it("accepts live and test, any case", () => {
    expect(readStripeMode("live")).toBe("live");
    expect(readStripeMode(" TEST ")).toBe("test");
  });
  it("refuses unset, empty and anything else", () => {
    for (const v of [undefined, "", "prod", "sandbox", "true"]) expect(() => readStripeMode(v)).toThrow("stripe_mode_not_set");
  });
});

describe("assertStripeKey", () => {
  it("accepts a key whose prefix agrees with the mode", () => {
    expect(assertStripeKey("sk_live_abc", "live")).toBe("sk_live_abc");
    expect(assertStripeKey("rk_live_abc", "live")).toBe("rk_live_abc");
    expect(assertStripeKey("sk_test_abc", "test")).toBe("sk_test_abc");
  });
  it("refuses a mismatch in both directions, naming it", () => {
    expect(() => assertStripeKey("sk_live_abc", "test")).toThrow("stripe_key_mode_mismatch_live_key_in_test_mode");
    expect(() => assertStripeKey("sk_test_abc", "live")).toThrow("stripe_key_mode_mismatch_test_key_in_live_mode");
  });
  it("refuses a missing or unrecognised key", () => {
    expect(() => assertStripeKey(undefined, "live")).toThrow("stripe_not_configured");
    expect(() => assertStripeKey("pk_live_abc", "live")).toThrow("stripe_key_not_recognised");
  });
});

describe("makeStripePort", () => {
  const call = (opts: Parameters<typeof makeStripePort>[0]) =>
    makeStripePort({ fetchImpl: (async () => ({ ok: true, status: 200, json: async () => ({ id: "cs_1", url: "https://c/x" }) })) as unknown as typeof fetch, ...opts })
      .createContinueCheckout({ ownerUserId: "u", amountCents: 1000, successUrl: "https://a/s", cancelUrl: "https://a/c" });
  it("never reaches Stripe without a mode, or with a key from the other mode", async () => {
    await expect(call({ secretKey: "sk_live_x" })).rejects.toThrow("stripe_mode_not_set");
    await expect(call({ secretKey: "sk_live_x", mode: "test" })).rejects.toThrow("stripe_key_mode_mismatch");
    await expect(call({ secretKey: "sk_test_x", mode: "live" })).rejects.toThrow("stripe_key_mode_mismatch");
  });
  it("opens checkout with a live key in live mode", async () => {
    await expect(call({ secretKey: "sk_live_x", mode: "live" })).resolves.toMatchObject({ id: "cs_1" });
  });
});

describe("STRIPE_SS_CREDIT_PRICE_ID (optional real price for the $10 checkout)", () => {
  const LIVE_PRICE = { id: "price_1UjzofFjAepSMTX7sD4mZDGD", active: true, type: "one_time", currency: "usd", unit_amount: 1000, billing_scheme: "per_unit", recurring: null };
  function port(price: Record<string, unknown>, creditPriceId: string | undefined) {
    const calls: { method: string; path: string; body: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init: { method: string; body?: string }) => {
      const path = url.replace("https://api.stripe.com/v1", "");
      calls.push({ method: init.method, path, body: Object.fromEntries(new URLSearchParams(init.body ?? "")) });
      if (path.startsWith("/prices/")) return { ok: true, status: 200, json: async () => price };
      return { ok: true, status: 200, json: async () => ({ id: "cs_1", url: "https://c/x" }) };
    }) as unknown as typeof fetch;
    return { calls, p: makeStripePort({ secretKey: "sk_live_x", mode: "live", creditPriceId, fetchImpl }) };
  }
  const go = (p: ReturnType<typeof port>["p"]) => p.createContinueCheckout({ ownerUserId: "u", amountCents: 1000, successUrl: "https://a/s", cancelUrl: "https://a/c" });

  it("matches the live Smart Site credit price: one-time, 1000 cents, usd", () => {
    expect(creditPriceProblem(LIVE_PRICE, 1000)).toBeNull();
  });
  it("uses the price id when set, read once, and no inline price_data", async () => {
    const { calls, p } = port(LIVE_PRICE, LIVE_PRICE.id);
    await go(p);
    await go(p);
    const sessions = calls.filter((c) => c.path === "/checkout/sessions");
    expect(sessions[0].body["line_items[0][price]"]).toBe(LIVE_PRICE.id);
    expect(sessions[0].body["line_items[0][price_data][unit_amount]"]).toBeUndefined();
    expect(calls.filter((c) => c.path.startsWith("/prices/")).length).toBe(1);
  });
  it("keeps the inline price when unset", async () => {
    const { calls, p } = port(LIVE_PRICE, undefined);
    await go(p);
    expect(calls.some((c) => c.path.startsWith("/prices/"))).toBe(false);
    expect(calls[0].body["line_items[0][price_data][unit_amount]"]).toBe("1000");
  });
  it("refuses a price that is recurring, not usd, a different amount, or inactive, before any session", async () => {
    for (const [bad, why] of [
      [{ ...LIVE_PRICE, type: "recurring", recurring: { interval: "month" } }, "stripe_credit_price_not_one_time"],
      [{ ...LIVE_PRICE, currency: "eur" }, "stripe_credit_price_not_usd"],
      [{ ...LIVE_PRICE, unit_amount: 1500 }, "stripe_credit_price_wrong_amount"],
      [{ ...LIVE_PRICE, active: false }, "stripe_credit_price_inactive"],
    ] as const) {
      const { calls, p } = port(bad, "price_x");
      await expect(go(p)).rejects.toThrow(why);
      expect(calls.some((c) => c.path === "/checkout/sessions")).toBe(false);
    }
  });
});
