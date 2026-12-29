/**
 * Card v2: a plan on the lot (place_my_plan). The view the server sends, and what moving and turning it does, checked here with
 * the same geometry the server used (plan-place.ts): no server round trip. Pure: no DOM.
 */
import type { SavedPlan } from "../plan-context.js";
import { frameToLngLat, lngLatToFrame } from "../placed-building.js";
import {
  checkedWords, checkPlacement, findSpot, fitLine, noSpotSentence, normalizeDeg, PLAN_FIT_NOT_ALLOWED, placeParts, planChecks, streetTurn,
  type Part, type Placement, type PlanSite, type Pt,
} from "../plan-place.js";
import type { PlanView, PlanViewCandidate, PlanViewIdea, PlanViewPart } from "../plan-view.js";

export { PLAN_FIT_NOT_ALLOWED, lngLatToFrame, frameToLngLat };
export type { PlanView, PlanViewIdea, Pt };

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ring = (v: unknown): v is Pt[] => Array.isArray(v) && v.length >= 3 && v.every((p) => Array.isArray(p) && fin(p[0]) && fin(p[1]));

function parts(v: unknown): PlanViewPart[] {
  return (Array.isArray(v) ? v : [])
    .map(rec)
    .filter((p): p is Rec => p !== null && ring(p.ringFt) && typeof p.name === "string")
    .map((p) => ({ name: p.name as string, label: typeof p.label === "string" ? p.label : (p.name as string), ringFt: p.ringFt as Pt[] }));
}

function saved(v: unknown): SavedPlan | null {
  const r = rec(v);
  return r && fin(r.eastFt) && fin(r.northFt) && fin(r.turnDeg) && fin(r.widthFt) && fin(r.depthFt) && typeof r.label === "string" ? (r as unknown as SavedPlan) : null;
}

export function parsePlanView(v: unknown): PlanView | null {
  const r = rec(v);
  const site = rec(r?.site);
  const anchor = rec(r?.anchor);
  if (!r || r.v !== 1 || !site || !anchor || !fin(anchor.lat) || !fin(anchor.lon) || !ring(site.lot) || !ring(site.area)) return null;
  const buildings = (Array.isArray(site.buildings) ? site.buildings : []).map(rec).filter((b): b is Rec => b !== null && ring(b.ringFt));
  const fronts = (Array.isArray(site.fronts) ? site.fronts : []).filter(
    (e): e is [Pt, Pt] => Array.isArray(e) && e.length === 2 && e.every((p) => Array.isArray(p) && fin(p[0]) && fin(p[1])),
  );
  const ideas = Array.isArray(r.ideas)
    ? r.ideas.map(rec).filter((i): i is Rec => i !== null).map((i): PlanViewIdea => ({
        label: String(i.label ?? ""),
        size: String(i.size ?? ""),
        fits: typeof i.fits === "boolean" ? i.fits : null,
        reason: String(i.reason ?? ""),
        plan: saved(i.plan),
        parts: parts(i.parts),
      }))
    : undefined;
  const lines = (v: unknown): Pt[][] => (Array.isArray(v) ? v.filter((l): l is Pt[] => Array.isArray(l) && l.length >= 2 && l.every((p) => Array.isArray(p) && fin(p[0]) && fin(p[1]))) : []);
  const pl = rec(site.pipeline);
  const ea = rec(site.easements);
  const candidates = (Array.isArray(r.candidates) ? r.candidates : [])
    .map(rec)
    .filter((c): c is Rec => c !== null && fin(c.eastFt) && fin(c.northFt) && fin(c.turnDeg))
    .slice(0, 3)
    .map((c): PlanViewCandidate => ({
      eastFt: c.eastFt as number,
      northFt: c.northFt as number,
      turnDeg: c.turnDeg as number,
      reason: typeof c.reason === "string" ? c.reason : "",
      slopePct: fin(c.slopePct) ? c.slopePct : null,
    }));
  return {
    v: 1,
    parcelId: String(r.parcelId ?? ""),
    anchor: { lat: anchor.lat, lon: anchor.lon },
    status: r.status === "placed" || r.status === "ideas" ? r.status : "to_confirm",
    site: {
      lot: site.lot as Pt[],
      area: site.area as Pt[],
      basis: site.basis === "setbacks" || site.basis === "whole_lot_no_setbacks_on_record" ? site.basis : "lot_lines",
      lotLinesWhy: site.lotLinesWhy === "not_drawn" || site.lotLinesWhy === "not_read" ? site.lotLinesWhy : null,
      buildings: buildings.map((b) => ({ id: String(b.id ?? "building"), ringFt: b.ringFt as Pt[] })),
      buildingsKnown: site.buildingsKnown === true,
      fronts,
      flood: typeof site.flood === "string" ? site.flood : null,
      floodRings: lines(site.floodRings),
      setbackWords: typeof site.setbackWords === "string" ? site.setbackWords : null,
      easements: ea && (ea.state === "on_record" || ea.state === "none_on_record" || ea.state === "unknown") ? { state: ea.state, count: fin(ea.count) ? ea.count : 0 } : null,
      pipeline:
        pl && (pl.state === "near" || pl.state === "none" || pl.state === "unknown")
          ? { state: pl.state, nearestFt: fin(pl.nearestFt) ? pl.nearestFt : null, searchFt: fin(pl.searchFt) ? pl.searchFt : null, lines: lines(pl.lines) }
          : null,
    },
    plan: saved(r.plan),
    parts: parts(r.parts),
    kept: r.kept === true,
    ...(ideas ? { ideas } : {}),
    ...(candidates.length ? { candidates } : {}),
  };
}

