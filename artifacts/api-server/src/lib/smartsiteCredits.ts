/**
 * Smart Site credits: the api-server's one adapter over `@workspace/db/smartsite-credits`.
 *
 * Access is "has this been paid for", not "which plan". The gates that used a
 * plan tier (owner of record, the per-property reports, screens) ask the credits
 * ledger instead, here.
 */
import type { Request, Response } from "express";
import { pool } from "@workspace/db";
import {
  accountSummary,
  charge,
  isLookupPaid,
  mcpToolCost,
  makeStripePort,
  readState,
  reverse,
  type AccountSummary,
  type ChargeInput,
  type ChargeRefusal,
  type ChargeResult,
  type StripePort,
  CREDIT_ACTIONS,
  type CreditActionKey,
  formatCredits,
  SAFETY_LIMIT_CREDITS,
  chargeSafetyLimit,
  grantSignupCredits,
  readStarterPack,
} from "@workspace/db/smartsite-credits";
import { logger } from "./logger";

export { CREDIT_ACTIONS, mcpToolCost };

let stripeOverride: StripePort | null = null;
/** Tests inject a fake Stripe. */
export function setSmartsiteStripePortForTest(port: StripePort | null): void {
  stripeOverride = port;
}
export function smartsiteStripePort(): StripePort {
  return stripeOverride ?? makeStripePort();
}

export function smartsiteCreditsPool() {
  return pool;
}

export function creditsSummaryFor(userId: string): Promise<AccountSummary> {
  return accountSummary(pool, userId);
}

export function lookupPaid(userId: string, parcelNodeId: string): Promise<boolean> {
  return isLookupPaid(pool, userId, parcelNodeId);
}

/** The words each refusal carries to a screen or to the MCP app: one message, one button. */
export const CREDIT_REFUSAL_COPY: Record<ChargeRefusal, { message: string; button: "add_card" | "update_card" | "raise_cap" | null }> = {
  add_card: {
    message: "You've used your free credit. Add a card to keep going.",
    button: "add_card",
  },
  out_of_credit: {
    message: "You're out of credit and there is no card on file to bill. Add a card to keep going.",
    button: "add_card",
  },
  payment_failed: {
    message: "Your last bill didn't go through, so paid actions are paused. Update your card to keep going. Your saved properties and free features are unchanged.",
    button: "update_card",
  },
  monthly_cap: {
    message: "You've reached the monthly cap you set. Raise it in your account to keep going.",
    button: "raise_cap",
  },
  ref_reused: { message: "That run was already reversed; start a new one.", button: null },
};

/** The 402 body for a refused charge. `error` is the machine token, not an upgrade notice. */
export function creditRefusalBody(result: Extract<ChargeResult, { ok: false }>) {
  const copy = CREDIT_REFUSAL_COPY[result.error];
  return {
    error: result.error,
    message: copy.message,
    button: copy.button,
    balanceCredits: result.balance,
    neededCredits: result.needed,
  };
}

/**
 * Charges one action and, when the owed amount has reached the safety limit,
 * makes the mid-month charge. Returns the ledger result untouched.
 */
export async function chargeAndSettle(input: ChargeInput): Promise<ChargeResult> {
  await ensureFreeGrant(input.owner);
  const result = await charge(pool, input);
  if (result.ok && result.charged && result.safetyLimitReached) {
    try {
      await chargeSafetyLimit(pool, smartsiteStripePort(), input.owner);
    } catch (err) {
      // The spend is already recorded; a failed mid-month charge pauses paid actions
      // through the unpaid bill and is retried by the month-end sweep.
      logger.error({ err }, "smartsite credits: safety-limit charge failed");
    }
  }
  return result;
}

export async function reverseCharge(owner: string, ref: string, note?: string) {
  return reverse(pool, { owner, ref, note });
}

export function respondRefused(res: Response, result: Extract<ChargeResult, { ok: false }>): void {
  res.status(402).json(creditRefusalBody(result));
}

