/**
 * The old Stripe account (kept for the Studio Annual subscriptions billed
 * there) still posts its webhooks here, signed with its own secret. Events
 * signed by today's secret or STRIPE_WEBHOOK_SECRET_LEGACY are accepted;
 * anything else is refused. Follow-up API calls for an old-account event use
 * STRIPE_SECRET_KEY_LEGACY, and without it the event is acknowledged, not crashed on.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emitLifecycle = vi.fn(async () => undefined);

vi.mock("@workspace/db", () => ({ db: {}, pool: {}, brokerageWallets: {} }));
vi.mock("@workspace/db/smartsite-credits", () => ({
  applyCheckoutCompleted: vi.fn(async () => ({ ok: true, kind: "ss_credits_continue", granted: true })),
  isSmartsiteCheckoutKind: (k: unknown) => k === "ss_credits_continue",
}));
vi.mock("../lib/smartsiteCredits", () => ({ smartsiteStripePort: () => ({}) }));
vi.mock("../lib/peStripeWebhookLedger", () => ({ recordPeStripeWebhookOutcome: vi.fn() }));
vi.mock("../lib/brokerageInstallClaim", () => ({ claimInstallHistoryForUser: vi.fn() }));
vi.mock("../lib/peLifecycleHooks", () => ({
  emitLifecycleFromStripeWebhook: emitLifecycle,
  emitPaidFromStripeWebhook: vi.fn(),
}));
vi.mock("../lib/peLifecycleOutbox", () => ({
  planCancelledIdempotencyKey: vi.fn(),
  planEndedUnpaidIdempotencyKey: vi.fn(),
  paymentFailedIdempotencyKey: (id: string) => `pf:${id}`,
}));

const { handleStripeWebhook } = await import("../lib/brokerageStripe");

const CURRENT_WHSEC = "whsec_current_madeup";
const LEGACY_WHSEC = "whsec_legacy_madeup";
const CURRENT_KEY = "rk_live_current_madeup";
const LEGACY_KEY = "rk_live_legacy_madeup";

function deliver(event: Record<string, unknown>, secret: string) {
  const raw = Buffer.from(JSON.stringify({ id: "evt_1", livemode: true, ...event }));
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret).update(`${t}.${raw.toString("utf8")}`).digest("hex");
  return handleStripeWebhook(raw, `t=${t},v1=${sig}`);
}

const studioAnnualDeleted = {
  type: "customer.subscription.deleted",
  data: {
    object: {
      id: "sub_studio_annual",
      object: "subscription",
      status: "canceled",
      metadata: { pe_user_id: "user_1", subscription_tier: "studio" },
    },
  },
};

const renewalFailed = {
  type: "invoice.payment_failed",
  data: {
    object: { id: "in_1", object: "invoice", billing_reason: "subscription_cycle", subscription: "sub_studio_annual" },
  },
};

function stubFetchSubscription() {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(
      JSON.stringify({ id: "sub_studio_annual", status: "past_due", metadata: { pe_user_id: "user_1" } }),
      { status: 200 },
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function authOf(fetchMock: ReturnType<typeof stubFetchSubscription>): string | undefined {
  const init = fetchMock.mock.calls[0]?.[1];
  return (init?.headers as Record<string, string> | undefined)?.Authorization;
}

describe("webhooks from the current and the old Stripe account", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", CURRENT_KEY);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", CURRENT_WHSEC);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET_LEGACY", LEGACY_WHSEC);
    vi.stubEnv("STRIPE_SECRET_KEY_LEGACY", LEGACY_KEY);
    vi.stubEnv("STRIPE_MODE", "live");
    vi.stubEnv("STRIPE_ACCEPT_TEST_EVENTS", "");
    emitLifecycle.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("accepts an event signed with today's secret", async () => {
    expect(await deliver(studioAnnualDeleted, CURRENT_WHSEC)).toEqual({
      handled: true,
      eventType: "pe_plan_retired",
      peUserId: "user_1",
    });
  });

  it("accepts an old-account event signed with the legacy secret, handled as before the move", async () => {
    expect(await deliver(studioAnnualDeleted, LEGACY_WHSEC)).toEqual({
      handled: true,
      eventType: "pe_plan_retired",
      peUserId: "user_1",
    });
  });

  it("refuses a signature that matches neither secret", async () => {
    expect(await deliver(studioAnnualDeleted, "whsec_someone_else")).toEqual({
      handled: false,
      reason: "invalid_signature",
    });
  });

  it("refuses a legacy-signed event when the legacy secret is not set", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET_LEGACY", "");
    expect(await deliver(studioAnnualDeleted, LEGACY_WHSEC)).toEqual({
      handled: false,
      reason: "invalid_signature",
    });
  });

  it("a current-account payment failure reads the subscription with today's key", async () => {
    const fetchMock = stubFetchSubscription();
    expect(await deliver(renewalFailed, CURRENT_WHSEC)).toEqual({
      handled: true,
      eventType: "pe_payment_failed",
      peUserId: "user_1",
    });
    expect(authOf(fetchMock)).toBe(`Bearer ${CURRENT_KEY}`);
  });

  it("an old-account payment failure reads the subscription with the legacy key and emits as before", async () => {
    const fetchMock = stubFetchSubscription();
    expect(await deliver(renewalFailed, LEGACY_WHSEC)).toEqual({
      handled: true,
      eventType: "pe_payment_failed",
      peUserId: "user_1",
    });
    expect(authOf(fetchMock)).toBe(`Bearer ${LEGACY_KEY}`);
    expect(emitLifecycle).toHaveBeenCalledWith({
      userId: "user_1",
      event: "payment_failed",
      idempotencyKey: "pf:in_1",
    });
  });

  it("an old-account payment failure without the legacy key is acknowledged, never read with today's key", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY_LEGACY", "");
    const fetchMock = stubFetchSubscription();
    expect(await deliver(renewalFailed, LEGACY_WHSEC)).toEqual({
      handled: true,
      eventType: "legacy_payment_failed_no_key",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(emitLifecycle).not.toHaveBeenCalled();
  });

  it("an old-account subscription event without the legacy key still processes from the payload", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY_LEGACY", "");
    expect(await deliver(studioAnnualDeleted, LEGACY_WHSEC)).toEqual({
      handled: true,
      eventType: "pe_plan_retired",
      peUserId: "user_1",
    });
  });

  it("a credits checkout signed by the old account grants nothing", async () => {
    const event = {
      type: "checkout.session.completed",
      data: { object: { id: "cs_1", object: "checkout.session", metadata: { checkout_kind: "ss_credits_continue" } } },
    };
    expect(await deliver(event, LEGACY_WHSEC)).toEqual({
      handled: true,
      eventType: "legacy_account_credits_checkout_ignored",
    });
    expect(await deliver(event, CURRENT_WHSEC)).toEqual({ handled: true, eventType: "ss_credits_granted" });
  });
});
