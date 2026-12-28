/**
 * place_my_plan `ideas`: several buildings by their dimensions, each checked against this lot. Nothing is saved or placed.
 *
 * Unlike a single show, which answers for the spot drawn, an idea is tried at the middle of the area and then across a small
 * grid of spots, square to north and square to the area's longest side. An idea that fits says where (eastFt, northFt, turnDeg),
 * and the same values on show or place draw it there.
 *
 * Pure. No I/O.
 */

import { checkFit, type FitArea } from "./plan-fit.js";
import { attachmentRings, bbox, checkFootprint, sizeWords, type CheckedFootprint, type Footprint } from "./plan-footprint.js";
import { normalizeDeg, placeRing, type Pt } from "./placed-building.js";

export const MAX_IDEAS = 20;
export type PlanIdea = Footprint & { label: string };

const GRID = 10;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** The main walls and every attachment, in the plan frame. */
function planParts(fp: CheckedFootprint) {
  return [{ name: "building", ringFt: fp.ringFt }, ...attachmentRings(fp.ringFt, fp.attachments)];
}

/** Where the building's centre goes when no offset is given: the whole of it centred on the buildable area, else on the lot's centre. */
export function defaultCenter(fp: CheckedFootprint, area: FitArea | null, turnDeg: number): { x: number; y: number } {
  const all = bbox(placeRing(planParts(fp).flatMap((p) => p.ringFt), { x: 0, y: 0 }, turnDeg));
  const room = area && area.basis !== "lot_lines" ? bbox(area.ringFt) : null;
  const mid = room ? { x: (room.minX + room.maxX) / 2, y: (room.minY + room.maxY) / 2 } : { x: 0, y: 0 };
  return { x: mid.x - (all.minX + all.maxX) / 2, y: mid.y - (all.minY + all.maxY) / 2 };
}

/** The turn, between -45 and 45 degrees, that squares a building to the area's longest side. */
function squareTurn(area: FitArea): number {
  let best = 0;
  let angle = 0;
  area.ringFt.forEach((a, i) => {
    const b = area.ringFt[(i + 1) % area.ringFt.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > best) {
      best = len;
      angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    }
  });
  const t = ((angle % 90) + 90) % 90;
  return round1(t > 45 ? t - 90 : t);
}

type Spot = { eastFt: number; northFt: number; turnDeg: number };

function findSpot(fp: CheckedFootprint, area: FitArea): Spot | null {
  const square = squareTurn(area);
  const turns = [...new Set([0, 90, 180, -90, square, square + 90, square + 180, square - 90].map(normalizeDeg))];
  const parts = planParts(fp);
  const box = bbox(area.ringFt);
  for (const turnDeg of turns) {
    const mid = defaultCenter(fp, area, turnDeg);
    const offsets: Array<[number, number]> = [[0, 0]];
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        offsets.push([round1(box.minX + ((box.maxX - box.minX) * i) / GRID - mid.x), round1(box.minY + ((box.maxY - box.minY) * j) / GRID - mid.y)]);
      }
    }
    offsets.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
    for (const [eastFt, northFt] of offsets) {
      const center = { x: round1(mid.x + eastFt), y: round1(mid.y + northFt) };
      if (checkFit(area, parts.map((p) => ({ name: p.name, ringFt: placeRing(p.ringFt, center, turnDeg) }))).fits) return { eastFt, northFt, turnDeg };
    }
  }
  return null;
}

/** Why it does not fit: how much too wide or deep it is, turned its best way, measured square to the area's longest side. */
function missReason(fp: CheckedFootprint, area: FitArea): string {
  const square = squareTurn(area);
  const room = bbox(placeRing(area.ringFt, { x: 0, y: 0 }, -square));
  const plan = bbox(planParts(fp).flatMap((p) => p.ringFt));
  const size = [plan.maxX - plan.minX, plan.maxY - plan.minY] as const;
  const have = [room.maxX - room.minX, room.maxY - room.minY] as const;
  const over = ([w, d]: readonly [number, number]) => [w - have[0], d - have[1]] as const;
  const [a, b] = [over(size), over([size[1], size[0]])];
  const best = Math.max(...a) <= Math.max(...b) ? a : b;
  const name = area.basis === "setbacks" ? "the buildable area" : "the lot";
  const words = [best[0] > 0.1 ? `too wide by ${Math.ceil(best[0] - 0.1)} ft` : "", best[1] > 0.1 ? `too deep by ${Math.ceil(best[1] - 0.1)} ft` : ""].filter(Boolean);
  return words.length ? `${words.join(" and ")} for ${name}` : `its shape does not fit inside ${name} at any spot tried`;
}

export type IdeaResult =
  | ({ label: string; fits: true; size: string; reason: string } & Spot)
  | { label: string; fits: false; size: string; reason: string }
  | { label: string; fits: null; reason: string };

/** Every idea's answer: the ones that fit first, then the ones that do not, then any that could not be checked. */
export function checkIdeas(ideas: PlanIdea[], area: FitArea): IdeaResult[] {
  const out = ideas.map((idea, i): IdeaResult => {
    const label = (typeof idea?.label === "string" ? idea.label.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) : "") || `Idea ${i + 1}`;
    const checked = checkFootprint(idea);
    if (!checked.ok) return { label, fits: null, reason: checked.message };
    const size = sizeWords(checked.value.widthFt, checked.value.depthFt);
    const spot = findSpot(checked.value, area);
    return spot ? { label, fits: true, size, reason: "It fits.", ...spot } : { label, fits: false, size, reason: missReason(checked.value, area) };
  });
  const rank = (r: IdeaResult) => (r.fits === true ? 0 : r.fits === false ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}
