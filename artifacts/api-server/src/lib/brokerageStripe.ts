/**
 * Stripe connector: signed HTTP helpers and the webhook receiver for Smart Site
 * credits and the account lifecycle. The retired Chrome extension's Pro/Max
 * checkout, portal and install-scoped subscription entitlement were deleted.
 *
 * Secret names:
 *   STRIPE_SECRET_KEY
 *   STRIPE_PUBLISHABLE_KEY
 *   STRIPE_WEBHOOK_SECRET
 *
 * Optional, for the OLD Stripe account (the one billing left on 12-29, kept
 * for the Studio Annual subscriptions still billed there). Its webhook still
 * posts here, signed with its own secret:
 *   STRIPE_WEBHOOK_SECRET_LEGACY  the old account endpoint's signing secret
 *   STRIPE_SECRET_KEY_LEGACY      the old account's key, for the follow-up
 *                                 API calls an old-account event needs
 */

import { adMatchFromStripeMetadata } from "./peAdMatch";
import { subscriptionItemsAmount } from "./peStripeBillingLifecycle";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  db,
  pool,
  brokerageWallets,
  type PeBillingInterval,
  type PeSubscriptionTier,
} from "@workspace/db";
import { logger } from "./logger";
import { applyCheckoutCompleted, isSmartsiteCheckoutKind } from "@workspace/db/smartsite-credits";
import { smartsiteStripePort } from "./smartsiteCredits";
import {
  recordPeStripeWebhookOutcome,
} from "./peStripeWebhookLedger";
import { claimInstallHistoryForUser } from "./brokerageInstallClaim";
import {
  emitLifecycleFromStripeWebhook,
  emitPaidFromStripeWebhook,
} from "./peLifecycleHooks";
import {
  planCancelledIdempotencyKey,
  planEndedUnpaidIdempotencyKey,
  paymentFailedIdempotencyKey,
} from "./peLifecycleOutbox";
import {
  invoicePaymentFailedShouldEmit,
  peStatusRetainsPaidEntitlement,
  peSubscriptionEndLifecycleEvent,
  peSubscriptionUpdatedShouldEmitPlanStarted,
  planStartedIdempotencyKey,
  stripeSubscriptionIdFromInvoice,
} from "./peStripeBillingLifecycle";
import {
  configuredExtraSeatPriceId,
  configuredTeamPriceIds,
  extractStripePriceItems,
  parseMetadataSeats,
  resolveTeamSeatsPurchased,
  type StripePriceItem,
} from "./peTeamSeatsFromStripe";

/** 30-day unlock bound (LOCKED 2026-08-10 ladder: "$15, 30 days — not forever"). */
const PE_UNLOCK_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

function isPeSubscriptionTierValue(v: unknown): v is PeSubscriptionTier {
  return v === "solo" || v === "studio" || v === "team";
}

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

/** Exported so `pePaywallStripe.ts` can reuse the same signed HTTP call. */
export async function stripePostForm(
  path: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const secret = process.env.STRIPE_SECRET_KEY!.trim();
  const body = new URLSearchParams(params);
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const json = (await res.json()) as Record<string, unknown> & {
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(
      (json.error as { message?: string } | undefined)?.message ??
        `Stripe ${path} failed (${res.status})`,
    );
  }
  return json;
}

/**
 * Exported so `pePaywallStripe.ts` and `peSubscriptionStripe.ts` can reuse the
 * same signed HTTP call.
 *
 * `extraHeaders` is optional and additive (never overrides `Authorization`).
 * Its one purpose today is letting a single call pin `Stripe-Version`
 * explicitly (P-129) without changing this function's default behaviour for
 * every other caller, none of which pins a version. Do not use this to widen
 * the pin repo-wide by accident -- a caller that wants the account default
 * simply omits the argument, exactly as before.
 */
