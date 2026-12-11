/**
 * P-328 blast-radius guard for the two county-swap writers
 * (`txgio/ingest.ts` replaceCountyParcels, `address/ingest.ts`
 * swapCountyAddresses). Nick ruled 2026-12-08 that any table feeding a
 * served record is in P-328 scope; these two are.
 *
 * FAILURE SHAPE. A short source read atomically replaces a full county
 * with a partial one: delete-then-insert in one transaction is atomic, so
 * nothing rolls back -- the county is simply smaller. This module measures
 * how many existing rows the swap would LOSE (their stable key is absent
 * from the incoming set) and hands that to `evaluateBlastRadius`
 * (`./destructiveWriteGuard`, the LDT copy of the program-wide evaluator;
 * 0.05 share, `writer:scope:affected/population` override token,
 * BLAST_RADIUS_EXCEEDED refusal).
 *
 * Keys are STABLE identifiers, never OBJECTID (publishers renumber it):
 *   - txgio_parcel:  prop_id, trimmed; ""/"0"/null = "no identity".
 *   - txgio_address: normalised (full_addr, unit).
 * Rows without an identity cannot be matched by key; for those the loss is
 * the shortfall in their COUNT (existing unkeyed rows minus incoming
 * unkeyed rows, floored at 0).
 *
 * population = existing row count; affected = existing ROWS lost.
 * 0 existing rows = pure fill = population 0 = passes.
 */

import {
  AUTHORISATION_ENV_VAR,
  BlastRadiusRefusal,
  MAX_DESTRUCTIVE_SHARE,
  evaluateBlastRadius,
  overrideTokenFor,
  type BlastRadiusVerdict,
} from "./destructiveWriteGuard";

export { AUTHORISATION_ENV_VAR, BlastRadiusRefusal };

/** Both swap writers declare the program-wide number, not their own. */
export const SWAP_MAX_SHARE = MAX_DESTRUCTIVE_SHARE; // 0.05

export const TXGIO_PARCEL_WRITER = "txgio-parcel-ingest";
export const ADDRESS_WRITER = "address-ingest";

/** Operator override: CLI flag wins, then the env var every writer in LDT reads. */
export function overrideFromEnv(
  flag?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return flag ?? env[AUTHORISATION_ENV_VAR] ?? null;
}

/** One existing-key group: a key (null = no identity) and how many rows carry it. */
export interface ExistingKeyCount {
  key: string | null;
  rows: number;
}

export interface SwapMeasure {
  /** Existing rows in the county (the population). */
  existing: number;
  /** Rows the incoming read will insert. */
  incoming: number;
  /** Existing rows lost: key absent from the incoming set. */
  affected: number;
}

/** Pure. */
export function measureSwapLoss(
  existingGroups: readonly ExistingKeyCount[],
  incomingKeys: ReadonlySet<string>,
  incomingUnkeyedRows: number,
  incomingRows: number,
): SwapMeasure {
  let existing = 0;
  let affected = 0;
  let existingUnkeyed = 0;
  for (const g of existingGroups) {
    existing += g.rows;
    if (g.key === null) existingUnkeyed += g.rows;
    else if (!incomingKeys.has(g.key)) affected += g.rows;
  }
  affected += Math.max(0, existingUnkeyed - incomingUnkeyedRows);
  return { existing, incoming: incomingRows, affected };
}

export interface SwapJudgement {
  writer: string;
  scope: string;
  measure: SwapMeasure;
  share: number | null;
  token: string;
  verdict: BlastRadiusVerdict | null;
  refusal: BlastRadiusRefusal | null;
}

/** Non-throwing: returns the verdict or the refusal (used by dry runs and the apply path). */
export function judgeSwap(params: {
  writer: string;
  scope: string;
  measure: SwapMeasure;
  override?: string | null;
}): SwapJudgement {
  const { writer, scope, measure } = params;
  const token = overrideTokenFor(writer, scope, measure.affected, measure.existing);
  const share = measure.existing === 0 ? null : measure.affected / measure.existing;
  try {
    const verdict = evaluateBlastRadius({
      writer,
      scopeKey: scope,
      affected: measure.affected,
      population: measure.existing,
      maxShare: SWAP_MAX_SHARE,
      override: params.override ?? null,
    });
    return { writer, scope, measure, share, token, verdict, refusal: null };
  } catch (err) {
    if (err instanceof BlastRadiusRefusal) {
      return { writer, scope, measure, share, token, verdict: null, refusal: err };
    }
    throw err;
  }
}

/** Throwing variant for the transaction: a refusal rolls the swap back. */
export function assertSwapWithinBlastRadius(params: {
  writer: string;
  scope: string;
  measure: SwapMeasure;
  override?: string | null;
}): BlastRadiusVerdict {
  const j = judgeSwap(params);
  if (j.refusal) throw j.refusal;
  return j.verdict as BlastRadiusVerdict;
}

/** The exact dry-run block, shared by both CLIs so the format cannot drift. */
export function guardReportLines(j: SwapJudgement): string[] {
  const share = j.share === null ? "n/a (no existing rows)" : `${(j.share * 100).toFixed(2)}%`;
  const verdict = j.refusal
    ? `REFUSE ${j.refusal.code} (token: ${j.token})`
    : `PASS (${j.verdict?.basis})`;
  return [
    `guard writer:     ${j.writer}`,
    `guard scope:      ${j.scope}`,
    `rows existing:    ${j.measure.existing}`,
    `rows incoming:    ${j.measure.incoming}`,
    `rows lost:        ${j.measure.affected} (existing keys absent from the incoming read)`,
    `share lost:       ${share} (max ${(SWAP_MAX_SHARE * 100).toFixed(2)}%)`,
    `guard verdict:    ${verdict}`,
  ];
}

/** Structured refusal event for the CLIs (stderr JSON, exit 2). */
export function refusalEvent(event: string, err: BlastRadiusRefusal): Record<string, unknown> {
  return {
    event,
    code: err.code,
    token: (err.detail as { expectedToken?: string }).expectedToken ?? null,
    message: err.message,
  };
}

/** Throws when a post-write count disagrees with the measured one (rolls the swap back). */
export function assertCount(what: string, got: number, want: number): void {
  if (got !== want) {
    throw new Error(`SwapCountMismatch: ${what}: got ${got}, expected ${want} -- rolling back the whole swap.`);
  }
}
