/**
 * The Flood and Drainage study's headline numbers, in words the AI can answer from ("what is the suggested floor
 * height?") without opening the PDF. Every figure is the study's own (wow.stormFrames for the 10 and 100 year
 * storms, reportExtras.floor), printed the way the report's table prints it: depth and floor to the tenth of a foot,
 * area to the square foot, the floor in ft NAVD88. A figure the study does not hold is said to be not on record.
 * Nothing is estimated or derived here.
 */

type Json = Record<string, unknown>;

const rec = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The datum the engine's report prints the floor elevation in. */
export const FLOOD_FLOOR_DATUM = "NAVD88";

/**
 * Two or three lines, or null when there is no study figure at all to give. Accepts the engine's study payload
 * (`{data:{study}}`, `{study}` or the study itself).
 */
export function floodHeadlineLines(payload: unknown): string[] | null {
  const top = rec(payload);
  const inner = rec(rec(top.data).study ?? top.study);
  const study = Object.keys(inner).length > 0 ? inner : top;
  const frames = rec(study.wow).stormFrames;
  const list = (Array.isArray(frames) ? frames : []).map(rec);
  const storms = [10, 100].map((years) => {
    const f = list.find((x) => x.returnPeriodYears === years) ?? {};
    return { years, depthFt: num(f.deepestWaterFeet), areaSqFt: num(f.pondedAreaSqFt) };
  });
  const floorFt = num(rec(rec(study.reportExtras).floor).suggestedFt);
  if (floorFt === null && storms.every((s) => s.depthFt === null && s.areaSqFt === null)) return null;

  const storm = (s: (typeof storms)[number]) => {
    const depth = s.depthFt === null ? "not on record" : `${s.depthFt.toFixed(1)} ft`;
    const area = s.areaSqFt === null ? "not on record" : `${Math.round(s.areaSqFt).toLocaleString("en-US")} sq ft`;
    return `${s.years}-year storm: max water depth on the lot ${depth}, standing-water area ${area}.`;
  };
  return [
    ...storms.map(storm),
    floorFt === null
      ? "Suggested minimum floor elevation: not on record."
      : `Suggested minimum floor elevation: ${floorFt.toFixed(1)} ft ${FLOOD_FLOOR_DATUM}.`,
  ];
}
