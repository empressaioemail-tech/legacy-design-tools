/**
 * Dependency-free address normalization for the F4d authoritative
 * address->parcel resolver.
 *
 * Extracted from `txgioAddressResolve.ts` (which is db-backed) so the
 * pure string logic can be unit-tested without pulling in `@workspace/db`
 * — the same pattern `ptadLandUse` uses to stay importable by the
 * offline bake. The db-backed resolver re-exports `normalizeStreetLine`
 * so existing import sites keep working.
 *
 * The job: fold a typed address to the canonical `"{number} {street}"`
 * token stream the appraisal situs / StratMap `full_addr` stores use, so
 * a string match is robust to case, punctuation, street-type spelling
 * (Lane<->LN), directionals, and a trailing city/state/zip or unit.
 */

/** USPS street-type synonyms -> canonical abbreviation (uppercase). */
export const STREET_TYPE_ABBR: Record<string, string> = {
  ALLEY: "ALY",
  ALY: "ALY",
  AVENUE: "AVE",
  AVE: "AVE",
  AV: "AVE",
  BOULEVARD: "BLVD",
  BLVD: "BLVD",
  BEND: "BND",
  BND: "BND",
  CIRCLE: "CIR",
  CIR: "CIR",
  COURT: "CT",
  CT: "CT",
  COVE: "CV",
  CV: "CV",
  CROSSING: "XING",
  XING: "XING",
  DRIVE: "DR",
  DR: "DR",
  EXPRESSWAY: "EXPY",
  EXPY: "EXPY",
  HIGHWAY: "HWY",
  HWY: "HWY",
  HOLLOW: "HOLW",
  HOLW: "HOLW",
  LANE: "LN",
  LN: "LN",
  LOOP: "LOOP",
  PARKWAY: "PKWY",
  PKWY: "PKWY",
  PASS: "PASS",
  PATH: "PATH",
  PLACE: "PL",
  PL: "PL",
  PLAZA: "PLZ",
  PLZ: "PLZ",
  POINT: "PT",
  PT: "PT",
  RIDGE: "RDG",
  RDG: "RDG",
  ROAD: "RD",
  RD: "RD",
  ROW: "ROW",
  RUN: "RUN",
  SQUARE: "SQ",
  SQ: "SQ",
  STREET: "ST",
  ST: "ST",
  TERRACE: "TER",
  TER: "TER",
  TRACE: "TRCE",
  TRCE: "TRCE",
  TRAIL: "TRL",
  TRL: "TRL",
  TURNPIKE: "TPKE",
  TPKE: "TPKE",
  WAY: "WAY",
};

/** Directional synonyms -> canonical abbreviation. */
export const DIRECTIONAL_ABBR: Record<string, string> = {
  NORTH: "N",
  N: "N",
  SOUTH: "S",
  S: "S",
  EAST: "E",
  E: "E",
  WEST: "W",
  W: "W",
  NORTHEAST: "NE",
  NE: "NE",
  NORTHWEST: "NW",
  NW: "NW",
  SOUTHEAST: "SE",
  SE: "SE",
  SOUTHWEST: "SW",
  SW: "SW",
};

/** Secondary-unit designators — everything from here on is a unit. */
const UNIT_DESIGNATORS = new Set([
  "APT",
  "APARTMENT",
  "UNIT",
  "STE",
  "SUITE",
  "BLDG",
  "BUILDING",
  "FL",
  "FLOOR",
  "RM",
  "ROOM",
  "SPC",
  "SPACE",
  "TRLR",
  "LOT",
  "#",
]);

/**
 * Measured `upper(situs_address)` spellings on `txgio_parcel` (read-only
 * store counts). Queries keep the typed/stored spelling as the primary key
 * and add alias keys only — {@link buildNormalizedStreetSql} unchanged (no
 * reindex). Bare `HWY <n>` is left alone (especially Burnet).
 */
export const MEASURED_ROLL_HIGHWAY_FORMS = {
  hays: {
    INTERSTATE: 9,
    "IH n": 669,
    "I-n": 0,
    "US HIGHWAY": 0,
    "US HWY": 7,
    "US n": 529,
    "STATE HWY": 1,
    "SH n": 210,
    "HWY n": 152,
  },
  travis: {
    INTERSTATE: 782,
    "IH n": 124,
    "I-n": 7,
    "US HIGHWAY": 102,
    "US HWY": 40,
    "US n": 28,
    "STATE HWY": 21,
    "SH n": 14,
    "HWY n": 167,
  },
  burnet: {
    INTERSTATE: 0,
    "IH n": 0,
    "I-n": 0,
    "US HIGHWAY": 0,
    "US HWY": 7,
    "US n": 32,
    "STATE HWY": 2,
    "SH n": 56,
    "HWY n": 1425,
  },
} as const;

/** Travis situs also uses `INTERSTATE HY n` and `INTERSTATE HWY n` (S04b). */
export const TRAVIS_INTERSTATE_ROLL_VARIANTS = ["INTERSTATE HY n", "INTERSTATE HWY n"] as const;

function isHighwayRouteNumber(token: string): boolean {
  // Cap at four digits so a trailing state+ZIP (`TX 78610`) is never a route.
  return /^\d{1,4}[A-Z]?$/.test(token);
}

function isStreetSuffixToken(token: string): boolean {
  const canonical = STREET_TYPE_ABBR[token] ?? token;
  return STREET_TYPE_SUFFIXES.has(canonical);
}

/**
 * Extra QUERY alias keys only — never applied to the primary street line
 * (stored situs keeps its own spelling). Preserves "Interstate Dr".
 */
