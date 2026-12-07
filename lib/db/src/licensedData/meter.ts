/**
 * The licensed data meter: one event per call the outside partner bills us for.
 *
 *   quote()  the billable calls and the credit price, BEFORE any call
 *   run()    for each billable call: debit through the credits ledger, make the
 *            live call, write one meter event
 *
 * Rules (Nick, Dec 7):
 *   - One event per billable partner call. Never per page view or per property.
 *   - Idempotent per request id: a retry is not charged twice.
 *   - A failed partner call is recorded as not billed and its debit is reversed.
 *   - Price = cost x (1 + markup), per call, rounded up to a whole credit.
 *   - No caching: values are returned to the caller and NEVER stored here.
 *
 * Debits go through the existing credits ledger `charge`, so insufficient-credit
 * behaviour is the paid lookup's: add_card, out_of_credit, payment_failed,
 * monthly_cap, licensed_locked.
 */
import { charge, readState, reverse, type ChargeRefusal, type PoolLike } from "../smartsiteCredits/ledger";
import { periodOf } from "../smartsiteCredits/period";
import {
  channelAllowed,
  moduleSpec,
  priceCredits,
  resolveContract,
  type LicensedChannel,
  type ProviderContract,
} from "./config";
import { getModuleState, moduleUsable } from "./modules";
import { productCallKinds, type LicensedProvider } from "./provider";

export interface QuotedCall {
  seq: number;
  kind: string;
  costCents: number;
  priceCredits: number;
}

export interface Quote {
  module: string;
  provider: string;
  product: string;
  propertyId: string;
  calls: QuotedCall[];
  callCount: number;
  totalCredits: number;
  markup: number;
  attributionLine: string;
  /** Every view is a live call. Nothing is stored. */
  live: true;
}

export type MeterRefusal =
  | "unknown_module"
  | "unknown_product"
  | "module_off"
  | "terms_stale"
  | "kill_switch"
  | "channel_blocked"
  | "unpriced_call_kind"
  | "request_reversed"
  | ChargeRefusal;

/** What a call costs and how many calls a product makes. Pure: no database. */
export function quote(
  input: { module: string; product: string; propertyId: string },
  provider: LicensedProvider,
  contract: ProviderContract,
): Quote | { error: "unknown_module" | "unknown_product" | "unpriced_call_kind" } {
  const spec = moduleSpec(input.module);
  if (!spec || spec.provider !== provider.id || contract.id !== provider.id) return { error: "unknown_module" };
  const kinds = productCallKinds(provider, input.product);
  if (!kinds) return { error: "unknown_product" };
  const calls: QuotedCall[] = [];
  for (const [seq, kind] of kinds.entries()) {
    const cost = contract.costCentsByCallKind[kind];
    if (cost === undefined) return { error: "unpriced_call_kind" };
    calls.push({ seq, kind, costCents: cost, priceCredits: priceCredits(cost, contract.markup) });
  }
  return {
    module: input.module,
    provider: provider.id,
    product: input.product,
    propertyId: input.propertyId,
    calls,
    callCount: calls.length,
    totalCredits: calls.reduce((s, c) => s + c.priceCredits, 0),
    markup: contract.markup,
    attributionLine: contract.attributionLine,
    live: true,
  };
}

export interface RunCallResult {
  seq: number;
  kind: string;
  /** billed: charged and the partner answered. already_billed: a retry; nothing charged, no call made. failed: partner failed, reversed. */
  status: "billed" | "already_billed" | "failed";
  credits: number;
  /** Present only on `billed`. Never stored. */
  values?: Record<string, unknown>;
}

export type RunResult =
  | {
      ok: true;
      quote: Quote;
      calls: RunCallResult[];
      creditsCharged: number;
      /** At least one call failed at the partner (reversed, not billed). */
      partial: boolean;
      safetyLimitReached: boolean;
      attributionLine: string;
      notStored: true;
      at: string;
    }
  | {
      ok: false;
      error: MeterRefusal;
      /** Calls already made before a refusal part-way (earlier calls stay billed). */
      calls: RunCallResult[];
      balance?: number;
      needed?: number;
    };

export interface RunInput {
  accountId: string;
  userId: string;
  module: string;
  product: string;
  propertyId: string;
  /** The request id. Replaying it never charges twice. */
  requestId: string;
  channel?: LicensedChannel;
  now?: Date;
}

export interface RunDeps {
  provider: LicensedProvider;
  env?: Record<string, string | undefined>;
}

const refusal = (error: MeterRefusal, calls: RunCallResult[] = [], extra: { balance?: number; needed?: number } = {}): RunResult => ({
  ok: false,
  error,
  calls,
  ...extra,
});

export function ledgerRefFor(provider: string, requestId: string, seq: number): string {
  return `licensed:${provider}:${requestId}:${seq}`;
}

