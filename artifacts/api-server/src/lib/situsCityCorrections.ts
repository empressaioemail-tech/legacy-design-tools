/**
 * Situs city spelling corrections (Nick, 2027-01-02).
 *
 * Some county appraisal rolls carry a misspelled situs city. The Bastrop CAD
 * roll reads "100 SWIFTWATER LOOP, BASTOP, TX 78602" for 48021:8702708, and the
 * card, the public parcel page and its URL all said "Bastop". The raw roll is
 * never edited: the city is corrected HERE, at cortex's read layer (the one-door
 * reader parse and the display situs composer), so every surface downstream
 * (the MCP card, find_parcel, the map) names the real place.
 *
 * Small and explicit on purpose. Every key was found in the 2026-12-29 parcel
 * sitemaps (the distinct city slugs of all 7 counties, checked against real
 * Texas place names) and spells a real place the same county also spells
 * correctly thousands of times. A city not listed passes through unchanged.
 *
 *   BASTOP           -> Bastrop           (Bastrop 48021)
 *   AUSITN           -> Austin            (Hays 48209)
 *   DRIPPING SPRIGNS -> Dripping Springs  (Hays 48209)
 *   NEIDERWALD       -> Niederwald        (Hays 48209)
 *   DRIPPING SPGS    -> Dripping Springs  (Travis 48453; abbreviation)
 *   PLUGERVILLE      -> Pflugerville      (Travis 48453)
 *   WESTLAKE HILLS   -> West Lake Hills   (Travis 48453)
 *
 * The same list lives in hauska-map
 * `apps/property-explorer/src/lib/situs-city-corrections.ts`. Keep them in step.
 */

export const SITUS_CITY_CORRECTIONS: Readonly<Record<string, string>> = Object.freeze({
  BASTOP: "Bastrop",
  AUSITN: "Austin",
  "DRIPPING SPRIGNS": "Dripping Springs",
  "DRIPPING SPGS": "Dripping Springs",
  NEIDERWALD: "Niederwald",
  PLUGERVILLE: "Pflugerville",
  "WESTLAKE HILLS": "West Lake Hills",
});

function key(city: string): string {
  return city.toUpperCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
}

/** The correction in the caller's own letter case: BASTOP -> BASTROP, Bastop -> Bastrop. */
function inCaseOf(src: string, fixed: string): string {
  const letters = src.replace(/[^A-Za-z]/g, "");
  if (letters && letters === letters.toUpperCase()) return fixed.toUpperCase();
  if (letters && letters === letters.toLowerCase()) return fixed.toLowerCase();
  return fixed;
}

/** The corrected city, or the input unchanged when it is not a known misspelling. */
export function correctSitusCity(city: string): string;
export function correctSitusCity(city: string | null | undefined): string | null | undefined;
export function correctSitusCity(city: string | null | undefined): string | null | undefined {
  if (typeof city !== "string") return city;
  const fixed = SITUS_CITY_CORRECTIONS[key(city)];
  if (!fixed) return city;
  const lead = /^\s*/.exec(city)![0];
  const trail = /\s*$/.exec(city)![0];
  return `${lead}${inCaseOf(city.trim(), fixed)}${trail}`;
}

/**
 * A composed situs line with its city segment corrected. Only a whole comma
 * segment after the street is read as a city (or one that runs straight into
 * the state, "BASTOP TX 78602"); the street is never touched, and every other
 * byte is returned as it came.
 */
export function correctSitusCityInLine(line: string): string;
export function correctSitusCityInLine(line: string | null | undefined): string | null | undefined;
export function correctSitusCityInLine(line: string | null | undefined): string | null | undefined {
  if (typeof line !== "string" || !line.includes(",")) return line;
  const segs = line.split(",");
  let changed = false;
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i]!;
    const whole = correctSitusCity(seg);
    if (whole !== seg) {
      segs[i] = whole;
      changed = true;
      continue;
    }
    const m = /^(\s*)(.+?)(\s+TX\b.*)$/i.exec(seg);
    if (m) {
      const city = correctSitusCity(m[2]!);
      if (city !== m[2]) {
        segs[i] = `${m[1]}${city}${m[3]}`;
        changed = true;
      }
    }
  }
  return changed ? segs.join(",") : line;
}
