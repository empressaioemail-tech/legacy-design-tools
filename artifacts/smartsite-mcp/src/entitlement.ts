/**
 * Stripe tier ceiling for Smart Site MCP — mirrors workbench
 * `resolvePeEntitlement` / `subscriptionTierGrantsStudio` in api-server.
 */

import type { PeSubscriptionTier } from "@workspace/db/schema";

import type { SmartsiteAuthContext } from "./request-context.js";

export type SmartsiteEntitlementSnapshot = {
  tier: "free" | "paid";
  /** Ladder rung; null for free. Legacy paid-without-rung reads as solo. */
  subscriptionTier: PeSubscriptionTier | null;
  devRole: boolean;
};

/**
 * Export kinds that require Studio or Team, OR a per-parcel property
 * unlock (P-119, OPS-16 A-103): the operator's final authoritative package
 * table lists site plan CAD and terrain export on BOTH the Studio/Team rows
 * AND the Property Unlock row, so a subscription is not the only door.
 * Property Unlock is a distinct, parcel-scoped entitlement path (a
 * one-time/30-day unlock, not a subscription tier — see A-068); the caller
 * must separately check a property-unlock lookup (hasPropertyUnlock,
 * ../property-unlock.js) when `canRunStudioReport` alone is false, exactly
 * the way the web app's own `isPePropertyEntitled` composes "paid tier OR
 * property unlock". `dossier` does NOT belong in this set — see
 * PROPERTY_EXPORT_KINDS below and the A-103 correction.
 */
export const STUDIO_EXPORT_KINDS = ["siteplan", "terrain"] as const;
export type StudioExportKind = (typeof STUDIO_EXPORT_KINDS)[number];

export function isStudioExportKind(
  kind: string,
): kind is StudioExportKind {
  return (STUDIO_EXPORT_KINDS as readonly string[]).includes(kind);
}

/**
 * Export kinds that require only PAID tier (Solo+) OR a per-parcel
 * property unlock — the weaker "R1 property entitlement" line the web app
 * already uses for the X-ray/dossier PDF (pe-dossier-export-core.ts:
 * `resolveDossierExportAuth`, `tier !== 'paid' && propertyUnlocked !==
 * true`) and for Flood & Drainage.
 *
 * CORRECTED HERE (OPS-16 A-103, P-119 row 1): `xray` used to live in
 * STUDIO_EXPORT_KINDS above, gating X-ray exports to Studio/Team on this
 * connector while the web app has never required more than Solo (A-068
 * measured this as a "recorded, deliberate divergence" at the time; A-074/
 * A-099 confirmed the connector — not the web app — was the wrong side;
 * the operator's final package table settles it: X-ray is a Solo-tier
 * capability). The web app and the table are ground truth; this was the
 * connector's own bug, not a re-litigation of either.
 *
 * `flood` (Flood and Drainage) rides the same line: the web app gates it on
 * Solo+ or a property unlock (resolveFloodDrainageAuth). The retired kind name
 * `dossier` is normalised to `xray` at the tool boundary
 * (export-instrument.ts normalizeExportKind).
 */
export const PROPERTY_EXPORT_KINDS = ["xray", "flood"] as const;
export type PropertyExportKind = (typeof PROPERTY_EXPORT_KINDS)[number];

export function isPropertyExportKind(
  kind: string,
): kind is PropertyExportKind {
  return (PROPERTY_EXPORT_KINDS as readonly string[]).includes(kind);
}

export function subscriptionTierGrantsStudio(
  tier: PeSubscriptionTier | null,
): boolean {
  return tier === "studio" || tier === "team";
}

export function resolveEntitlementSnapshot(
  row: Pick<
    SmartsiteAuthContext,
    "accessTier" | "subscriptionTier" | "devRole"
  >,
): SmartsiteEntitlementSnapshot {
  const tier: "free" | "paid" =
    row.accessTier === "paid" || row.devRole ? "paid" : "free";
  const subscriptionTier: PeSubscriptionTier | null = row.devRole
    ? "team"
    : row.accessTier === "paid"
      ? (row.subscriptionTier ?? "solo")
      : null;
  return { tier, subscriptionTier, devRole: row.devRole };
}

export function snapshotFromAuth(
  auth: SmartsiteAuthContext,
): SmartsiteEntitlementSnapshot {
  return resolveEntitlementSnapshot(auth);
}

/** Deep routes (R1 brief, run_report) — paid tier or dev bypass. */
export function canRunDeepReport(
  snap: SmartsiteEntitlementSnapshot,
): boolean {
  return snap.tier === "paid";
}

/** Studio deliverables (CAD, terrain, owner data, records package). */
export function canRunStudioReport(
  snap: SmartsiteEntitlementSnapshot,
): boolean {
  return subscriptionTierGrantsStudio(snap.subscriptionTier);
}

