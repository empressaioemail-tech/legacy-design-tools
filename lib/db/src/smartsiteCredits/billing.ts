/**
 * Smart Site credits billing (Stripe TEST MODE only; see stripePort.ts).
 *
 *  - One $10 charge to continue: Checkout mode=payment, setup_future_usage=off_session.
 *  - After that, usage runs past zero and is billed once a month, at month end,
 *    in the billing zone (America/Chicago unless SMART_FILES_DISPLAY_TZ).
 *  - One off-session charge per account per month: the Stripe idempotency key is
 *    `ss-bill:<account>:<bill ref>`, and the bill row is unique per (account, ref).
 *  - A month under the minimum is not charged; it stays owed and is added to the
 *    next bill (the next bill is computed from the whole balance, so it rolls).
 *  - Safety limit: owed reaching the catalog's limit mid-month is charged then.
 *  - A failed charge leaves the bill unpaid; unpaid bill = paid actions paused.
 *    Nothing is deleted and free features keep working.
 */
import {
  CONTINUE_CHARGE_CREDITS,
  MIN_BILL_CREDITS,
  SAFETY_LIMIT_CREDITS,
  CREDIT_USD_CENTS,
} from "./catalog";
import { ensureAccount, grantPaid, readState, setCardOnFile, type PoolLike, type Queryable } from "./ledger";
import { periodBounds, periodOf, previousPeriod } from "./period";
import type { StripePort } from "./stripePort";

export type BillReason = "month_end" | "safety_limit";

export type BillOutcome =
  | { status: "no_card" | "not_paid_yet" }
  /** A month under the minimum: not charged, rolls into the next bill. */
  | { status: "rolls_over"; owedCredits: number }
  | { status: "below_safety_limit"; owedCredits: number }
  | { status: "nothing_owed" }
  /** The bill exists and is already settled: a replayed job charges nothing. */
  | { status: "already_paid"; ref: string }
  | { status: "paid"; ref: string; credits: number; paymentIntentId: string }
  | { status: "failed"; ref: string; credits: number; error: string };

interface UnpaidBill {
  ref: string;
  credits: number;
  reason: BillReason;
}

async function unpaidBills(q: Queryable, owner: string): Promise<UnpaidBill[]> {
  const { rows } = await q.query(
    `SELECT b.ref, b.bill_credits, b.bill_reason FROM smartsite_credit_ledger b
      WHERE b.owner_user_id = $1 AND b.kind = 'monthly_bill'
        AND NOT EXISTS (SELECT 1 FROM smartsite_credit_ledger p WHERE p.owner_user_id = b.owner_user_id AND p.kind = 'bill_payment' AND p.ref = 'pay:' || b.ref)
      ORDER BY b.created_at`,
    [owner],
  );
  return rows.map((r) => ({ ref: r.ref, credits: Number(r.bill_credits), reason: r.bill_reason }));
}

