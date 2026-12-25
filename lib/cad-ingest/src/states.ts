/**
 * State registry keyed by 2-digit state FIPS. A county's state is the first
 * two digits of its 5-digit county FIPS, definitionally.
 *
 * Naming a state here admits nothing: it grants no coverage, no data source and
 * no legal rule. Those stay gated where they are decided.
 *
 * Exported as `@workspace/cad-ingest/states` (dependency-free).
 */

export const STATES_BY_FIPS: Readonly<Record<string, { usps: string; name: string }>> = {
  "12": { usps: "FL", name: "Florida" },
  "16": { usps: "ID", name: "Idaho" },
  "48": { usps: "TX", name: "Texas" },
  "49": { usps: "UT", name: "Utah" },
};

export const TEXAS_STATE_FIPS = "48";

/** Two-letter code for a county FIPS, or null when the state is not registered. */
export function stateUspsFromCountyFips(countyFips: string): string | null {
  return STATES_BY_FIPS[countyFips.slice(0, 2)]?.usps ?? null;
}

/** True when `countyFips` is shaped like a 5-digit county FIPS in that state. */
export function isCountyFipsInState(countyFips: string, stateFips: string): boolean {
  return /^\d{5}$/.test(countyFips) && countyFips.startsWith(stateFips);
}

/**
 * The state to label a record in `countyFips` with. A county outside Texas is
 * labelled from its FIPS, never from a ZIP or a typed/stored state string. Texas
 * (and an unreadable or unregistered FIPS) keeps the caller's existing value.
 */
export function stateForCounty<T extends string | null | undefined>(
  countyFips: string | null | undefined,
  textState: T,
): T | string {
  const fips = countyFips?.trim() ?? "";
  if (!/^\d{5}$/.test(fips) || fips.startsWith(TEXAS_STATE_FIPS)) return textState;
  return stateUspsFromCountyFips(fips) ?? textState;
}

/**
 * A fact that exists only under Texas law or a Texas agency, asked about a
 * parcel in another state. The reason code is shared across repos: the factory
 * writes it into cells and the engine passes it through.
 */
export const TEXAS_ONLY_NOT_APPLICABLE = "TEXAS_ONLY_NOT_APPLICABLE";
export const TEXAS_ONLY_WORDS = "Does not apply outside Texas.";

/** True only for a readable 5-digit county FIPS whose state is not Texas. */
export function isOutsideTexas(countyFips: string | null | undefined): boolean {
  const fips = countyFips?.trim() ?? "";
  return /^\d{5}$/.test(fips) && !fips.startsWith(TEXAS_STATE_FIPS);
}

/** `isOutsideTexas` for a `countyFips:propId` parcel id. */
export function isParcelOutsideTexas(parcelNodeId: string): boolean {
  return isOutsideTexas(/^(\d{5}):/.exec(parcelNodeId)?.[1]);
}

/** States with counties on record. Coverage text is built from this list. */
export const COVERED_STATE_FIPS: readonly string[] = [TEXAS_STATE_FIPS];

/** "Texas", "Texas and Florida", "Texas, Florida and Utah". */
export function coveredStatesPhrase(stateFips: readonly string[] = COVERED_STATE_FIPS): string {
  const names = stateFips.map((f) => STATES_BY_FIPS[f]!.name);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What the county office that keeps the roll is called in that county's state. */
export function appraisalOfficeNoun(countyFips: string | null | undefined): string {
  if (!isOutsideTexas(countyFips)) return "appraisal district";
  return countyFips!.trim().startsWith("12") ? "property appraiser" : "county assessor";
}