async function insertEvent(
  pool: PoolLike,
  e: {
    input: RunInput;
    provider: string;
    call: QuotedCall;
    markup: number;
    billed: boolean;
    failureReason?: string;
    ledgerRef: string | null;
    now: Date;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO licensed_data_events
       (account_id, user_id, provider, module, property_id, product, provider_call_kind, call_seq,
        provider_cost_cents, markup, price_credits, billed, failure_reason, request_id, ledger_ref, period, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT DO NOTHING`,
    [
      e.input.accountId,
      e.input.userId,
      e.provider,
      e.input.module,
      e.input.propertyId,
      e.input.product,
      e.call.kind,
      e.call.seq,
      e.call.costCents,
      e.markup,
      e.call.priceCredits,
      e.billed,
      e.billed ? null : (e.failureReason ?? "partner_call_failed"),
      e.input.requestId,
      e.ledgerRef,
      periodOf(e.now),
      e.now.toISOString(),
    ],
  );
}

export async function run(pool: PoolLike, deps: RunDeps, input: RunInput): Promise<RunResult> {
  const now = input.now ?? new Date();
  if (!input.requestId) throw new Error("licensed-data run: requestId is required");
  const spec = moduleSpec(input.module);
  if (!spec || spec.provider !== deps.provider.id) return refusal("unknown_module");
  const contract = resolveContract(spec.provider, deps.env);
  if (!contract) return refusal("unknown_module");

  const q = quote(input, deps.provider, contract);
  if ("error" in q) return refusal(q.error);

  // Contract switches first: a refused call must never reach the partner or the ledger.
  if (contract.killSwitch) return refusal("kill_switch");
  if (!channelAllowed(contract, input.channel ?? "desktop_ui")) return refusal("channel_blocked");
  const mod = await getModuleState(pool, input.accountId, input.userId, input.module);
  if (!mod.enabled) return refusal("module_off");
  if (mod.termsStale) return refusal("terms_stale");

  // Refuse up front when the whole view cannot be paid, so we do not stop half-way
  // and leave the person with a partial result they did not expect.
  const st = await readState(pool, input.accountId, now);
  if (!st.hasPaid) return refusal("licensed_locked", [], { balance: st.balance, needed: q.totalCredits });
  if (st.paused) return refusal("payment_failed", [], { balance: st.balance, needed: q.totalCredits });
  if (st.balance < q.totalCredits && !st.hasCard) return refusal("out_of_credit", [], { balance: st.balance, needed: q.totalCredits });

  const out: RunCallResult[] = [];
  let charged = 0;
  let partial = false;
  let safetyLimitReached = false;

  for (const c of q.calls) {
    const already = await pool.query(
      `SELECT 1 FROM licensed_data_events WHERE account_id = $1 AND request_id = $2 AND call_seq = $3 AND billed LIMIT 1`,
      [input.accountId, input.requestId, c.seq],
    );
    if (already.rows.length > 0) {
      out.push({ seq: c.seq, kind: c.kind, status: "already_billed", credits: 0 });
      continue;
    }

    const ref = ledgerRefFor(spec.provider, input.requestId, c.seq);
    const res = await charge(pool, {
      owner: input.accountId,
      action: "licensed_owner",
      credits: c.priceCredits,
      parcelNodeId: input.propertyId,
      ref,
      note: `${input.product}/${c.kind}`,
      now,
    });
    if (!res.ok) {
      if (res.error === "ref_reused") return refusal("request_reversed", out);
      return refusal(res.error, out, { balance: res.balance, needed: res.needed });
    }
    if (!res.charged && res.reason === "already_paid") {
      // Debited by an earlier attempt of this request: do not call the partner again.
      out.push({ seq: c.seq, kind: c.kind, status: "already_billed", credits: 0 });
      continue;
    }
    if (res.charged && res.safetyLimitReached) safetyLimitReached = true;

    try {
      const values = await deps.provider.call(c.kind, { propertyId: input.propertyId });
      await insertEvent(pool, { input, provider: spec.provider, call: c, markup: contract.markup, billed: true, ledgerRef: ref, now });
      charged += res.charged ? res.credits : 0;
      out.push({ seq: c.seq, kind: c.kind, status: "billed", credits: res.charged ? res.credits : 0, values });
    } catch (err) {
      partial = true;
      await reverse(pool, { owner: input.accountId, ref, note: "licensed data call failed" });
      await insertEvent(pool, {
        input,
        provider: spec.provider,
        call: c,
        markup: contract.markup,
        billed: false,
        failureReason: err instanceof Error ? err.message.slice(0, 200) : "partner_call_failed",
        ledgerRef: null,
        now,
      });
      out.push({ seq: c.seq, kind: c.kind, status: "failed", credits: 0 });
    }
  }

  return {
    ok: true,
    quote: q,
    calls: out,
    creditsCharged: charged,
    partial,
    safetyLimitReached,
    attributionLine: contract.attributionLine,
    notStored: true,
    at: now.toISOString(),
  };
}