/** Charges one raised bill against the saved card and, on success, appends its payment row. */
async function chargeBill(
  pool: PoolLike,
  stripe: StripePort,
  owner: string,
  bill: UnpaidBill,
  card: { customerId: string; paymentMethodId: string },
  now: Date,
): Promise<BillOutcome> {
  // The payment method is part of the key: a replay on the same card returns the
  // first result (so a replayed job cannot charge twice), and a new card after a
  // decline is a new attempt.
  const result = await stripe.chargeOffSession({
    customerId: card.customerId,
    paymentMethodId: card.paymentMethodId,
    amountCents: bill.credits * CREDIT_USD_CENTS,
    idempotencyKey: `ss-bill:${owner}:${bill.ref}:${card.paymentMethodId}`,
    description: `Smart Site usage (${bill.ref})`,
    metadata: { checkout_kind: "ss_credits_bill", ss_owner_user_id: owner, bill_ref: bill.ref },
  });
  if (!result.ok) return { status: "failed", ref: bill.ref, credits: bill.credits, error: result.error };
  await pool.query(
    `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, ref, period, note, created_at)
     VALUES ($1, 'bill_payment', $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
    [owner, bill.credits, `pay:${bill.ref}`, periodOf(now), result.paymentIntentId, now.toISOString()],
  );
  return { status: "paid", ref: bill.ref, credits: bill.credits, paymentIntentId: result.paymentIntentId };
}

/** What is owed (unbilled) as of an instant: used for the month-end cut-off. */
async function owedUnbilledAsOf(q: Queryable, owner: string, cutoff: Date): Promise<number> {
  const { rows } = await q.query(
    `SELECT COALESCE(SUM(delta_credits) FILTER (WHERE created_at < $2), 0)::bigint AS balance,
            COALESCE(SUM(bill_credits) FILTER (WHERE kind = 'monthly_bill' AND created_at < $2), 0)::bigint AS billed,
            COALESCE(SUM(delta_credits) FILTER (WHERE kind = 'bill_payment' AND created_at < $2), 0)::bigint AS paid
       FROM smartsite_credit_ledger WHERE owner_user_id = $1`,
    [owner, cutoff.toISOString()],
  );
  const balance = Number(rows[0].balance);
  const unpaid = Math.max(0, Number(rows[0].billed) - Number(rows[0].paid));
  return Math.max(0, -balance - unpaid);
}

async function raiseBill(
  pool: PoolLike,
  stripe: StripePort,
  owner: string,
  reason: BillReason,
  now: Date,
  opts: { ref: (seq: number) => string; cutoff?: Date; minCredits: number },
): Promise<BillOutcome> {
  const client = await pool.connect();
  let bill: UnpaidBill | null = null;
  let card: { customerId: string; paymentMethodId: string } | null = null;
  try {
    await client.query("BEGIN");
    await ensureAccount(client, owner);
    await client.query(`SELECT 1 FROM smartsite_credit_accounts WHERE owner_user_id = $1 FOR UPDATE`, [owner]);
    const st = await readState(client, owner, now);
    if (!st.hasPaid) {
      await client.query("COMMIT");
      return { status: "not_paid_yet" };
    }
    if (!st.stripeCustomerId || !st.paymentMethodId) {
      await client.query("COMMIT");
      return { status: "no_card" };
    }
    card = { customerId: st.stripeCustomerId, paymentMethodId: st.paymentMethodId };

    const seqRow = await client.query(
      `SELECT COUNT(*)::int AS n FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'monthly_bill' AND bill_reason = $2 AND period = $3`,
      [owner, reason, periodOf(now)],
    );
    const ref = opts.ref(Number(seqRow.rows[0].n) + 1);
    // A month-end bill already raised for this month: replay it, never raise a second.
    const existing = await client.query(
      `SELECT b.ref, b.bill_credits, b.bill_reason,
              EXISTS (SELECT 1 FROM smartsite_credit_ledger p WHERE p.owner_user_id = b.owner_user_id AND p.kind = 'bill_payment' AND p.ref = 'pay:' || b.ref) AS paid
         FROM smartsite_credit_ledger b WHERE b.owner_user_id = $1 AND b.kind = 'monthly_bill' AND b.ref = $2`,
      [owner, opts.ref(1)],
    );
    if (reason === "month_end" && existing.rows[0]) {
      await client.query("COMMIT");
      if (existing.rows[0].paid) return { status: "already_paid", ref: existing.rows[0].ref };
      bill = { ref: existing.rows[0].ref, credits: Number(existing.rows[0].bill_credits), reason };
    } else {
      const owed = opts.cutoff ? await owedUnbilledAsOf(client, owner, opts.cutoff) : st.owedUnbilled;
      if (owed <= 0) {
        await client.query("COMMIT");
        return { status: "nothing_owed" };
      }
      if (owed < opts.minCredits) {
        await client.query("COMMIT");
        return reason === "month_end" ? { status: "rolls_over", owedCredits: owed } : { status: "below_safety_limit", owedCredits: owed };
      }
      await client.query(
        `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, ref, period, bill_credits, bill_reason, created_at)
         VALUES ($1, 'monthly_bill', 0, $2, $3, $4, $5, $6)`,
        [owner, ref, periodOf(now), owed, reason, now.toISOString()],
      );
      await client.query("COMMIT");
      bill = { ref, credits: owed, reason };
    }
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  // The Stripe call is made after the lock is released: a slow card network must
  // not hold up that account's spends.
  return chargeBill(pool, stripe, owner, bill!, card!, now);
}

/**
 * The month-end bill for one account. `now` is any instant AFTER the month ended
 * (the job runs on the 1st); it bills the month before `now`'s month, counting
 * usage up to that month's end only. Replaying it charges once.
 */
export async function billMonthEnd(
  pool: PoolLike,
  stripe: StripePort,
  owner: string,
  now: Date = new Date(),
): Promise<BillOutcome> {
  const period = previousPeriod(periodOf(now));
  const { end } = periodBounds(period);
  return raiseBill(pool, stripe, owner, "month_end", now, {
    ref: () => `monthend:${period}`,
    cutoff: end,
    minCredits: MIN_BILL_CREDITS,
  });
}

/**
 * The mid-month charge: owed has reached the safety limit. Call after a spend
 * returns `safetyLimitReached`, or from a sweep. The limit is a catalog value
 * (25,000 credits, confirmed).
 */
export async function chargeSafetyLimit(
  pool: PoolLike,
  stripe: StripePort,
  owner: string,
  now: Date = new Date(),
  limitCredits: number = SAFETY_LIMIT_CREDITS,
): Promise<BillOutcome> {
  const period = periodOf(now);
  return raiseBill(pool, stripe, owner, "safety_limit", now, {
    ref: (seq) => `limit:${period}:${seq}`,
    minCredits: limitCredits,
  });
}

/** Retries every unpaid bill on the card now on file (after "update the card"). */
export async function retryUnpaidBills(pool: PoolLike, stripe: StripePort, owner: string, now: Date = new Date()): Promise<BillOutcome[]> {
  const st = await readState(pool, owner, now);
  if (!st.stripeCustomerId || !st.paymentMethodId) return [];
  const card = { customerId: st.stripeCustomerId, paymentMethodId: st.paymentMethodId };
  const out: BillOutcome[] = [];
  for (const bill of await unpaidBills(pool, owner)) out.push(await chargeBill(pool, stripe, owner, bill, card, now));
  return out;
}

/** The job: bills every account with a saved card for the month that just ended. */
export async function runMonthEndBilling(pool: PoolLike, stripe: StripePort, now: Date = new Date()) {
  const { rows } = await pool.query(
    `SELECT owner_user_id FROM smartsite_credit_accounts WHERE payment_method_id IS NOT NULL AND stripe_customer_id IS NOT NULL ORDER BY owner_user_id`,
  );
  const results: Array<{ owner: string; outcome: BillOutcome }> = [];
  for (const r of rows) results.push({ owner: r.owner_user_id, outcome: await billMonthEnd(pool, stripe, r.owner_user_id, now) });
  return results;
}

// ---- Webhook side (routed by metadata.checkout_kind in brokerageStripe.ts) ----

export const SS_CHECKOUT_KINDS = ["ss_credits_continue", "ss_credits_card"] as const;
export function isSmartsiteCheckoutKind(kind: unknown): kind is (typeof SS_CHECKOUT_KINDS)[number] {
  return typeof kind === "string" && (SS_CHECKOUT_KINDS as readonly string[]).includes(kind);
}

export type CheckoutCompletedResult =
  | { ok: true; kind: "ss_credits_continue"; granted: boolean }
  | { ok: true; kind: "ss_credits_card"; retried: number }
  | { ok: false; error: "payment_not_settled" | "quote_mismatch" | "owner_missing" | "unknown_kind" };

/**
 * A completed Smart Site checkout. The amount is fixed by us, never read from the
 * event: a tampered metadata figure cannot mint credit. A replayed event grants once
 * (the grant's reference is the payment intent).
 */
export async function applyCheckoutCompleted(
  pool: PoolLike,
  stripe: StripePort,
  session: Record<string, any>,
): Promise<CheckoutCompletedResult> {
  const kind = session.metadata?.checkout_kind;
  const owner: string | undefined = session.metadata?.ss_owner_user_id || session.client_reference_id;
  if (!owner) return { ok: false, error: "owner_missing" };
  if (kind === "ss_credits_continue") {
    const quote = CONTINUE_CHARGE_CREDITS * CREDIT_USD_CENTS;
    const total = Number(session.amount_total);
    // The quote is fixed by us. A promotion code lowers what is paid (down to nothing) but never the
    // quote: the pre-discount subtotal must still be the quote, and what was paid may not exceed it.
    const subtotal = session.amount_subtotal === undefined ? total : Number(session.amount_subtotal);
    if (subtotal !== quote || !Number.isFinite(total) || total < 0 || total > quote) return { ok: false, error: "quote_mismatch" };
    const freeByCode = total === 0;
    const settled = freeByCode ? session.payment_status === "paid" || session.payment_status === "no_payment_required" : !session.payment_status || session.payment_status === "paid";
    if (!settled) return { ok: false, error: "payment_not_settled" };
    if (freeByCode) {
      // A 100%-off code: Stripe makes no payment intent, so there is no card to save. The grant is
      // keyed on the Checkout session so a replayed event grants once.
      const sessionId = typeof session.id === "string" ? session.id : null;
      if (!sessionId) return { ok: false, error: "quote_mismatch" };
      const res = await grantPaid(pool, { owner, paymentRef: `cs:${sessionId}`, stripeCustomerId: typeof session.customer === "string" ? session.customer : null });
      return { ok: true, kind, granted: res.granted };
    }
    const piId = typeof session.payment_intent === "string" ? session.payment_intent : null;
    if (!piId) return { ok: false, error: "quote_mismatch" };
    const pi = await stripe.retrievePaymentIntent(piId);
    const customerId = (typeof session.customer === "string" ? session.customer : null) ?? pi.customerId;
    const res = await grantPaid(pool, { owner, paymentRef: `pi:${piId}`, stripeCustomerId: customerId, paymentMethodId: pi.paymentMethodId });
    return { ok: true, kind, granted: res.granted };
  }
  if (kind === "ss_credits_card") {
    const siId = typeof session.setup_intent === "string" ? session.setup_intent : null;
    if (!siId) return { ok: false, error: "quote_mismatch" };
    const si = await stripe.retrieveSetupIntent(siId);
    const customerId = (typeof session.customer === "string" ? session.customer : null) ?? si.customerId;
    if (!customerId || !si.paymentMethodId) return { ok: false, error: "quote_mismatch" };
    await setCardOnFile(pool, { owner, stripeCustomerId: customerId, paymentMethodId: si.paymentMethodId });
    const retried = await retryUnpaidBills(pool, stripe, owner);
    return { ok: true, kind, retried: retried.length };
  }
  return { ok: false, error: "unknown_kind" };
}
