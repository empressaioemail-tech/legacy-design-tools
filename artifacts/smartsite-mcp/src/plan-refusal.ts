/**
 * One wording for "you need credit for this" (Smart Site credits, Dec 6).
 *
 * There are no plans, so there is no plan notice. Every refusal that comes
 * from the ledger (a tool call, a screen, the map panel, a refused row in a
 * list) carries the same `reasonDisplayText`: one sentence that says what to
 * do (add a card, add credit, update the card, raise the cap) and the one link
 * where it is done. The model relays it as is.
 *
 *   You've used your free $10. Add a card and $10 of credit to keep going.
 *   https://smartsite.cloud/?account=credits
 */

import { SMARTSITE_CREDITS_URL } from "./entitlement.js";
import type { ToolResult } from "./tools-types.js";

/** Used when a refusal body carries no sentence of its own. */
const GENERIC_NEED = "Open this property's lookup first ($1, good for 30 days) to see it.";

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/** The full customer sentence for one refusal body. */
export function creditRefusalSentence(need: string | undefined): string {
  return `${need && need.trim() ? need.trim() : GENERIC_NEED} ${SMARTSITE_CREDITS_URL}`;
}

/** Rewrites one parsed tool body to carry the credit wording; null when it is not a credit refusal. */
export function withCreditRefusalWording(
  body: Record<string, unknown>,
): Record<string, unknown> | null {
  const refused = Array.isArray(body.refused) ? body.refused : null;
  const isParcelRefusal =
    refused !== null &&
    refused.length > 0 &&
    refused.every((r) => asRecord(r)?.reason === "credit_required");
  const isGateRefusal = body.status === "credit_required";
  const isMapRefusal = body.mapPanelReason === "map_credit_required";
  if (!isParcelRefusal && !isGateRefusal && !isMapRefusal) return null;

  const need = isGateRefusal && typeof body.message === "string" ? body.message : undefined;
  const sentence = creditRefusalSentence(need);
  const out: Record<string, unknown> = {
    ...body,
    reasonDisplayText: sentence,
    creditsUrl: SMARTSITE_CREDITS_URL,
  };
  if (isParcelRefusal) {
    out.refused = refused.map((r) => ({
      ...(asRecord(r) as Record<string, unknown>),
      reasonDisplayText: sentence,
      creditsUrl: SMARTSITE_CREDITS_URL,
    }));
  }
  if (isMapRefusal) out.mapPanelNote = sentence;
  return out;
}

/** Applies {@link withCreditRefusalWording} to every JSON text part of a result. */
export function applyCreditRefusalWording<T extends ToolResult>(result: T): T {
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
    const next = body ? withCreditRefusalWording(body) : null;
    if (!next) return part;
    changed = true;
    return { ...part, text: JSON.stringify(next) };
  });
  const structured = asRecord(result.structuredContent);
  const structuredNext = structured ? withCreditRefusalWording(structured) : null;
  if (structuredNext) changed = true;
  if (!changed) return result;
  return {
    ...result,
    content,
    ...(structuredNext ? { structuredContent: structuredNext } : {}),
  };
}
