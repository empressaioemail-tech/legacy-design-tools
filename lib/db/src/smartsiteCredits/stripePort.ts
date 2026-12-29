/**
 * The Stripe calls Smart Site credits make, behind one small interface so the
 * billing logic is tested against a fake and the real calls are one file.
 *
 * LIVE OR TEST IS AN EXPLICIT SETTING. `STRIPE_MODE` must be `live` or `test` and the
 * secret key's prefix must agree with it (`sk_live_` / `rk_live_` for live,
 * `sk_test_` / `rk_test_` for test). Anything else is refused by name, so a live key
 * can never be used by accident, and a test key can never run in a live deploy.
 */

export type StripeMode = "live" | "test";

export type OffSessionChargeResult =
  | { ok: true; paymentIntentId: string }
  | { ok: false; error: string; paymentIntentId?: string | null };

export interface StripePort {
  /** Checkout mode=payment for the one $10 charge to continue; saves the card for off-session use. */
  createContinueCheckout(input: {
    ownerUserId: string;
    amountCents: number;
    customerId?: string | null;
    customerEmail?: string | null;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ id: string; url: string }>;
  /** Checkout mode=setup: put a new card on file (the "update the card" button). */
  createCardUpdateCheckout(input: {
    ownerUserId: string;
    /** Null when the account has none on this Stripe account: Stripe creates one. */
    customerId: string | null;
    customerEmail?: string | null;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ id: string; url: string }>;
  retrievePaymentIntent(id: string): Promise<{ id: string; customerId: string | null; paymentMethodId: string | null; amountCents: number | null; status: string }>;
  retrieveSetupIntent(id: string): Promise<{ id: string; customerId: string | null; paymentMethodId: string | null }>;
  /** One off-session charge. `idempotencyKey` makes a replay return the first result. */
  chargeOffSession(input: {
    customerId: string;
    paymentMethodId: string;
    amountCents: number;
    idempotencyKey: string;
    description: string;
    metadata: Record<string, string>;
  }): Promise<OffSessionChargeResult>;
}

export class SmartsiteBillingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SmartsiteBillingConfigError";
  }
}

export function readStripeMode(raw: string | undefined): StripeMode {
  const m = raw?.trim().toLowerCase();
  if (m === "live" || m === "test") return m;
  throw new SmartsiteBillingConfigError("stripe_mode_not_set");
}

/** The key, if and only if its prefix agrees with the declared mode. */
export function assertStripeKey(key: string | undefined, mode: StripeMode): string {
  const k = key?.trim();
  if (!k) throw new SmartsiteBillingConfigError("stripe_not_configured");
  const keyMode: StripeMode | null = /^(sk|rk)_live_/.test(k) ? "live" : /^(sk|rk)_test_/.test(k) ? "test" : null;
  if (keyMode === null) throw new SmartsiteBillingConfigError("stripe_key_not_recognised");
  if (keyMode !== mode) throw new SmartsiteBillingConfigError(`stripe_key_mode_mismatch_${keyMode}_key_in_${mode}_mode`);
  return k;
}

type Fetch = typeof globalThis.fetch;

/** Is this Stripe price exactly a one-time, active USD price of `amountCents`? Returns the refusal name, or null. */
export function creditPriceProblem(price: Record<string, any>, amountCents: number): string | null {
  if (price.active === false) return "stripe_credit_price_inactive";
  if (price.type !== "one_time" || price.recurring) return "stripe_credit_price_not_one_time";
  if (String(price.currency ?? "").toLowerCase() !== "usd") return "stripe_credit_price_not_usd";
  if (price.unit_amount !== amountCents || price.billing_scheme === "tiered") return "stripe_credit_price_wrong_amount";
  return null;
}

