/**
 * Wichita (48485, WAD) county-published declaration, 2026-12-12 (operator: "yes credit Wichita like Montgomery"), the 48339 pattern. Everything here is SYNTHETIC: rows are built from the layout's
 * own spans, never from the real roll. The real file was only measured in aggregate (record length 9,714 for
 * APPRAISAL_INFO, 622 for APPRAISAL_IMPROVEMENT_DETAIL; PACS layout 8.0.25 posted beside the roll).
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CAD_COUNTIES, COUNTY_PUBLISHED_COUNTIES, assertCountyPublishedEntry, resolveCounty } from "../counties";
import {
  CAD_BULK_SOURCES,
  resolveCadBulkSource,
  resolveLivingAreaSegmentTypeCds,
  resolvePacsEntries,
  resolvePacsExportDeclaration,
} from "../sources";
import { PACS_ENTRY_FILTER, pacsEntryFilterFor } from "../zip";
import { DECLARED_CAD_VINTAGES, resolveDeclaredCadVintage } from "../vintage";
import { APPRAISAL_INFO, IMPROVEMENT_DETAIL, type FieldSpan } from "../pacs/layout";
import { parsePacsExport, readImprovementRollups } from "../pacs/parser";
import { newCounters } from "../types";

// Member names of the district's 2026 certified real roll zip (names only, from the zip's central directory).
const MEMBERS = [
  "2026-07-17_008109_APPRAISAL_ABSTRACT_SUBDV.TXT",
  "2026-07-17_008109_APPRAISAL_AGENT.TXT",
  "2026-07-17_008109_APPRAISAL_ENTITY_INFO.TXT",
  "2026-07-17_008109_APPRAISAL_HEADER.TXT",
  "2026-07-17_008109_APPRAISAL_IMPROVEMENT_DETAIL.TXT",
  "2026-07-17_008109_APPRAISAL_IMPROVEMENT_DETAIL_ATTR.TXT",
  "2026-07-17_008109_APPRAISAL_IMPROVEMENT_INFO.TXT",
  "2026-07-17_008109_APPRAISAL_INFO.TXT",
  "2026-07-17_008109_APPRAISAL_LAND_DETAIL.TXT",
];

describe("48485 Wichita declaration", () => {
  it("declares the 2026 certified roll on the county-published tier, like 48339", () => {
    expect(DECLARED_CAD_VINTAGES["48485"]).toEqual({ taxYear: 2026, tier: "county-published" });
    expect(DECLARED_CAD_VINTAGES["48485"]).toEqual({ ...DECLARED_CAD_VINTAGES["48339"] });
    expect(resolveDeclaredCadVintage("48485")).toEqual({ countyFips: "48485", taxYear: 2026, tier: "county-published" });
  });

  it("is a county-published PACS county (not an untagged cad-export), resolves by fips, carries attribution", () => {
    const c = resolveCounty("48485")!;
    expect(c).toBe(COUNTY_PUBLISHED_COUNTIES["48485"]);
    expect(CAD_COUNTIES["48485"]).toBeUndefined();
    expect(c).toMatchObject({ fips: "48485", name: "Wichita", cad: "WAD", format: "pacs", tier: "county-published" });
    expect(assertCountyPublishedEntry(c).attribution).toEqual({
      text: "Source: Wichita Appraisal District appraisal records, 2026 certified roll",
      label: "per Wichita appraisal district records",
      sourceUrl: "https://wadtx.com/wp-content/uploads/2026/07/2026-CERTIFIED-REAL-ROLL.zip",
      districtName: "Wichita Appraisal District",
      year: 2026,
    });
  });

  it("has an open-fetch-zip source, so stage 3's `--county --target` run needs no --file", () => {
    expect(resolveCadBulkSource("48485")).toEqual({
      mode: "open-fetch-zip",
      url: "https://wadtx.com/wp-content/uploads/2026/07/2026-CERTIFIED-REAL-ROLL.zip",
      label: "2026-CERTIFIED-REAL-ROLL.zip",
    });
    expect(CAD_BULK_SOURCES["48485"]!.mode).toBe("open-fetch-zip");
  });

  it("keeps the generic date-stamped PACS entry patterns (no entry names declared)", () => {
    expect(resolvePacsExportDeclaration("48485")).toEqual({
      livingAreaSegmentTypeCds: expect.arrayContaining(["LV", "LV15", "LV20"]),
    });
    expect(resolvePacsEntries(MEMBERS, "48485")).toBeNull();
    expect(pacsEntryFilterFor("48485")).toBe(PACS_ENTRY_FILTER);
    expect(MEMBERS.filter(pacsEntryFilterFor("48485"))).toEqual([
      "2026-07-17_008109_APPRAISAL_IMPROVEMENT_DETAIL.TXT",
      "2026-07-17_008109_APPRAISAL_INFO.TXT",
    ]);
  });

  it("declares the living-area vocabulary the Wichita export actually uses", () => {
    const cds = resolveLivingAreaSegmentTypeCds("48485")!;
    expect(cds).toEqual(["LV", "LV15", "LV20", "LV2", "LVM", "LVB", "LVB20", "COND MA"]);
    // second-structure quarters, barndo shell, basements, porches, garages are not dwelling living area
    for (const no of ["LVS", "LVS2", "LVSM", "LV BARN", "FB", "UB", "FA", "PCVP", "AG", "DG", "ORUB"]) {
      expect(cds).not.toContain(no);
    }
  });
});

describe("PACS layout 8.0.25 offsets (the posted Appraisal Export Layout 8.0.25, Version Date 03/24/2021)", () => {
  // start/end read off the layout PDF's File #2 table; every field the parser reads is at the same span.
  const L825: Record<string, [number, number]> = {
    propId: [1, 12],
    propTypeCd: [13, 17],
    propValYr: [18, 22],
    supNum: [23, 34],
    geoId: [547, 596],
    pyOwnerName: [609, 678],
    pyAddrLine1: [694, 753],
    pyAddrLine2: [754, 813],
    pyAddrLine3: [814, 873],
    pyAddrCity: [874, 923],
    pyAddrState: [924, 973],
    pyAddrZip: [979, 983],
    pyAddrZipCass: [984, 987],
    situsStreetPrefix: [1040, 1049],
    situsStreet: [1050, 1099],
    situsStreetSuffix: [1100, 1109],
    situsCity: [1110, 1139],
    situsZip: [1140, 1149],
    legalDesc: [1150, 1404],
    legalDesc2: [1405, 1659],
    landHstdVal: [1796, 1810],
    landNonHstdVal: [1811, 1825],
    imprvHstdVal: [1826, 1840],
    imprvNonHstdVal: [1841, 1855],
    agMarket: [1871, 1885],
    timberMarket: [1901, 1915],
    appraisedVal: [1916, 1930],
    assessedVal: [1946, 1960],
    imprvStateCd: [2732, 2741],
    landStateCd: [2742, 2751],
    landAcres: [2772, 2791],
    marketValue: [4214, 4227],
    situsNum: [4460, 4474],
    situsUnit: [4475, 4479],
  };
  it("matches every APPRAISAL_INFO span the parser reads", () => {
    const ours = APPRAISAL_INFO as Record<string, FieldSpan>;
    for (const [k, [start, end]] of Object.entries(L825)) {
      expect(ours[k], k).toEqual({ start, end });
    }
    expect(Object.keys(ours).sort()).toEqual(Object.keys(L825).sort());
  });
  it("matches the APPRAISAL_IMPROVEMENT_DETAIL spans (record length 622)", () => {
    expect(IMPROVEMENT_DETAIL).toMatchObject({
      propId: { start: 1, end: 12 },
      propValYr: { start: 13, end: 16 },
      imprvId: { start: 17, end: 28 },
      typeCd: { start: 41, end: 50 },
      typeDesc: { start: 51, end: 75 },
      yrBuilt: { start: 86, end: 89 },
      area: { start: 94, end: 108 },
    });
  });
});

function place(chars: string[], span: FieldSpan, value: string) {
  const w = span.end - span.start + 1;
  const v = value.slice(0, w).padEnd(w, " ");
  for (let i = 0; i < w; i++) chars[span.start - 1 + i] = v[i]!;
}
/** A synthetic full-width (9,714) Wichita-shaped APPRAISAL_INFO record. */
function infoLine(propId: string): string {
  const c = new Array<string>(9714).fill(" ");
  place(c, APPRAISAL_INFO.propId, propId.padStart(12, "0"));
  place(c, APPRAISAL_INFO.propTypeCd, "R");
  place(c, APPRAISAL_INFO.propValYr, "02026");
  place(c, APPRAISAL_INFO.supNum, "000000000000");
  place(c, APPRAISAL_INFO.geoId, `SYN-${propId}`);
  place(c, APPRAISAL_INFO.pyOwnerName, "SYNTHETIC OWNER ONE");
  place(c, APPRAISAL_INFO.situsNum, "100");
  place(c, APPRAISAL_INFO.situsStreet, "TESTVILLE");
  place(c, APPRAISAL_INFO.situsStreetSuffix, "ST");
  place(c, APPRAISAL_INFO.situsCity, "NOWHERE");
  place(c, APPRAISAL_INFO.situsZip, "76300");
  place(c, APPRAISAL_INFO.imprvStateCd, "A1");
  place(c, APPRAISAL_INFO.landAcres, "00000000000000052500");
  return c.join("");
}
/** A synthetic 622-char APPRAISAL_IMPROVEMENT_DETAIL record. */
function impLine(propId: string, imprvId: string, typeCd: string, desc: string, yr: string, area: string): string {
  const c = new Array<string>(622).fill(" ");
  place(c, IMPROVEMENT_DETAIL.propId, propId.padStart(12, "0"));
  place(c, IMPROVEMENT_DETAIL.propValYr, "2026");
  place(c, IMPROVEMENT_DETAIL.imprvId, imprvId.padStart(12, "0"));
  place(c, IMPROVEMENT_DETAIL.typeCd, typeCd);
  place(c, IMPROVEMENT_DETAIL.typeDesc, desc);
  place(c, IMPROVEMENT_DETAIL.yrBuilt, yr);
  place(c, IMPROVEMENT_DETAIL.area, area.padStart(15, "0"));
  return c.join("");
}

