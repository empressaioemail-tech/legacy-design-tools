/**
 * place_my_plan `ideas`: several buildings by their dimensions, each checked against this lot. Nothing is saved or placed.
 *
 * Each idea gets the same starting spot a single show would (plan-place.ts findSpot): clear of existing buildings, inside the
 * setbacks, facing the street. An idea that fits says where (eastFt, northFt, turnDeg), and the same values on show or place
 * draw it there.
 *
 * Pure. No I/O.
 */

import { attachmentRings, checkFootprint, sizeWords, type CheckedFootprint, type Footprint } from "./plan-footprint.js";
import { bounds, findSpot, noSpotSentence, placeRing, squareTurn, streetTurn, type Part, type PlanSite } from "./plan-place.js";

export const MAX_IDEAS = 20;
export type PlanIdea = Footprint & { label: string };

/** The main walls and every attachment, in the plan frame. */
export function planParts(fp: Pick<CheckedFootprint, "ringFt" | "attachments">): Part[] {
  return [{ name: "building", ringFt: fp.ringFt }, ...attachmentRings(fp.ringFt, fp.attachments).map(({ name, ringFt }) => ({ name, ringFt }))];
}

/** Why it does not fit: how much too wide or deep it is, turned its best way; else the one-sentence reason. */
function missReason(fp: CheckedFootprint, site: PlanSite): string {
  const square = streetTurn(site) ?? squareTurn(site.area);
  const room = bounds(placeRing(site.area, { x: 0, y: 0 }, -square));
  const plan = bounds(planParts(fp).flatMap((p) => p.ringFt));
  const size = [plan.maxX - plan.minX, plan.maxY - plan.minY] as const;
  const have = [room.maxX - room.minX, room.maxY - room.minY] as const;
  const over = ([w, d]: readonly [number, number]) => [w - have[0], d - have[1]] as const;
  const [a, b] = [over(size), over([size[1], size[0]])];
  const best = Math.max(...a) <= Math.max(...b) ? a : b;
  const name = site.basis === "setbacks" ? "the buildable area" : "the lot";
  const words = [best[0] > 0.1 ? `too wide by ${Math.ceil(best[0] - 0.1)} ft` : "", best[1] > 0.1 ? `too deep by ${Math.ceil(best[1] - 0.1)} ft` : ""].filter(Boolean);
  return words.length ? `${words.join(" and ")} for ${name}` : noSpotSentence(site, fp.widthFt, fp.depthFt, fp.attachments.length > 0);
}

export type IdeaResult =
  | { label: string; fits: true; size: string; reason: string; eastFt: number; northFt: number; turnDeg: number }
  | { label: string; fits: false; size: string; reason: string }
  | { label: string; fits: null; reason: string };

/** Every idea's answer: the ones that fit first, then the ones that do not, then any that could not be checked. */
export function checkIdeas(ideas: PlanIdea[], site: PlanSite): IdeaResult[] {
  const out = ideas.map((idea, i): IdeaResult => {
    const label = (typeof idea?.label === "string" ? idea.label.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) : "") || `Idea ${i + 1}`;
    const checked = checkFootprint(idea);
    if (!checked.ok) return { label, fits: null, reason: checked.message };
    const size = sizeWords(checked.value.widthFt, checked.value.depthFt);
    const spot = findSpot(site, planParts(checked.value));
    return spot.fits
      ? { label, fits: true, size, reason: "It fits.", eastFt: spot.center.x, northFt: spot.center.y, turnDeg: spot.turnDeg }
      : { label, fits: false, size, reason: missReason(checked.value, site) };
  });
  const rank = (r: IdeaResult) => (r.fits === true ? 0 : r.fits === false ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}