export function canonicalizeHighwayTokens(tokens: string[]): string[] {
  if (tokens.length === 0) return tokens;
  const out: string[] = [tokens[0]!];
  let i = 1;
  while (i < tokens.length) {
    const t = tokens[i]!;
    const n1 = tokens[i + 1];
    const n2 = tokens[i + 2];
    const n3 = tokens[i + 3];

    if (t === "INTERSTATE") {
      if (n1 && isStreetSuffixToken(n1) && !isHighwayRouteNumber(n1)) {
        out.push(t);
        i += 1;
        continue;
      }
      let j = i + 1;
      if (n1 === "HWY" || n1 === "HIGHWAY") j = i + 2;
      const num = tokens[j];
      if (num && isHighwayRouteNumber(num)) {
        out.push("IH", num);
        i = j + 1;
        continue;
      }
      out.push(t);
      i += 1;
      continue;
    }

    if (t === "FARM" && n1 === "TO" && n2 === "MARKET" && n3 && isHighwayRouteNumber(n3)) {
      out.push("FM", n3);
      i += 4;
      continue;
    }
    if (t === "RANCH" && n1 === "ROAD" && n2 && isHighwayRouteNumber(n2)) {
      out.push("RR", n2);
      i += 3;
      continue;
    }
    if (t === "RANCH" && n1 === "TO" && n2 === "MARKET" && n3 && isHighwayRouteNumber(n3)) {
      out.push("RM", n3);
      i += 4;
      continue;
    }
    if (t === "U" && n1 === "S" && (n2 === "HWY" || n2 === "HIGHWAY") && n3 && isHighwayRouteNumber(n3)) {
      out.push("US", n3);
      i += 4;
      continue;
    }
    if (t === "US" && (n1 === "HWY" || n1 === "HIGHWAY") && n2 && isHighwayRouteNumber(n2)) {
      out.push("US", n2);
      i += 3;
      continue;
    }
    if (t === "HWY" && n1 === "US" && n2 && isHighwayRouteNumber(n2)) {
      out.push("US", n2);
      i += 3;
      continue;
    }
    // Bare `HWY <n>` rolls (Burnet-heavy) — do not fold into SH/US/IH.
    if (t === "HWY" && n1 && isHighwayRouteNumber(n1)) {
      out.push(t, n1);
      i += 2;
      continue;
    }
    if (t === "STATE" && (n1 === "HWY" || n1 === "HIGHWAY") && n2 && isHighwayRouteNumber(n2)) {
      out.push("SH", n2);
      i += 3;
      continue;
    }
    if (t === "SH" && n1 && isHighwayRouteNumber(n1)) {
      out.push("SH", n1);
      i += 2;
      continue;
    }
    if (t === "TX" && n1 && isHighwayRouteNumber(n1)) {
      out.push("SH", n1);
      i += 2;
      continue;
    }
    if (
      (t === "FM" || t === "RR" || t === "RM" || t === "LOOP" || t === "SPUR" || t === "BUS") &&
      n1 &&
      isHighwayRouteNumber(n1)
    ) {
      out.push(t, n1);
      i += 2;
      continue;
    }

    const fused = t.match(/^(IH|I|US|SH|FM|RR|RM|LOOP|SPUR|BUS|TX)-?(\d{1,4}[A-Z]?)$/);
    if (fused) {
      const prefix = fused[1]!;
      const num = fused[2]!;
      if (prefix === "I" || prefix === "IH") out.push("IH", num);
      else if (prefix === "US") out.push("US", num);
      else if (prefix === "SH" || prefix === "TX") out.push("SH", num);
      else out.push(prefix, num);
      i += 1;
      continue;
    }
    if (t === "I" && n1 && isHighwayRouteNumber(n1)) {
      out.push("IH", n1);
      i += 2;
      continue;
    }
    if (t === "IH" && n1 && isHighwayRouteNumber(n1)) {
      out.push("IH", n1);
      i += 2;
      continue;
    }

    out.push(t);
    i += 1;
  }
  return out;
}

function interstateRouteAfter(
  tokens: string[],
  interstateIdx: number,
): { num: string; endIdx: number } | null {
  const n1 = tokens[interstateIdx + 1];
  const n2 = tokens[interstateIdx + 2];
  if (!n1) return null;
  if (isStreetSuffixToken(n1) && !isHighwayRouteNumber(n1)) return null;
  if (n1 === "HY" && n2 && isHighwayRouteNumber(n2)) return null;
  if ((n1 === "HWY" || n1 === "HIGHWAY") && n2 && isHighwayRouteNumber(n2)) return null;
  if (isHighwayRouteNumber(n1)) return { num: n1, endIdx: interstateIdx + 1 };
  return null;
}

/** Travis roll `INTERSTATE HY n` / `INTERSTATE HWY n` — extra keys only. */
function emitInterstateHyHwyAliasCandidates(
  tokens: string[],
  push: (toks: string[]) => void,
): void {
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i] !== "INTERSTATE") continue;
    const route = interstateRouteAfter(tokens, i);
    if (!route) continue;
    const prefix = tokens.slice(0, i + 1);
    const tail = tokens.slice(route.endIdx + 1);
    push([...prefix, "HY", route.num, ...tail]);
    push([...prefix, "HWY", route.num, ...tail]);
  }
}

/**
 * Fold the FIRST comma-delimited segment of a typed address into the
 * canonical token stream a stored situs/full_addr street line reduces to:
 * uppercase, punctuation-stripped, whitespace-collapsed, unit-truncated,
 * and street-type/directional canonicalized to USPS abbreviations. Returns
 * an empty array when there is no leading house number (unmatchable).
 *
 * Shared by {@link normalizeStreetLine} and
 * {@link normalizeStreetLineCandidates} so both derive their key(s) from
 * the identical base tokenization.
 */
function baseStreetTokens(raw: string): string[] {
  return tokenizeSegment(raw.split(",")[0] ?? raw);
}

/**
 * Tokenize ONE already-isolated address segment (case-folded,
 * punctuation-stripped, whitespace-collapsed) to the canonical street-token
 * stream, applying the unit-truncation and street-type/directional
 * canonicalization. The caller decides what the "segment" is:
 * {@link baseStreetTokens} passes the FIRST comma-delimited piece (the
 * primary key), while {@link normalizeStreetLineCandidates} also passes the
 * WHOLE comma-flattened address so a trailing `<state> <zip>` anchor that
 * sits behind a mis-placed comma still survives to drive the drop-N strip.
 */
function tokenizeSegment(segment: string): string[] {
  if (!segment) return [];
  const cleaned = segment
    .toUpperCase()
    .replace(/[.]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const tokens = cleaned.split(" ").filter(Boolean);
  if (tokens.length === 0) return [];

  // Must start with a house number (the situs/full_addr store both do).
  // Addresses with no leading number (e.g. a bare street or the empty
  // ", ," situs) are not matchable this way -> [].
  if (!/^\d/.test(tokens[0]!)) return [];

  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (UNIT_DESIGNATORS.has(t) || t.startsWith("#")) break;
    out.push(DIRECTIONAL_ABBR[t] ?? STREET_TYPE_ABBR[t] ?? t);
  }
  return out;
}

/** Adds alias keys beside the spellings already in `candidates`. */
function emitHighwayAliasCandidates(
  candidates: string[],
  push: (toks: string[]) => void,
): void {
  for (const key of [...candidates]) {
    const tokens = key.split(" ").filter(Boolean);
    if (tokens.length < 2) continue;
    emitInterstateHyHwyAliasCandidates(tokens, push);
    const aliased = canonicalizeHighwayTokens(tokens);
    const canon = aliased.map((t) => DIRECTIONAL_ABBR[t] ?? STREET_TYPE_ABBR[t] ?? t);
    push(canon);
  }
}

