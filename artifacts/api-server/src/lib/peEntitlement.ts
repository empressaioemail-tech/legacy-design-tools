/**
 * Property Explorer entitlement resolution and deep-route gate helpers.
 */

import type { Request, Response, NextFunction, RequestHandler } from "express";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  pool,
  peUserEntitlements,
  peChatMessageCounts,
  type PeBillingInterval,
  type PeSubscriptionTier,
} from "@workspace/db";
import { isLookupPaid, readState } from "@workspace/db/smartsite-credits";
import { getPeAccessTier, getPeEntitlementRow, getPeUserEmail } from "./peIdentity";
import { isAnonymousOwnerId } from "./anonymousOwnerCookie";
import { resolvePeUserIdFromTrustedServiceCall } from "./peServiceUserId";
import { DEFAULT_TENANT_ID } from "../middlewares/session";

/** Signed-in-free chat allowance per property (LOCK ruling 2026-07-29). */
export const PE_FREE_CHAT_MESSAGE_LIMIT = 3;

export type PeEntitlementSnapshot = {
  tier: "free" | "paid";
  /**
   * Ladder rung (LOCKED 2026-08-10) for paid subscribers: solo | studio |
   * team. `null` for free users and unlock-only users. Legacy pre-ladder
   * paid rows (no stored rung) read as "solo" — never silently studio/team.
   * Dev-role users read as "team" so operator accounts clear every gate.
   *
   * This field is RAW LADDER STATE. It is not a gate input for remote
   * consumers, and P-104 is why: the PE BFF could not express Studio at all
   * (`PeEntitlementTier = 'free' | 'paid'`), so it gated CAD and terrain on
   * bare `paid` and served a $49 Solo subscriber the $129 Studio
   * deliverables from 2026-08-24 until the P-104 fix. Two comments in this
   * file asserted the opposite for that whole window. The answer a consumer
   * gates on is now COMPUTED HERE and shipped as `studioGranted` on the
   * `/entitlement` body — see {@link peEntitlementBaseBody}. A consumer that
   * re-derives Studio from this field is writing a fourth copy of
   * {@link subscriptionTierGrantsStudio}, which is the defect, not the fix.
   */
  subscriptionTier: PeSubscriptionTier | null;
  tenantId: string;
  userId: string | null;
  authenticated: boolean;
  /** Operator-grantable dev role (WDLL 2026-08-05 item 4). Always present. */
  devRole: boolean;
  /** Why the user is paid, or `null` for free/unset. `"dev"` when devRole elevates tier. */
  entitlementSource:
    | "stripe_sub"
    | "stripe_promo"
    | "stripe_unlock"
    | "dev"
    | null;
  /**
   * Checkout seat count on a Team subscription; `null` = unknown or not
   * Team. NOT synthesised for dev role: `subscriptionTier` reads "team" for
   * an operator account, but nobody bought seats for it, so this stays at
   * whatever the row actually holds.
   */
  seatsPurchased: number | null;
  /**
   * Billing interval of the subscription (P-98, migration 0092), derived in
   * the webhook from the billed price ids. `null` = UNKNOWN, which is what
   * every row written before 0092 carries because nothing backfills them,
   * and what a subscription whose price id matches no configured id carries.
   * The `annual_upgrade` rung must fire on `"month"` alone; treating `null`
   * as monthly would upsell annual subscribers.
   */
  billingInterval: PeBillingInterval | null;
  /**
   * Does this account have a Stripe customer at all (A-062)?
   *
   * A BOOLEAN, DELIBERATELY. The customer id itself never leaves the server:
   * the portal route resolves it from the session and REFUSES a caller-supplied
   * one, so putting the id on a wire the client can read would hand every
   * caller the exact value the route is built to reject. The client needs one
   * bit — is there a billing account to manage — and that is the bit.
   *
   * FALSE FOR ANONYMOUS, and false is correct there rather than unknown: an
   * anonymous caller has no account, so there is nothing to manage. The
   * account body is the only response that carries this field; the anonymous
   * and with-parcel bodies are unchanged.
   */
  hasBillingAccount: boolean;
  /**
   * Smart Site credits (Dec 6 build). Access is "has this been paid for", not
   * "which plan": `tier` reads "paid" once the first $10 is paid (or dev role),
   * `creditsPaused` is true while a bill is unpaid (paid actions stop, free
   * features keep working). `false`/`false` for anonymous.
   */
  hasPaidFirstTenDollars: boolean;
  creditsPaused: boolean;
  /**
   * The signed-in account's email (P-125). Settings > Account renders
   * "Signed in as: <email>" and read "Not read" for everyone until this
   * shipped — the client half (hauska-map PR #372) already reads
   * `account.email` off the account entitlement body and falls back to
   * "Not read" until the server sends it.
   *
   * `null` FOR ANONYMOUS, same reasoning as `hasBillingAccount`'s own
   * comment: an anonymous caller has no account, so there is nothing to
   * know. Account-body-only, same shape as `hasBillingAccount` above.
   */
  email: string | null;
};

