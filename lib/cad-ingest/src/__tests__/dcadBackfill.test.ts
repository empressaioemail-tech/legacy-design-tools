/**
 * Declared second-vintage back-fill (Nick 2026-12-24, Dallas 48113). Synthetic rows only.
 */

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CadBackfillError,
  filterBackfillRecords,
  newBackfillCounters,
  readDeclaredPropIdsFromAccountInfo,
} from "../backfill";
import { parseDcadCertifiedExport } from "../vendors/dcad-certified/parser";
import {
  DECLARED_CAD_BACKFILL,
  DECLARED_CAD_VINTAGES,
  tryResolveDeclaredCadBackfill,
  tryResolveDeclaredCadVintage,
} from "../vintage";
import { formatSourceVintage, parseSourceVintage } from "../tier";
import { newCounters } from "../types";
import type { CadPropertyRecord } from "../types";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => join(here, "__fixtures__", name);

function rec(propId: string, taxYear: number): CadPropertyRecord {
  return {
    countyFips: "48113",
    propId,
    taxYear,
    ownerName: null,
    ownerMailingAddress: null,
    situsAddress: null,
    situsCity: null,
    situsZip: null,
    legalDescription: null,
    exemptionCodes: null,
    landValue: null,
    improvementValue: null,
    marketValue: null,
    assessedValue: null,
    yearBuilt: null,
    livingAreaSqft: null,
    landAcres: null,
    propertyUseCode: null,
    quickRefId: null,
    propertyNumber: null,
  };
}

async function drain(
  records: CadPropertyRecord[],
  declared: string[],
): Promise<{ out: CadPropertyRecord[]; counters: ReturnType<typeof newBackfillCounters> }> {
  const counters = newBackfillCounters();
  const out: CadPropertyRecord[] = [];
  for await (const r of filterBackfillRecords(records, {
    backfill: { countyFips: "48113", taxYear: 2025, declaredTaxYear: 2026 },
    declaredPropIds: new Set(declared),
    counters,
  })) {
    out.push(r);
  }
  return { out, counters };
}

describe("declared back-fill registry", () => {
  it("declares Dallas 2025 behind the 2026 declared vintage, and nothing else", () => {
    expect(DECLARED_CAD_BACKFILL).toEqual({
      "48113": { taxYear: 2025, ruling: "Nick 2026-12-24" },
    });
    expect(tryResolveDeclaredCadBackfill("48113")).toMatchObject({
      countyFips: "48113",
      taxYear: 2025,
      declaredTaxYear: 2026,
    });
    // The declared (served) vintage is NOT widened.
    expect(tryResolveDeclaredCadVintage("48113")).toEqual({
      countyFips: "48113",
      taxYear: 2026,
      tier: "cad-export",
    });
    expect(DECLARED_CAD_VINTAGES["48113"]).toEqual({ taxYear: 2026, tier: "cad-export" });
  });

  it("other counties have no back-fill", () => {
    for (const fips of ["48439", "48453", "48491", "48021", "48055", "48209", "48201"]) {
      expect(tryResolveDeclaredCadBackfill(fips)).toBeNull();
    }
  });
});

describe("source_vintage back-fill segment", () => {
  it("keeps the cad-export prefix and names the year", () => {
    const v = formatSourceVintage({
      tier: "cad-export",
      adapter: "dcad-certified",
      drop: "DCAD2025",
      backfill: 2025,
    });
    expect(v.startsWith("tier:cad-export;")).toBe(true);
    expect(v).toBe("tier:cad-export;adapter:dcad-certified;drop:DCAD2025;backfill:2025");
    expect(parseSourceVintage(v)).toMatchObject({ tier: "cad-export", backfill: 2025 });
  });

  it("an ordinary load has no back-fill segment", () => {
    const v = formatSourceVintage({ tier: "cad-export", adapter: "dcad-certified", drop: "DCAD2026" });
    expect(v).not.toContain("backfill");
    expect(parseSourceVintage(v).backfill).toBeUndefined();
  });
});

