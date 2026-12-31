/**
 * Smart Site credits routes (Dec 6 build).
 *
 *   GET  /property-explorer/v1/credits/catalog         the one price list (public)
 *   GET  /property-explorer/v1/credits                 balance, this month's use, next bill date, card, cap
 *   POST /property-explorer/v1/credits/charge          charge a priced action (web/phone BFF)
 *   POST /property-explorer/v1/credits/reverse         give back a failed action
 *   POST /property-explorer/v1/credits/checkout        the one $10 charge to continue (Checkout, test mode)
 *   POST /property-explorer/v1/credits/card            put a new card on file (setup Checkout)
 *   PUT  /property-explorer/v1/credits/cap             the customer's own monthly cap
 *   POST /property-explorer/v1/internal/credits/month-end   the month-end bill job (service key)
 *
 * One price per action on every surface: this module and the MCP app read the
 * same catalog and charge through the same ledger.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  CONTINUE_CHARGE_CREDITS,
  CREDIT_ACTIONS,
  DEFAULT_BILLING_TIME_ZONE,
  FREE_GRANT_CREDITS,
  LOOKUP_WINDOW_DAYS,
  MCP_TOOL_COSTS,
  MIN_BILL_CREDITS,
  REPORT_KIND_ACTION,
  REPORT_REUSE_WINDOW_DAYS,
  SAFETY_LIMIT_CREDITS,
  isRunPaid,
  readStarterPackSetting,
  readState,
  runMonthEndBilling,
  setMonthlyCap,
  type CreditActionKey,
} from "@workspace/db/smartsite-credits";
import { requirePeAuthenticated, resolvePeOwnerUserId, hasPeDevPaidBypass } from "../lib/peEntitlement";
import { requireServiceToken } from "../middlewares/serviceAuth";
import {
  chargeAndSettle,
  creditsBlock,
  ensureFreeGrant,
  lookupPaid,
  respondRefused,
  reverseCharge,
  smartsiteCreditsPool,
  smartsiteStripePort,
} from "../lib/smartsiteCredits";
import { isAllowedPeReturnUrl, defaultPeCheckoutSuccessUrl, peWebAppBaseUrl } from "../lib/pePaywallStripe";
import { getPeUserEmail } from "../lib/peIdentity";
import { isValidParcelNodeId } from "./brokerageNodeFacets";

const router = Router();
const pool = smartsiteCreditsPool();

/** What the web and phone ask to be charged for. Per-parcel and daily lines have their own routes. */
const WEB_CHARGEABLE: readonly CreditActionKey[] = [
  "lookup",
  "feasibility_study",
  "flood_drainage",
  "site_plan",
  "terrain_export",
];

router.get("/property-explorer/v1/credits/catalog", async (_req: Request, res: Response) => {
  // The free grant a new account gets now: the runtime setting, or the catalog value when none is set.
  const freeGrantCredits = (await readStarterPackSetting(pool).catch(() => null)) ?? FREE_GRANT_CREDITS;
  res.json({
    creditUsdCents: 1,
    freeGrantCredits,
    continueChargeCredits: CONTINUE_CHARGE_CREDITS,
    minBillCredits: MIN_BILL_CREDITS,
    safetyLimitCredits: SAFETY_LIMIT_CREDITS,
    lookupWindowDays: LOOKUP_WINDOW_DAYS,
    billingTimeZone: DEFAULT_BILLING_TIME_ZONE,
    actions: CREDIT_ACTIONS,
    reportKinds: REPORT_KIND_ACTION,
    mcpTools: MCP_TOOL_COSTS,
  });
});

router.get(
  "/property-explorer/v1/credits",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    await ensureFreeGrant(userId);
    res.json(await creditsBlock(userId));
  },
);

const ChargeBody = z
  .object({
    action: z.enum(["lookup", "feasibility_study", "flood_drainage", "site_plan", "terrain_export"]),
    parcelNodeId: z.string().min(1).max(128),
    /** A run: the same reference never charges twice, so a re-download is free. Lookups need none. */
    runId: z.string().min(1).max(160).optional(),
  })
  .strict();

router.post(
  "/property-explorer/v1/credits/charge",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = ChargeBody.safeParse(req.body ?? {});
    if (!parsed.success || !WEB_CHARGEABLE.includes(parsed.data.action)) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const { action, parcelNodeId, runId } = parsed.data;
    if (!isValidParcelNodeId(parcelNodeId)) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    if (action !== "lookup" && !runId) {
      res.status(400).json({ error: "run_id_required" });
      return;
    }
    if (await hasPeDevPaidBypass(userId)) {
      res.json({ charged: false, reason: "dev_role", ref: runId ?? null, ...(await creditsBlock(userId)) });
      return;
    }
    const ref = action === "lookup" ? `lookup:${parcelNodeId}:${Date.now()}` : `${action}:${parcelNodeId}:${runId}`;
    const result = await chargeAndSettle({ owner: userId, action, parcelNodeId, ref });
    if (!result.ok) {
      respondRefused(res, result);
      return;
    }
    res.json({
      charged: result.charged,
      ...(result.charged ? { credits: result.credits } : { reason: result.reason }),
      ref,
      ...(await creditsBlock(userId)),
    });
  },
);