export function makeStripePort(opts: { secretKey?: string; mode?: string; creditPriceId?: string; fetchImpl?: Fetch } = {}): StripePort {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const key = () => assertStripeKey(opts.secretKey ?? process.env.STRIPE_SECRET_KEY, readStripeMode(opts.mode ?? process.env.STRIPE_MODE));

  async function call(method: "GET" | "POST", path: string, body?: URLSearchParams, idempotencyKey?: string) {
    const headers: Record<string, string> = { authorization: `Bearer ${key()}` };
    if (body) headers["content-type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const res = await fetchImpl(`https://api.stripe.com/v1${path}`, { method, headers, body: body?.toString() });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { ok: res.ok, status: res.status, json };
  }

  // Optional: a real Stripe price (so Stripe shows a "Smart Site credit" product). Checked once per
  // process, at the first checkout, and refused unless it is a one-time $10.00 USD price.
  let verifiedPriceId: string | null = null;
  async function creditPrice(amountCents: number): Promise<string | null> {
    const id = (opts.creditPriceId ?? process.env.STRIPE_SS_CREDIT_PRICE_ID)?.trim();
    if (!id) return null;
    if (verifiedPriceId === id) return id;
    const r = await call("GET", `/prices/${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error("stripe_credit_price_unreadable");
    const problem = creditPriceProblem(r.json, amountCents);
    if (problem) throw new Error(problem);
    verifiedPriceId = id;
    return id;
  }

  return {
    async createContinueCheckout(i) {
      const b = new URLSearchParams();
      b.set("mode", "payment");
      b.set("line_items[0][quantity]", "1");
      const priceId = await creditPrice(i.amountCents);
      if (priceId) b.set("line_items[0][price]", priceId);
      else {
        b.set("line_items[0][price_data][currency]", "usd");
        b.set("line_items[0][price_data][unit_amount]", String(i.amountCents));
        b.set("line_items[0][price_data][product_data][name]", "Smart Site credit");
      }
      b.set("payment_intent_data[setup_future_usage]", "off_session");
      // A promotion code (made in Stripe, never here) can be typed at checkout. The grant is the
      // full quoted amount whatever was paid; see applyCheckoutCompleted. Not set on the card-update
      // (setup) session, where Stripe does not take codes, nor on month-end bills, which are
      // off-session payments with no Checkout page.
      b.set("allow_promotion_codes", "true");
      if (i.customerId) b.set("customer", i.customerId);
      else {
        b.set("customer_creation", "always");
        if (i.customerEmail) b.set("customer_email", i.customerEmail);
      }
      b.set("success_url", i.successUrl);
      b.set("cancel_url", i.cancelUrl);
      b.set("client_reference_id", i.ownerUserId);
      b.set("metadata[checkout_kind]", "ss_credits_continue");
      b.set("metadata[ss_owner_user_id]", i.ownerUserId);
      const r = await call("POST", "/checkout/sessions", b);
      if (!r.ok || typeof r.json.url !== "string") throw new Error("stripe_checkout_failed");
      return { id: String(r.json.id), url: r.json.url };
    },
    async createCardUpdateCheckout(i) {
      const b = new URLSearchParams();
      b.set("mode", "setup");
      b.set("currency", "usd");
      if (i.customerId) b.set("customer", i.customerId);
      else {
        b.set("customer_creation", "always");
        if (i.customerEmail) b.set("customer_email", i.customerEmail);
      }
      b.set("success_url", i.successUrl);
      b.set("cancel_url", i.cancelUrl);
      b.set("client_reference_id", i.ownerUserId);
      b.set("metadata[checkout_kind]", "ss_credits_card");
      b.set("metadata[ss_owner_user_id]", i.ownerUserId);
      const r = await call("POST", "/checkout/sessions", b);
      if (!r.ok || typeof r.json.url !== "string") throw new Error("stripe_checkout_failed");
      return { id: String(r.json.id), url: r.json.url };
    },
    async retrievePaymentIntent(id) {
      const r = await call("GET", `/payment_intents/${encodeURIComponent(id)}`);
      if (!r.ok) throw new Error("stripe_payment_intent_unreadable");
      return {
        id,
        customerId: typeof r.json.customer === "string" ? r.json.customer : null,
        paymentMethodId: typeof r.json.payment_method === "string" ? r.json.payment_method : null,
        amountCents: typeof r.json.amount === "number" ? r.json.amount : null,
        status: String(r.json.status ?? ""),
      };
    },
    async retrieveSetupIntent(id) {
      const r = await call("GET", `/setup_intents/${encodeURIComponent(id)}`);
      if (!r.ok) throw new Error("stripe_setup_intent_unreadable");
      return {
        id,
        customerId: typeof r.json.customer === "string" ? r.json.customer : null,
        paymentMethodId: typeof r.json.payment_method === "string" ? r.json.payment_method : null,
      };
    },
    async chargeOffSession(i) {
      const b = new URLSearchParams();
      b.set("amount", String(i.amountCents));
      b.set("currency", "usd");
      b.set("customer", i.customerId);
      b.set("payment_method", i.paymentMethodId);
      b.set("confirm", "true");
      b.set("off_session", "true");
      b.set("description", i.description);
      for (const [k, v] of Object.entries(i.metadata)) b.set(`metadata[${k}]`, v);
      const r = await call("POST", "/payment_intents", b, i.idempotencyKey);
      const pi = typeof r.json.id === "string" ? r.json.id : (r.json.error?.payment_intent?.id ?? null);
      if (r.ok && r.json.status === "succeeded") return { ok: true, paymentIntentId: String(r.json.id) };
      return { ok: false, error: String(r.json.error?.code ?? r.json.status ?? "charge_failed"), paymentIntentId: pi };
    },
  };
}
