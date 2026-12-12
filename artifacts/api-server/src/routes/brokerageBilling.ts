/**
 * Stripe webhook receiver, shared by Smart Site credits and the account lifecycle.
 *
 *   POST /api/brokerage/v1/billing/stripe/webhook (raw body; mounted in app.ts)
 *
 * The path is the registered Stripe endpoint, so it stays. The retired Chrome
 * extension's checkout, portal and simulated-checkout routes are gone.
 */

import type { Request, Response } from "express";
import { handleStripeWebhook } from "../lib/brokerageStripe";

export async function stripeWebhookHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const raw =
    req.body instanceof Buffer
      ? req.body
      : Buffer.from(
          typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}),
        );

  const result = await handleStripeWebhook(
    raw,
    req.headers["stripe-signature"] as string | undefined,
  );

  if (!result.handled) {
    res.status(400).json({ error: "webhook_not_handled", reason: result.reason });
    return;
  }

  res.json({ received: true, eventType: result.eventType });
}