async function fixtures() {
  const dir = await mkdtemp(join(tmpdir(), "wichita-"));
  const info = join(dir, "2026-07-17_000000_APPRAISAL_INFO.TXT");
  const det = join(dir, "2026-07-17_000000_APPRAISAL_IMPROVEMENT_DETAIL.TXT");
  await writeFile(info, infoLine("7") + "\r\n" + infoLine("8") + "\r\n");
  await writeFile(
    det,
    [
      // prop 7: a 2-story dwelling (LV 1200 + LV20 800) with porch, garage, utility building and a second-structure unit.
      impLine("7", "1", "LV", "LIVING AREA", "1985", "1200"),
      impLine("7", "1", "LV20", "2 STORY LV", "1985", "800"),
      impLine("7", "1", "PCVP", "COVERED PORCH", "1985", "300"),
      impLine("7", "1", "AG", "ATTACHED GARAGE", "1985", "400"),
      impLine("7", "2", "ORUB", "UTILITY BLDG", "2001", "120"),
      impLine("7", "3", "LVS", "2nd structure/living quar", "2010", "500"),
      // prop 8: Main Area only (the generic "MAIN AREA" match still applies).
      impLine("8", "1", "MA", "Main Area", "1999", "900"),
    ].join("\r\n") + "\r\n",
  );
  return { info, det };
}

