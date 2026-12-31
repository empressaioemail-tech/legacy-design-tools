/**
 * The flood study's figures as separate statements: what FEMA maps, what the rain study finds, and what the study's
 * concern rating rests on. The engine rates a lot "High" for FEMA floodplain OR for 1 ft of standing water in a 100-year
 * storm, so a Zone X lot can be "High" (Grok QA 12-30, 305 Hoffman Rd). The rating is never passed on without its basis.
 * Nothing is computed here beyond words: every figure is the study's own.
 */

export type FloodReading = {
  fema: string;
  rainStudy: string | null;
  rating: string | null;
  howToSay: string;
};

export const FLOOD_READING_GUIDANCE =
  "Give what FEMA maps and what the rain study finds as two separate statements. Never call this lot a High or Medium flood concern without saying what that rating comes from.";

/** The engine's own threshold for a Medium rating from a nearby FEMA high-risk area. */
const NEAR_SFHA_FT = 500;

type Json = Record<string, unknown>;
const rec = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const feet = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** Null when the study carries neither FEMA nor storm figures. */
export function floodReadingOf(study: unknown): FloodReading | null {
  const s = rec(rec(rec(study).data).study ?? study);
  const extras = rec(s.reportExtras);
  const fema = rec(extras.fema);
  const frames = rec(s.wow).stormFrames;
  const storms = (Array.isArray(frames) ? frames : []).map(rec);
  if (!Object.keys(fema).length && !storms.length) return null;

  const zones = (Array.isArray(fema.zones) ? fema.zones : []).map(rec).filter((z) => typeof z.zone === "string" && z.zone);
  const inSfha = fema.inSfha === true;
  const second = num(fema.secondPctSharePct) ?? 0;
  const nearest = rec(fema.nearest);
  const nearestFt = nearest.state === "read" ? num(nearest.ft) : null;
  const names = (list: Json[]) => [...new Set(list.map((z) => String(z.zone)))].join(" and ");

  let femaLine: string;
  if (inSfha) {
    const high = names(zones.filter((z) => z.sfha === true));
    femaLine = `FEMA: part of the lot is in the mapped high-risk floodplain${high ? ` (Zone ${high})` : ""}.`;
  } else if (zones.length) {
    femaLine = `FEMA: Zone ${names(zones)}, outside the mapped high-risk floodplain.`;
    if (second > 0) femaLine += ` ${Math.max(1, Math.round(second))}% of the lot is in the 0.2% annual-chance (500-year) zone.`;
    if (nearestFt !== null && nearestFt > 0) femaLine += ` The nearest high-risk zone is about ${Math.round(nearestFt).toLocaleString("en-US")} ft away.`;
  } else {
    femaLine = "FEMA: the flood zone for this lot is not on record in the study.";
  }

  const deepest = (years: number) => num(storms.find((f) => f.returnPeriodYears === years)?.deepestWaterFeet);
  const d100 = deepest(100);
  const d10 = deepest(10);
  let rain: string | null = null;
  if (d100 !== null) {
    rain =
      d100 > 0
        ? `Rain study: up to ${feet(d100)} ft of standing water on the lot in a 100-year storm${d10 !== null && d10 > 0 ? ` (${feet(d10)} ft in a 10-year storm)` : ""}.`
        : "Rain study: no standing water on the lot in a 100-year storm.";
  }

  const level = rec(extras.concern).level;
  let rating: string | null = null;
  if (level === "High" || level === "Medium") {
    const basis = inSfha
      ? "the FEMA high-risk floodplain on the lot"
      : level === "Medium" && second > 0
        ? "the FEMA 0.2% annual-chance zone on the lot"
        : level === "Medium" && nearestFt !== null && nearestFt <= NEAR_SFHA_FT
          ? `a FEMA high-risk zone within ${NEAR_SFHA_FT} ft`
          : "the rain study (standing water after heavy rain), not from a FEMA floodplain";
    rating = `The study's "${level}" flood concern rating comes from ${basis}.`;
  } else if (level === "Low") {
    rating = 'The study rates flood concern "Low".';
  }

  return { fema: femaLine, rainStudy: rain, rating, howToSay: FLOOD_READING_GUIDANCE };
}