export type EntitlementGateRefusal = {
  status: "upgrade_required";
  /**
   * `studio_screens` is not built by a `refuse*` function here: it is the
   * api-server screens gate's own reason (`peStudioGate.ts`,
   * STUDIO_SCREENS_REFUSAL_REASON), reshaped from its 402 body by
   * `mapScreensGateNonOk` (tool-honesty.ts) into this same envelope. Listed
   * in this union so that reshaped value still type-checks as an
   * EntitlementGateRefusal — one shape for "you need to upgrade" regardless
   * of which gate (local predicate, or upstream route) produced it.
   *
   * `property_export` (P-119, A-103): the X-ray/dossier export refusal —
   * paid tier (Solo+) or a property unlock, neither held. Distinct from
   * `deep_report` (run_report's unchanged paid-tier-only local gate) so the
   * two refusal copies do not drift into meaning the same thing by accident.
   *
   * `purchased_record_read` (P-242): list_purchased_records /
   * read_purchased_record's own gate — reading a previously-purchased,
   * already-extracted record. Distinct from `studio_report` because that
   * reason's message is written for the site-plan/terrain/feasibility
   * EXPORT gates and names a property-unlock alternative those gates
   * actually have; neither tool this reason covers exports anything or
   * clears its gate on a property unlock, so reusing `studio_report`'s
   * copy here was a defect (A-171 residue), not a shared shape.
   */
  reason:
    | "deep_report"
    | "studio_report"
    | "studio_screens"
    | "property_export"
    | "purchased_record_read";
  tier: "free" | "paid";
  subscriptionTier: PeSubscriptionTier | null;
  message: string;
  /** Where the user changes plan (fix register F12): one sentence and this link, no upsell. */
  plansUrl?: string;
};

/** Opens the plans dialog in Property Explorer (P-495 ?plans=1). */
export const SMARTSITE_PLANS_URL = "https://smartsite.cloud/?plans=1";

/** What a customer can buy, in the words the word list approves. */
export const PROPERTY_UNLOCK_PRICE_LABEL = "$15";
const UNLOCK_CLAUSE = `a 30-day unlock on this property (${PROPERTY_UNLOCK_PRICE_LABEL})`;

export type SmartsitePlanLabel = "Free" | "Solo" | "Studio" | "Team";

/** The plan name shown to the customer, from the one entitlement snapshot. */
export function planLabel(snap: SmartsiteEntitlementSnapshot): SmartsitePlanLabel {
  switch (snap.subscriptionTier) {
    case "team":
      return "Team";
    case "studio":
      return "Studio";
    case "solo":
      return "Solo";
    default:
      return "Free";
  }
}

/** "You are signed in as a@b.c on the Solo plan." Names no one but the caller. */
export function accountSentence(
  email: string | null | undefined,
  snap: SmartsiteEntitlementSnapshot,
): string {
  const who =
    email && email.includes("@") ? `as ${email}` : "to your Smart Site account";
  return `You are signed in ${who} on the ${planLabel(snap)} plan.`;
}

const SOLO_NEED = "Solo or above";
const STUDIO_NEED = "Studio or Team";

export function refuseDeepReport(
  snap: SmartsiteEntitlementSnapshot,
  feature = "This report",
): EntitlementGateRefusal {
  return {
    status: "upgrade_required",
    plansUrl: SMARTSITE_PLANS_URL,
    reason: "deep_report",
    tier: snap.tier,
    subscriptionTier: snap.subscriptionTier,
    message: `${feature} needs ${SOLO_NEED}.`,
  };
}

export function refuseStudioReport(
  snap: SmartsiteEntitlementSnapshot,
  feature = "This export",
): EntitlementGateRefusal {
  return {
    status: "upgrade_required",
    plansUrl: SMARTSITE_PLANS_URL,
    reason: "studio_report",
    tier: snap.tier,
    subscriptionTier: snap.subscriptionTier,
    message: `${feature} needs ${STUDIO_NEED}, or ${UNLOCK_CLAUSE}.`,
  };
}

/**
 * list_purchased_records / read_purchased_record refusal: reading a
 * previously-purchased, already-extracted record. Neither tool exports
 * anything and neither clears its gate on a property unlock
 * (recordsExtraction.ts checks `canRunStudioReport` alone, with no
 * `hasPropertyUnlock` fallback), so this message names no unlock, unlike
 * {@link refuseStudioReport}, which is correct for the export gates that
 * still call it (site plan, terrain, feasibility).
 */
export function refusePurchasedRecordRead(
  snap: SmartsiteEntitlementSnapshot,
): EntitlementGateRefusal {
  return {
    status: "upgrade_required",
    plansUrl: SMARTSITE_PLANS_URL,
    reason: "purchased_record_read",
    tier: snap.tier,
    subscriptionTier: snap.subscriptionTier,
    message: `Reading purchased records needs ${STUDIO_NEED}.`,
  };
}

/**
 * X-ray and Flood and Drainage export refusal: paid tier (Solo+) or a
 * property unlock, neither held. Weaker than {@link refuseStudioReport};
 * see PROPERTY_EXPORT_KINDS above.
 */
export function refusePropertyExport(
  snap: SmartsiteEntitlementSnapshot,
  feature = "This document",
): EntitlementGateRefusal {
  return {
    status: "upgrade_required",
    plansUrl: SMARTSITE_PLANS_URL,
    reason: "property_export",
    tier: snap.tier,
    subscriptionTier: snap.subscriptionTier,
    message: `${feature} needs ${SOLO_NEED}, or ${UNLOCK_CLAUSE}.`,
  };
}

/** What each plan includes, for my_account. One list, same words as the refusals above. */
export function planCoverage(snap: SmartsiteEntitlementSnapshot): {
  included: string[];
  notIncluded: string[];
} {
  const base = ["Map and layers", "Site facts", "Watching"];
  const solo = ["X-ray", "Flood and Drainage", "AI chat on one property at a time"];
  const studio = [
    "Terrain",
    "Feasibility",
    "Site plan",
    "Owner details",
    "Lists of addresses",
    "Purchased records",
  ];
  if (subscriptionTierGrantsStudio(snap.subscriptionTier)) {
    return { included: [...base, ...solo, ...studio], notIncluded: [] };
  }
  if (snap.tier === "paid") {
    return { included: [...base, ...solo], notIncluded: studio };
  }
  return { included: base, notIncluded: [...solo, ...studio] };
}
