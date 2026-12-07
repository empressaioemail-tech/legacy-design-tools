/** Live or test is explicit and fail-closed: STRIPE_MODE must be set and agree with the key. */
import { describe, expect, it } from "vitest";
import { assertStripeKey, makeStripePort, readStripeMode } from "../smartsiteCredits";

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
