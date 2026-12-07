/**
 * Montgomery (48339, MCAD) county-published declaration: resolves, carries attribution, and its real 2026 export
 * member names are picked up by the generic PACS patterns (no PACS_EXPORT_DECLARATIONS row needed).
 */
import { describe, expect, it } from "vitest";
import { assertCountyPublishedEntry, resolveCounty } from "../counties";
import { resolvePacsEntries, resolveLivingAreaSegmentTypeCds } from "../sources";
import { PACS_ENTRY_FILTER, pacsEntryFilterFor } from "../zip";

// Member names of MCAD's "Certified Appraisal Roll 2026" zip (names only).
const MEMBERS = [
  "2026-11-24_2026_APPRAISAL_HEADER.TXT",
  "2026-11-24_2026_APPRAISAL_INFO.TXT",
  "2026-11-24_2026_APPRAISAL_ENTITY_INFO.TXT",
  "2026-11-24_2026_APPRAISAL_ENTITY_TOTALS.TXT",
  "2026-11-24_2026_APPRAISAL_IMPROVEMENT_INFO.TXT",
  "2026-11-24_2026_APPRAISAL_IMPROVEMENT_DETAIL.TXT",
  "2026-11-24_2026_APPRAISAL_IMPROVEMENT_DETAIL_ATTR.TXT",
  "2026-11-24_2026_APPRAISAL_LAND_DETAIL.TXT",
  "2026-11-24_2026_APPRAISAL_SKETCH_INFO.TXT",
  "707a87c4-e860-11f1-b77b-0242ac110007_exportTotals.pdf",
];

describe("48339 Montgomery county-published", () => {
  it("resolves by fips with attribution", () => {
    const c = resolveCounty("48339")!;
    expect(c).toMatchObject({ fips: "48339", name: "Montgomery", cad: "MCAD", format: "pacs", tier: "county-published" });
    expect(assertCountyPublishedEntry(c).attribution).toMatchObject({
      label: "per Montgomery appraisal district records",
      districtName: "Montgomery Central Appraisal District",
      year: 2026,
    });
  });
  it("uses the generic PACS shape: no declaration, the date-prefixed members match the generic filter", () => {
    expect(resolvePacsEntries(MEMBERS, "48339")).toBeNull();
    expect(resolveLivingAreaSegmentTypeCds("48339")).toBeUndefined();
    const filter = pacsEntryFilterFor("48339");
    expect(filter).toBe(PACS_ENTRY_FILTER);
    expect(MEMBERS.filter(filter)).toEqual([
      "2026-11-24_2026_APPRAISAL_INFO.TXT",
      "2026-11-24_2026_APPRAISAL_IMPROVEMENT_DETAIL.TXT",
    ]);
    // the generic discoverFiles patterns
    expect(MEMBERS.filter((f) => /APPRAISAL_INFO\.TXT$/i.test(f))).toHaveLength(1);
    expect(MEMBERS.filter((f) => /APPRAISAL_IMPROVEMENT_DETAIL\.TXT$/i.test(f))).toHaveLength(1);
  });
});
