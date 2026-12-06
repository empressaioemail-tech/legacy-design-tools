/**
 * One-time conversion of the old Smart Site plan accounts to credits
 * (operator ruling 12-06). Runs once after migration 0118 is applied.
 *
 *  - stripe_sub (a real Stripe subscription): the subscription is set to cancel
 *    at the END of the period already paid (never immediately, no refund), the
 *    unused part of that period is granted as credits, prorated by days
 *    remaining, and the account gets the normal free $10 on top.
 *  - stripe_promo: a normal credit account with the free $10, nothing else.
 *  - any other paid source: untouched, reported as skipped with its reason.
 *
 * The paid amount and the period are READ FROM STRIPE (latest paid invoice of
 * the subscription) through the port; no figure is typed here.
 *
 * Idempotent: the conversion credit is one ledger row keyed
 * `plan-conversion:<userId>`, the free $10 is once per account, Stripe is asked
 * to cancel only when the subscription does not already say cancel_at_period_end,
 * and the old entitlement row is flipped to free so a rerun does not find it.
 *
 * No half state: Stripe is touched first; if it throws, nothing is written to
 * the ledger or the entitlement row for that account.
 */
import { grantConversion, grantFree, type PoolLike } from "./ledger";
import type { PlanConversionStripePort } from "./planConversionStripe";

export const CONVERSION_REF_PREFIX = "plan-conversion:";
export const conversionRef = (userId: string) => `${CONVERSION_REF_PREFIX}${userId}`;

/** Stripe statuses that mean the subscription is still billing or about to. */
const LIVE_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

/**
 * Credits (1 credit = 1 cent) for the unused part of the paid period:
 * amount x (end - now) / (end - start), rounded DOWN. Zero once the period has
 * ended; a `now` before the period start counts as the start (the whole amount).
 */
export function prorateUnusedCredits(amountPaidCents: number, periodStart: Date, periodEnd: Date, now: Date): number {
  if (!Number.isInteger(amountPaidCents) || amountPaidCents < 0) throw new Error("prorateUnusedCredits: amount must be whole cents, 0 or more");
  const start = periodStart.getTime();
  const end = periodEnd.getTime();
  if (!(end > start)) throw new Error("prorateUnusedCredits: the period must end after it starts");
  const at = Math.max(now.getTime(), start);
  if (at >= end) return 0;
  return Math.floor((amountPaidCents * (end - at)) / (end - start));
}

export type ConversionSkipReason =
  | "source_dev"
  | "source_stripe_unlock"
  | "source_missing"
  | "source_unknown"
  | "no_stripe_customer"
  | "no_live_subscription"
  | "multiple_live_subscriptions"
  | "no_paid_invoice";

export type FreeGrantOutcome = "would_grant" | "granted" | "already_granted" | "pending_no_verified_email";

export interface ConversionResult {
  userId: string;
  source: string | null;
  tier: string | null;
  action: "convert_subscriber" | "convert_promo" | "skip";
  skipReason?: ConversionSkipReason;
  /** Stripe cancel_at_period_end will be / was requested by this run. */
  cancelScheduled: boolean;
  /** The subscription already said cancel_at_period_end, so no Stripe write is needed. */
  cancelAlreadySet: boolean;
  /** Conversion credits for the unused period (0 when none or already granted). */
  credits: number;
  /** A conversion row for this account already exists (a rerun). */
  alreadyConverted: boolean;
  freeGrant: FreeGrantOutcome;
  /** Set when a Stripe or ledger call failed: nothing was written for this account. */
  error?: string;
}

export interface ConversionOptions {
  apply: boolean;
  now?: Date;
}

interface Candidate {
  userId: string;
  source: string | null;
  tier: string | null;
  customerId: string | null;
}

async function verifiedEmail(pool: PoolLike, userId: string): Promise<string | null> {
  const { rows } = await pool.query(
    `SELECT email FROM pe_user_identities WHERE user_id = $1 AND email_verified = true AND email IS NOT NULL ORDER BY created_at LIMIT 1`,
    [userId],
  );
  const email = rows[0]?.email;
  return typeof email === "string" && email ? email : null;
}

async function freeState(pool: PoolLike, userId: string): Promise<boolean> {
  const { rows } = await pool.query(`SELECT 1 FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'grant_free' LIMIT 1`, [userId]);
  return rows.length > 0;
}