/**
 * Does a ladder rung include the Studio deliverables (site-plan CAD,
 * terrain export, owner data)? Solo deliberately does NOT — "Owner data is
 * Studio, not Solo" is an operator ruling in the LOCKED 2026-08-10 doc.
 */
export function subscriptionTierGrantsStudio(
  tier: PeSubscriptionTier | null,
): boolean {
  return tier === "studio" || tier === "team";
}

/**
 * Studio|Team OR an active (unexpired) Property Unlock for THIS SPECIFIC
 * parcel — the co-gate for owner info and CAD tax-assessed valuation
 * (OPS-16 A-103 item 5 / A-104, widened 2026-09-05).
 *
 * Operator: "owner needs to be a part of unlock too. i just kept it out of
 * solo as a way to graduate user through the tiers." Solo stays excluded —
 * that exclusion is a deliberate, confirmed tier-graduation lever and does
 * NOT change here. The Property Unlock exclusion was never deliberate in
 * the same way: it predates Property Unlock's growth into a rich,
 * near-Studio single-property door under the P-119 package table, and is
 * corrected by this function.
 *
 * `parcelNodeId` matters: unlike the tier check (a user-level grant),
 * Property Unlock is scoped to ONE parcel. Callers serving more than one
 * parcel per request must call this once per parcel, never hoist a single
 * answer across parcels the way the tier-only check could be hoisted.
 *
 * The one Property-Unlock lookup this repo has (`hasPePropertyUnlock`) is
 * reused here rather than re-queried — every caller of this function is the
 * single co-gate, not a second independent check.
 */
export async function grantsOwnerCoGatedFields(
  userId: string | null,
  subscriptionTier: PeSubscriptionTier | null,
  parcelNodeId: string,
): Promise<boolean> {
  // Dev role (the only rung left) clears every gate; everyone else needs THIS
  // property's lookup paid. Owner of record is part of the paid lookup.
  if (subscriptionTierGrantsStudio(subscriptionTier)) return true;
  if (!userId) return false;
  return hasPePropertyUnlock(userId, parcelNodeId);
}

export function resolvePeOwnerUserId(req: Request): string | null {
  const serviceUserId = resolvePeUserIdFromTrustedServiceCall(req);
  if (serviceUserId) return serviceUserId;

  const userId = req.session.requestor?.kind === "user"
    ? req.session.requestor.id
    : undefined;
  // `pr_anon_owner` gives browse-only sessions an isolated owner for legacy
  // workspace writes. It is not an authenticated Property Explorer account:
  // treating it as one would turn anonymous deep requests into free-tier 402s.
  if (userId && !isAnonymousOwnerId(userId)) {
    return userId;
  }
  return null;
}

