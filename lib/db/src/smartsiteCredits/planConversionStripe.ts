/**
 * The Stripe calls the one-time plan conversion makes, behind a small port so
 * the job is tested against a fake. Subscriptions are only ever READ, or set to
 * cancel at the END of the period already paid. There is no immediate cancel and
 * no refund anywhere in this file.
 *
 * Test mode by default: an `sk_live_` key is refused unless `allowLive` is
 * passed explicitly (the runner's `--live`).
 */
import { SmartsiteBillingConfigError } from "./stripePort";

export interface ConversionSubscription {
  id: string;
  /** Stripe status: active, trialing, past_due, unpaid, canceled, ... */
  status: string;
  cancelAtPeriodEnd: boolean;
}

export interface ConversionPaidInvoice {
  id: string;
  /** What the customer actually paid on it, in cents. */
  amountPaidCents: number;
  periodStart: Date;
  periodEnd: Date;
}

export interface PlanConversionStripePort {
  /** Every subscription of the customer, any status. */
  listSubscriptions(customerId: string): Promise<ConversionSubscription[]>;
  /** The newest PAID invoice of the subscription, or null when none. */
  latestPaidInvoice(subscriptionId: string): Promise<ConversionPaidInvoice | null>;
  /** Sets cancel_at_period_end=true. Never an immediate cancel. Throws on any failure. */
  cancelAtPeriodEnd(subscriptionId: string, idempotencyKey: string): Promise<{ cancelAtPeriodEnd: true }>;
}

type Fetch = typeof globalThis.fetch;

export function assertConversionKey(key: string | undefined, allowLive: boolean): string {
  const k = key?.trim();
  if (!k) throw new SmartsiteBillingConfigError("stripe_not_configured");
  if (k.startsWith("sk_live_")) {
    if (!allowLive) throw new SmartsiteBillingConfigError("stripe_live_key_refused_pass_live_flag");
    return k;
  }
  if (!k.startsWith("sk_test_")) throw new SmartsiteBillingConfigError("stripe_key_not_recognised");
  return k;
}

export function makePlanConversionStripePort(opts: { secretKey?: string; allowLive?: boolean; fetchImpl?: Fetch } = {}): PlanConversionStripePort {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const key = () => assertConversionKey(opts.secretKey ?? process.env.STRIPE_SECRET_KEY, opts.allowLive === true);

  async function call(method: "GET" | "POST", path: string, body?: URLSearchParams, idempotencyKey?: string) {
    const headers: Record<string, string> = { authorization: `Bearer ${key()}` };
    if (body) headers["content-type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const res = await fetchImpl(`https://api.stripe.com/v1${path}`, { method, headers, body: body?.toString() });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { ok: res.ok, status: res.status, json };
  }

  return {
    async listSubscriptions(customerId) {
      const r = await call("GET", `/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=20`);
      if (!r.ok || !Array.isArray(r.json.data)) throw new Error("stripe_subscriptions_unreadable");
      return r.json.data.map((s: any) => ({
        id: String(s.id),
        status: String(s.status),
        cancelAtPeriodEnd: s.cancel_at_period_end === true,
      }));
    },
    async latestPaidInvoice(subscriptionId) {
      const r = await call("GET", `/invoices?subscription=${encodeURIComponent(subscriptionId)}&status=paid&limit=1`);
      if (!r.ok || !Array.isArray(r.json.data)) throw new Error("stripe_invoices_unreadable");
      const inv = r.json.data[0];
      if (!inv) return null;
      const all: any[] = Array.isArray(inv.lines?.data) ? inv.lines.data : [];
      const lines = all.filter((l) => l?.proration !== true && Number.isFinite(l?.period?.start) && Number.isFinite(l?.period?.end));
      const use = lines.length > 0 ? lines : all.filter((l) => Number.isFinite(l?.period?.start) && Number.isFinite(l?.period?.end));
      if (use.length === 0 || typeof inv.amount_paid !== "number") throw new Error("stripe_invoice_period_unreadable");
      const start = Math.min(...use.map((l) => Number(l.period.start)));
      const end = Math.max(...use.map((l) => Number(l.period.end)));
      return { id: String(inv.id), amountPaidCents: inv.amount_paid, periodStart: new Date(start * 1000), periodEnd: new Date(end * 1000) };
    },
    async cancelAtPeriodEnd(subscriptionId, idempotencyKey) {
      const b = new URLSearchParams();
      b.set("cancel_at_period_end", "true");
      const r = await call("POST", `/subscriptions/${encodeURIComponent(subscriptionId)}`, b, idempotencyKey);
      if (!r.ok || r.json.cancel_at_period_end !== true) throw new Error("stripe_cancel_at_period_end_failed");
      return { cancelAtPeriodEnd: true };
    },
  };
}
