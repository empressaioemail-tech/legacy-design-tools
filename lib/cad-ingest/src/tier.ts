/**
 * Source-tier recording for CAD ingest rows.
 *
 * Tier is stamped into `source_vintage` (no schema migration) so SQL
 * can grade loads via `source_vintage LIKE 'tier:cad-export;%'`.
 */

/**
 * `county-published` (L5, 2026-12-06): the county appraisal district's own bulk export, discovered and
 * terms-checked by machine (hauska-factory src/lib/county-published). Ranks with `cad-export` in the
 * merge authority CASE (it IS a county CAMA export) and ahead of `stratmap-roll`.
 */
export type CadSourceTier = "cad-export" | "stratmap-roll" | "county-published";

export interface SourceVintageParts {
  tier: CadSourceTier;
  adapter: string;
  drop: string;
  /**
   * Set only on rows loaded as a declared prior-vintage back-fill (the tax year of the
   * older roll, e.g. 2025). Appended AFTER the `tier:...;adapter:...;drop:...` prefix so
   * `source_vintage LIKE 'tier:cad-export;%'` still grades the row as cad-export.
   */
  backfill?: number;
}

/** Build the structured source_vintage prefix. */
export function formatSourceVintage(parts: SourceVintageParts): string {
  const { tier, adapter, drop, backfill } = parts;
  const base = `tier:${tier};adapter:${adapter};drop:${drop}`;
  return backfill === undefined ? base : `${base};backfill:${backfill}`;
}

/**
 * Parse a structured source_vintage string. Returns partial parts when
 * the label is legacy/unstructured.
 */
export function parseSourceVintage(vintage: string): Partial<SourceVintageParts> {
  const out: Partial<SourceVintageParts> = {};
  for (const segment of vintage.split(";")) {
    const eq = segment.indexOf(":");
    if (eq < 0) continue;
    const key = segment.slice(0, eq).trim();
    const val = segment.slice(eq + 1).trim();
    if (key === "tier" && (val === "cad-export" || val === "stratmap-roll" || val === "county-published")) {
      out.tier = val;
    } else if (key === "adapter") {
      out.adapter = val;
    } else if (key === "drop") {
      out.drop = val;
    } else if (key === "backfill" && /^\d{4}$/.test(val)) {
      out.backfill = Number(val);
    }
  }
  return out;
}
