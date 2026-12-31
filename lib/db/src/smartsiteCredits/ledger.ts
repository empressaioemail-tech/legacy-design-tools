/**
 * Smart Site credits ledger. Pattern: smart-files `sfp-stamp-credits.mjs`
 * (append-only rows, balance summed never stored, a row lock so two spends of
 * the last credit cannot both win, refund written once per spend), extended for
 * the monthly billing model (Naevus CREDITS_BUILD Amendment B).
 *
 * A SEPARATE store and account from Naevus. Rows live in
 * `smartsite_credit_ledger` (migration 0118); the account is the Smart Site user.
 *
 * Every function takes a `pg` Pool (or a client inside a transaction) so it runs
 * the same from api-server, the MCP app and tests.
 */
import type pg from "pg";
import {
  CREDIT_ACTIONS,
  CONTINUE_CHARGE_CREDITS,
  FREE_GRANT_CREDITS,
  LOOKUP_WINDOW_DAYS,
  SAFETY_LIMIT_CREDITS,
  MIN_BILL_CREDITS,
  REPORT_KIND_ACTION,
  creditsFor,
  type CreditActionKey,
} from "./catalog";
import { nextBillDate, periodBounds, periodOf } from "./period";

/**
 * A paid report run also opens the 30-day lookup for its parcel (operator ruling):
 * a live, unreversed report spend counts as the lookup, so no separate lookup is
 * charged, and reversing a failed report takes the opened lookup away with it. A
 * lookup bought on its own is its own row and stays.
 */
const LOOKUP_OPENING_ACTIONS_SQL = ["lookup", ...Object.values(REPORT_KIND_ACTION)].map((a) => `'${a}'`).join(", ");

export type Queryable = Pick<pg.Pool, "query">;
export type PoolLike = Queryable & Pick<pg.Pool, "connect">;

export interface LedgerState {
  /** Credits held (negative = owed). Summed from the ledger. */
  balance: number;
  /** A grant_paid row exists: the first $10 was paid. Third-party items open. */
  hasPaid: boolean;
  /** The free $10 was granted. */
  hasFree: boolean;
  /** Bills raised but not yet settled by a bill_payment. */
  unpaidBillCredits: number;
  /** Owed and not yet billed: max(0, -balance - unpaidBillCredits). */
  owedUnbilled: number;
  /** This billing month's spends less reversals, in credits (positive). */
  monthUse: number;
  /** The customer's own monthly cap, or null. */
  monthlyCap: number | null;
  /** A card is saved for off-session charges. */
  hasCard: boolean;
  stripeCustomerId: string | null;
  paymentMethodId: string | null;
  period: string;
  /** A failed (unsettled) bill pauses paid actions. */
  paused: boolean;
}

/** Reads the whole state in one pass. `q` may be a pool or a transaction client. */
export async function readState(q: Queryable, owner: string, now: Date = new Date()): Promise<LedgerState> {
  const period = periodOf(now);
  const { start, end } = periodBounds(period);
  const { rows } = await q.query(
    `SELECT COALESCE(SUM(delta_credits), 0)::bigint AS balance,
            COALESCE(bool_or(kind = 'grant_paid'), false) AS has_paid,
            COALESCE(bool_or(kind = 'grant_free'), false) AS has_free,
            COALESCE(SUM(bill_credits) FILTER (WHERE kind = 'monthly_bill'), 0)::bigint AS billed,
            COALESCE(SUM(delta_credits) FILTER (WHERE kind = 'bill_payment'), 0)::bigint AS paid_bills,
            COALESCE(-SUM(delta_credits) FILTER (WHERE kind IN ('spend','reversal') AND created_at >= $2 AND created_at < $3), 0)::bigint AS month_use
       FROM smartsite_credit_ledger WHERE owner_user_id = $1`,
    [owner, start.toISOString(), end.toISOString()],
  );
  const acct = await q.query(
    `SELECT stripe_customer_id, payment_method_id, monthly_cap_credits FROM smartsite_credit_accounts WHERE owner_user_id = $1`,
    [owner],
  );
  const r = rows[0];
  const balance = Number(r.balance);
  const unpaidBillCredits = Math.max(0, Number(r.billed) - Number(r.paid_bills));
  const a = acct.rows[0];
  return {
    balance,
    hasPaid: r.has_paid === true,
    hasFree: r.has_free === true,
    unpaidBillCredits,
    owedUnbilled: Math.max(0, -balance - unpaidBillCredits),
    monthUse: Number(r.month_use),
    monthlyCap: a?.monthly_cap_credits == null ? null : Number(a.monthly_cap_credits),
    hasCard: Boolean(a?.payment_method_id && a?.stripe_customer_id),
    stripeCustomerId: a?.stripe_customer_id ?? null,
    paymentMethodId: a?.payment_method_id ?? null,
    period,
    paused: unpaidBillCredits > 0,
  };
}

