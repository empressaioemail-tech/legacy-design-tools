/**
 * Licensed data module routes (Dec 7). Provider-neutral metering for paid,
 * outside data. BEHIND A FLAG, OFF IN PRODUCTION: every route answers 404 unless
 * LICENSED_DATA_MODULE=1. Only the fake `sample` adapter exists; no real data.
 *
 *   GET  /property-explorer/v1/licensed-data/modules/:module        state, products and what each costs
 *   PUT  /property-explorer/v1/licensed-data/modules/:module        turn on for the account (accept terms)
 *   DELETE /property-explorer/v1/licensed-data/modules/:module      turn off for the account
 *   PUT  /property-explorer/v1/licensed-data/modules/:module/hidden hide for this user
 *   POST /property-explorer/v1/licensed-data/quote                  the price BEFORE any call
 *   POST /property-explorer/v1/licensed-data/view                   debit per call, live calls, nothing stored
 *   GET  /property-explorer/v1/licensed-data/usage                  the account's usage ledger
 *   GET  /property-explorer/v1/internal/licensed-data/reconciliation   admin export (service key)
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import {
  disableModule,
  enableModule,
  getModuleState,
  makeSampleProvider,
  moduleSpec,
  quote,
  reconciliation,
  reconciliationCsv,
  resolveContract,
  run,
  setUserHidden,
  usageLedger,
  type LicensedProvider,
} from "@workspace/db/licensed-data";
import { readState, chargeSafetyLimit } from "@workspace/db/smartsite-credits";
import { requirePeAuthenticated, resolvePeOwnerUserId } from "../lib/peEntitlement";
import { requireServiceToken } from "../middlewares/serviceAuth";
import { CREDIT_REFUSAL_COPY, ensureFreeGrant, smartsiteCreditsPool, smartsiteStripePort } from "../lib/smartsiteCredits";
import { logger } from "../lib/logger";
import { isValidParcelNodeId } from "./brokerageNodeFacets";

const router = Router();
const pool = smartsiteCreditsPool();

/** Off unless LICENSED_DATA_MODULE=1. A route that is off is a 404, not a 403. */
export function licensedDataEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.LICENSED_DATA_MODULE === "1";
}
const requireFlag = (_req: Request, res: Response, next: NextFunction) => {
  if (!licensedDataEnabled()) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  next();
};

let providerOverride: LicensedProvider | null = null;
/** Tests inject a provider. */
export function setLicensedProviderForTest(p: LicensedProvider | null): void {
  providerOverride = p;
}
/** Only the fake adapter exists today. A real adapter is one more case here. */
function providerFor(id: string): LicensedProvider | null {
  if (providerOverride && providerOverride.id === id) return providerOverride;
  return id === "sample" ? makeSampleProvider() : null;
}

const PRODUCT_LABELS: Record<string, string> = {
  valuation: "Valuation and comps",
  ownership_liens: "Ownership and liens",
  permits_risk: "Permits and risk",
};

const ModuleParam = z.string().refine((m) => moduleSpec(m) !== null);

router.get(
  "/property-explorer/v1/licensed-data/modules/:module",
  requireFlag,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const m = ModuleParam.safeParse(req.params.module);
    if (!m.success) return void res.status(404).json({ error: "unknown_module" });
    const spec = moduleSpec(m.data)!;
    const provider = providerFor(spec.provider)!;
    const contract = resolveContract(spec.provider)!;
    const state = await getModuleState(pool, userId, userId, m.data);
    // What is available and what a view costs: counts and credits only. Our cost and markup stay server-side.
    const products = Object.keys(provider.products).map((product) => {
      const q = quote({ module: m.data, product, propertyId: "-" }, provider, contract);
      if ("error" in q) throw new Error(q.error);
      return { product, label: PRODUCT_LABELS[product] ?? product, callCount: q.callCount, totalCredits: q.totalCredits };
    });
    res.json({
      module: m.data,
      label: spec.label,
      state,
      products,
      attributionLine: contract.attributionLine,
      terms: { version: spec.termsVersion },
      killSwitch: contract.killSwitch,
      // Contract switches the screens need: nothing is cached, no AI, no export, no bulk.
      switches: { cacheAllowed: contract.cacheAllowed, ai: contract.ai, export: contract.export, bulk: contract.bulk },
    });
  },
);

const EnableBody = z.object({ termsVersion: z.string().min(1).max(80) }).strict();

router.put(
  "/property-explorer/v1/licensed-data/modules/:module",
  requireFlag,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const m = ModuleParam.safeParse(req.params.module);
    const body = EnableBody.safeParse(req.body ?? {});
    if (!m.success || !body.success) return void res.status(400).json({ error: "invalid_input" });
    const out = await enableModule(pool, { accountId: userId, userId, module: m.data, termsVersion: body.data.termsVersion });
    if (!out.ok) return void res.status(409).json({ error: out.error });
    res.json(await getModuleState(pool, userId, userId, m.data));
  },
);