/** A 5-digit or ZIP+4 zip token. */
const ZIP_RE = /^\d{5}(-\d{4})?$/;
/** A bare 2-letter US state token (already uppercased). Kept broad — any
 *  two-letter alpha token that sits directly before a trailing zip is a
 *  state in this position (the store is TX-only, but the anchor is the
 *  <state><zip> shape, not the literal "TX"). */
const STATE_RE = /^[A-Z]{2}$/;

/**
 * Normalize an address to a canonical `"{number} {street}"` token stream
 * for equality comparison against a stored situs/full_addr. Drops the
 * city/state/zip AFTER the first comma (so a typed
 * "6026 Marsh Ln, Buda, TX 78610" still compares against the store's
 * "6026 MARSH LN"), a trailing unit, and canonicalizes street-type +
 * directional words to their USPS abbreviation.
 *
 * This is the PRIMARY key. For a comma-LESS full address (the shape the FE
 * usually sends) it still contains the trailing locality; use
 * {@link normalizeStreetLineCandidates} to also get the city/state/zip-
 * stripped street-line candidates for the situs/rooftop lookups.
 *
 * Returns null when there is nothing usable (no leading house number, or
 * fewer than number + one street token).
 */
export function normalizeStreetLine(raw: string): string | null {
  const tokens = baseStreetTokens(raw);
  if (tokens.length < 2) return null; // need at least number + one street token
  return tokens.join(" ");
}

/**
 * Prefix-search key for situs typeahead — same tokenization as equality
 * match but allows a single house-number token ("6026") or a partial street
 * ("6026 MARSH"). Returns null when there is no leading house number.
 */
export function normalizeSitusSearchPrefix(raw: string): string | null {
  const tokens = tokenizeSegment(raw.split(",")[0] ?? raw);
  if (tokens.length === 0) return null;
  return tokens.join(" ");
}

/** Canonical street-type suffix tokens (USPS abbreviations). */
const STREET_TYPE_SUFFIXES = new Set(Object.values(STREET_TYPE_ABBR));

/**
 * Prefix variants for locality-filtered situs search. When the typed query
 * includes a street-type suffix ("908 Pine St") but the CAD situs omits it
 * ("908 PINE , BASTROP, TX 78602"), exact street-key lookup misses; prefix
 * ILIKE on the stripped form recovers the hit while locality still blocks
 * homonyms in other counties.
 */
export function situsSearchPrefixVariants(raw: string): string[] {
  const streetOnly = raw.split(",")[0] ?? raw;
  const primary = normalizeSitusSearchPrefix(streetOnly);
  if (!primary) return [];

  const variants: string[] = [primary];
  const tokens = primary.split(" ").filter(Boolean);
  if (tokens.length >= 3) {
    const last = tokens[tokens.length - 1]!;
    if (STREET_TYPE_SUFFIXES.has(last)) {
      const stripped = tokens.slice(0, -1).join(" ");
      if (stripped.length > 0 && !variants.includes(stripped)) {
        variants.push(stripped);
      }
    }
  }
  return variants;
}

/**
 * Exact street-key set for situs lookup. Unions the resolver candidates
 * with the street-type-stripped prefix variants so a typed "908 Pine St"
 * matches a CAD situs whose first-comma segment is "908 PINE".
 */
export function situsSearchStreetKeys(raw: string): string[] {
  const trimmed = raw.trim();
  const streetInput = trimmed.includes(",")
    ? raw
    : streetLineForAddressPointPrefix(trimmed);
  const keys: string[] = [];
  for (const key of normalizeStreetLineCandidates(streetInput)) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  for (const key of situsSearchPrefixVariants(streetInput)) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  // The CAD situs often omits the street type ("908 PINE , BASTROP"). A key
  // that ends in a type word ("908 PINE ST", reached after the typed city was
  // stripped) therefore also needs its type-less form, or "908 Pine St Bastrop"
  // finds nothing while "908 Pine St, Bastrop TX" finds the parcel.
  //
  // Only when a locality (city, state or ZIP) was typed. Without one, "908 PINE"
  // is a prefix of "908 PINEHURST DR" and would return a different street as an
  // exact-looking match; the no-locality query keeps only the keys it typed.
  const typedLocality = hasPlaceSearchLocality(parsePlaceSearchLocality(raw));
  for (const key of typedLocality ? [...keys] : []) {
    const tokens = key.split(" ").filter(Boolean);
    if (tokens.length >= 3 && STREET_TYPE_SUFFIXES.has(tokens[tokens.length - 1]!)) {
      const stripped = tokens.slice(0, -1).join(" ");
      if (!keys.includes(stripped)) keys.push(stripped);
    }
  }
  return keys;
}

/**
 * Bare-street key for "everyone on Pine St". Returns null when the
 * first-comma segment starts with a house number (that is prefix
 * search, not this) or when the only token is a street-type suffix.
 */
export function normalizeBareStreetLine(raw: string): string | null {
  const segment = raw.split(",")[0] ?? raw;
  const cleaned = segment
    .toUpperCase()
    .replace(/[.]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;

  const tokens = cleaned.split(" ").filter(Boolean);
  if (tokens.length === 0) return null;
  if (/^\d/.test(tokens[0]!)) return null;

  const out: string[] = [];
  for (const t of tokens) {
    if (UNIT_DESIGNATORS.has(t) || t.startsWith("#")) break;
    out.push(DIRECTIONAL_ABBR[t] ?? STREET_TYPE_ABBR[t] ?? t);
  }
  if (out.length === 0) return null;
  if (out.length === 1 && STREET_TYPE_SUFFIXES.has(out[0]!)) return null;
  return out.join(" ");
}

/** Primary bare-street needle plus the street-type-stripped form. */
export function situsSearchBareStreetVariants(raw: string): string[] {
  const primary = normalizeBareStreetLine(raw);
  if (!primary) return [];
  const variants: string[] = [primary];
  const tokens = primary.split(" ").filter(Boolean);
  if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1]!;
    if (STREET_TYPE_SUFFIXES.has(last)) {
      const stripped = tokens.slice(0, -1).join(" ");
      if (stripped.length > 0 && !variants.includes(stripped)) {
        variants.push(stripped);
      }
    }
  }
  return variants;
}

/** City / state / ZIP constraints parsed from a typeahead or MCP find query. */
export type PlaceSearchLocality = {
  city: string | null;
  state: string | null;
  zip: string | null;
};