export async function ensureAccount(q: Queryable, owner: string): Promise<void> {
  await q.query(
    `INSERT INTO smartsite_credit_accounts (owner_user_id) VALUES ($1) ON CONFLICT (owner_user_id) DO NOTHING`,
    [owner],
  );
}

/** The per-account lock. Concurrent spends for one account run one after another. */
export async function lockAccount(client: Queryable, owner: string): Promise<void> {
  await ensureAccount(client, owner);
  await client.query(`SELECT 1 FROM smartsite_credit_accounts WHERE owner_user_id = $1 FOR UPDATE`, [owner]);
}

export function normalizeEmailKey(email: string): string {
  const [local = "", domain = ""] = email.trim().toLowerCase().split("@");
  const noPlus = local.split("+")[0] ?? local;
  const stripped = domain === "gmail.com" || domain === "googlemail.com" ? noPlus.replace(/\./g, "") : noPlus;
  return `${stripped}@${domain === "googlemail.com" ? "gmail.com" : domain}`;
}

/**
 * The free $10, once per verified email. The caller must pass an email the
 * identity provider VERIFIED; an unverified address gets nothing. Idempotent.
 */
export async function grantFree(
  pool: Queryable,
  input: { owner: string; email: string; emailVerified: boolean; now?: Date },
): Promise<{ granted: boolean; reason?: "email_not_verified" | "already_granted" }> {
  if (!input.emailVerified) return { granted: false, reason: "email_not_verified" };
  const now = input.now ?? new Date();
  const { rows } = await pool.query(
    `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, email_key, period, ref, created_at)
     VALUES ($1, 'grant_free', $2, $3, $4, 'free-first-10', $5)
     ON CONFLICT DO NOTHING RETURNING entry_id`,
    [input.owner, FREE_GRANT_CREDITS, normalizeEmailKey(input.email), periodOf(now), now.toISOString()],
  );
  return rows.length === 1 ? { granted: true } : { granted: false, reason: "already_granted" };
}

/**
 * The $10 charge to continue: becomes credit, and the card is saved for later
 * charges. Idempotent on the payment reference (a replayed Stripe event grants once).
 */