export type Spot = { eastFt: number; northFt: number; turnDeg: number };

export type PlanState = {
  view: PlanView;
  plan: SavedPlan;
  parts: PlanViewPart[];
  /** Where the plan is now. */
  spot: Spot;
  /** Where it was sent; "Put it back" returns here. */
  start: Spot;
  kept: boolean;
  /** True once the person has moved or turned it. */
  moved: boolean;
};

export function planState(view: PlanView, idea?: PlanViewIdea): PlanState | null {
  const plan = idea?.plan ?? view.plan;
  const list = idea ? idea.parts : view.parts;
  if (!plan || !list.length) return null;
  const spot = { eastFt: plan.eastFt, northFt: plan.northFt, turnDeg: plan.turnDeg };
  return { view, plan, parts: list, spot, start: { ...spot }, kept: view.kept, moved: false };
}

const tenth = (n: number) => Math.round(n * 10) / 10;

/** The same plan at another spot: a new state, so a move is never kept until it is saved. */
export function moveTo(s: PlanState, next: Partial<Spot>): PlanState {
  const spot = { eastFt: tenth(next.eastFt ?? s.spot.eastFt), northFt: tenth(next.northFt ?? s.spot.northFt), turnDeg: normalizeDeg(next.turnDeg ?? s.spot.turnDeg) };
  const same = spot.eastFt === s.spot.eastFt && spot.northFt === s.spot.northFt && spot.turnDeg === s.spot.turnDeg;
  return same ? s : { ...s, spot, kept: false, moved: true };
}

/** Front to the street, keeping the spot; null when no street front is on record. */
export function faceStreet(s: PlanState): PlanState | null {
  const turn = streetTurn(s.view.site);
  return turn === null ? null : moveTo(s, { turnDeg: turn });
}

export const placedParts = (s: PlanState): Part[] => placeParts(s.parts, { x: s.spot.eastFt, y: s.spot.northFt }, s.spot.turnDeg);

export type PlanCheck = Placement & {
  /** "It fits..." or "It does not fit...: why". */
  line: string;
  /** What was checked, and what was not. */
  checked: string;
};

export function checkState(s: PlanState): PlanCheck {
  const site: PlanSite = s.view.site;
  const r = checkPlacement(site, placedParts(s));
  // A starting spot that does not fit because nothing does says so in one sentence.
  const none = !r.fits && !s.moved && !findSpot(site, s.parts).fits;
  // The slope is known only at the ranked spots; anywhere else it is not checked here.
  const here = s.view.candidates?.find((c) => c.eastFt === s.spot.eastFt && c.northFt === s.spot.northFt && c.turnDeg === s.spot.turnDeg);
  const checked = checkedWords(site, planChecks(site, placedParts(s), here?.slopePct ?? null));
  return { ...r, line: none ? noSpotSentence(site, s.plan.widthFt, s.plan.depthFt, s.plan.attachments.length > 0) : fitLine(site, r), checked };
}

/** The save_property / keep_plan argument for where it is now. */
export const planArg = (s: PlanState): SavedPlan => ({ ...s.plan, ...s.spot, anchor: s.view.anchor });

/** What the AI is told when the person lets go. */
export function contextText(s: PlanState, c: PlanCheck): string {
  return (
    `On the property card for ${s.view.parcelId}, the user put ${s.plan.label} at eastFt ${s.spot.eastFt}, northFt ${s.spot.northFt} (from the middle of the lot), turnDeg ${s.spot.turnDeg}. ` +
    `${c.line} ${c.checked} ${PLAN_FIT_NOT_ALLOWED} ` +
    (s.kept ? "It is kept on the property." : `It is not kept yet: if they ask to keep it, call save_property with plan = ${JSON.stringify(planArg(s))}.`)
  );
}
