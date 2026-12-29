/**
 * A sandbox (livemode=false) event on a live deploy grants nothing, though its
 * signature is good. STRIPE_ACCEPT_TEST_EVENTS=on lets it through.
 */
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {}, pool: {}, brokerageWallets: {} }));
vi.mock("@workspace/db/smartsite-credits", () => ({
  applyCheckoutCompleted: vi.fn(async () => ({ ok: true, kind: "ss_credits_continue", granted: true })),
  isSmartsiteCheckoutKind: () => true,
}));
vi.mock("../lib/smartsiteCredits", () => ({ smartsiteStripePort: () => ({}) }));
vi.mock("../lib/peStripeWebhookLedger", () => ({ recordPeStripeWebhookOutcome: vi.fn() }));
vi.mock("../lib/brokerageInstallClaim", () => ({ claimInstallHistoryForUser: vi.fn() }));
vi.mock("../lib/peLifecycleHooks", () => ({ emitLifecycleFromStripeWebhook: vi.fn(), emitPaidFromStripeWebhook: vi.fn() }));
vi.mock("../lib/peLifecycleOutbox", () => ({
  planCancelledIdempotencyKey: vi.fn(),
  planEndedUnpaidIdempotencyKey: vi.fn(),
  paymentFailedIdempotencyKey: vi.fn(),
}));

const { handleStripeWebhook } = await import("../lib/brokerageStripe");

function signed(livemode: boolean) {
  const raw = Buffer.from(
    JSON.stringify({ id: "evt_1", livemode, type: "checkout.session.completed", data: { object: { metadata: { checkout_kind: "ss_credits_continue" } } } }),
  );
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", "whsec_madeup").update(`${t}.${raw.toString("utf8")}`).digest("hex");
  return handleStripeWebhook(raw, `t=${t},v1=${sig}`);
}

describe("sandbox events on a live deploy", () => {
  afterEach(() => vi.unstubAllEnvs());
  const live = () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_madeup");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_madeup");
    vi.stubEnv("STRIPE_MODE", "live");
    vi.stubEnv("STRIPE_ACCEPT_TEST_EVENTS", "");
  };

  it("ignores livemode=false", async () => {
    live();
    expect(await signed(false)).toEqual({ handled: true, eventType: "test_event_ignored" });
  });

  it("ignores livemode=false when STRIPE_MODE is unset in production", async () => {
    live();
    vi.stubEnv("STRIPE_MODE", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(await signed(false)).toEqual({ handled: true, eventType: "test_event_ignored" });
  });

  it("applies a live event", async () => {
    live();
    expect(await signed(true)).toEqual({ handled: true, eventType: "ss_credits_granted" });
  });
});