export async function grantPaid(
  pool: PoolLike,
  input: { owner: string; paymentRef: string; credits?: number; stripeCustomerId?: string | null; paymentMethodId?: string | null; now?: Date },
): Promise<{ granted: boolean }> {
  const now = input.now ?? new Date();
  if (!input.paymentRef) throw new Error("grantPaid: paymentRef is required");
  const credits = input.credits ?? CONTINUE_CHARGE_CREDITS;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockAccount(client, input.owner);
    const { rows } = await client.query(
      `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, ref, period, created_at)
       VALUES ($1, 'grant_paid', $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING entry_id`,
      [input.owner, credits, input.paymentRef, periodOf(now), now.toISOString()],
    );
    if (input.stripeCustomerId || input.paymentMethodId) {
      await client.query(
        `UPDATE smartsite_credit_accounts
            SET stripe_customer_id = COALESCE($2, stripe_customer_id),
                payment_method_id = COALESCE($3, payment_method_id), updated_at = now()
          WHERE owner_user_id = $1`,
        [input.owner, input.stripeCustomerId ?? null, input.paymentMethodId ?? null],
      );
    }
    await client.query("COMMIT");
    return { granted: rows.length === 1 };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function setCardOnFile(
  pool: Queryable,
  input: { owner: string; stripeCustomerId: string; paymentMethodId: string },
): Promise<void> {
  await ensureAccount(pool, input.owner);
  await pool.query(
    `UPDATE smartsite_credit_accounts SET stripe_customer_id = $2, payment_method_id = $3, updated_at = now() WHERE owner_user_id = $1`,
    [input.owner, input.stripeCustomerId, input.paymentMethodId],
  );
}

/** The customer's own monthly cap, in credits. `null` clears it. */
export async function setMonthlyCap(pool: Queryable, owner: string, capCredits: number | null): Promise<void> {
  if (capCredits !== null && (!Number.isInteger(capCredits) || capCredits < 0)) {
    throw new Error("setMonthlyCap: a whole number of credits, 0 or more, or null");
  }
  await ensureAccount(pool, owner);
  await pool.query(`UPDATE smartsite_credit_accounts SET monthly_cap_credits = $2, updated_at = now() WHERE owner_user_id = $1`, [owner, capCredits]);
}

export type ChargeRefusal =
  /** Free $10 used up and no paid $10 yet: add a card and pay $10. */
  | "add_card"
  /** Paid before, but no card to bill and no credit left. */
  | "out_of_credit"
  /** A bill failed to charge: paid actions are paused until it is paid. */
  | "payment_failed"
  /** The customer's own monthly cap would be passed. */
  | "monthly_cap"
  /** Third-party item before the first paid $10. */
  /** The same run reference was used and reversed before; use a fresh one. */
  | "ref_reused";

export type ChargeResult =
  | {
      ok: true;
      charged: true;
      credits: number;
      balanceAfter: number;
      owedAfter: number;
      /** Owed has reached the safety limit: the caller runs the mid-month charge. */
      safetyLimitReached: boolean;
    }
  | {
      ok: true;
      charged: false;
      reason: "already_paid" | "free";
      balanceAfter: number;
    }
  | { ok: false; error: ChargeRefusal; balance: number; needed: number };

/** How long one paid MCP report run unlocks every format of that report for the parcel. */
export const REPORT_REUSE_WINDOW_DAYS = 30;

export interface ChargeInput {
  owner: string;
  action: CreditActionKey;
  /** Overrides the catalog price: licensed items (per request) and per-parcel counts. */
  credits?: number;
  /** How many units at the catalog price (screens: parcels). Default 1. */
  quantity?: number;
  parcelNodeId?: string | null;
  /**
   * A paid, not-reversed spend of THIS action on THIS parcel within this many days makes the charge free
   * (reason "already_paid"). Reports through the MCP: one run unlocks every format of that report for 30 days.
   */
  reuseWithinDays?: number;
  /**
   * With reuseWithinDays: which variant of the report this is. Absent = the plain report, which reuses only plain runs
   * (a ref with no "~b" marker). A 16-hex building hash = a with-building report, which reuses only a run of that same building
   * (ref carries "~b<hash>"). So a plain run never unlocks a with-building one, nor the reverse, nor another building.
   */
  reuseVariant?: string;
  /** The run / call / day reference. Replaying the same reference charges once. */
  ref: string;
  note?: string;
  now?: Date;
}

/**
 * Charges one priced action. The whole decision (state read, refusal rules, the
 * insert) happens under the per-account row lock, so two concurrent spends of the
 * last credit cannot both win, and two lookups of one property charge once.
 *
 * Third-party (licensed) items ask the ledger first, under the same rules as any
 * other priced action (the free $10 can buy them), and the caller must not call
 * the provider unless this returns ok.
 */
export async function charge(pool: PoolLike, input: ChargeInput): Promise<ChargeResult> {
  const spec = CREDIT_ACTIONS[input.action];
  const now = input.now ?? new Date();
  const unit = input.credits ?? creditsFor(input.action);
  if (!Number.isInteger(unit) || unit < 0) throw new Error("charge: credits must be a whole number, 0 or more");
  const qty = input.quantity ?? 1;
  if (!Number.isInteger(qty) || qty < 1) throw new Error("charge: quantity must be a whole number, 1 or more");
  const cost = unit * qty;
  if (!input.ref) throw new Error("charge: ref is required");
  if (spec.credits === null && input.credits === undefined) throw new Error(`charge: ${input.action} needs an explicit price`);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockAccount(client, input.owner);
    const st = await readState(client, input.owner, now);

    // A run already paid for (same ref, not reversed) is free to fetch again.
    const prior = await client.query(
      `SELECT s.delta_credits,
              EXISTS (SELECT 1 FROM smartsite_credit_ledger r WHERE r.owner_user_id = s.owner_user_id AND r.kind = 'reversal' AND r.ref = s.ref) AS reversed
         FROM smartsite_credit_ledger s WHERE s.owner_user_id = $1 AND s.kind = 'spend' AND s.ref = $2`,
      [input.owner, input.ref],
    );
    if (prior.rows[0]) {
      await client.query("COMMIT");
      if (prior.rows[0].reversed) return { ok: false, error: "ref_reused", balance: st.balance, needed: cost };
      return { ok: true, charged: false, reason: "already_paid", balanceAfter: st.balance };
    }

    // A report already paid for on this parcel inside its reuse window is free (never counts a reversed spend).
    if (input.reuseWithinDays && input.parcelNodeId) {
      const since = new Date(now.getTime() - input.reuseWithinDays * 86_400_000).toISOString();
      const hit = await client.query(
        `SELECT 1 FROM smartsite_credit_ledger s
          WHERE s.owner_user_id = $1 AND s.kind = 'spend' AND s.action = $2 AND s.parcel_node_id = $3 AND s.created_at > $4
            AND ${input.reuseVariant ? "s.ref LIKE $5" : "s.ref NOT LIKE '%~b%'"}
            AND NOT EXISTS (SELECT 1 FROM smartsite_credit_ledger r WHERE r.owner_user_id = s.owner_user_id AND r.kind = 'reversal' AND r.ref = s.ref)
          LIMIT 1`,
        input.reuseVariant ? [input.owner, input.action, input.parcelNodeId, since, `%~b${input.reuseVariant}%`] : [input.owner, input.action, input.parcelNodeId, since],
      );
      if (hit.rows.length > 0) {
        await client.query("COMMIT");
        return { ok: true, charged: false, reason: "already_paid", balanceAfter: st.balance };
      }
    }

    // Lookup: once per property per 30 days.
    if (input.action === "lookup") {
      if (!input.parcelNodeId) throw new Error("charge: a lookup needs parcelNodeId");
      const since = new Date(now.getTime() - LOOKUP_WINDOW_DAYS * 86_400_000).toISOString();
      const hit = await client.query(
        `SELECT 1 FROM smartsite_credit_ledger s
          WHERE s.owner_user_id = $1 AND s.kind = 'spend' AND s.action IN (${LOOKUP_OPENING_ACTIONS_SQL}) AND s.parcel_node_id = $2 AND s.created_at > $3
            AND NOT EXISTS (SELECT 1 FROM smartsite_credit_ledger r WHERE r.owner_user_id = s.owner_user_id AND r.kind = 'reversal' AND r.ref = s.ref)
          LIMIT 1`,
        [input.owner, input.parcelNodeId, since],
      );
      if (hit.rows.length > 0) {
        await client.query("COMMIT");
        return { ok: true, charged: false, reason: "already_paid", balanceAfter: st.balance };
      }
    }

    if (cost === 0) {
      await client.query("COMMIT");
      return { ok: true, charged: false, reason: "free", balanceAfter: st.balance };
    }

    const refuse = async (error: ChargeRefusal): Promise<ChargeResult> => {
      await client.query("COMMIT");
      return { ok: false, error, balance: st.balance, needed: cost };
    };
    if (st.paused) return refuse("payment_failed");
    if (st.monthlyCap !== null && st.monthUse + cost > st.monthlyCap) return refuse("monthly_cap");
    if (st.balance < cost) {
      // Until the first $10 is paid the balance cannot go below zero.
      if (!st.hasPaid) return refuse("add_card");
      // Paid before: usage may run past zero, billed monthly, but only onto a saved card.
      if (!st.hasCard) return refuse("out_of_credit");
    }

    await client.query(
      `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, action, parcel_node_id, ref, period, note, created_at)
       VALUES ($1, 'spend', $2, $3, $4, $5, $6, $7, $8)`,
      [input.owner, -cost, input.action, input.parcelNodeId ?? null, input.ref, periodOf(now), input.note ?? null, now.toISOString()],
    );
    const balanceAfter = st.balance - cost;
    const owedAfter = Math.max(0, -balanceAfter - st.unpaidBillCredits);
    await client.query("COMMIT");
    return {
      ok: true,
      charged: true,
      credits: cost,
      balanceAfter,
      owedAfter,
      safetyLimitReached: st.hasPaid && owedAfter >= SAFETY_LIMIT_CREDITS,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Gives back what a failed action spent. Safe to call twice: the second call
 * finds the reversal already written and does nothing.
 */
export async function reverse(
  pool: Queryable,
  input: { owner: string; ref: string; note?: string },
): Promise<{ reversed: boolean; credits: number }> {
  const { rows } = await pool.query(
    `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, action, parcel_node_id, ref, period, note)
     SELECT owner_user_id, 'reversal', -delta_credits, action, parcel_node_id, ref, period, $3
       FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'spend' AND ref = $2
     ON CONFLICT DO NOTHING RETURNING delta_credits`,
    [input.owner, input.ref, input.note ?? null],
  );
  return { reversed: rows.length === 1, credits: rows[0] ? Number(rows[0].delta_credits) : 0 };
}

/** Has this run been paid for (spent and not reversed)? A paid run is free to fetch again. */
export async function isRunPaid(q: Queryable, owner: string, ref: string): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM smartsite_credit_ledger s
      WHERE s.owner_user_id = $1 AND s.kind = 'spend' AND s.ref = $2
        AND NOT EXISTS (SELECT 1 FROM smartsite_credit_ledger r WHERE r.owner_user_id = s.owner_user_id AND r.kind = 'reversal' AND r.ref = s.ref)`,
    [owner, ref],
  );
  return rows.length > 0;
}

/**
 * Is THIS property's lookup paid for (a spend in the last 30 days, not reversed)?
 * This is the access question: it replaces "which plan" at every gate that used
 * a plan tier (owner of record, the engine's parcelOwnership section).
 */
export async function isLookupPaid(q: Queryable, owner: string, parcelNodeId: string, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - LOOKUP_WINDOW_DAYS * 86_400_000).toISOString();
  const { rows } = await q.query(
    `SELECT 1 FROM smartsite_credit_ledger s
      WHERE s.owner_user_id = $1 AND s.kind = 'spend' AND s.action IN (${LOOKUP_OPENING_ACTIONS_SQL}) AND s.parcel_node_id = $2 AND s.created_at > $3
        AND NOT EXISTS (SELECT 1 FROM smartsite_credit_ledger r WHERE r.owner_user_id = s.owner_user_id AND r.kind = 'reversal' AND r.ref = s.ref)
      LIMIT 1`,
    [owner, parcelNodeId, since],
  );
  return rows.length > 0;
}

/**
 * The daily watch charge: one ledger row per day for ALL watched properties.
 * 10 credits a month per property, spread over the days of the month so the
 * month's total is exactly count x 10 when the count holds steady.
 */
export async function chargeWatchDay(
  pool: PoolLike,
  input: { owner: string; day: string; watchedCount: number; daysInMonth: number; dayOfMonth: number },
): Promise<ChargeResult | { ok: true; charged: false; reason: "free"; balanceAfter: number }> {
  const perMonth = creditsFor("watch_property") * input.watchedCount;
  const through = (d: number) => Math.round((perMonth * d) / input.daysInMonth);
  const today = through(input.dayOfMonth) - through(input.dayOfMonth - 1);
  return charge(pool, { owner: input.owner, action: "watch_property", credits: today, ref: `watch:${input.day}`, note: `${input.watchedCount} watched` });
}

export interface AccountSummary extends LedgerState {
  nextBillDate: string;
  /** What the meter says: credit left, or what is used this month and billed on the date. */
  meter: { kind: "credit_left"; credits: number } | { kind: "used_this_month"; credits: number; billedOn: string };
  safetyLimitCredits: number;
  minBillCredits: number;
}

export async function accountSummary(q: Queryable, owner: string, now: Date = new Date()): Promise<AccountSummary> {
  const st = await readState(q, owner, now);
  const billedOn = nextBillDate(now);
  return {
    ...st,
    nextBillDate: billedOn,
    meter: st.balance >= 0 ? { kind: "credit_left", credits: st.balance } : { kind: "used_this_month", credits: -st.balance, billedOn },
    safetyLimitCredits: SAFETY_LIMIT_CREDITS,
    minBillCredits: MIN_BILL_CREDITS,
  };
}

/**
 * The one-time credit for the unused part of a retired plan (plan conversion
 * job). Its own row kind on purpose: `grant_paid` means "the first $10 was
 * paid" and opens third-party items and off-session billing, which a
 * conversion credit must not do. Idempotent on `ref` (`plan-conversion:<user>`):
 * a rerun finds the row and writes nothing.
 */
export async function grantConversion(
  pool: PoolLike,
  input: { owner: string; ref: string; credits: number; note?: string; now?: Date },
): Promise<{ granted: boolean }> {
  const now = input.now ?? new Date();
  if (!input.ref) throw new Error("grantConversion: ref is required");
  if (!Number.isInteger(input.credits) || input.credits < 1) throw new Error("grantConversion: a whole number of credits, 1 or more");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockAccount(client, input.owner);
    const { rows } = await client.query(
      `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, ref, period, note, created_at)
       VALUES ($1, 'grant_conversion', $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING entry_id`,
      [input.owner, input.credits, input.ref, periodOf(now), input.note ?? null, now.toISOString()],
    );
    await client.query("COMMIT");
    return { granted: rows.length === 1 };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
