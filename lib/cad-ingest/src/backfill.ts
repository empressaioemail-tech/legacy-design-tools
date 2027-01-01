/**
 * Declared second-vintage back-fill loader (ruled: Nick 2026-12-24, Dallas 48113).
 *
 * The county's declared roll (vintage.ts DECLARED_CAD_VINTAGES, 2026 for Dallas) is loaded by the
 * ordinary cad-ingest run. This module loads the county's prior roll (2025) ONLY for accounts the
 * declared roll does not hold:
 *
 *  - a declared-year account is never written here (a declared row always wins);
 *  - a back-fill row keeps the tax_year the export states in-row; a record whose year is not the
 *    declared back-fill year is a hard error, never relabelled (to the declared year or any other);
 *  - the set of accounts the declared roll holds comes from the store (write run) or from the
 *    declared export file itself (dry-run), and an EMPTY set refuses: with no declared roll
 *    loaded, "absent from the declared roll" would be every account.
 *
 * Nothing here widens the declared vintage: readers still resolve DECLARED_CAD_VINTAGES only.
 */

import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { cadProperty } from "@workspace/db/schema";
import { HeaderIndex, readCsvRows } from "./csv";
import { textOrNull, wholeNumberOrNull } from "./normalize";
import type { CadPropertyRecord } from "./types";
import type { DeclaredCadBackfill } from "./vintage";

export interface BackfillCounters {
  /** Records the prior-roll parser produced. */
  seen: number;
  /** Accounts the declared roll holds: skipped, never written. */
  skippedPresentInDeclared: number;
  /** Accounts absent from the declared roll: yielded for write. */
  backfilled: number;
}

export function newBackfillCounters(): BackfillCounters {
  return { seen: 0, skippedPresentInDeclared: 0, backfilled: 0 };
}

export class CadBackfillError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`cad backfill FAIL CLOSED (${code}): ${message}`);
    this.code = code;
  }
}

/**
 * Keep only the records whose account the declared roll does not hold. Every kept record must
 * already carry the back-fill tax year; anything else throws (never relabelled).
 */
export async function* filterBackfillRecords(
  records: AsyncIterable<CadPropertyRecord> | Iterable<CadPropertyRecord>,
  opts: {
    backfill: Pick<DeclaredCadBackfill, "countyFips" | "taxYear" | "declaredTaxYear">;
    declaredPropIds: ReadonlySet<string>;
    counters?: BackfillCounters;
  },
): AsyncGenerator<CadPropertyRecord, BackfillCounters> {
  const counters = opts.counters ?? newBackfillCounters();
  if (opts.declaredPropIds.size === 0) {
    throw new CadBackfillError(
      "DECLARED_ROLL_EMPTY",
      `no declared-year (${opts.backfill.declaredTaxYear}) accounts for county ${opts.backfill.countyFips}; load the declared roll first`,
    );
  }
  for await (const rec of records) {
    counters.seen += 1;
    if (rec.countyFips !== opts.backfill.countyFips) {
      throw new CadBackfillError(
        "COUNTY_MISMATCH",
        `record for county ${rec.countyFips} in a ${opts.backfill.countyFips} back-fill`,
      );
    }
    if (rec.taxYear !== opts.backfill.taxYear) {
      throw new CadBackfillError(
        "TAX_YEAR_MISMATCH",
        `record ${rec.propId} states tax year ${rec.taxYear}, the declared back-fill year is ${opts.backfill.taxYear}; a row is never relabelled`,
      );
    }
    if (opts.declaredPropIds.has(rec.propId)) {
      counters.skippedPresentInDeclared += 1;
      continue;
    }
    counters.backfilled += 1;
    yield rec;
  }
  return counters;
}

/** Account ids the declared-year roll holds in the store (write run). */
export async function loadDeclaredPropIds(
  db: Pick<NodePgDatabase<Record<string, unknown>>, "select">,
  countyFips: string,
  declaredTaxYear: number,
): Promise<Set<string>> {
  const rows = await db
    .select({ propId: cadProperty.propId })
    .from(cadProperty)
    .where(
      and(
        eq(cadProperty.countyFips, countyFips),
        eq(cadProperty.taxYear, declaredTaxYear),
      ),
    );
  return new Set(rows.map((r) => r.propId));
}

/**
 * Account ids the declared export file holds (dry-run: ACCOUNT_INFO.CSV of the declared drop).
 * Only rows whose in-row year is the declared year count.
 */
export async function readDeclaredPropIdsFromAccountInfo(
  filePath: string,
  declaredTaxYear: number,
): Promise<Set<string>> {
  const out = new Set<string>();
  let header: HeaderIndex | null = null;
  for await (const row of readCsvRows(filePath)) {
    if (header === null) {
      header = new HeaderIndex(row);
      continue;
    }
    const account = textOrNull(header.get(row, "account_num"));
    const year = wholeNumberOrNull(header.get(row, "appraisal_yr"));
    if (account !== null && year === declaredTaxYear) out.add(account);
  }
  return out;
}