async function conversionExists(pool: PoolLike, userId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'grant_conversion' AND ref = $2 LIMIT 1`,
    [userId, conversionRef(userId)],
  );
  return rows.length > 0;
}

async function applyFree(pool: PoolLike, userId: string, now: Date): Promise<FreeGrantOutcome> {
  if (await freeState(pool, userId)) return "already_granted";
  const email = await verifiedEmail(pool, userId);
  // No verified email: the account claims its free $10 on first sign-in (the lazy claim).
  if (!email) return "pending_no_verified_email";
  const r = await grantFree(pool, { owner: userId, email, emailVerified: true, now });
  return r.granted ? "granted" : "already_granted";
}

/**
 * The old row must stop granting anything. The credits gates already ignore
 * `access_tier` (tier reads the ledger plus dev_role), but the owner-of-record
 * co-gate on watched properties still reads the stored Studio rung, so the row
 * is flipped to the free shape: access_tier free, no rung, seats, interval or
 * source. Provenance lives in the ledger note and the conversion reference.
 */
async function markConverted(pool: PoolLike, userId: string, now: Date): Promise<void> {
  await pool.query(
    `UPDATE pe_user_entitlements
        SET access_tier = 'free', subscription_tier = NULL, seats_purchased = NULL,
            billing_interval = NULL, entitlement_source = NULL, updated_at = $2
      WHERE owner_user_id = $1 AND access_tier = 'paid'`,
    [userId, now.toISOString()],
  );
}

function blank(c: Candidate, action: ConversionResult["action"]): ConversionResult {
  return {
    userId: c.userId,
    source: c.source,
    tier: c.tier,
    action,
    cancelScheduled: false,
    cancelAlreadySet: false,
    credits: 0,
    alreadyConverted: false,
    freeGrant: "would_grant",
  };
}

async function convertOne(pool: PoolLike, stripe: PlanConversionStripePort, c: Candidate, opts: ConversionOptions, now: Date): Promise<ConversionResult> {
  const skip = (reason: ConversionSkipReason): ConversionResult => ({ ...blank(c, "skip"), skipReason: reason, freeGrant: "would_grant" });

  if (c.source === "dev") return skip("source_dev");
  if (c.source === "stripe_unlock") return skip("source_stripe_unlock");
  if (c.source === null) return skip("source_missing");

  if (c.source === "stripe_promo") {
    const r = blank(c, "convert_promo");
    if (!opts.apply) {
      r.freeGrant = (await freeState(pool, c.userId)) ? "already_granted" : "would_grant";
      return r;
    }
    r.freeGrant = await applyFree(pool, c.userId, now);
    await markConverted(pool, c.userId, now);
    return r;
  }

  if (c.source !== "stripe_sub") return skip("source_unknown");

  if (!c.customerId) return skip("no_stripe_customer");
  const subs = (await stripe.listSubscriptions(c.customerId)).filter((s) => LIVE_STATUSES.has(s.status));
  if (subs.length === 0) return skip("no_live_subscription");
  if (subs.length > 1) return skip("multiple_live_subscriptions");
  const sub = subs[0]!;
  const invoice = await stripe.latestPaidInvoice(sub.id);
  if (!invoice) return skip("no_paid_invoice");

  const r = blank(c, "convert_subscriber");
  r.alreadyConverted = await conversionExists(pool, c.userId);
  r.cancelAlreadySet = sub.cancelAtPeriodEnd;
  r.cancelScheduled = !sub.cancelAtPeriodEnd;
  r.credits = r.alreadyConverted ? 0 : prorateUnusedCredits(invoice.amountPaidCents, invoice.periodStart, invoice.periodEnd, now);

  if (!opts.apply) {
    r.freeGrant = (await freeState(pool, c.userId)) ? "already_granted" : "would_grant";
    return r;
  }

  // Stripe first. A throw here leaves the ledger and the entitlement row untouched.
  if (!sub.cancelAtPeriodEnd) {
    await stripe.cancelAtPeriodEnd(sub.id, `plan-conversion-cancel:${c.userId}:${sub.id}`);
  }
  if (r.credits > 0) {
    const g = await grantConversion(pool, {
      owner: c.userId,
      ref: conversionRef(c.userId),
      credits: r.credits,
      note: `plan conversion: unused part of the paid ${c.tier ?? "plan"} period`,
      now,
    });
    if (!g.granted) r.credits = 0;
  }
  r.freeGrant = await applyFree(pool, c.userId, now);
  await markConverted(pool, c.userId, now);
  return r;
}

/**
 * Plans (dry run) or performs (`apply`) the conversion for every paid
 * entitlement row. One account's failure is recorded on its result and does not
 * stop the others; the caller exits non-zero when any result has an `error`.
 */
export async function convertPlanAccounts(pool: PoolLike, stripe: PlanConversionStripePort, opts: ConversionOptions): Promise<ConversionResult[]> {
  const now = opts.now ?? new Date();
  const { rows } = await pool.query(
    `SELECT owner_user_id, entitlement_source, subscription_tier, stripe_customer_id
       FROM pe_user_entitlements WHERE access_tier = 'paid' ORDER BY owner_user_id`,
  );
  const out: ConversionResult[] = [];
  for (const row of rows) {
    const c: Candidate = {
      userId: String(row.owner_user_id),
      source: row.entitlement_source ?? null,
      tier: row.subscription_tier ?? null,
      customerId: row.stripe_customer_id ?? null,
    };
    try {
      out.push(await convertOne(pool, stripe, c, opts, now));
    } catch (err) {
      out.push({ ...blank(c, c.source === "stripe_promo" ? "convert_promo" : "convert_subscriber"), error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
