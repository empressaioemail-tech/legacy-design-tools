/**
 * `county-published` row tagging shared by EVERY layout adapter (L5).
 *
 * The attribution record (operator ruling 2026-12-06: "published downloads count, use them with
 * attribution") and the per-fact source tag travel ON the row so a reader or card can print
 * "per <county> appraisal district records". Owner and mailing fields are never read, copied or tagged here;
 * dollar fields are not tagged (they stay behind their existing gated fields).
 */
import type { CadPropertyRecord, CountyPublishedAttribution } from "./types";

const FACT_FIELDS = [
  "legalAcres",
  "yearBuilt",
  "livingAreaSqft",
  "situsAddress",
  "legalDescription",
  "propertyUseCode",
] as const;

export function tagCountyPublished(
  rec: CadPropertyRecord,
  attribution: CountyPublishedAttribution,
): CadPropertyRecord {
  // The county's stated acreage: every county-published adapter's landAcres is the district's own figure
  // (never a map measurement), so it is also the stated legal acreage unless the adapter already set one.
  const legalAcres = rec.legalAcres ?? rec.landAcres ?? null;
  const out: CadPropertyRecord = { ...rec, legalAcres };
  const tags: Record<string, "per-county-record"> = { ...(rec.factSources ?? {}) };
  for (const f of FACT_FIELDS) {
    const v = out[f];
    if (v !== null && v !== undefined && v !== "") tags[f] = "per-county-record";
  }
  out.factSources = tags;
  out.attribution = attribution;
  return out;
}

export async function* tagCountyPublishedStream(
  records: AsyncGenerator<CadPropertyRecord, unknown>,
  attribution: CountyPublishedAttribution,
): AsyncGenerator<CadPropertyRecord, void> {
  for await (const r of records) yield tagCountyPublished(r, attribution);
}