const ReverseBody = z
  .object({
    action: z.enum(["feasibility_study", "flood_drainage", "site_plan", "terrain_export"]),
    parcelNodeId: z.string().min(1).max(128),
    runId: z.string().min(1).max(160),
  })
  .strict();

/** The report failed: the charge is given back. Safe to call twice. */
router.post(
  "/property-explorer/v1/credits/reverse",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = ReverseBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const { action, parcelNodeId, runId } = parsed.data;
    const ref = `${action}:${parcelNodeId}:${runId}`;
    const out = await reverseCharge(userId, ref, "report failed");
    res.json({ reversed: out.reversed, credits: out.credits, paid: await isRunPaid(pool, userId, ref) });
  },
);

const ReturnUrls = z
  .object({ successUrl: z.string().url().optional(), cancelUrl: z.string().url().optional() })
  .strict();

function checkoutUrls(body: z.infer<typeof ReturnUrls>): { successUrl: string; cancelUrl: string } | null {
  const successUrl = body.successUrl ?? defaultPeCheckoutSuccessUrl();
  const cancelUrl = body.cancelUrl ?? `${peWebAppBaseUrl()}/?checkout=cancel`;
  if (!isAllowedPeReturnUrl(successUrl) || !isAllowedPeReturnUrl(cancelUrl)) return null;
  return { successUrl, cancelUrl };
}

/** The one $10 charge to continue: Checkout mode=payment, saves the card for off-session use. */
router.post(
  "/property-explorer/v1/credits/checkout",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = ReturnUrls.safeParse(req.body ?? {});
    const urls = parsed.success ? checkoutUrls(parsed.data) : null;
    if (!urls) {
      res.status(400).json({ error: "invalid_return_url" });
      return;
    }
    const st = await readState(pool, userId);
    if (st.hasPaid) {
      res.status(409).json({ error: "already_paid", message: "The first $10 is already paid." });
      return;
    }
    try {
      const session = await smartsiteStripePort().createContinueCheckout({
        ownerUserId: userId,
        amountCents: CONTINUE_CHARGE_CREDITS,
        customerId: st.stripeCustomerId,
        customerEmail: await getPeUserEmail(userId),
        ...urls,
      });
      res.json({ checkoutUrl: session.url, sessionId: session.id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "checkout_failed";
      res.status(msg.startsWith("stripe_") ? 503 : 502).json({ error: msg });
    }
  },
);

/** "Update your card": Checkout mode=setup; on completion unpaid bills are retried on the new card. */
router.post(
  "/property-explorer/v1/credits/card",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = ReturnUrls.safeParse(req.body ?? {});
    const urls = parsed.success ? checkoutUrls(parsed.data) : null;
    if (!urls) {
      res.status(400).json({ error: "invalid_return_url" });
      return;
    }
    const st = await readState(pool, userId);
    // An account that paid but holds no Stripe customer (the ids are cleared when
    // the business moves Stripe accounts) still adds a card; Stripe makes the customer.
    if (!st.stripeCustomerId && !st.hasPaid) {
      res.status(409).json({ error: "no_billing_account", message: "Add a card with your first $10 first." });
      return;
    }
    try {
      const session = await smartsiteStripePort().createCardUpdateCheckout({
        ownerUserId: userId,
        customerId: st.stripeCustomerId,
        customerEmail: st.stripeCustomerId ? null : await getPeUserEmail(userId),
        ...urls,
      });
      res.json({ checkoutUrl: session.url, sessionId: session.id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "checkout_failed";
      res.status(msg.startsWith("stripe_") ? 503 : 502).json({ error: msg });
    }
  },
);

const CapBody = z.object({ capCredits: z.number().int().min(0).max(100_000_000).nullable() }).strict();

router.put(
  "/property-explorer/v1/credits/cap",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = CapBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    await setMonthlyCap(pool, userId, parsed.data.capCredits);
    res.json(await creditsBlock(userId));
  },
);

/**
 * The MCP app charges through here, so a tool call costs what the same action
 * costs on the web: one catalog, one ledger. The MCP sends the caller's id with
 * the service key. `callId` is minted per tool call by the MCP; a retried call
 * with the same id charges once.
 */
const McpChargeBody = z
  .object({
    callId: z.string().min(8).max(80),
    tool: z.string().min(1).max(64),
    /** "flat": the 2c AI action. "lookup": the property lookup per id. "report": a priced report. */
    kind: z.enum(["flat", "lookup", "report"]),
    parcelNodeIds: z.array(z.string().min(1).max(128)).max(100).optional(),
    reportKind: z.enum(["feasibility", "flood", "siteplan", "terrain"]).optional(),
    /** A stable key for one run, so asking again for the same file is free. */
    runKey: z.string().min(1).max(120).optional(),
  })
  .strict();

/** A with-building run key carries "~b" + the 16-hex hash of the building (smartsite-mcp credits.ts). */
function buildingHashOf(runKey: string | undefined): string | undefined {
  return runKey?.match(/~b([0-9a-f]{16})/)?.[1];
}

router.post(
  "/property-explorer/v1/credits/mcp-charge",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = McpChargeBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const b = parsed.data;
    const ids = b.parcelNodeIds ?? [];
    if (ids.some((p) => !isValidParcelNodeId(p))) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    if (await hasPeDevPaidBypass(userId)) {
      res.json({ charged: false, reason: "dev_role", refs: [], paidParcels: ids });
      return;
    }
    const refs: string[] = [];
    let total = 0;
    if (b.kind === "flat") {
      const ref = `mcp:${b.tool}:${b.callId}`;
      const r = await chargeAndSettle({ owner: userId, action: "ai_action", ref, note: b.tool });
      if (!r.ok) return respondRefused(res, r);
      if (r.charged) { refs.push(ref); total += r.credits; }
    } else if (b.kind === "lookup") {
      if (ids.length === 0) {
        res.status(400).json({ error: "parcel_required" });
        return;
      }
      for (const parcelNodeId of ids) {
        const ref = `lookup:${parcelNodeId}:mcp:${b.callId}`;
        const r = await chargeAndSettle({ owner: userId, action: "lookup", parcelNodeId, ref, note: b.tool });
        // A lookup already paid is not a failure of a later one: what was charged stays paid for its 30 days.
        if (!r.ok) return respondRefused(res, r);
        if (r.charged) { refs.push(ref); total += r.credits; }
      }
    } else {
      const action = b.reportKind ? REPORT_KIND_ACTION[b.reportKind] : undefined;
      const parcelNodeId = ids[0];
      if (!action || !parcelNodeId || !b.runKey) {
        res.status(400).json({ error: "invalid_input" });
        return;
      }
      const ref = `${action}:${parcelNodeId}:${b.runKey}`;
      const r = await chargeAndSettle({ owner: userId, action, parcelNodeId, ref, note: b.tool, reuseWithinDays: REPORT_REUSE_WINDOW_DAYS, ...(buildingHashOf(b.runKey) ? { reuseVariant: buildingHashOf(b.runKey) } : {}) });
      if (!r.ok) return respondRefused(res, r);
      if (r.charged) { refs.push(ref); total += r.credits; }
    }
    // Which of these properties now have a paid lookup: the signal the engine's
    // ownership gate and the MCP's owner fields read.
    const paidParcels: string[] = [];
    for (const p of ids) if (await lookupPaid(userId, p)) paidParcels.push(p);
    res.json({ charged: total > 0, credits: total, refs, paidParcels, ...(await creditsBlock(userId)) });
  },
);

