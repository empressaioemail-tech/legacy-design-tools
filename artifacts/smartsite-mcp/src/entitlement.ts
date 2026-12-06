/**
 * Smart Site access is "has this been paid for", not "which plan" (credits
 * build, Dec 6). There are no plan tiers here. Two facts decide what a call
 * may show:
 *
 *  - `devRole`: an operator account, which is never charged;
 *  - `lookupPaid`: this call's property lookup is paid (charged just now, or
 *    inside its 30 days). Owner of record is part of the paid lookup.
 *
 * The charge itself, the refusals (out of credit, add a card, payment failed,
 * monthly cap) and the prices live in credits.ts and the shared catalog.
 */

import type { SmartsiteAuthContext } from "./request-context.js";

export type SmartsiteEntitlementSnapshot = {
  devRole: boolean;
  /** True when every property this call reads has its lookup paid (or the caller is an operator). */
  lookupPaid: boolean;
};

/** The snapshot before any charge: nothing is paid yet. */
export function snapshotFromAuth(
  auth: Pick<SmartsiteAuthContext, "devRole">,
  lookupPaid = false,
): SmartsiteEntitlementSnapshot {
  return { devRole: auth.devRole === true, lookupPaid: lookupPaid || auth.devRole === true };
}

/** Owner of record and the other paid-lookup fields. */
export function canSeePaidLookup(snap: SmartsiteEntitlementSnapshot): boolean {
  return snap.devRole || snap.lookupPaid;
}

/**
 * Reports are charged per run by credits.ts before the engine is called; the
 * call site that reaches the engine has already been charged. Kept as the one
 * name the older call sites use for "this caller may run a paid report".
 */
export const canRunStudioReport = canSeePaidLookup;
export const canRunDeepReport = canSeePaidLookup;

/** Where a person adds a card or credit (the account screen). */
export const SMARTSITE_CREDITS_URL = "https://smartsite.cloud/?account=credits";
