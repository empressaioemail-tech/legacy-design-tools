/**
 * Card v2: "Place a house". A host with no AI (the Smart Site web card says so) has no one to call place_my_plan with a
 * footprint, so the card offers these sample houses. Smart Site's public card page lists them too and asks to sign in. Rectangles, width along the front, in feet. Pure: no DOM.
 */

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

/** The sheet's body. busy: the index being placed. signIn: the signed-out card's sign-in prompt. */
export function housesBody(busy: number | null, note: string | null, signIn = ""): string {
  const rows = SAMPLE_HOUSES.map(
    (h, i) =>
      `<li><button type="button" class="pe-btn pl-idea" data-variant="bare" data-act="house-pick" data-i="${i}"${busy === null ? "" : " disabled"}><b>${esc(h.label)}</b><span>${esc(busy === i ? "Placing…" : houseSize(h))}</span></button></li>`,
  ).join("");
  return `<div class="cs-pad pl"><p class="pl-sub">Pick one to see if it fits on this lot. Then drag it, turn it and keep it.</p>${signIn}${note ? `<p class="pl-fit" data-fits="false" role="alert">${esc(note)}</p>` : ""}<ul class="pl-ideas">${rows}</ul></div>`;
}
