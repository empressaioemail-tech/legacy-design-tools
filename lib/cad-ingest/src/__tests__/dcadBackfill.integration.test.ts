/**
 * Declared back-fill against a real Postgres (withTestSchema). Synthetic rows only.
 * Skipped when no DATABASE_URL / TEST_DATABASE_URL is available locally; CI provides one.
 */

import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { withTestSchema } from "@workspace/db/testing";
import { cadProperty } from "@workspace/db/schema";
import {
  filterBackfillRecords,
  loadDeclaredPropIds,
  newBackfillCounters,
} from "../backfill";
import { upsertCadProperties } from "../ingest";
import { formatSourceVintage } from "../tier";
import type { CadPropertyRecord } from "../types";

const hasDb =
  process.env.TEST_DATABASE_URL !== undefined ||
  process.env.DATABASE_URL !== undefined;

function rec(
  countyFips: string,
  propId: string,
  taxYear: number,
  marketValue: number,
): CadPropertyRecord {
  return {
    countyFips,
    propId,
    taxYear,
    ownerName: `SYNTH OWNER ${propId}`,
    ownerMailingAddress: null,
    situsAddress: null,
    situsCity: null,
    situsZip: null,
    legalDescription: null,
    exemptionCodes: null,
    landValue: null,
    improvementValue: null,
    marketValue,
    assessedValue: null,
    yearBuilt: null,
    livingAreaSqft: null,
    landAcres: null,
    propertyUseCode: null,
    quickRefId: null,
    propertyNumber: null,
  };
}

const V2026 = formatSourceVintage({ tier: "cad-export", adapter: "dcad-certified", drop: "SYNTH2026" });
const V2025 = formatSourceVintage({
  tier: "cad-export",
  adapter: "dcad-certified",
  drop: "SYNTH2025",
  backfill: 2025,
});

describe.skipIf(!hasDb)("Dallas 2025 back-fill into cad_property", () => {
  it("2026 wins, a 2025-only account loads tagged 2025, other counties are untouched", async () => {
    await withTestSchema(async ({ db }) => {
      // The declared 2026 roll, plus an unrelated county's 2026 row.
      await upsertCadProperties(
        db,
        [rec("48113", "A1", 2026, 2600), rec("48113", "A2", 2026, 2601), rec("48439", "A1", 2026, 9)],
        { sourceFile: "SYNTH2026.zip", sourceVintage: V2026 },
      );

      const declared = await loadDeclaredPropIds(db, "48113", 2026);
      expect([...declared].sort()).toEqual(["A1", "A2"]);

      // The 2025 export holds A1 (also in 2026), A3 and A4 (2025-only).
      const counters = newBackfillCounters();
      const summary = await upsertCadProperties(
        db,
        filterBackfillRecords(
          [rec("48113", "A1", 2025, 1500), rec("48113", "A3", 2025, 1503), rec("48113", "A4", 2025, 1504)],
          {
            backfill: { countyFips: "48113", taxYear: 2025, declaredTaxYear: 2026 },
            declaredPropIds: declared,
            counters,
          },
        ),
        { sourceFile: "SYNTH2025.zip", sourceVintage: V2025 },
      );
      expect(summary.rowsUpserted).toBe(2);
      expect(counters.skippedPresentInDeclared).toBe(1);

      const rows = await db.select().from(cadProperty).where(eq(cadProperty.countyFips, "48113"));
      const by = (id: string, y: number) => rows.find((r) => r.propId === id && r.taxYear === y);

      // 2026 wins: A1 has exactly its 2026 row, untouched, no 2025 twin.
      expect(by("A1", 2026)?.marketValue).toBe(2600);
      expect(by("A1", 2026)?.sourceVintage).toBe(V2026);
      expect(by("A1", 2025)).toBeUndefined();

      // 2025-only accounts carry 2025 and the back-fill vintage; nothing is labelled 2026.
      for (const id of ["A3", "A4"]) {
        expect(by(id, 2025)?.sourceVintage).toBe(V2025);
        expect(by(id, 2026)).toBeUndefined();
      }
      expect(rows.filter((r) => r.sourceVintage === V2025).every((r) => r.taxYear === 2025)).toBe(true);
      expect(rows.filter((r) => r.taxYear === 2026).every((r) => r.sourceVintage === V2026)).toBe(true);

      // Other counties unaffected.
      const other = await db
        .select()
        .from(cadProperty)
        .where(and(eq(cadProperty.countyFips, "48439")));
      expect(other).toHaveLength(1);
      expect(other[0].taxYear).toBe(2026);

      // Idempotent: re-running the back-fill changes no row count (the account set now holds
      // only the 2026 rows, so the 2025 rows are re-upserted in place, not duplicated).
      await upsertCadProperties(
        db,
        filterBackfillRecords(
          [rec("48113", "A3", 2025, 1503), rec("48113", "A4", 2025, 1504)],
          {
            backfill: { countyFips: "48113", taxYear: 2025, declaredTaxYear: 2026 },
            declaredPropIds: await loadDeclaredPropIds(db, "48113", 2026),
          },
        ),
        { sourceFile: "SYNTH2025.zip", sourceVintage: V2025 },
      );
      const after = await db.select().from(cadProperty).where(eq(cadProperty.countyFips, "48113"));
      expect(after).toHaveLength(4);
    });
  });
});