export async function resolvePeEntitlement(
  req: Request,
): Promise<PeEntitlementSnapshot> {
  const userId = resolvePeOwnerUserId(req);
  if (!userId) {
    return {
      tier: "free",
      subscriptionTier: null,
      tenantId: req.session.tenantId ?? DEFAULT_TENANT_ID,
      userId: null,
      authenticated: false,
      devRole: false,
      entitlementSource: null,
      // An anonymous caller has no account, so there is nothing to know.
      // Absent, not zero and not "month".
      seatsPurchased: null,
      billingInterval: null,
      // Not "unknown": there is no account, so there is definitively no
      // billing account to manage. A positive determination, not a default.
      hasBillingAccount: false,
      hasPaidFirstTenDollars: false,
      creditsPaused: false,
      // No account, nothing to know. Absent, not an empty string.
      email: null,
    };
  }
  const row = await getPeEntitlementRow(userId);
  const credits = await readState(pool, userId);
  // Dev role elevates tier the same way a paid entitlement does (WDLL
  // 2026-08-05 item 5: /entitlement is the single, authoritative source —
  // the PE BFF gates strictly off `tier`, so a dev-role user must read
  // "paid" here, not just clear the separate route-level bypass).
  const tier: "free" | "paid" =
    credits.hasPaid || row.devRole ? "paid" : "free";
  // Ladder rung: dev role reads as team (operator accounts clear every
  // gate); a paid row without a stored rung is a legacy pre-ladder
  // subscription and reads as solo, never silently studio/team.
  // Plans are retired (credits build). Only the operator dev role still reads as a rung.
  const subscriptionTier: PeSubscriptionTier | null = row.devRole ? "team" : null;
  return {
    tier,
    subscriptionTier,
    tenantId: req.session.tenantId ?? DEFAULT_TENANT_ID,
    userId,
    authenticated: true,
    devRole: row.devRole,
    entitlementSource: row.devRole ? "dev" : row.entitlementSource,
    // Passed through from the row, NOT elevated for dev role the way tier
    // and subscriptionTier are above. A dev-role account bought nothing;
    // inventing seats or an interval for it would be a fabricated billing
    // fact, and this column exists precisely to keep those out.
    seatsPurchased: row.seatsPurchased,
    billingInterval: row.billingInterval,
    // A-062. Derived from the same row read the rest of this snapshot comes
    // from, so Settings cannot be told "you have a billing account" by one
    // query and refused a portal by another. A blank-string customer id is
    // NOT a billing account: the same trim the portal route's lookup applies,
    // so the two cannot disagree about what counts as present.
    hasBillingAccount:
      typeof row.stripeCustomerId === "string" && row.stripeCustomerId.trim() !== "",
    // P-125. Real account, real lookup — same table `getPeUserEmail` already
    // reads for Stripe checkout (`peIdentity.ts`), reused here rather than a
    // second query.
    hasPaidFirstTenDollars: credits.hasPaid,
    creditsPaused: credits.paused,
    email: await getPeUserEmail(userId),
  };
}

/**
 * The `GET /entitlement` body every caller has received since the R1 pinned
 * contract (LOCK 2026-07-29). Field order is part of the contract: the
 * with-parcel response is this object plus a `property` key, and P-98 must
 * leave it byte-identical.
 */
