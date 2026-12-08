/**
 * NO_ROLL_ACCOUNT, worded (operator ruling 2026-12-07: screens, the MCP card and exports).
 *
 * hauska-factory's stage-6 roll writers (parcel-owner, parcel-value-history, and parcel-record-fill's
 * join-miss restore) declare `absent-verified` with `basis.reason: "NO_ROLL_ACCOUNT"` when they looked the
 * parcel id up on the county appraisal roll and found no account under any stored form of it. That is a
 * different finding from a roll row whose field is blank, and its basis is an object: the legacy mappers'
 * fallback (`JSON.stringify(basis)`) would put raw JSON in front of a customer. The one-door reader words it
 * the same way (hauska-engine retrieval-api facts.ts row 8b, ROLL_ABSENCE_CODE_WORDS).
 */
export const NO_ROLL_ACCOUNT = "NO_ROLL_ACCOUNT";
export const NO_ROLL_ACCOUNT_WORDS = "No account on the county appraisal roll for this parcel id";

/** The ruled words when `basis` is the NO_ROLL_ACCOUNT declaration, else null. */
export function noRollAccountWords(basis: unknown): string | null {
  if (!basis || typeof basis !== "object" || Array.isArray(basis)) return null;
  return (basis as Record<string, unknown>).reason === NO_ROLL_ACCOUNT ? NO_ROLL_ACCOUNT_WORDS : null;
}