/** Fold a locality token (city name) the same way every parsed locality
 *  does, so a value read straight from a stored column (P-172:
 *  `situs_city`) compares equal to one parsed out of a query string. */
export function normalizeLocalityToken(value: string | null | undefined): string | null {
  if (!value) return null;
  const folded = value.trim().toUpperCase().replace(/\s+/g, " ");
  return folded.length > 0 ? folded : null;
}

function parseLocalityTail(tail: string): PlaceSearchLocality {
  const upper = tail.toUpperCase().replace(/[.]/g, "").replace(/\s+/g, " ").trim();
  if (!upper) return { city: null, state: null, zip: null };

  const zipMatch = /\b(\d{5})(?:-\d{4})?\b/.exec(upper);
  const zip = zipMatch ? zipMatch[1]! : null;
  let rest = zipMatch ? upper.replace(zipMatch[0], " ").replace(/\s+/g, " ").trim() : upper;

  let state: string | null = null;
  const stateTail = /\b([A-Z]{2})\b$/.exec(rest);
  if (stateTail) {
    state = stateTail[1]!;
    rest = rest.slice(0, stateTail.index).trim();
  } else {
    const stateAny = /\b([A-Z]{2})\b/.exec(rest);
    if (stateAny) {
      state = stateAny[1]!;
      rest = `${rest.slice(0, stateAny.index)} ${rest.slice(stateAny.index + 2)}`
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  const city = normalizeLocalityToken(rest.replace(/,/g, " "));
  return { city, state, zip };
}

/**
 * City-only tail on a comma-less address with no state/ZIP anchor. Does not
 * call {@link normalizeStreetLineCandidates} (that function calls this).
 */
/** US state and territory codes, for removing a trailing state from a city with no ZIP. */
const US_STATE_CODES = new Set(["AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","PR","GU","VI"]);

function parseTrailingCityWithoutAnchor(raw: string): { city: string | null; state: string | null } | null {
  const flat = raw
    .trim()
    .replace(/,/g, " ");
  const tokens = flat
    .toUpperCase()
    .replace(/[.]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (tokens.length < 3 || !/^\d/.test(tokens[0]!)) return null;

  const last = tokens[tokens.length - 1]!;
  if (ZIP_RE.test(last)) return null;

  for (let i = tokens.length - 2; i >= 1; i--) {
    const t = tokens[i]!;
    const canonical = STREET_TYPE_ABBR[t] ?? t;
    if (STREET_TYPE_SUFFIXES.has(canonical)) {
      const cityTokens = tokens.slice(i + 1);
      // "1301 Water St Bastrop TX": the trailing state is not part of the city
      // (QA 2026-09-29, fix register C1). Only with a city word before it, so a
      // street like "Water Ct" never loses its suffix as Connecticut.
      let state: string | null = null;
      if (cityTokens.length >= 2 && US_STATE_CODES.has(cityTokens[cityTokens.length - 1]!)) {
        state = cityTokens.pop()!;
      }
      if (cityTokens.length >= 1 && cityTokens.length <= 4) {
        return { city: normalizeLocalityToken(cityTokens.join(" ")), state };
      }
      break;
    }
  }

  for (let cityWords = 1; cityWords <= 3; cityWords++) {
    const splitAt = tokens.length - cityWords;
    if (splitAt < 2) break;
    const cityTokens = tokens.slice(splitAt);
    const maybeCity = cityTokens.join(" ");
    if (!maybeCity || STREET_TYPE_SUFFIXES.has(cityTokens[0]!)) continue;
    if (cityTokens.some((t) => ZIP_RE.test(t) || STATE_RE.test(t))) continue;
    const beforeCity = tokens[splitAt - 1]!;
    const beforeCanon =
      STREET_TYPE_ABBR[beforeCity] ?? DIRECTIONAL_ABBR[beforeCity] ?? beforeCity;
    if (STREET_TYPE_SUFFIXES.has(beforeCanon)) continue;
    return { city: normalizeLocalityToken(maybeCity), state: null };
  }
  return null;
}

/**
 * CITY-FIRST ADDRESSES ("Jarrell TX 76537 Williamson County 100 W FM 487").
 *
 * Every parse here assumes the street comes first and the city/state/ZIP trail it. Written the other
 * way round, the query has no house number up front and a street where the ZIP should end, so it
 * parsed to no locality at all and find_parcel declined it (QA 2026-12-11). When a comma-less query
 * does not start with a digit, has a "TX"/"TEXAS" token or a 5-digit ZIP ahead of the first
 * house-number token, and a house-number token follows, rewrite it to the canonical
 * "<street>, <city> TX <zip>" form. A "<Name> County" phrase is dropped (it names no city). Every
 * other query, including any that starts with a number or holds a comma, is returned unchanged, so
 * existing address parsing is untouched. Idempotent.
 */
export function canonicalizeCityFirstQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(",")) return raw;
  const tokens = trimmed.replace(/[.]/g, "").split(/\s+/).filter(Boolean);
  if (tokens.length < 4 || /^\d/.test(tokens[0]!)) return raw;
  const isStateTok = (t: string) => /^(TX|TEXAS)$/i.test(t);
  // The street starts at the first house-number token, skipping a ZIP that directly follows the state.
  let streetStart = -1;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!/^\d/.test(t)) continue;
    // A ZIP right after the state, or any ZIP that a house number still follows, is locality.
    if (ZIP_RE.test(t) && (isStateTok(tokens[i - 1]!) || /^\d/.test(tokens[i + 1] ?? ""))) continue;
    streetStart = i;
    break;
  }
  if (streetStart < 1 || streetStart >= tokens.length - 1) return raw;
  const prefix = tokens.slice(0, streetStart);
  const street = tokens.slice(streetStart).join(" ");
  const zipIdx = prefix.findIndex((t) => ZIP_RE.test(t));
  const zip = zipIdx >= 0 ? prefix[zipIdx]!.slice(0, 5) : null;
  const stateIdx = prefix.findIndex(isStateTok);
  if (stateIdx < 0 && zipIdx < 0) return raw;
  // City: the words before the state (or before the ZIP when there is no state), minus any "<Name> County".
  let cityTokens = prefix.slice(0, stateIdx >= 0 ? stateIdx : zipIdx);
  const countyAt = cityTokens.findIndex((t) => t.toUpperCase() === "COUNTY");
  if (countyAt >= 1) {
    cityTokens = [...cityTokens.slice(0, countyAt - 1), ...cityTokens.slice(countyAt + 1)];
  }
  if (cityTokens.length > 4) return raw;
  const locality = [cityTokens.join(" "), "TX", zip ?? ""].filter(Boolean).join(" ");
  return `${street}, ${locality}`;
}