describe("Wichita PACS export parses (synthetic rows)", () => {
  it("rolls up LV/LV20/MA living area, not porch, garage, utility or second-structure segments", async () => {
    const { det } = await fixtures();
    const r = await readImprovementRollups(det, "48485");
    expect(r.get("7:2026")).toEqual({ yearBuilt: 1985, livingAreaSqft: 2000 });
    expect(r.get("8:2026")).toEqual({ yearBuilt: 1999, livingAreaSqft: 900 });
  });

  it("without the declared vocabulary the same file would lose the dwelling (why the declaration exists)", async () => {
    const { det } = await fixtures();
    const r = await readImprovementRollups(det, "48999"); // undeclared county: only "MAIN AREA"
    expect(r.get("7:2026")).toBeUndefined();
    expect(r.get("8:2026")).toEqual({ yearBuilt: 1999, livingAreaSqft: 900 });
  });

  it("parses a full-width record: tax year 2026, situs, acres, state code", async () => {
    const { info, det } = await fixtures();
    const counters = newCounters();
    const recs = [];
    for await (const r of parsePacsExport({ countyFips: "48485", infoFile: info, improvementDetailFile: det }, counters)) recs.push(r);
    expect(recs).toHaveLength(2);
    expect(counters.rowsRead).toBe(2);
    const r = recs[0]!;
    expect(r.propId).toBe("7");
    expect(r.taxYear).toBe(2026);
    expect(r.yearBuilt).toBe(1985);
    expect(r.livingAreaSqft).toBe(2000);
    expect(r.propertyUseCode).toBe("A1");
  });

  it("county-published parse: main-improvement rollup, stated acres, per-county-record tags, no owner in the tags", async () => {
    const { info, det } = await fixtures();
    const county = resolveCounty("48485")!;
    const recs = [];
    for await (const r of parsePacsExport(
      { countyFips: "48485", infoFile: info, improvementDetailFile: det, countyPublished: county.tier === "county-published" },
      newCounters(),
    )) recs.push(r);
    const r = recs[0]!;
    expect(r.legalAcres).toBe("5.2500");
    expect(r.yearBuilt).toBe(1985);
    expect(r.livingAreaSqft).toBe(2000);
    expect(r.factSources).toMatchObject({ yearBuilt: "per-county-record", livingAreaSqft: "per-county-record", legalAcres: "per-county-record" });
    expect(JSON.stringify(r.factSources)).not.toMatch(/owner|mailing/i);
    const m = await readImprovementRollups((await fixtures()).det, "48485", "main-improvement");
    expect(m.get("7:2026")).toEqual({ yearBuilt: 1985, livingAreaSqft: 2000 });
  });
});