describe("filterBackfillRecords", () => {
  it("2026 wins: an account the declared roll holds is never back-filled", async () => {
    const { out, counters } = await drain(
      [rec("0001", 2025), rec("0002", 2025), rec("0003", 2025)],
      ["0001", "0002"],
    );
    expect(out.map((r) => r.propId)).toEqual(["0003"]);
    expect(counters).toEqual({ seen: 3, skippedPresentInDeclared: 2, backfilled: 1 });
  });

  it("a 2025-only account loads tagged 2025", async () => {
    const { out } = await drain([rec("0009", 2025)], ["0001"]);
    expect(out).toHaveLength(1);
    expect(out[0].taxYear).toBe(2025);
  });

  it("a row stating any other year is refused, never relabelled", async () => {
    await expect(drain([rec("0009", 2026)], ["0001"])).rejects.toMatchObject({
      code: "TAX_YEAR_MISMATCH",
    });
    await expect(drain([rec("0009", 2024)], ["0001"])).rejects.toBeInstanceOf(CadBackfillError);
  });

  it("an empty declared roll refuses (absent-from-nothing would be every account)", async () => {
    await expect(drain([rec("0009", 2025)], [])).rejects.toMatchObject({
      code: "DECLARED_ROLL_EMPTY",
    });
  });

  it("refuses a record of another county", async () => {
    const other = { ...rec("0009", 2025), countyFips: "48439" };
    await expect(drain([other], ["0001"])).rejects.toMatchObject({ code: "COUNTY_MISMATCH" });
  });
});

describe("DCAD fixtures end to end (parser -> filter)", () => {
  it("reads declared ids from the 2026 file only, and back-fills 2025-only accounts", async () => {
    const declared = await readDeclaredPropIdsFromAccountInfo(
      fx("dcad_backfill_declared_2026.csv"),
      2026,
    );
    expect([...declared].sort()).toEqual(["00000000000000001", "00000000000000002"]);
    // The 2025 file's rows are not counted as declared-year accounts.
    expect(
      (await readDeclaredPropIdsFromAccountInfo(fx("dcad_backfill_prior_2025.csv"), 2026)).size,
    ).toBe(0);

    const counters = newBackfillCounters();
    const out: CadPropertyRecord[] = [];
    for await (const r of filterBackfillRecords(
      parseDcadCertifiedExport(
        { countyFips: "48113", accountInfoFile: fx("dcad_backfill_prior_2025.csv") },
        newCounters(),
      ),
      {
        backfill: { countyFips: "48113", taxYear: 2025, declaredTaxYear: 2026 },
        declaredPropIds: declared,
        counters,
      },
    )) {
      out.push(r);
    }
    expect(out.map((r) => r.propId).sort()).toEqual(["00000000000000003", "00000000000000004"]);
    expect(out.every((r) => r.taxYear === 2025)).toBe(true);
    expect(counters.skippedPresentInDeclared).toBe(1);
  });
});

describe("cad-ingest CLI --backfill-tax-year (dry-run, fixtures)", () => {
  const pkgRoot = join(here, "..", "..");
  function run(args: string[]) {
    const r = spawnSync("npx", ["tsx", "src/cli.ts", ...args], {
      cwd: pkgRoot,
      encoding: "utf8",
      shell: true,
      env: { ...process.env, DATABASE_URL: "", TEST_DATABASE_URL: "" },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }
  const prior = fx("dcad_backfill_prior_2025.csv");
  const declared = fx("dcad_backfill_declared_2026.csv");

  it("loads only the 2025-only accounts and stamps the back-fill vintage", () => {
    const r = run([
      "--county=48113",
      `--file=${prior}`,
      "--backfill-tax-year=2025",
      `--declared-roll-file=${declared}`,
      "--dry-run",
    ]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("backfill:2025");
    expect(r.out).toMatch(/back-fill 2025:\s+2 loaded, 1 skipped/);
  });

  it("refuses a back-fill year that is not the declared one", () => {
    const r = run([
      "--county=48113",
      `--file=${prior}`,
      "--backfill-tax-year=2024",
      `--declared-roll-file=${declared}`,
      "--dry-run",
    ]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("not the declared back-fill year 2025");
  });

  it("refuses a county with no declared back-fill", () => {
    const r = run(["--county=48439", `--file=${prior}`, "--backfill-tax-year=2025", "--dry-run"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("has no declared back-fill");
  });

  it("refuses without --file (the open-fetch default is the declared year)", () => {
    const r = run(["--county=48113", "--backfill-tax-year=2025", `--declared-roll-file=${declared}`, "--dry-run"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("requires --file");
  });

  it("a dry-run without --declared-roll-file refuses", () => {
    const r = run(["--county=48113", `--file=${prior}`, "--backfill-tax-year=2025", "--dry-run"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("--declared-roll-file");
  });

  it("refuses when the file's rows state a different year than the back-fill year (never relabelled)", () => {
    const r = run([
      "--county=48113",
      `--file=${declared}`,
      "--backfill-tax-year=2025",
      `--declared-roll-file=${declared}`,
      "--dry-run",
    ]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("TAX_YEAR_MISMATCH");
  });
});
