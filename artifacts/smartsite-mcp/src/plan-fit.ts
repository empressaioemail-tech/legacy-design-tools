/**
 * The site a plan is checked against (plan-place.ts does the checking).
 *
 * Nick 12-29: setbacks are used and drawn by default, free. They come with the lot lines, street front edges and existing
 * buildings from the property record's plan-context read (cortex research/plan-context), which charges nothing. The paid full
 * read is never used or triggered here. When that read cannot be had, the lot lines from the free lookup are used and the
 * answer says so. No easement geometry is on the record, and flood is stated for the whole parcel.
 */

import { cortexFetch, type CortexClientConfig } from "./cortex-client.js";
import { lngLatToFrame } from "./placed-building.js";
import { checkPlacement, checkedWords, fitLine, type Building, type FitBasis, type Part, type PlanSite, type Pt } from "./plan-place.js";
import { parsePlanContext, type PlanContext, type SavedPlan } from "./plan-context.js";

export { within, type PlanSite } from "./plan-place.js";
export { lngLatToFrame };

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function ringOf(v: unknown): Pt[] | null {
  if (!Array.isArray(v)) return null;
  const out: Pt[] = [];
  for (const p of v.slice(0, 2000)) {
    const q = rec(p);
    const x = Array.isArray(p) ? p[0] : q?.x;
    const y = Array.isArray(p) ? p[1] : q?.y;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    out.push([x, y]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && out.length > 1 && first[0] === last[0] && first[1] === last[1]) out.pop();
  return out.length >= 3 ? out : null;
}

/** The free lookup's own flood word, when it names a special flood hazard zone. */
function floodWords(card: Record<string, unknown>): string | null {
  const overlays = Array.isArray(rec(card.draw)?.overlays) ? (rec(card.draw)!.overlays as unknown[]).map(rec) : [];
  const drawn = overlays.find((o) => o?.id === "flood" && o.sfha === true);
  if (drawn) return typeof drawn.label === "string" && drawn.label.trim() ? drawn.label.trim().slice(0, 120) : "Special Flood Hazard Area";
  const word = rec(card.values)?.flood;
  const m = typeof word === "string" ? /Zone\s+(A(?:E|H|O)?|VE?)\b/.exec(word) : null;
  return m ? `Zone ${m[1]}` : null;
}

/** The site from the plan-context read, else from the free lookup's lot lines. Null when there is no lot outline at all. */
export function siteFor(card: Record<string, unknown>, context: PlanContext | null, anchor: { lat: number; lon: number }): PlanSite | null {
  const toFt = (r: Pt[] | null | undefined) => (r ? ringOf(lngLatToFrame(anchor, r)) : null);
  const lot = toFt(context?.lot) ?? ringOf(rec(card.draw)?.ring);
  if (!lot) return null;
  const flood = floodWords(card);
  if (!context) return { lot, area: lot, basis: "lot_lines", lotLinesWhy: "not_read", buildings: [], buildingsKnown: false, fronts: [], flood };
  const envelope = context.envelope.state === "setbacks" ? toFt(context.envelope.ring) : null;
  const basis: FitBasis = envelope ? "setbacks" : context.envelope.state === "whole_lot" ? "whole_lot_no_setbacks_on_record" : "lot_lines";
  const buildings: Building[] = [];
  for (const b of context.buildings) {
    const ringFt = toFt(b.ring);
    if (ringFt) buildings.push({ id: b.id, ringFt });
  }
  return {
    lot,
    area: envelope ?? lot,
    basis,
    lotLinesWhy: basis === "lot_lines" ? "not_drawn" : null,
    buildings,
    buildingsKnown: context.buildingsState !== "unknown",
    fronts: context.frontEdges.map((e) => lngLatToFrame(anchor, e) as [Pt, Pt]),
    flood,
  };
}

export type PlanFit = { fits: boolean; checkedAgainst: FitBasis; outside: string[]; hits: string[]; flood: string | null; words: string };

export function checkFit(site: PlanSite, placed: Part[]): PlanFit {
  const r = checkPlacement(site, placed);
  return { fits: r.fits, checkedAgainst: site.basis, outside: r.outside, hits: r.hits, flood: site.flood, words: `${fitLine(site, r)} ${checkedWords(site)}` };
}

export type { SavedPlan };

/**
 * The free plan-context read for one parcel: setbacks envelope, street front edges, existing buildings and this account's saved
 * plan placement. It charges nothing. Null when it cannot be read (the caller then checks the lot lines only, and says so).
 */
export async function readPlanContext(
  config: CortexClientConfig,
  userId: string,
  parcelNodeId: string,
  deps: { fetchImpl?: typeof cortexFetch } = {},
): Promise<PlanContext | null> {
  const fetcher = deps.fetchImpl ?? cortexFetch;
  const res = await fetcher(config, "/api/property-explorer/v1/research/plan-context", { method: "POST", userId, body: JSON.stringify({ parcelNodeId }) });
  if (!res.ok) return null;
  return parsePlanContext(await res.json().catch(() => null));
}
