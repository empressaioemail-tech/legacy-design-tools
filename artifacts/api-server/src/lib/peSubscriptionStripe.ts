/**
 * RETIRED (Dec 6, Smart Site credits): plans and the subscription snapshot are
 * gone, and so is the live "renewal date" read that served Settings > Plan.
 *
 * What stays is the one Stripe list call account deletion still needs, so a
 * leftover test-mode subscription is cancelled when its owner deletes the account.
 */
import { stripeGet } from "./brokerageStripe";

/** The Stripe API version the subscription list was pinned to. */
const STRIPE_SUBSCRIPTION_API_VERSION = "2024-06-20";

export async function listStripeSubscriptionsForCustomer(
  customerId: string,
): Promise<Record<string, unknown>[]> {
  const json = await stripeGet(
    `/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=10`,
    { "Stripe-Version": STRIPE_SUBSCRIPTION_API_VERSION },
  );
  const data = json.data;
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}