/**
 * Parse city/state/ZIP from a full typed address for prefix-search filtering.
 * Supports "908 Pine St, Bastrop TX 78602" and comma-less "908 Pine St Bastrop TX 78602".
 */
export function parsePlaceSearchLocality(rawQuery: string): PlaceSearchLocality {
  const raw = canonicalizeCityFirstQuery(rawQuery);
  const trimmed = raw.trim();
  if (!trimmed) return { city: null, state: null, zip: null };

  const commaParts = trimmed.split(",").map((p) => p.trim()).filter(Boolean);
  if (commaParts.length >= 2) {
    const tail = parseLocalityTail(commaParts.slice(1).join(", "));
    if (!tail.city && commaParts.length === 2) {
      const city = parseTrailingCityWithoutAnchor(commaParts[0]!)?.city ?? null;
      if (city) return { city, state: tail.state, zip: tail.zip };
    }
    return tail;
  }

  const flat = trimmed.replace(/,/g, " ");
  const tokens = flat
    .toUpperCase()
    .replace(/[.]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (tokens.length < 3) return { city: null, state: null, zip: null };

  const last = tokens[tokens.length - 1]!;
  if (!ZIP_RE.test(last)) {
    const parsedCity = parseTrailingCityWithoutAnchor(trimmed);
    return { city: parsedCity?.city ?? null, state: parsedCity?.state ?? null, zip: null };
  }
  const zip = last;
  const maybeState = tokens[tokens.length - 2]!;
  if (!STATE_RE.test(maybeState)) {
    return { city: null, state: null, zip };
  }
  const state = maybeState;

  const beforeStateZip = trimmed
    .replace(new RegExp(`\\s+${state}\\s+${zip}\\s*$`, "i"), "")
    .trim();
  const anchoredCity = parseTrailingCityWithoutAnchor(beforeStateZip)?.city ?? null;
  if (anchoredCity) {
    return { city: anchoredCity, state, zip };
  }

  let end = tokens.length - 2; // strip state + zip
  const withoutAnchor = tokens.slice(0, end);
  const candidateKeys = new Set(normalizeStreetLineCandidates(trimmed));
  let streetTokenCount: number | null = null;
  for (let drop = 0; drop <= 3; drop++) {
    const sliceLen = withoutAnchor.length - drop;
    if (sliceLen < 2) break;
    const key = withoutAnchor.slice(0, sliceLen).join(" ");
    if (candidateKeys.has(key) && sliceLen < withoutAnchor.length) {
      if (streetTokenCount == null || sliceLen > streetTokenCount) {
        streetTokenCount = sliceLen;
      }
    }
  }
  if (streetTokenCount == null) {
    for (let i = withoutAnchor.length - 1; i >= 1; i--) {
      const t = withoutAnchor[i]!;
      const canonical = STREET_TYPE_ABBR[t] ?? t;
      if (STREET_TYPE_SUFFIXES.has(canonical)) {
        const cityTokens = withoutAnchor.slice(i + 1);
        if (cityTokens.length >= 1 && cityTokens.length <= 4) {
          return {
            city: normalizeLocalityToken(cityTokens.join(" ")),
            state,
            zip,
          };
        }
        break;
      }
    }
    return { city: null, state, zip };
  }
  const cityTokens = withoutAnchor.slice(streetTokenCount);
  const city = normalizeLocalityToken(cityTokens.join(" "));
  return { city, state, zip };
}

/** Extract locality from a stored situs or formatted address-point label. */
export function localityFromStoredAddress(raw: string): PlaceSearchLocality {
  const trimmed = raw.trim();
  if (!trimmed) return { city: null, state: null, zip: null };

  const parts = trimmed.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const city = normalizeLocalityToken(parts[1]);
    const tail = parseLocalityTail(parts.slice(2).join(" "));
    return {
      city,
      state: tail.state,
      zip: tail.zip,
    };
  }
  if (parts.length === 2) {
    return parseLocalityTail(parts[1]!);
  }
  return parseLocalityTail(trimmed);
}

export function placeSearchLocalityMatches(
  stored: PlaceSearchLocality,
  query: PlaceSearchLocality,
): boolean {
  const qZip = query.zip;
  const qCity = query.city;
  const qState = query.state;

  if (!qZip && !qCity && !qState) return true;

  if (qZip) {
    if (!stored.zip || stored.zip !== qZip) return false;
  }
  if (qState) {
    if (!stored.state || stored.state !== qState) return false;
  }
  if (qCity) {
    if (!stored.city) {
      // Travis roll rows often omit city; a matching ZIP is enough (Manor / 78653 shape).
      if (qZip && stored.zip && stored.zip === qZip) return true;
      return false;
    }
    if (stored.city !== qCity) return false;
  }
  return true;
}

/**
 * Every way a COMMA-LESS typed address can split into a street and a trailing city, for the one case the
 * ordinary parse cannot decide: a street with no type word ("1504 Mountain Dew Horseshoe Bay TX"). The
 * heuristic parse takes the last word as the city and refuses a tail that holds the state token, so such
 * a query reads as "Mountain Dew Horseshoe" + "Bay", or as no locality at all. Here the trailing ZIP and
 * state are peeled off first, then each one-, two- and three-word tail is offered as the city, with the
 * words before it (at least a house number and one street word) as the street. A split whose city
 * starts with a street-type word ("ST BURNET") is not offered. Returns [] for a query with a comma, with
 * no house number, or with too few words. The caller decides which split is true by what the store holds.
 */
export function situsCitySplits(raw: string): { street: string; city: string; state: string | null; zip: string | null }[] {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(",")) return [];
  const tokens = trimmed.toUpperCase().replace(/[.]/g, "").replace(/\s+/g, " ").split(" ").filter(Boolean);
  if (tokens.length < 4 || !/^\d/.test(tokens[0]!)) return [];
  let zip: string | null = null;
  if (ZIP_RE.test(tokens[tokens.length - 1]!)) zip = tokens.pop()!;
  let state: string | null = null;
  if (tokens.length >= 4 && US_STATE_CODES.has(tokens[tokens.length - 1]!)) state = tokens.pop()!;
  const out: { street: string; city: string; state: string | null; zip: string | null }[] = [];
  for (let k = 1; k <= 3; k++) {
    const head = tokens.slice(0, tokens.length - k);
    const cityTokens = tokens.slice(tokens.length - k);
    if (head.length < 2 || cityTokens.length !== k) continue;
    const first = cityTokens[0]!;
    if (STREET_TYPE_SUFFIXES.has(STREET_TYPE_ABBR[first] ?? first) || DIRECTIONAL_ABBR[first] !== undefined) continue;
    if (cityTokens.some((t) => ZIP_RE.test(t))) continue;
    out.push({ street: head.join(" "), city: cityTokens.join(" "), state, zip });
  }
  return out;
}

