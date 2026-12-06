/**
 * Smart Site plan conversion: the pure parts. No database, no Stripe.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertConversionKey, makePlanConversionStripePort, prorateUnusedCredits } from "../smartsiteCredits";

const DAY = 86_400_000;
const start = new Date("2026-12-01T00:00:00Z");
const end = new Date(start.getTime() + 30 * DAY);

describe("prorateUnusedCredits", () => {
  it("mid-period: half the days left is half the amount", () => {
    expect(prorateUnusedCredits(4000, start, end, new Date(start.getTime() + 15 * DAY))).toBe(2000);
  });
  it("last day: one day of thirty, rounded down", () => {
    expect(prorateUnusedCredits(4900, start, end, new Date(end.getTime() - DAY))).toBe(Math.floor(4900 / 30));
    expect(prorateUnusedCredits(4900, start, end, new Date(end.getTime() - DAY))).toBe(163);
  });
  it("period already ended (or ending this instant) is 0", () => {
    expect(prorateUnusedCredits(4900, start, end, new Date(end.getTime() + DAY))).toBe(0);
    expect(prorateUnusedCredits(4900, start, end, end)).toBe(0);
  });
  it("before the period starts is the whole amount, never more", () => {
    expect(prorateUnusedCredits(4900, start, end, new Date(start.getTime() - 5 * DAY))).toBe(4900);
  });
  it("always rounds down", () => {
    // 1 credit left of 3 days' worth: 100 * (1/3) = 33.33 -> 33
    expect(prorateUnusedCredits(100, start, new Date(start.getTime() + 3 * DAY), new Date(start.getTime() + 2 * DAY))).toBe(33);
  });
  it("refuses a nonsense period or amount", () => {
    expect(() => prorateUnusedCredits(100, end, start, start)).toThrow();
    expect(() => prorateUnusedCredits(-1, start, end, start)).toThrow();
    expect(() => prorateUnusedCredits(1.5, start, end, start)).toThrow();
  });
});

describe("the conversion Stripe port", () => {
  it("refuses an sk_live key unless allowLive is passed", () => {
    expect(() => assertConversionKey("sk_live_abc", false)).toThrow(/live_key_refused/);
    expect(assertConversionKey("sk_live_abc", true)).toBe("sk_live_abc");
    expect(assertConversionKey("sk_test_abc", false)).toBe("sk_test_abc");
    expect(() => assertConversionKey("rk_other", true)).toThrow();
    expect(() => assertConversionKey(undefined, false)).toThrow();
  });
  it("a live key makes no request without allowLive", async () => {
    let called = 0;
    const port = makePlanConversionStripePort({ secretKey: "sk_live_abc", fetchImpl: (async () => { called++; return new Response("{}"); }) as typeof fetch });
    await expect(port.listSubscriptions("cus_1")).rejects.toThrow(/live_key_refused/);
    expect(called).toBe(0);
  });
  it("only ever sets cancel_at_period_end: no DELETE, no refund, no immediate cancel", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const port = makePlanConversionStripePort({
      secretKey: "sk_test_abc",
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, method: init.method, body: init.body as string | undefined });
        return new Response(JSON.stringify({ cancel_at_period_end: true }));
      }) as unknown as typeof fetch,
    });
    await port.cancelAtPeriodEnd("sub_1", "k1");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toMatch(/\/subscriptions\/sub_1$/);
    expect(calls[0]!.body).toBe("cancel_at_period_end=true");
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "smartsiteCredits", "planConversionStripe.ts"), "utf8");
    expect(src).not.toMatch(/"DELETE"/);
    expect(src).not.toMatch(/\/refunds/);
    expect(src).not.toMatch(/method: "DELETE"/);
  });
  it("reads the paid amount and period from the invoice lines", async () => {
    const port = makePlanConversionStripePort({
      secretKey: "sk_test_abc",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ data: [{ id: "in_1", amount_paid: 4900, lines: { data: [{ proration: false, period: { start: 1_000_000, end: 3_592_000 } }] } }] }),
        )) as unknown as typeof fetch,
    });
    const inv = await port.latestPaidInvoice("sub_1");
    expect(inv).toEqual({ id: "in_1", amountPaidCents: 4900, periodStart: new Date(1_000_000_000), periodEnd: new Date(3_592_000_000) });
  });
});