export function peEntitlementBaseBody(snap: PeEntitlementSnapshot): {
  authenticated: boolean;
  tier: "free" | "paid";
  subscriptionTier: PeSubscriptionTier | null;
  tenantId: string;
  userId: string | null;
  devRole: boolean;
  entitlementSource: PeEntitlementSnapshot["entitlementSource"];
  studioGranted: boolean;
  canRunPaid: boolean;
} {
  return {
    authenticated: snap.authenticated,
    tier: snap.tier,
    /** Ladder rung (LOCKED 2026-08-10), RAW. Gate on `studioGranted` below,
     *  never on this field and never on bare `tier`. */
    subscriptionTier: snap.subscriptionTier,
    tenantId: snap.tenantId,
    userId: snap.userId,
    devRole: snap.devRole,
    entitlementSource: snap.entitlementSource,
    /**
     * P-104. THE SERVER COMPUTES THE STUDIO PREDICATE; consumers consume the
     * answer. Studio-only surfaces are site-plan CAD, terrain export and
     * owner data (LOCKED 2026-08-10 ladder).
     *
     * Appended LAST so every field ahead of it, and their order, are
     * byte-identical to the R1 pinned contract (LOCK 2026-07-29).
     *
     * Dev role needs no special case here: `resolvePeEntitlement` already
     * maps `devRole` to `subscriptionTier: "team"`, so the one predicate
     * covers operator accounts too.
     *
     * A consumer that does not see this key is talking to a cortex-api
     * older than P-104. Absent is UNMEASURED, not false: a consumer must
     * refuse with that stated reason rather than silently reading it as a
     * denied Studio entitlement or, worse, as a granted one.
     */
    studioGranted: subscriptionTierGrantsStudio(snap.subscriptionTier),
    /**
     * Credits build: may this account run a priced action right now? True for
     * any signed-in account that is not paused by a failed bill. This is NOT a
     * plan: each run is charged by the ledger when it happens, and refused there
     * (out of credit, add a card, monthly cap). `studioGranted` is now the
     * operator dev role only and must not be used to open owner data; owner data
     * follows `property.unlocked` (this property's lookup is paid).
     */
    canRunPaid: snap.authenticated && !snap.creditsPaused,
  };
}

/**
 * The account-scoped answer (P-98), returned when an authenticated caller
 * asks `GET /entitlement` with no `parcelNodeId`. Settings is account-scoped
 * and has no parcel to pass, which is why it read "Not read" for everyone
 * before this: the route refused without one.
 *
 * There is deliberately NO `property` key. An omitted block and a block full
 * of falsy values are different facts — the first says "you did not ask
 * about a parcel", the second says "we looked and it is locked with zero
 * messages used" — and the client distinguishes them.
 *
 * `tier` keeps its wire name here rather than becoming `accessTier`. It is
 * the name on the pinned contract, the name anonymous callers already get,
 * and the name every existing consumer reads; two names for one fact is the
 * defect, not the fix.
 *
 * `billingInterval` goes out AS STORED -- `"month"` | `"year"` | `null`,
 * Stripe's own recurring-interval grammar, the same strings the DDL CHECK in
 * migration 0092 admits and the same strings `peBillingIntervalForPriceId`
 * derives. There is deliberately no translation on this path (operator
 * ruling 2026-08-31, P-98b): the column, the type, the wire and the client
 * all speak one vocabulary. A short-lived `peWireBillingInterval` mapper
 * turned these into `"monthly"`/`"annual"` for the client and was deleted
 * with the ruling. Two vocabularies for one subject, bridged silently, is
 * the defect class that cost this operation a re-stamp of 6.3M rows.
 *
 * The mapper's one real property was totality -- an unrecognised value
 * yielded `null` rather than passing through. That property now rests on
 * `pe_user_entitlements_billing_interval_chk`, which binds every writer
 * including a raw connection, where a TypeScript union binds none of them.
 */
export function peEntitlementAccountBody(snap: PeEntitlementSnapshot): ReturnType<
  typeof peEntitlementBaseBody
> & {
  seatsPurchased: number | null;
  billingInterval: PeBillingInterval | null;
  hasBillingAccount: boolean;
  email: string | null;
} {
  return {
    ...peEntitlementBaseBody(snap),
    seatsPurchased: snap.seatsPurchased,
    billingInterval: snap.billingInterval,
    /**
     * A-062. Settings > Plan renders a real "Manage billing / Cancel" control
     * ONLY when this is true, and the honest "no billing history" row when it
     * is false. Without it the panel would either show a button that always
     * refuses, or probe the portal route to find out — and a probe would be a
     * write-shaped request whose only purpose is to read.
     *
     * ADDED ONLY TO THE ACCOUNT BODY. `peEntitlementBaseBody` stays
     * byte-identical, so the anonymous and with-parcel responses are unchanged
     * and the per-property client is untouched.
     */
    hasBillingAccount: snap.hasBillingAccount,
    /**
     * P-125. Settings > Account renders "Signed in as: <email>" off this
     * field (hauska-map PR #372, already merged) and shows "Not read" until
     * the server sends it. ADDED ONLY TO THE ACCOUNT BODY, same reasoning as
     * `hasBillingAccount` immediately above.
     */
    email: snap.email,
  };
}