export async function stripeGet(
  path: string,
  extraHeaders?: Record<string, string>,
): Promise<Record<string, unknown>> {
  const secret = process.env.STRIPE_SECRET_KEY!.trim();
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${secret}`, ...extraHeaders },
  });
  const json = (await res.json()) as Record<string, unknown> & {
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(
      (json.error as { message?: string } | undefined)?.message ??
        `Stripe ${path} failed (${res.status})`,
    );
  }
  return json;
}

/**
 * THE ONE Stripe Customer Portal call in this codebase (A-062).
 *
 * Every portal session — the install-scoped extension seam below and the PE
 * user-scoped route in `pePaywallStripe.ts` — reaches Stripe through this
 * function and nothing else. The two seams differ only in HOW THEY RESOLVE A
 * CUSTOMER, which is the part that must not be shared: the install seam may
 * create a customer for an install that has none, and the PE route must never
 * create one (A-062 acceptance item 2). Sharing the HTTP call and splitting
 * the resolution is the whole point; a second `/billing_portal/sessions`
 * poster would be a second thing to keep correct.
 *
 * `customerId` is a RESOLVED value. This function never looks one up, never
 * creates one, and never accepts an empty string — an unresolved customer is
 * the caller's refusal to make, not this function's to paper over.
 */
export async function createStripePortalSessionForCustomer(input: {
  customerId: string;
  returnUrl: string;
}): Promise<{ mode: "live"; portalUrl: string }> {
  const customerId = input.customerId.trim();
  if (!customerId) {
    // Fail closed. A blank customer id posted to Stripe is an error at best
    // and somebody else's portal at worst.
    throw new Error("Stripe portal session requires a resolved customer id");
  }
  const session = await stripePostForm("/billing_portal/sessions", {
    customer: customerId,
    return_url: input.returnUrl,
  });

  // NOT `String(session.url)`. That was the shipped shape and it could not
  // fail: `String(undefined)` is the seven-character string "undefined",
  // which is truthy, so the guard below never fired and a Stripe response
  // carrying no url redirected the customer to a page named "undefined".
  // Read the field, require it to be a non-empty string, and refuse.
  const rawUrl = session.url;
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("Stripe portal session missing url");
  }

  return { mode: "live", portalUrl: rawUrl };
}

export type StripeWebhookHandleResult =
  | { handled: true; eventType: string; peUserId?: string }
  | { handled: false; reason: string };

/** `metadata.pe_user_id` / `metadata.checkout_kind` / `metadata.subscription_tier` set by `pePaywallStripe.ts`. */
function peMetadataFromObject(obj: Record<string, unknown>): {
  peUserId: string | null;
  checkoutKind: string | null;
  parcelNodeId: string | null;
  subscriptionTierRaw: string | null;
  seatsPurchased: number | null;
} {
  const meta = obj.metadata;
  if (!meta || typeof meta !== "object") {
    return {
      peUserId: null,
      checkoutKind: null,
      parcelNodeId: null,
      subscriptionTierRaw: null,
      seatsPurchased: null,
    };
  }
  const record = meta as Record<string, unknown>;
  return {
    peUserId: typeof record.pe_user_id === "string" ? record.pe_user_id : null,
    checkoutKind:
      typeof record.checkout_kind === "string" ? record.checkout_kind : null,
    parcelNodeId:
      typeof record.parcel_node_id === "string" ? record.parcel_node_id : null,
    subscriptionTierRaw:
      typeof record.subscription_tier === "string"
        ? record.subscription_tier
        : null,
    seatsPurchased: parseMetadataSeats(record.seats_purchased),
  };
}

/**
 * Heuristic promo-vs-full-price detection for a completed Checkout Session:
 * a 100%-off (or partial) promotion code applied at checkout shows up as a
 * positive `total_details.amount_discount` on the session object the
 * webhook payload already carries — no extra Stripe API round-trip needed.
 */
function stripeEventLivemode(
  event: { livemode?: boolean },
  obj: Record<string, unknown>,
): boolean {
  if (typeof event.livemode === "boolean") return event.livemode;
  if (typeof obj.livemode === "boolean") return obj.livemode;
  return false;
}

function stripeCheckoutSessionId(obj: Record<string, unknown>): string | null {
  if (typeof obj.id !== "string") return null;
  if (obj.object === "checkout.session") return obj.id;
  return null;
}

function stripeAmountTotalCents(obj: Record<string, unknown>): number | null {
  return typeof obj.amount_total === "number" ? obj.amount_total : null;
}

function requireStripeEventId(eventId: string | undefined): string | null {
  const id = eventId?.trim();
  return id ? id : null;
}

/**
 * livemode=false on a live deploy (STRIPE_MODE=live, or unset in production).
 * STRIPE_ACCEPT_TEST_EVENTS=on lets them through.
 */
function isIgnoredTestEvent(event: { livemode?: boolean }): boolean {
  if (event.livemode !== false) return false;
  if (process.env.STRIPE_ACCEPT_TEST_EVENTS?.trim().toLowerCase() === "on") return false;
  const mode = process.env.STRIPE_MODE?.trim().toLowerCase();
  return mode === "live" || (!mode && process.env.NODE_ENV === "production");
}

/** Which Stripe account signed the event: today's, or the old one billing left. */
export type StripeWebhookAccount = "current" | "legacy";

/**
 * Verify against today's signing secret first, then the old account's.
 * Fails closed: no match on either throws. Secrets are never logged.
 */
function verifyStripeEvent(
  rawBody: Buffer,
  signatureHeader: string,
  currentSecret: string,
): { event: ReturnType<typeof parseStripeEvent>; account: StripeWebhookAccount } {
  try {
    return { event: parseStripeEvent(rawBody, signatureHeader, currentSecret), account: "current" };
  } catch (err) {
    const legacySecret = process.env.STRIPE_WEBHOOK_SECRET_LEGACY?.trim();
    if (!legacySecret || legacySecret === currentSecret) throw err;
    return { event: parseStripeEvent(rawBody, signatureHeader, legacySecret), account: "legacy" };
  }
}

/** The key for follow-up API calls on an event: the old account's key for its events, or null if unset. */
function stripeKeyForAccount(account: StripeWebhookAccount): string | null {
  const key =
    account === "legacy"
      ? process.env.STRIPE_SECRET_KEY_LEGACY?.trim()
      : process.env.STRIPE_SECRET_KEY?.trim();
  return key ? key : null;
}

export async function handleStripeWebhook(
  rawBody: Buffer,
  signatureHeader: string | undefined,
): Promise<StripeWebhookHandleResult> {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!isStripeConfigured()) {
    return { handled: false, reason: "stripe_not_configured" };
  }
  if (!webhookSecret) {
    return { handled: false, reason: "stripe_webhook_secret_missing" };
  }
  if (!signatureHeader) {
    return { handled: false, reason: "missing_stripe_signature" };
  }

  let event: ReturnType<typeof parseStripeEvent>;
  let account: StripeWebhookAccount;

  try {
    ({ event, account } = verifyStripeEvent(rawBody, signatureHeader, webhookSecret));
  } catch (err) {
    logger.warn({ err }, "stripe: webhook signature verification failed");
    return { handled: false, reason: "invalid_signature" };
  }
  if (account === "legacy") {
    logger.info({ eventType: event.type, eventId: event.id }, "stripe: event from the old Stripe account");
  }

  const type = event.type;
  const obj = event.data.object;

  // A sandbox event never grants anything on a live deploy, even if a sandbox
  // signing secret ends up in STRIPE_WEBHOOK_SECRET. Answered 200 so Stripe stops.
  if (isIgnoredTestEvent(event)) {
    logger.warn({ eventType: type }, "stripe: sandbox event ignored on a live deploy");
    return { handled: true, eventType: "test_event_ignored" };
  }

  if (type === "checkout.session.completed") {
    const peMeta = peMetadataFromObject(obj);
    // Smart Site credits (Dec 6): the $10 charge to continue and the card update
    // are routed by `metadata.checkout_kind`. The amount is fixed by us in the
    // ledger module, never read from the event; a replay grants once.
    if (isSmartsiteCheckoutKind(obj.metadata && (obj.metadata as Record<string, unknown>).checkout_kind)) {
      // Credits checkouts are only ever opened on today's account. One signed by
      // the old account grants nothing (the ledger's follow-up calls would use
      // the wrong account); acknowledged so Stripe stops retrying.
      if (account === "legacy") {
        logger.error({ eventId: event.id }, "stripe: smart site credits checkout from the old Stripe account ignored");
        return { handled: true, eventType: "legacy_account_credits_checkout_ignored" };
      }
      // An event from the other Stripe mode never grants: STRIPE_MODE says which one this deploy is.
      const declaredMode = process.env.STRIPE_MODE?.trim().toLowerCase();
      if (event.livemode !== undefined && declaredMode && event.livemode !== (declaredMode === "live")) {
        logger.error({ livemode: event.livemode, declaredMode }, "stripe: smart site credits event from the other mode refused");
        return { handled: false, reason: "smartsite_credits_wrong_stripe_mode" };
      }
      const applied = await applyCheckoutCompleted(pool, smartsiteStripePort(), obj);
      if (!applied.ok) {
        logger.error({ error: applied.error }, "stripe: smart site credits checkout refused");
        return { handled: false, reason: `smartsite_credits_${applied.error}` };
      }
      return {
        handled: true,
        eventType: applied.kind === "ss_credits_continue" ? (applied.granted ? "ss_credits_granted" : "duplicate_replay") : "ss_credits_card_updated",
      };
    }

    // Plans and the $15 property unlock are retired. A leftover test-mode event
    // grants nothing.
    if (peMeta.peUserId) {
      return { handled: true, eventType: "pe_plan_retired", peUserId: peMeta.peUserId };
    }

    // Install-scoped (Chrome extension) subscriptions are deleted: a leftover
    // event grants nothing and is acknowledged so Stripe does not retry it.
    return { handled: true, eventType: "extension_subscription_retired" };
  }

  if (type === "customer.subscription.updated") {
    // PE user-scoped subscription lifecycle (subscription_data metadata set
    // by pePaywallStripe.ts): keep `pe_user_entitlements` in step so a
    // cancelled or past-due subscription actually downgrades — before the
    // 2026-08 ladder work a PE user stayed "paid" forever after one payment.
    const peMeta = peMetadataFromObject(obj);
    if (peMeta.peUserId) {
      // Plans are retired (Smart Site credits, Dec 6): a leftover test-mode PE
      // subscription event changes nothing. Access is the credits ledger, not
      // pe_user_entitlements.
      return { handled: true, eventType: "pe_plan_retired", peUserId: peMeta.peUserId };
    }

    return { handled: true, eventType: "extension_subscription_retired" };
  }

  if (type === "customer.subscription.deleted") {
    const peMeta = peMetadataFromObject(obj);
    if (peMeta.peUserId) {
      // Plans are retired (Smart Site credits, Dec 6): a leftover test-mode PE
      // subscription event changes nothing. Access is the credits ledger, not
      // pe_user_entitlements.
      return { handled: true, eventType: "pe_plan_retired", peUserId: peMeta.peUserId };
    }

    return { handled: true, eventType: "extension_subscription_retired" };
  }

  if (type === "invoice.payment_failed") {
    const invoiceId = typeof obj.id === "string" ? obj.id : null;
    const subId = stripeSubscriptionIdFromInvoice(obj);
    if (!invoiceId || !subId) {
      return {
        handled: false,
        reason: "ignored_invoice_payment_failed_non_subscription",
      };
    }
    const apiKey = stripeKeyForAccount(account);
    if (!apiKey) {
      // Old-account event and STRIPE_SECRET_KEY_LEGACY is unset: the subscription
      // cannot be read, so its status (past_due or not) is unknown and nothing is
      // emitted. Acknowledged so Stripe stops retrying.
      logger.warn(
        { eventId: event.id, invoiceId, subId },
        "stripe: invoice.payment_failed from the old Stripe account not processed; set STRIPE_SECRET_KEY_LEGACY",
      );
      return { handled: true, eventType: "legacy_payment_failed_no_key" };
    }
    let sub: Record<string, unknown> = {};
    try {
      sub = await fetchStripeSubscription(subId, apiKey);
    } catch (err) {
      logger.warn({ err, subId }, "stripe: invoice.payment_failed subscription fetch failed");
      return { handled: false, reason: "subscription_fetch_failed" };
    }
    const peMeta = peMetadataFromObject(sub);
    if (!peMeta.peUserId) {
      return { handled: false, reason: "ignored_invoice_payment_failed_no_pe_user" };
    }
    const subStatus = typeof sub.status === "string" ? sub.status : null;
    if (
      !invoicePaymentFailedShouldEmit({
        invoice: obj,
        subscriptionStatus: subStatus,
      })
    ) {
      return { handled: true, eventType: "invoice_payment_failed_no_emit" };
    }
    await emitLifecycleFromStripeWebhook({
      userId: peMeta.peUserId,
      event: "payment_failed",
      idempotencyKey: paymentFailedIdempotencyKey(invoiceId),
    });
    return {
      handled: true,
      eventType: "pe_payment_failed",
      peUserId: peMeta.peUserId,
    };
  }

  return { handled: false, reason: `ignored_event_type:${type}` };
}

async function fetchStripeSubscription(
  subscriptionId: string,
  secret: string,
): Promise<Record<string, unknown>> {
  const res = await fetch(
    `https://api.stripe.com/v1/subscriptions/${subscriptionId}?expand[]=items.data.price`,
    { headers: { Authorization: `Bearer ${secret}` } },
  );
  const json = (await res.json()) as Record<string, unknown> & {
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(
      json.error?.message ?? `Stripe subscription fetch failed (${res.status})`,
    );
  }
  return json;
}

