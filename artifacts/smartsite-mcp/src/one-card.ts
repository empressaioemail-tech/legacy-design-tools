/**
 * One property card (Nick 12-27: "one card + keep the list"). With property card v2 on, open_property is the only card for
 * one property: find_parcel and get_smart_site answer in text. The list tools draw the card's list view, and place_my_plan draws
 * the same card as open_property with the plan on it (tools.ts). get_smart_site's side-by-side compare lives on as
 * compare_parcels, which runs get_smart_site itself. With the flag off nothing here applies.
 */

import type { SmartsiteToolName } from "./constants.js";
import { SMARTSITE_VOICE_LINE } from "./voice.js";

export const ONE_CARD_TEXT_TOOLS: readonly SmartsiteToolName[] = ["find_parcel", "get_smart_site"];

/** Also the name of a starter prompt (prompts.ts) that asks for exactly this; tools and prompts are separate lists. */
export const COMPARE_TOOL = {
  name: "compare_parcels",
  title: "Compare properties",
  description:
    SMARTSITE_VOICE_LINE +
    " Use when the user wants two or more properties compared side by side; the card lists them with zoning, flood zone and lot size. Give parcelNodeIds (from find_parcel or a list). " +
    "This is get_smart_site's read of the same list: the same facts, limits and charge (the full read uses the account's credits once per property per 30 days; reading it again within 30 days is free). " +
    "depth is as on get_smart_site: left out, a short list gets the full read and a long one the short read. To look at one property, use open_property.",
} as const;

export const TEXT_ONLY_VOICE_LINE =
  "Answer as Smart Site in one to three plain sentences from the facts in this result. This result draws no card; when the user wants to see one property, open its property card. Say 'not on record' for any gap (or 'not available yet' when it has not been read) and never estimate a figure the result does not give. Do not add notes about Smart Site's data, coverage or product, and no recommendation or 'things to consider' lists unless the user asks. Never offer, suggest or ask about the full read or any other read that uses credits; the user asks for it.";

export const TEXT_ONLY_CARD_CONTRACT =
  "Card contract: this result is text only and draws no card. To show one property, open its property card.";

/* The two constants above ride in results, where customer-payload drops text holding a code-like word such as a tool name. */

/** The catalog's words about the old card, and what each says instead. */
const DESCRIPTION_SWAPS: Partial<Record<SmartsiteToolName, ReadonlyArray<readonly [string, string]>>> = {
  find_parcel: [
    [
      "Use when the user names an address, a parcel id, a street, or a radius around a place; returns the property's zoning, land use, flood and setbacks with a map card.",
      "Use to pick among candidates or to get a parcel id from an address, a street, or a radius around a place; answers in text. To show one property, use open_property.",
    ],
  ],
  get_smart_site: [
    [
      ", including comparing several at once at the full read (depth \"node\"; the card shows them side by side as a grid).",
      ". Answers in text; to compare two or more side by side use compare_parcels, and to show one property use open_property.",
    ],
  ],
};

export function textOnlyDescription(name: SmartsiteToolName, description: string): string {
  let out = description.replace(SMARTSITE_VOICE_LINE, TEXT_ONLY_VOICE_LINE);
  for (const [from, to] of DESCRIPTION_SWAPS[name] ?? []) out = out.replace(from, to);
  return out;
}

/** A result body with no card behind it: says so, and carries the text-only guidance. */
export function textOnlyResultText(text: string): string {
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    return JSON.stringify({ answerGuidance: TEXT_ONLY_VOICE_LINE, ...data, cardContract: "none", cardContractText: TEXT_ONLY_CARD_CONTRACT });
  } catch {
    return `${text.trim()}\n\n${TEXT_ONLY_CARD_CONTRACT}`;
  }
}
