/**
 * One wording for "your plan does not include this".
 *
 * Every plan refusal (get_smart_site's refused rows, the screens gate, the
 * export gates, the map panel) carries the same `reasonDisplayText` shape and
 * the same `plansUrl`. The text names the signed-in account and its plan, says
 * what is needed, and ends with the link, so the model can relay it as is:
 *
 *   You are signed in as a@b.c on the Free plan. The Terrain export needs
 *   Studio or Team, or a 30-day unlock on this property ($15). Plans: <url>
 *
 * Only the CALLER's own email and plan are ever named; both come from the
 * auth context of the request (see {@link RefusalAccount}).
 */

import {
  accountSentence,
  SMARTSITE_PLANS_URL,
  type SmartsiteEntitlementSnapshot,
} from "./entitlement.js";
import type { ToolResult } from "./tools-types.js";

/** The caller, as the auth context knows them. */
export type RefusalAccount = {
  email: string | null;
  entitlement: SmartsiteEntitlementSnapshot;
};

/** What a property read needs (get_smart_site's own gate: Solo or above, or a 30-day unlock). */
const PARCEL_READ_NEED =
  "Reading this property needs Solo or above, or a 30-day unlock on this property ($15).";

/** Used when a refusal body carries no sentence of its own about what is needed. */
const GENERIC_NEED = "This needs a higher plan, or a 30-day unlock on this property ($15).";

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/** The full customer sentence for one refusal body. */
export function planRefusalSentence(
  account: RefusalAccount | undefined,
  need: string | undefined,
): string {
  const who = account
    ? accountSentence(account.email, account.entitlement)
    : "You are signed in to your Smart Site account.";
  return `${who} ${need && need.trim() ? need.trim() : GENERIC_NEED} Plans: ${SMARTSITE_PLANS_URL}`;
}

/** Rewrites one parsed tool body in place of its refusal wording; returns null when it is not a plan refusal. */
export function withPlanRefusalWording(
  body: Record<string, unknown>,
  account?: RefusalAccount,
): Record<string, unknown> | null {
  const refused = Array.isArray(body.refused) ? body.refused : null;
  const isParcelRefusal =
    refused !== null &&
    refused.length > 0 &&
    refused.every((r) => asRecord(r)?.reason === "upgrade_required");
  const isGateRefusal = body.status === "upgrade_required";
  const isMapRefusal = body.mapPanelReason === "map_upgrade_required";
  if (!isParcelRefusal && !isGateRefusal && !isMapRefusal) return null;

  // The gate's own message is the sentence about what is needed; parcel and
  // map refusals carry none, so they fall back to the generic need.
  const need =
    isGateRefusal && body.reason === "studio_screens"
      ? "Checking a list of addresses needs Studio or Team."
      : isGateRefusal && typeof body.message === "string"
        ? body.message
        : isParcelRefusal
          ? PARCEL_READ_NEED
          : undefined;
  const sentence = planRefusalSentence(account, need);
  const out: Record<string, unknown> = {
    ...body,
    reasonDisplayText: sentence,
    plansUrl: SMARTSITE_PLANS_URL,
  };
  if (isParcelRefusal) {
    out.refused = refused.map((r) => ({
      ...(asRecord(r) as Record<string, unknown>),
      reasonDisplayText: sentence,
      plansUrl: SMARTSITE_PLANS_URL,
    }));
  }
  if (isMapRefusal) out.mapPanelNote = sentence;
  return out;
}

/** Applies {@link withPlanRefusalWording} to every JSON text part of a result. */
export function applyPlanRefusalWording<T extends ToolResult>(
  result: T,
  account?: RefusalAccount,
): T {
  let changed = false;
  const content = result.content.map((part) => {
    if (part.type !== "text" || typeof part.text !== "string") return part;
    let parsed: unknown;
    try {
      parsed = JSON.parse(part.text);
    } catch {
      return part;
    }
    const body = asRecord(parsed);
    const next = body ? withPlanRefusalWording(body, account) : null;
    if (!next) return part;
    changed = true;
    return { ...part, text: JSON.stringify(next) };
  });
  const structured = asRecord(result.structuredContent);
  const structuredNext = structured
    ? withPlanRefusalWording(structured, account)
    : null;
  if (structuredNext) changed = true;
  if (!changed) return result;
  return {
    ...result,
    content,
    ...(structuredNext ? { structuredContent: structuredNext } : {}),
  };
}