/** Minimal Stripe webhook signature verification (v1). */
function stripeAmount(obj: Record<string, unknown>): number | undefined {
  const cents =
    typeof obj.amount_total === "number"
      ? obj.amount_total
      : typeof obj.amount_paid === "number"
        ? obj.amount_paid
        : null;
  if (cents === null) return undefined;
  return cents / 100;
}

function stripeCurrency(obj: Record<string, unknown>): string {
  return typeof obj.currency === "string" ? obj.currency.toUpperCase() : "USD";
}

function parseStripeEvent(
  rawBody: Buffer,
  signatureHeader: string,
  secret: string,
): {
  id?: string;
  type: string;
  livemode?: boolean;
  data: { object: Record<string, unknown>; previous_attributes?: Record<string, unknown> };
} {
  const parts = signatureHeader.split(",").map((p) => p.trim());
  const tPart = parts.find((p) => p.startsWith("t="));
  const v1Parts = parts.filter((p) => p.startsWith("v1="));
  if (!tPart || v1Parts.length === 0) {
    throw new Error("invalid_stripe_signature_header");
  }
  const timestamp = tPart.slice(2);
  const payload = `${timestamp}.${rawBody.toString("utf8")}`;
  const expected = createHmac("sha256", secret)
    .update(payload)
    .digest("hex");
  const valid = v1Parts.some((p) => {
    const sig = p.slice(3);
    try {
      return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    } catch {
      return false;
    }
  });
  if (!valid) throw new Error("stripe_signature_mismatch");

  const parsed = JSON.parse(rawBody.toString("utf8")) as {
    id?: string;
    type: string;
    livemode?: boolean;
    data: { object: Record<string, unknown>; previous_attributes?: Record<string, unknown> };
  };
  return parsed;
}