router.delete(
  "/property-explorer/v1/licensed-data/modules/:module",
  requireFlag,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const m = ModuleParam.safeParse(req.params.module);
    if (!m.success) return void res.status(400).json({ error: "invalid_input" });
    await disableModule(pool, { accountId: userId, module: m.data });
    res.json(await getModuleState(pool, userId, userId, m.data));
  },
);

const HiddenBody = z.object({ hidden: z.boolean() }).strict();

router.put(
  "/property-explorer/v1/licensed-data/modules/:module/hidden",
  requireFlag,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const m = ModuleParam.safeParse(req.params.module);
    const body = HiddenBody.safeParse(req.body ?? {});
    if (!m.success || !body.success) return void res.status(400).json({ error: "invalid_input" });
    await setUserHidden(pool, { accountId: userId, userId, module: m.data, hidden: body.data.hidden });
    res.json(await getModuleState(pool, userId, userId, m.data));
  },
);

const ViewBody = z
  .object({
    module: z.string().min(1).max(64),
    product: z.string().min(1).max(64),
    propertyId: z.string().min(1).max(128),
  })
  .strict();

function parseView(req: Request, res: Response) {
  const body = ViewBody.safeParse(req.body ?? {});
  if (!body.success || !moduleSpec(body.data.module)) {
    res.status(400).json({ error: "invalid_input" });
    return null;
  }
  if (!isValidParcelNodeId(body.data.propertyId)) {
    res.status(400).json({ error: "invalid_parcel_node_id" });
    return null;
  }
  return body.data;
}

router.post(
  "/property-explorer/v1/licensed-data/quote",
  requireFlag,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const v = parseView(req, res);
    if (!v) return;
    const spec = moduleSpec(v.module)!;
    const q = quote(v, providerFor(spec.provider)!, resolveContract(spec.provider)!);
    if ("error" in q) return void res.status(400).json({ error: q.error });
    await ensureFreeGrant(userId);
    const st = await readState(pool, userId);
    res.json({ quote: { ...q, calls: q.calls.map(({ seq, kind, priceCredits }) => ({ seq, kind, priceCredits })) }, balanceCredits: st.balance });
  },
);

const ViewRun = ViewBody.extend({ requestId: z.string().min(8).max(80) }).strict();

const REFUSAL_STATUS: Record<string, number> = {
  module_off: 403,
  terms_stale: 403,
  channel_blocked: 403,
  kill_switch: 503,
  unknown_module: 400,
  unknown_product: 400,
  unpriced_call_kind: 500,
  request_reversed: 409,
};

router.post(
  "/property-explorer/v1/licensed-data/view",
  requireFlag,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const body = ViewRun.safeParse(req.body ?? {});
    if (!body.success || !moduleSpec(body.data.module) || !isValidParcelNodeId(body.data.propertyId)) {
      return void res.status(400).json({ error: "invalid_input" });
    }
    const spec = moduleSpec(body.data.module)!;
    await ensureFreeGrant(userId);
    const result = await run(pool, { provider: providerFor(spec.provider)! }, {
      accountId: userId,
      userId,
      module: body.data.module,
      product: body.data.product,
      propertyId: body.data.propertyId,
      requestId: body.data.requestId,
      channel: "desktop_ui",
    });
    if (!result.ok) {
      const credit = CREDIT_REFUSAL_COPY[result.error as keyof typeof CREDIT_REFUSAL_COPY];
      if (credit) {
        // The same 402 body the paid lookup returns.
        return void res.status(402).json({
          error: result.error,
          message: credit.message,
          button: credit.button,
          balanceCredits: result.balance,
          neededCredits: result.needed,
          calls: result.calls.map(({ seq, kind, status, credits }) => ({ seq, kind, status, credits })),
        });
      }
      return void res.status(REFUSAL_STATUS[result.error] ?? 400).json({ error: result.error, calls: [] });
    }
    if (result.safetyLimitReached) {
      try {
        await chargeSafetyLimit(pool, smartsiteStripePort(), userId);
      } catch (err) {
        logger.error({ err }, "licensed data: safety-limit charge failed");
      }
    }
    // Live values go to the person who asked and nowhere else: not logged, not stored.
    res.set("Cache-Control", "no-store").json({
      requestId: body.data.requestId,
      at: result.at,
      creditsCharged: result.creditsCharged,
      partial: result.partial,
      attributionLine: result.attributionLine,
      notStored: result.notStored,
      calls: result.calls,
    });
  },
);

router.get(
  "/property-explorer/v1/licensed-data/usage",
  requireFlag,
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    res.json(await usageLedger(pool, userId));
  },
);

router.get(
  "/property-explorer/v1/internal/licensed-data/reconciliation",
  requireFlag,
  requireServiceToken,
  async (req: Request, res: Response) => {
    const period = typeof req.query.period === "string" && /^\d{4}-\d{2}$/.test(req.query.period) ? req.query.period : undefined;
    const provider = typeof req.query.provider === "string" ? req.query.provider : undefined;
    const rows = await reconciliation(pool, { period, provider });
    if (req.query.format === "csv") {
      res.type("text/csv").send(reconciliationCsv(rows));
      return;
    }
    res.json({ rows });
  },
);

export default router;
