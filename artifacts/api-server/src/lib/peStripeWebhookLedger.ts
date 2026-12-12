/**
 * P-480 — Stripe webhook delivery ledger for PE billing. Plans are retired, so
 * this module never writes a subscription tier or seat count.
 */

import { eq, sql } from "drizzle-orm";
import { db, peStripeWebhookEvents, peUserEntitlementHistory } from "@workspace/db";

export type PeStripeWebhookRecord = {
  stripeEventId: string;
  eventType: string;
  checkoutSessionId?: string | null;
  amountTotalCents?: number | null;
  currency?: string | null;
  livemode: boolean;
  ownerUserId: string;
  outcome: string;
};

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function insertWebhookEvent(
  tx: DbTx,
  record: PeStripeWebhookRecord,
): Promise<boolean> {
  const inserted = await tx
    .insert(peStripeWebhookEvents)
    .values({
      stripeEventId: record.stripeEventId,
      eventType: record.eventType,
      checkoutSessionId: record.checkoutSessionId ?? null,
      amountTotalCents: record.amountTotalCents ?? null,
      currency: record.currency ?? null,
      livemode: record.livemode,
      ownerUserId: record.ownerUserId,
      outcome: record.outcome,
    })
    .onConflictDoNothing()
    .returning({ stripeEventId: peStripeWebhookEvents.stripeEventId });
  return inserted.length > 0;
}

/**
 * Record a delivery outcome without touching entitlements. Returns whether
 * this invocation inserted the row (false = duplicate replay).
 */
export async function recordPeStripeWebhookOutcome(
  record: PeStripeWebhookRecord,
): Promise<"inserted" | "duplicate"> {
  return db.transaction(async (tx) => {
    const inserted = await insertWebhookEvent(tx, record);
    return inserted ? "inserted" : "duplicate";
  });
}

/** Read helper for tests and probes — newest history first. */
export async function listPeEntitlementHistoryForUser(ownerUserId: string) {
  return db
    .select()
    .from(peUserEntitlementHistory)
    .where(eq(peUserEntitlementHistory.ownerUserId, ownerUserId))
    .orderBy(sql`${peUserEntitlementHistory.supersededAt} DESC`);
}

export async function listPeStripeWebhookEventsForUser(ownerUserId: string) {
  return db
    .select()
    .from(peStripeWebhookEvents)
    .where(eq(peStripeWebhookEvents.ownerUserId, ownerUserId))
    .orderBy(sql`${peStripeWebhookEvents.receivedAt} ASC`);
}