/** Requires a verified user session (not anonymous, not service caller). */
export const requirePeAuthenticated: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const userId = resolvePeOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  next();
};

/** Requires paid tier for deep report routes (R1–R10). Free tier gets 402. */
export const requirePePaidDeep: RequestHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const userId = resolvePeOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  if (await hasPeDevPaidBypass(userId)) {
    next();
    return;
  }
  const credits = await readState(pool, userId);
  if (!credits.hasPaid) {
    res.status(402).json({
      error: "add_card",
      message: "Add a card and $10 of credit to use this.",
      button: "add_card",
    });
    return;
  }
  if (credits.paused) {
    res.status(402).json({
      error: "payment_failed",
      message: "Your last bill didn't go through, so paid actions are paused. Update your card to keep going.",
      button: "update_card",
    });
    return;
  }
  next();
};

/**
 * Is THIS property's lookup paid for (a lookup spend in the last 30 days, not
 * reversed)? The credits build replaced the per-property $15 unlock with this:
 * the ledger is the one source, and a paid lookup is what opens owner of record
 * and the other lookup-level reads.
 */
export async function hasPePropertyUnlock(
  userId: string,
  parcelNodeId: string,
): Promise<boolean> {
  return isLookupPaid(pool, userId, parcelNodeId);
}

/**
 * Property-scoped entitlement check: the operator dev bypass, or this property's
 * lookup is paid. No plan tier opens anything. `parcelNodeId` null is never
 * entitled (there is no property whose lookup could be paid).
 */
export async function isPePropertyEntitled(
  userId: string,
  parcelNodeId: string | null,
): Promise<boolean> {
  if (await hasPeDevPaidBypass(userId)) return true;
  if (!parcelNodeId) return false;
  return hasPePropertyUnlock(userId, parcelNodeId);
}

/** Free chat messages already consumed on this property by this user. */
export async function getPeFreeChatMessagesUsed(
  userId: string,
  parcelNodeId: string,
): Promise<number> {
  const [row] = await db
    .select({ count: peChatMessageCounts.count })
    .from(peChatMessageCounts)
    .where(
      and(
        eq(peChatMessageCounts.ownerUserId, userId),
        eq(peChatMessageCounts.parcelNodeId, parcelNodeId),
      ),
    )
    .limit(1);
  return row?.count ?? 0;
}

/**
 * Atomically consume one free chat message for (user, parcel).
 *
 * `INSERT ... ON CONFLICT DO UPDATE ... WHERE count < limit RETURNING`
 * (permit_counters precedent): concurrent messages serialize on the row
 * lock; when the guarded update matches no row the allowance is exhausted
 * and nothing is incremented. Never called for entitled users.
 */
export async function consumePeFreeChatMessage(
  userId: string,
  parcelNodeId: string,
): Promise<{ allowed: boolean; used: number }> {
  const rows = await db
    .insert(peChatMessageCounts)
    .values({
      ownerUserId: userId,
      parcelNodeId,
      count: 1,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [peChatMessageCounts.ownerUserId, peChatMessageCounts.parcelNodeId],
      set: {
        count: sql`${peChatMessageCounts.count} + 1`,
        updatedAt: new Date(),
      },
      setWhere: sql`${peChatMessageCounts.count} < ${PE_FREE_CHAT_MESSAGE_LIMIT}`,
    })
    .returning({ count: peChatMessageCounts.count });
  if (rows.length === 0) {
    return { allowed: false, used: await getPeFreeChatMessagesUsed(userId, parcelNodeId) };
  }
  return { allowed: true, used: rows[0]!.count };
}

