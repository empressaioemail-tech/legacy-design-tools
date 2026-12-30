/**
 * What no card page or share link ever serves (Nick): owner names and mailing addresses, appraisal and market values,
 * and sale prices. Applied to the data itself, so none of it reaches the page source, the plain text or a tool answer.
 */

import type { CardV2FactGroup } from "../property-card-v2-contract.js";

const WITHHELD_LABEL = /owner|mailing|apprais|assess|valuation|taxable|market value|land value|improvement value|sale|sold|price|deed/i;
const WITHHELD_TEXT = /\$\s*\d|\bowner|apprais|assessed|market value|sale price|sold for/i;

export function withoutWithheld(groups: CardV2FactGroup[]): CardV2FactGroup[] {
  return groups
    .filter((g) => !WITHHELD_LABEL.test(g.group))
    .map((g) => ({ group: g.group, rows: g.rows.filter((r) => !WITHHELD_LABEL.test(r.label) && !/\$\s*\d/.test(r.value ?? "")) }))
    .filter((g) => g.rows.length > 0);
}

/** The card's one-line summary, or "" when it speaks of an owner or an amount. */
export function safeSummary(summary: string): string {
  return WITHHELD_TEXT.test(summary) ? "" : summary;
}
