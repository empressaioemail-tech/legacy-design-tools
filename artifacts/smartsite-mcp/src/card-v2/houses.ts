/**
 * Card v2: "Place a house". A host with no AI (the Smart Site web card says so) has no one to call place_my_plan with a
 * footprint, so the card offers these sample houses. Smart Site's public card page lists them too and asks to sign in. Rectangles, width along the front, in feet. Pure: no DOM.
 */

import { viewOnly, type PropertyModel } from "./contract.js";

export type SampleHouse = {
  label: string;
  widthFt: number;
  depthFt: number;
  /** Floors; the width and depth are one floor. */
  stories: 1 | 2;
  /** Where to look for a spot (place_my_plan intent). Without one, the lot decides. */
  intent?: string;
};

export const SAMPLE_HOUSES: readonly SampleHouse[] = [
  { label: "ADU, 1,000 sq ft", widthFt: 32, depthFt: 32, stories: 1, intent: "behind the house" },
  { label: "Cottage, 1,400 sq ft", widthFt: 40, depthFt: 35, stories: 1 },
  { label: "Home, 1,800 sq ft", widthFt: 45, depthFt: 40, stories: 1 },
  { label: "Home, 2,400 sq ft", widthFt: 60, depthFt: 40, stories: 1 },
  { label: "Two-story home, 3,200 sq ft", widthFt: 40, depthFt: 40, stories: 2 },
];

export const houseSize = (h: SampleHouse) => `${h.widthFt} × ${h.depthFt} ft${h.stories === 2 ? " footprint, two stories" : ", one story"}`;

/** Floors of a plan on the lot, by its name: a kept or moved sample keeps its label. */
export const storiesOf = (label: string): number => SAMPLE_HOUSES.find((h) => h.label === label)?.stories ?? 1;

/** place_my_plan for one sample on the open parcel. "show" saves nothing: keeping it is the card's own Save. */
export const houseArgs = (parcelNodeId: string, h: SampleHouse): Record<string, unknown> => ({
  parcelNodeId,
  action: "show",
  label: h.label,
  footprint: { widthFt: h.widthFt, depthFt: h.depthFt, source: "dimensions" },
  ...(h.intent ? { intent: h.intent } : {}),
});

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** In an AI chat the sheet also says a size can be asked for in words (place_my_plan takes any footprint). */
export const HOUSES_ASK_AI = "Or tell your AI the size you have in mind.";

/** The sheet's body. busy: the index being placed. signIn: the signed-out card's sign-in prompt. askAi: an AI chat. */
export function housesBody(busy: number | null, note: string | null, signIn = "", askAi = false): string {
  const rows = SAMPLE_HOUSES.map(
    (h, i) =>
      `<li><button type="button" class="pe-btn pl-idea" data-variant="bare" data-act="house-pick" data-i="${i}"${busy === null ? "" : " disabled"}><b>${esc(h.label)}</b><span>${esc(busy === i ? "Placing…" : houseSize(h))}</span></button></li>`,
  ).join("");
  return `<div class="cs-pad pl"><p class="pl-sub">Pick one to see if it fits on this lot. Then drag it, turn it and keep it.${askAi ? " " + HOUSES_ASK_AI : ""}</p>${signIn}${note ? `<p class="pl-fit" data-fits="false" role="alert">${esc(note)}</p>` : ""}<ul class="pl-ideas">${rows}</ul></div>`;
}

/**
 * Whether the card offers to place a building on this lot (the lot bar's Plan button): a lot on the map, in an AI chat,
 * the signed-in web card, or Smart Site's own public parcel page (signed out: the sheet asks to sign in). Never a shared
 * card link or an envelope, which are view only.
 */
export function planOffered(m: Pick<PropertyModel, "channel" | "hostPage" | "link" | "account"> & { parcel: { center: unknown } }): boolean {
  if (m.parcel.center === null) return false;
  return m.hostPage ? !m.link : m.account.signedIn && !viewOnly(m.channel);
}

/**
 * The lot bar's first button, "Plan", the same look as the place_my_plan card's. With a plan on the lot it opens the
 * plan's panel; with none it opens "Place a house" (pick a starter; it is placed with place_my_plan). Empty when neither.
 */
export function railPlanButton(hasPlan: boolean, offered: boolean, sheet: string | null, icon: string): string {
  if (!hasPlan && !offered) return "";
  const act = hasPlan ? "plan" : "houses";
  const pressed = hasPlan ? sheet === "plan" : sheet === "houses";
  return `<button type="button" class="pe-btn v2-rail-slot" data-variant="bare" data-act="${act}" aria-pressed="${pressed}"${hasPlan ? "" : ' title="Place a building on this lot"'}><span class="v2-rail-ico">${icon}</span><span>Plan</span></button>`;
}