const McpReverseBody = z.object({ refs: z.array(z.string().min(1).max(200)).max(100) }).strict();

router.post(
  "/property-explorer/v1/credits/mcp-reverse",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = McpReverseBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    let credits = 0;
    for (const ref of parsed.data.refs) {
      const out = await reverseCharge(userId, ref, "call failed");
      credits += out.credits;
    }
    res.json({ reversed: credits !== 0, credits });
  },
);

/** Bill history: every monthly bill and the payment that settled it. */
router.get(
  "/property-explorer/v1/credits/bills",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const { rows } = await pool.query(
      `SELECT b.ref, b.bill_credits, b.bill_reason, b.created_at,
              EXISTS (SELECT 1 FROM smartsite_credit_ledger p WHERE p.owner_user_id = b.owner_user_id AND p.kind = 'bill_payment' AND p.ref = 'pay:' || b.ref) AS paid
         FROM smartsite_credit_ledger b WHERE b.owner_user_id = $1 AND b.kind = 'monthly_bill' ORDER BY b.created_at DESC LIMIT 60`,
      [userId],
    );
    res.json({
      bills: rows.map((r) => ({ ref: r.ref, credits: Number(r.bill_credits), reason: r.bill_reason, billedAt: r.created_at, paid: r.paid === true })),
    });
  },
);

/**
 * "What used credits": this month's spends and reversals, newest first. Read
 * from the ledger, never from a stored total.
 */
router.get(
  "/property-explorer/v1/credits/activity",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const { rows } = await pool.query(
      `SELECT kind, delta_credits, action, parcel_node_id, created_at FROM smartsite_credit_ledger
        WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [userId],
    );
    res.json({
      entries: rows.map((r) => ({ kind: r.kind, credits: Number(r.delta_credits), action: r.action, parcelNodeId: r.parcel_node_id, at: r.created_at })),
    });
  },
);

/**
 * The month-end bill job. Service key only; run on the 1st (billing zone). A
 * replay charges nothing more: one bill per account per month, idempotent.
 */
router.post(
  "/property-explorer/v1/internal/credits/month-end",
  requireServiceToken,
  async (_req: Request, res: Response) => {
    const results = await runMonthEndBilling(pool, smartsiteStripePort());
    res.json({
      accounts: results.length,
      paid: results.filter((r) => r.outcome.status === "paid").length,
      failed: results.filter((r) => r.outcome.status === "failed").length,
      rolledOver: results.filter((r) => r.outcome.status === "rolls_over").length,
    });
  },
);

export default router;