export function hasPlaceSearchLocality(query: PlaceSearchLocality): boolean {
  return Boolean(query.city || query.state || query.zip);
}

/**
 * "3939 S IH 35 San Marcos TX" (comma-less, no ZIP): locality parse often
 * fails when the city follows a highway route number. Peel the trailing state,
 * then drop a 2–3 word city tail after the last route number on the street line.
 * Does not run when {@link parsePlaceSearchLocality} already found a city.
 */
function commaLessHighwayCityStateStrip(trimmed: string): string {
  const tokens = trimmed
    .toUpperCase()
    .replace(/[.]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (tokens.length < 5 || !US_STATE_CODES.has(tokens[tokens.length - 1]!)) {
    return trimmed;
  }
  const state = tokens[tokens.length - 1]!;
  const withoutState = trimmed
    .replace(new RegExp(`\\s+${state}\\s*$`, "i"), "")
    .trim();
  const streetTokens = baseStreetTokens(withoutState);
  for (let i = streetTokens.length - 2; i >= 1; i--) {
    if (!isHighwayRouteNumber(streetTokens[i]!)) continue;
    const cityTokens = streetTokens.slice(i + 1);
    if (cityTokens.length < 2 || cityTokens.length > 3) continue;
    if (
      cityTokens.some(
        (t) => isHighwayRouteNumber(t) || STREET_TYPE_SUFFIXES.has(STREET_TYPE_ABBR[t] ?? t),
      )
    ) {
      continue;
    }
    return streetTokens.slice(0, i + 1).join(" ");
  }
  return trimmed;
}

/**
 * First street line for `txgio_address` ILIKE prefix search. Comma form already
 * uses segment 0; comma-less queries must drop the parsed city/state/ZIP tail
 * or the prefix never matches `full_addr` (Burnet: "220 S Pierce St Burnet TX").
 */
export function streetLineForAddressPointPrefix(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  if (!trimmed) return trimmed;
  if (trimmed.includes(",")) {
    const head = trimmed.split(",")[0]?.trim();
    return head && head.length > 0 ? head : trimmed;
  }
  const loc = parsePlaceSearchLocality(trimmed);
  if (!hasPlaceSearchLocality(loc)) {
    const highway = commaLessHighwayCityStateStrip(trimmed);
    return highway !== trimmed ? highway : trimmed;
  }
  let t = trimmed;
  if (loc.zip && loc.state) {
    t = t.replace(new RegExp(`\\s+${loc.state}\\s+${loc.zip}\\s*$`, "i"), "").trim();
  }
  if (loc.state) {
    t = t.replace(new RegExp(`\\s+${loc.state}\\s*$`, "i"), "").trim();
  }
  if (loc.city) {
    const cityPat = loc.city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    t = t.replace(new RegExp(`\\s+${cityPat}\\s*$`, "i"), "").trim();
  }
  return t.length > 0 ? t : trimmed;
}

/**
 * QUERY-SIDE key derivation for the F4d/F4e situs + rooftop lookups. Given
 * a typed address, return the set of candidate normalized street-line keys
 * to match against the stored (comma-bearing) situs/full_addr — most
 * authoritative (fewest assumptions) first.
 *
 * WHY A SET. The stored situs is ALWAYS comma-delimited, so its street
 * line falls out of `split_part(col, ',', 1)` cleanly. A typed query is
 * frequently comma-LESS ("576 Sage Thrasher Cir Dripping Springs TX
 * 78620") — the common FE shape — and then the first-comma split yields
 * the WHOLE string, so `normalizeStreetLine` keeps the city/state/zip and
 * never equals the stored "576 SAGE THRASHER CIR". We fix that here,
 * QUERY-side only (the stored-side / index expression in
 * {@link buildNormalizedStreetSql} is UNCHANGED — no reindex).
 *
 * THE RULE (only fires when a trailing <STATE> <ZIP> anchor is present,
 * i.e. the input was comma-less):
 *   1. Base tokens = {@link baseStreetTokens} (the primary key's tokens).
 *   2. If the tokens end with `<2-letter state> <zip>` or a bare `<zip>`,
 *      strip that anchor, then emit the street-line candidates that drop
 *      0, 1, 2, and 3 further trailing tokens — the city is 0..3 words in
 *      the real store (0 = "<street> <state> <zip>" with no city; 233k of
 *      234k city-bearing parcels are 1-2 words, a handful are 3 like
 *      "FAIR OAKS RANCH"). Each candidate keeps >= number + one street
 *      token.
 *
 * WHY DROP-N RATHER THAN CUT-AT-SUFFIX. The store's street lines do NOT
 * reliably end in a recognizable street-type suffix (highways/FM/RR/US/IH
 * "13341 W US 290", "1531 LOOP 165", "TBD"), and some CITY names DO end in
 * a street-type word ("GARDEN RIDGE" -> RIDGE is in the abbr map). So
 * neither "keep through the last street-type suffix" nor "cut at the first
 * suffix" is safe (last breaks Garden Ridge; first breaks "LOOP 165",
 * "CIRCLE OAK DR", "CATTLE TRAIL DR"). The <state><zip> tail is the only
 * reliable anchor; from it we enumerate the 1..3-word city drop and let
 * the DB's EXACT normalized match + UNIQUE-prop-id rule pick the real
 * street line. An over- or under-stripped candidate matches nothing (or,
 * at worst, adds a distinct prop id that makes the resolver DECLINE as
 * ambiguous — never returns a wrong parcel; commitment #1).
 *
 * The returned list is de-duplicated and preserves order (primary first).
 * When there is no <state><zip> anchor (a comma-delimited address, or a
 * bare street line like "6026 Marsh Ln"), the ONLY candidate is the
 * primary key — behavior identical to `normalizeStreetLine`.
 */
export function normalizeStreetLineCandidates(raw: string): string[] {
  const candidates: string[] = [];
  const push = (toks: string[]) => {
    if (toks.length < 2) return; // need number + >= one street token
    const key = toks.join(" ");
    if (!candidates.includes(key)) candidates.push(key);
  };

  // Primary key: the full FIRST-comma-segment street line. Unchanged
  // behavior — and the correct/only key for a comma-delimited address
  // ("576 Sage Thrasher Cir, Dripping Springs, TX 78620"), whose first
  // segment IS the bare street line. Byte-identical to the stored-side /
  // index expression, so no reindex.
  const primaryTokens = baseStreetTokens(raw);
  if (primaryTokens.length >= 2) {
    push(primaryTokens);
    // If the primary tokens themselves end in a <state> <zip> anchor, the
    // input was fully comma-LESS ("576 Sage Thrasher Cir Dripping Springs
    // TX 78620") and the anchor is intact here — enumerate the drop-N city
    // strip off it (original F4f path).
    emitAnchorStrippedCandidates(primaryTokens, push);
  }

  // F6b: the FE also sends MIS-PUNCTUATED forms where a comma lands AFTER
  // the street type or INSIDE the city, so the first-comma split above
  // discards the <state> <zip> anchor before the drop-N strip can see it:
  //   "576 Sage Thrasher Cir Dripping Springs, TX 78620"  (street-city comma)
  //   "576 Sage Thrasher Cir Dripping, Springs, TX 78620" (interior city comma)
  // Both truncate to "...CIR DRIPPING[ SPRINGS]" with NO anchor left, so the
  // stored "576 SAGE THRASHER CIR" is never generated and the situs misses.
  //
  // Fix, QUERY-side only: tokenize the WHOLE address with every comma
  // flattened to a space, so the trailing <state> <zip> anchor survives no
  // matter where the commas fell, then run the SAME anchor-strip + drop-N.
  // This only ADDS candidates; the resolver's EXACT-match set + unique-prop
  // rule means an over-/under-stripped candidate matches nothing (or, at
  // worst, makes the resolver DECLINE as ambiguous) — never a wrong parcel
  // (commitment #1). Guard the extra work behind an actually-present anchor:
  // if the flattened tail has no <state> <zip>, emitAnchorStrippedCandidates
  // is a no-op and we add nothing beyond the primary key above.
  const flatTokens = baseStreetTokens(raw.replace(/,/g, " "));
  if (flatTokens.length >= 2) {
    emitAnchorStrippedCandidates(flatTokens, push);
  }

  emitCityOnlyTailStrippedCandidates(raw, push);

  const beforeSuffix = [...candidates];
  emitImpliedStreetSuffixCandidates(raw, beforeSuffix, push);

  emitHighwayAliasCandidates(candidates, push);

  return candidates;
}

/**
 * If `tokens` ends in a trailing `<2-letter state> <zip>` (or a bare
 * `<zip>`, or the rare `<zip> <state>` ordering) anchor, strip it and push
 * the street-line candidates that drop 0..3 further trailing city tokens
 * (city is 0..3 words in the store: 0 = "<street> <state> <zip>" with no
 * city, up to 3 like "FAIR OAKS RANCH"). Each keeps >= number + one street
 * token. NO-OP when no such anchor is present, so bare street lines
 * ("6026 MARSH LN") and comma-delimited inputs stay untouched.
 *
 * The drop-N enumeration (rather than cut-at-street-type-suffix) is
 * deliberate: the store's street lines do not reliably end in a recognizable
 * suffix (highways/FM/US "13341 W US 290", "1531 LOOP 165") and some CITY
 * names DO end in a street-type word ("GARDEN RIDGE" -> RIDGE). The
 * <state><zip> tail is the only reliable anchor; from it we enumerate the
 * 1..3-word city drop and let the DB's EXACT normalized match + unique-prop
 * rule pick the real street line.
 */
/**
 * Comma-less "<street> <city>" with no state/ZIP anchor: strip the parsed city
 * tail so keys match stored situs first-comma segments (e.g. "1503 WATER ST").
 */
function emitCityOnlyTailStrippedCandidates(
  raw: string,
  push: (toks: string[]) => void,
): void {
  const parsedCity = parseTrailingCityWithoutAnchor(raw);
  const city = parsedCity?.city ?? null;
  if (!city) return;

  let flatTokens = baseStreetTokens(raw.replace(/,/g, " "));
  // "908 Pine St Bastrop TX" (no ZIP): the parser returns the city and the
  // state separately; drop the state token so the city is the tail again.
  if (
    parsedCity?.state &&
    flatTokens.length > 2 &&
    flatTokens[flatTokens.length - 1] === parsedCity.state
  ) {
    flatTokens = flatTokens.slice(0, -1);
  }
  if (flatTokens.length < 2) return;

  const cityTokens = city.split(" ").filter(Boolean);
  if (flatTokens.length <= cityTokens.length + 1) return;

  const tail = flatTokens.slice(-cityTokens.length);
  if (tail.join(" ") !== city) return;

  push(flatTokens.slice(0, flatTokens.length - cityTokens.length));
}

/** When the typed line omits a street-type suffix the store often carries. */
function emitImpliedStreetSuffixCandidates(
  raw: string,
  keys: string[],
  push: (toks: string[]) => void,
): void {
  const city = parseTrailingCityWithoutAnchor(raw)?.city ?? null;
  for (const key of keys) {
    const tokens = key.split(" ").filter(Boolean);
    if (tokens.length < 2) continue;
    const last = tokens[tokens.length - 1]!;
    if (STREET_TYPE_SUFFIXES.has(last)) continue;
    if (city) {
      const cityTokens = city.split(" ").filter(Boolean);
      if (tokens.length > cityTokens.length) {
        const tail = tokens.slice(-cityTokens.length).join(" ");
        if (tail === city) continue;
      }
    }
    push([...tokens, "ST"]);
  }
}

function emitAnchorStrippedCandidates(
  tokens: string[],
  push: (toks: string[]) => void,
): void {
  let end = tokens.length;
  const last = tokens[end - 1]!;
  const secondLast = end >= 2 ? tokens[end - 2]! : undefined;
  let strippedAnchor = false;
  if (ZIP_RE.test(last)) {
    end -= 1; // drop zip
    strippedAnchor = true;
    if (secondLast && STATE_RE.test(secondLast)) {
      end -= 1; // drop state before the zip
    }
  } else if (STATE_RE.test(last) && secondLast && ZIP_RE.test(secondLast)) {
    // Rare "<zip> <state>" ordering — drop both.
    end -= 2;
    strippedAnchor = true;
  }
  if (!strippedAnchor) return;

  const withoutAnchor = tokens.slice(0, end);
  for (let drop = 0; drop <= 3; drop++) {
    if (withoutAnchor.length - drop < 2) break;
    push(withoutAnchor.slice(0, withoutAnchor.length - drop));
  }
}

/**
 * The ordered set of (spelledOut -> abbrev) canonicalizations the JS
 * normalizer applies, derived from the SAME two token maps so the SQL
 * side (below) and the JS side (above) can never drift. Only pairs where
 * the source spelling differs from its abbreviation are emitted (a token
 * that already equals its abbreviation is a no-op). Directionals are
 * listed before street types to mirror the JS lookup order
 * (`DIRECTIONAL_ABBR[t] ?? STREET_TYPE_ABBR[t]`); since the two key sets
 * are disjoint and no abbreviation is itself a spelled-out key, the order
 * only documents intent — there is no cascading between rules.
 */
export function streetCanonicalizationPairs(): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const map of [DIRECTIONAL_ABBR, STREET_TYPE_ABBR]) {
    for (const [word, abbr] of Object.entries(map)) {
      if (word === abbr) continue; // no-op (already canonical)
      if (seen.has(word)) continue; // first map wins, mirroring JS
      seen.add(word);
      pairs.push([word, abbr]);
    }
  }
  return pairs;
}