/**
 * Per-property paid gate (replaces {@link requirePePaidDeep} on the
 * per-property-unlockable report routes): paid tier OR dev bypass OR a
 * property unlock for the parcel resolved from the request. When no
 * parcelNodeId is resolvable the gate degrades to paid-only — identical to
 * the old behavior, never a silent open. Terrain is NOT gated here: terrain
 * and site-plan CAD are Studio-only, enforced PE-BFF-side off the
 * `/entitlement` `studioGranted` field this module computes (P-104). Until
 * P-104 that sentence read "Pro-only ... off the `tier` field", which was
 * true of the code and wrong about the product: `tier` is `paid` for Solo.
 */
export function requirePePaidOrPropertyUnlocked(
  resolveParcelNodeId?: (req: Request) => string | null,
): RequestHandler {
  const resolve =
    resolveParcelNodeId ??
    ((req: Request): string | null => {
      const fromBody =
        typeof req.body?.parcelNodeId === "string"
          ? req.body.parcelNodeId.trim()
          : "";
      if (fromBody) return fromBody;
      const fromQuery =
        typeof req.query?.parcelNodeId === "string"
          ? req.query.parcelNodeId.trim()
          : "";
      return fromQuery || null;
    });
  return async (req: Request, res: Response, next: NextFunction) => {
    const userId = resolvePeOwnerUserId(req);
    if (!userId) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    // The stub read (label, parcel id, address, link) is not the lookup: free.
    if (req.body?.depth === "stub") {
      next();
      return;
    }
    // A batch read opens only when EVERY listed property's lookup is paid, so a
    // list can never be a way around the per-property price.
    const batch = Array.isArray(req.body?.parcelNodeId)
      ? (req.body.parcelNodeId as unknown[])
          .filter((p): p is string => typeof p === "string")
          .map((p) => p.trim())
          .filter(Boolean)
      : null;
    if (batch && batch.length > 0) {
      let allPaid = true;
      for (const p of batch) {
        if (!(await isPePropertyEntitled(userId, p))) {
          allPaid = false;
          break;
        }
      }
      if (allPaid) {
        next();
        return;
      }
      res.status(402).json({
        error: "lookup_not_paid",
        message: "Open each property's lookup first ($1 each, good for 30 days) to run this.",
        button: "open_lookup",
      });
      return;
    }
    const parcelNodeId = resolve(req);
    if (await isPePropertyEntitled(userId, parcelNodeId)) {
      next();
      return;
    }
    res.status(402).json({
      error: "lookup_not_paid",
      message: parcelNodeId
        ? "Open this property's lookup first ($1, good for 30 days) to run this."
        : "A property is required for this route.",
      button: "open_lookup",
      ...(parcelNodeId
        ? { property: { parcelNodeId, unlocked: false } }
        : {}),
    });
  };
}

/**
 * Operator-only paid bypass for deep routes (WDLL 2026-08-05 item 4).
 *
 * Reads `pe_user_entitlements.dev_role` directly — replaces the retired
 * `PE_DEV_PAID_EMAILS` / `PE_DEV_PAID_SUBJECTS` env allowlists (migration
 * 0064). Grantable/revocable via the internal service-key route
 * (`POST /internal/dev-role`) with no deploy, and closes within one
 * entitlement refresh since every gate re-reads this on each request.
 * Billing remains the source of truth for every other user.
 */
export async function hasPeDevPaidBypass(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ devRole: peUserEntitlements.devRole })
    .from(peUserEntitlements)
    .where(eq(peUserEntitlements.ownerUserId, userId))
    .limit(1);
  return row?.devRole === true;
}

/** Test fixture: flip a user to paid tier (non-production or test header). */
export async function setPeAccessTierForTest(
  userId: string,
  tier: "free" | "paid",
): Promise<void> {
  const { db, peUserEntitlements } = await import("@workspace/db");
  const { eq } = await import("drizzle-orm");
  await import("./peIdentity").then((m) => m.ensurePeEntitlement(userId));
  await db
    .update(peUserEntitlements)
    .set({ accessTier: tier, updatedAt: new Date() })
    .where(eq(peUserEntitlements.ownerUserId, userId));
}
