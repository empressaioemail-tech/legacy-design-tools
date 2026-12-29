/**
 * What the property card needs to show a plan on the lot: the site it is checked against, the plan's parts in its own frame
 * (front south) and the spot it starts at. The card re-runs plan-place.ts on these as the footprint is dragged; nothing here
 * needs the server again. Pure.
 */

import type { SavedPlan } from "./plan-context.js";
import { attachmentRings } from "./plan-footprint.js";
import type { Part, PlanSite, Pt } from "./plan-place.js";

export type PlanViewPart = Part & { label: string };
export type PlanViewIdea = { label: string; size: string; fits: boolean | null; reason: string; plan: SavedPlan | null; parts: PlanViewPart[] };

export type PlanView = {
  v: 1;
  parcelId: string;
  anchor: { lat: number; lon: number };
  status: "to_confirm" | "placed" | "ideas";
  site: PlanSite;
  plan: SavedPlan | null;
  parts: PlanViewPart[];
  /** True when this spot is already kept. */
  kept: boolean;
  ideas?: PlanViewIdea[];
  /** The ranked places the plan was looked for, the drawn one first. */
  candidates?: PlanViewCandidate[];
};

export type PlanViewCandidate = { eastFt: number; northFt: number; turnDeg: number; reason: string; slopePct: number | null };

const rect = (w: number, d: number): Pt[] => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];

/** The main walls and every porch or patio, in the plan's own frame. */
export function viewParts(plan: Pick<SavedPlan, "widthFt" | "depthFt" | "outline" | "attachments">): PlanViewPart[] {
  const main = plan.outline ?? rect(plan.widthFt, plan.depthFt);
  return [{ name: "building", label: "building", ringFt: main }, ...attachmentRings(main, plan.attachments).map(({ name, label, ringFt }) => ({ name, label, ringFt }))];
}