/** For the entitlement body: the meter and the numbers a screen shows. */
/**
 * The dev-role flag, read through the same pool as the ledger. No import of peEntitlement (that module loads the identity and
 * session code, and brokerageStripe pulls this file in at load, so a heavier import here reaches every brokerage test), and it
 * can never hold the credits read: a slow or failed read answers false after 2 s.
 */
async function readDevRole(userId: string): Promise<boolean> {
  const read = pool
    .query(`SELECT dev_role FROM pe_user_entitlements WHERE owner_user_id = $1 LIMIT 1`, [userId])
    .then((r) => r.rows[0]?.dev_role === true)
    .catch(() => false);
  const limit = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000).unref?.());
  return Promise.race([read, limit]);
}

export async function creditsBlock(userId: string) {
  const s = await accountSummary(pool, userId);
  return {
    /** The operator dev role: paid actions run without a ledger spend, so the balance never moves. A screen says so (QA 12-11 Q12). */
    devRole: await readDevRole(userId),
    balanceCredits: s.balance,
    owedCredits: s.owedUnbilled + s.unpaidBillCredits,
    meter: s.meter,
    monthUseCredits: s.monthUse,
    monthlyCapCredits: s.monthlyCap,
    nextBillDate: s.nextBillDate,
    hasPaidFirstTenDollars: s.hasPaid,
    hasCard: s.hasCard,
    paused: s.paused,
    safetyLimitCredits: SAFETY_LIMIT_CREDITS,
    ...(await readStarterPack(pool, userId)),
  };
}

export async function accountCanRunPaidActions(userId: string): Promise<boolean> {
  const st = await readState(pool, userId);
  return !st.paused;
}

export function requestAction(req: Request): CreditActionKey | null {
  const a = (req.body as { action?: unknown } | undefined)?.action;
  return typeof a === "string" && a in CREDIT_ACTIONS ? (a as CreditActionKey) : null;
}

export { formatCredits };

/**
 * Charge-or-refuse for a route. Returns the ledger result when the action may
 * proceed (charged or already paid) and `null` after it has written the 402.
 * The operator dev role does not spend credit (QA accounts), and says so: the
 * result is `{ ok: true, charged: false, reason: "free" }`.
 */
export async function chargeOrRefuse(
  res: Response,
  input: ChargeInput,
  isDevRole: () => Promise<boolean>,
): Promise<Extract<ChargeResult, { ok: true }> | null> {
  if (await isDevRole()) {
    return { ok: true, charged: false, reason: "free", balanceAfter: 0 };
  }
  const result = await chargeAndSettle(input);
  if (!result.ok) {
    respondRefused(res, result);
    return null;
  }
  return result;
}

/**
 * The one free grant of a new account, once per person: the starter pack, its amount from the
 * `starter_pack_credits` setting (see `starterPack.ts`). Claimed at sign-in, and lazily on a read or charge.
 * The account's own verified identity email is what counts (the IdP's claim as
 * `pe_user_identities.email_verified` already records it, with Microsoft never trusted and an email-code
 * sign-in proven by construction). Idempotent: the second call finds the grant and writes nothing.
 */
export async function ensureFreeGrant(userId: string): Promise<void> {
  const have = await pool.query(
    `SELECT 1 FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'grant_free' LIMIT 1`,
    [userId],
  );
  if (have.rows.length > 0) return;
  const r = await grantSignupCredits(pool, { owner: userId });
  if (r.granted) logger.info({ userId, program: r.program, credits: r.credits }, "smartsite credits: free grant made");
  else if (r.reason === "already_claimed") logger.info({ userId }, "smartsite credits: free grant refused, already claimed by this person");
}

/** For the sign-in response: claims the grant if due, then reports it with the real balance. */
export async function signInCredits(userId: string) {
  await ensureFreeGrant(userId);
  const [starter, state] = await Promise.all([readStarterPack(pool, userId), readState(pool, userId)]);
  return { ...starter, balanceCredits: state.balance };
}