/**
 * Build a SQL expression that normalizes a STORED situs/full_addr column
 * to the SAME canonical street line `normalizeStreetLine()` produces for
 * the query — SYMMETRICALLY, including street-type + directional
 * canonicalization (so a stored spelled-out "144 THOMAS PLACE" matches a
 * query of "144 Thomas Place" AND "144 Thomas Pl"). Generated from
 * {@link streetCanonicalizationPairs} so it cannot diverge from the JS
 * normalizer.
 *
 * Shape (mirrors `normalizeStreetLine`, column side):
 *   1. `split_part(col, ',', 1)`  — drop city/state/zip after first comma.
 *   2. uppercase, strip periods, collapse whitespace, trim.
 *   3. for each (spelledOut -> abbrev): replace whole-word occurrences
 *      (`\m..\M` word boundaries, global) with the abbreviation.
 *
 * Every function used (`split_part`, `upper`, `trim`, `regexp_replace`)
 * is IMMUTABLE, so this expression is valid as a functional-index key —
 * the resolver queries and the migration's indexes build the expression
 * from THIS function, guaranteeing they match byte-for-byte.
 *
 * `col` is the raw column SQL text, e.g. `"situs_address"` or
 * `"full_addr"` (already the correct identifier for the target table).
 */
export function buildNormalizedStreetSql(col: string): string {
  // Base: comma-split, upper, strip periods, collapse whitespace, trim.
  // Note the ordering — strip periods BEFORE collapsing whitespace, same
  // as the JS `.replace(/[.]/g,"").replace(/\s+/g," ")` order.
  let expr =
    `trim(regexp_replace(` +
    `regexp_replace(upper(split_part(${col}, ',', 1)), '[.]', '', 'g'), ` +
    `'\\s+', ' ', 'g'))`;
  // Wrap the base in a leading+trailing space so a token at the very
  // start or end still sits between word boundaries uniformly; the outer
  // trim() at the end removes them. (Postgres \m/\M already handle edges,
  // but this keeps the expression robust and readable.)
  for (const [word, abbr] of streetCanonicalizationPairs()) {
    // \m WORD \M = whole-word match on WORD (Postgres regex word bounds).
    expr = `regexp_replace(${expr}, '\\m${word}\\M', '${abbr}', 'g')`;
  }
  // Final trim + whitespace collapse in case a replacement changed length
  // (it never introduces spaces, but keep the contract identical).
  return `trim(${expr})`;
}

