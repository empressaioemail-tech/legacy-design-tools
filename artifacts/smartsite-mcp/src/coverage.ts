/**
 * Coverage and state-applicability text. This package does not depend on
 * cad-ingest; coverage.test.ts holds these equal to its state registry.
 */

/** States with counties on record. */
export const COVERED_STATE_NAMES: readonly string[] = ["Texas"];

/** "Texas", "Texas and Florida", "Texas, Florida and Utah". */
export function coveredStatesPhrase(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export const COVERAGE = coveredStatesPhrase(COVERED_STATE_NAMES);

export const TEXAS_ONLY_NOT_APPLICABLE = "TEXAS_ONLY_NOT_APPLICABLE";
export const TEXAS_ONLY_WORDS = "Does not apply outside Texas.";
