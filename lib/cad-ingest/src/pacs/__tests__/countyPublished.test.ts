/**
 * `county-published` tier behaviour of the PACS parser (L5). Fully SYNTHETIC rows built from the layout's
 * own spans: no real county data, no real owner or mailing text.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePacsExport, readImprovementRollups } from "../parser";
import { APPRAISAL_INFO, IMPROVEMENT_DETAIL, APPRAISAL_INFO_MIN_LEN, type FieldSpan } from "../layout";
import { newCounters } from "../../types";
import { formatSourceVintage, parseSourceVintage } from "../../tier";
import { resolveCounty } from "../../counties";

function place(chars: string[], span: FieldSpan, value: string) {
  const w = span.end - span.start + 1;
  const v = value.slice(0, w).padEnd(w, " ");
  for (let i = 0; i < w; i++) chars[span.start - 1 + i] = v[i]!;
}
function infoLine(propId: string): string {
  const c = new Array<string>(APPRAISAL_INFO_MIN_LEN + 20).fill(" ");
  place(c, APPRAISAL_INFO.propId, propId.padStart(12, "0"));
  place(c, APPRAISAL_INFO.propValYr, "2026");
  place(c, APPRAISAL_INFO.pyOwnerName, "SYNTHETIC OWNER ONE");
  place(c, APPRAISAL_INFO.pyAddrLine1, "1 SYNTHETIC MAILING RD");
  place(c, APPRAISAL_INFO.situsNum, "100");
  place(c, APPRAISAL_INFO.situsStreetPrefix, "N");
  place(c, APPRAISAL_INFO.situsStreet, "TESTVILLE");
  place(c, APPRAISAL_INFO.situsStreetSuffix, "ST");
  place(c, APPRAISAL_INFO.situsCity, "NOWHERE");
  place(c, APPRAISAL_INFO.situsZip, "78000");
  place(c, APPRAISAL_INFO.legalDesc, "LOT 4 BLK # 2 SYNTHETIC ADDN");
  place(c, APPRAISAL_INFO.imprvStateCd, "A1");
  place(c, APPRAISAL_INFO.landAcres, "00000000000000052500"); // implied 4 decimals -> 5.2500
  return c.join("");
}
function impLine(propId: string, imprvId: string, typeCd: string, desc: string, yr: string, area: string): string {
  const c = new Array<string>(130).fill(" ");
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
  const dir = await mkdtemp(join(tmpdir(), "cp-"));
  const info = join(dir, "info.txt");
  const det = join(dir, "det.txt");
  await writeFile(info, infoLine("7") + "\n");
  // Improvement 11: older small dwelling (1950, 600 sf). Improvement 12: the main house (1999, 2000 sf).
  await writeFile(
    det,
    [
      impLine("7", "11", "MA", "MAIN AREA", "1950", "600"),
      impLine("7", "12", "MA", "MAIN AREA", "1999", "1500"),
      impLine("7", "12", "MA2", "MAIN AREA 2ND", "2001", "500"),
      impLine("7", "12", "OP", "COVERED PORCH", "1999", "300"),
    ].join("\n") + "\n",
  );
  return { info, det };
}

describe("county-published PACS rollup", () => {
  it("default mode keeps the legacy roll-up (earliest year over every living segment)", async () => {
    const { det } = await fixtures();
    const r = await readImprovementRollups(det, "48999");
    expect(r.get("7:2026")).toEqual({ yearBuilt: 1950, livingAreaSqft: 2600 });
  });

  it("main-improvement mode takes year and area from the largest improvement only", async () => {
    const { det } = await fixtures();
    const r = await readImprovementRollups(det, "48999", "main-improvement");
    expect(r.get("7:2026")).toEqual({ yearBuilt: 1999, livingAreaSqft: 2000 });
  });

  it("emits stated acres, situs parts, verbatim legal description with '#', and fact tags", async () => {
    const { info, det } = await fixtures();
    const recs = [];
    for await (const r of parsePacsExport({ countyFips: "48999", infoFile: info, improvementDetailFile: det, countyPublished: true }, newCounters())) recs.push(r);
    expect(recs).toHaveLength(1);
    const r = recs[0]!;
    expect(r.legalAcres).toBe("5.2500");
    expect(r.legalDescription).toBe("LOT 4 BLK # 2 SYNTHETIC ADDN");
    expect(r.situsParts).toMatchObject({ number: "100", prefix: "N", street: "TESTVILLE", suffix: "ST", city: "NOWHERE", zip: "78000" });
    expect(r.propertyUseCode).toBe("A1");
    expect(r.yearBuilt).toBe(1999);
    expect(r.factSources).toMatchObject({ legalAcres: "per-county-record", yearBuilt: "per-county-record", livingAreaSqft: "per-county-record", situsAddress: "per-county-record", legalDescription: "per-county-record", propertyUseCode: "per-county-record" });
    // owner/mailing stay in the existing gated fields only, never in the tag map or the parts
    expect(JSON.stringify(r.factSources)).not.toMatch(/owner|mailing/i);
    expect(JSON.stringify(r.situsParts)).not.toMatch(/SYNTHETIC OWNER|MAILING/);
  });

  it("other tiers get none of the county-published extras", async () => {
    const { info, det } = await fixtures();
    const recs = [];
    for await (const r of parsePacsExport({ countyFips: "48999", infoFile: info, improvementDetailFile: det }, newCounters())) recs.push(r);
    expect(recs[0]!.factSources).toBeUndefined();
    expect(recs[0]!.situsParts).toBeUndefined();
    expect(recs[0]!.yearBuilt).toBe(1950);
  });
});

describe("county-published tier stamp", () => {
  it("round-trips through source_vintage", () => {
    const v = formatSourceVintage({ tier: "county-published", adapter: "pacs", drop: "2026-certified" });
    expect(v).toBe("tier:county-published;adapter:pacs;drop:2026-certified");
    expect(parseSourceVintage(v).tier).toBe("county-published");
  });
  it("no county is on the tier until a discovery + validation run lands one", () => {
    expect(resolveCounty("48999")).toBeUndefined();
  });
});