/**
 * Every Texas county FIPS (254 codes). The situs functional index is
 * `(county_fips, <normalized street>)`. A search that omits the leading
 * column seq-scans `txgio_parcel` (16M rows / 18 GB) and hits the 20 s
 * budget. `allStoreCounties()` cannot supply this list: it still tags
 * Bastrop as live-ArcGIS and would drop 48021 while 74k situs rows sit
 * in the table.
 *
 * The odd-number 001..507 assignment is the Census county-code scheme
 * for Texas, verified 254-of-254 against the statewide roster. This
 * function is the index bound, not a name directory.
 */
export function texasCountyFipsList(): string[] {
  const out: string[] = [];
  for (let n = 1; n <= 507; n += 2) {
    out.push(`48${String(n).padStart(3, "0")}`);
  }
  return out;
}

/**
 * Real, verified two-letter USPS state and territory codes. Deliberately
 * NARROWER than {@link STATE_RE} above: that regex is kept broad on purpose
 * (any two-letter token sitting directly before a trailing zip is treated
 * as *a* state, for normalization/stripping purposes only), but
 * out-of-coverage detection needs the opposite bias — a false positive
 * reads to a caller as "Smart Site does not serve this place" when the
 * real defect might just be a garbled query, so this set only recognises
 * tokens that are genuinely a real state or territory abbreviation.
 */
export const US_STATE_AND_TERRITORY_CODES: ReadonlySet<string> = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA",
  "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD",
  "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
  "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
  "DC", "PR", "VI", "GU", "AS", "MP",
]);

/**
 * The one state the situs / rooftop store covers today — every FIPS
 * {@link texasCountyFipsList} emits is a Texas county. Read by
 * {@link isOutOfCoverageStateCode} and exported so a caller can name it in
 * a user-facing message without hardcoding the string a second time.
 *
 * P-107 / OPS-16 A-072. This is the one place this claim lives on the
 * api-server side; smartsite-mcp's tool-honesty.ts mirrors it by hand
 * (documented there, same convention as PlaceSearchRefusalCode above)
 * because that package has no workspace dependency on this one.
 */
export const COVERED_STATE_CODE = "TX";

/**
 * True when `code` is a real, recognised US state/territory abbreviation
 * OTHER than the one the store covers today ({@link COVERED_STATE_CODE}).
 *
 * Used by {@link searchPlaceByPrefix} (P-107 / OPS-16 A-072) to distinguish
 * "this query resolves outside every place Smart Site covers" from an
 * honest in-coverage no-match, so the two stop collapsing into the same
 * bare `no-hit` — the defect the card measured: an out-of-coverage address
 * (`1600 E Camelback Rd, Phoenix, AZ`) and a genuine in-coverage miss
 * (`147 Kahana Ln, Bastrop` with no matching parcel) came back
 * indistinguishable, which reads to a user as "this address does not
 * exist" either way.
 *
 * Scoped deliberately narrow: fires only on an EXPLICIT, recognised state
 * token (e.g. "...Phoenix, AZ"). A query with no parsed state (most typed
 * Texas addresses omit the state) or an unrecognised two-letter token is
 * NOT treated as out-of-coverage and still runs the ordinary search —
 * false "out of coverage" is the worse failure mode here, not a missed one.
 */
export function isOutOfCoverageStateCode(code: string | null): boolean {
  if (!code) return false;
  return code !== COVERED_STATE_CODE && US_STATE_AND_TERRITORY_CODES.has(code);
}
