/**
 * The usage ledger the account sees, and the admin reconciliation export that is
 * matched against the partner's monthly invoice.
 */
import type { Queryable } from "../smartsiteCredits/ledger";

export interface UsageEvent {
  eventId: string;
  at: string;
  period: string;
  module: string;
  product: string;
  propertyId: string;
  providerCallKind: string;
  billed: boolean;
  failureReason: string | null;
  credits: number;
  userId: string;
  requestId: string;
  /** Billed credits so far in this event's month, up to and including this event. */
  runningMonthCredits: number;
}

export interface UsageMonth {
  period: string;
  billedCalls: number;
  credits: number;
}

export interface UsageLedger {
  events: UsageEvent[];
  months: UsageMonth[];
}

/** Newest first. Failed calls are listed with credits 0 and `billed: false`. */
export async function usageLedger(q: Queryable, accountId: string, opts: { limit?: number } = {}): Promise<UsageLedger> {
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 1000);
  const ev = await q.query(
    `SELECT * FROM (
       SELECT event_id, created_at, period, module, product, property_id, provider_call_kind, billed, failure_reason,
              CASE WHEN billed THEN price_credits ELSE 0 END AS credits, user_id, request_id,
              SUM(CASE WHEN billed THEN price_credits ELSE 0 END) OVER (PARTITION BY period ORDER BY created_at, event_id) AS running
         FROM licensed_data_events WHERE account_id = $1
     ) t ORDER BY created_at DESC, event_id DESC LIMIT $2`,
    [accountId, limit],
  );
  const mo = await q.query(
    `SELECT period, COUNT(*) FILTER (WHERE billed)::int AS billed_calls, COALESCE(SUM(price_credits) FILTER (WHERE billed), 0)::bigint AS credits
       FROM licensed_data_events WHERE account_id = $1 GROUP BY period ORDER BY period DESC`,
    [accountId],
  );
  return {
    events: ev.rows.map((r) => ({
      eventId: String(r.event_id),
      at: new Date(r.created_at).toISOString(),
      period: String(r.period),
      module: String(r.module),
      product: String(r.product),
      propertyId: String(r.property_id),
      providerCallKind: String(r.provider_call_kind),
      billed: r.billed === true,
      failureReason: r.failure_reason ?? null,
      credits: Number(r.credits),
      userId: String(r.user_id),
      requestId: String(r.request_id),
      runningMonthCredits: Number(r.running),
    })),
    months: mo.rows.map((r) => ({ period: String(r.period), billedCalls: Number(r.billed_calls), credits: Number(r.credits) })),
  };
}

export interface ReconciliationRow {
  period: string;
  provider: string;
  providerCallKind: string;
  /** Billed calls: the number to match against the partner's invoice line. */
  count: number;
  providerCostCents: number;
  priceCredits: number;
  /** Attempts the partner failed on: not billed, listed so a dispute can be explained. */
  notBilledAttempts: number;
}

/** Per month, per provider, per call kind. Admin only. Optional `period` ("2026-12") and `provider` filters. */
export async function reconciliation(
  q: Queryable,
  opts: { period?: string; provider?: string } = {},
): Promise<ReconciliationRow[]> {
  const { rows } = await q.query(
    `SELECT period, provider, provider_call_kind,
            COUNT(*) FILTER (WHERE billed)::int AS n,
            COALESCE(SUM(provider_cost_cents) FILTER (WHERE billed), 0) AS cost,
            COALESCE(SUM(price_credits) FILTER (WHERE billed), 0)::bigint AS credits,
            COUNT(*) FILTER (WHERE NOT billed)::int AS failed
       FROM licensed_data_events
      WHERE ($1::text IS NULL OR period = $1) AND ($2::text IS NULL OR provider = $2)
      GROUP BY period, provider, provider_call_kind
      ORDER BY period, provider, provider_call_kind`,
    [opts.period ?? null, opts.provider ?? null],
  );
  return rows.map((r) => ({
    period: String(r.period),
    provider: String(r.provider),
    providerCallKind: String(r.provider_call_kind),
    count: Number(r.n),
    providerCostCents: Number(r.cost),
    priceCredits: Number(r.credits),
    notBilledAttempts: Number(r.failed),
  }));
}

export function reconciliationCsv(rows: readonly ReconciliationRow[]): string {
  const head = "period,provider,provider_call_kind,billed_count,provider_cost_cents,price_credits,not_billed_attempts";
  return [head, ...rows.map((r) => [r.period, r.provider, r.providerCallKind, r.count, r.providerCostCents, r.priceCredits, r.notBilledAttempts].join(","))].join("\n") + "\n";
}
