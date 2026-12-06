/**
 * Stripped, REAL mapped rows from two county-published exports (Caldwell CAD 2026 certified, Atascosa CAD 2026
 * certified; both PACS layout, both discovered as `published_download`). Owner, mailing and every dollar field
 * were never mapped into these fixtures. This test pins that, and pins the attribution/tag contract.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tagCountyPublished } from "../countyPublishedTag";
import { assertCountyPublishedEntry, type CadCounty } from "../counties";
import type { CadPropertyRecord } from "../types";

const here = dirname(fileURLToPath(import.meta.url));
const load = (n: string) => JSON.parse(readFileSync(join(here, "__fixtures__", n), "utf8")) as Array<Record<string, unknown>>;
const FORBIDDEN = /owner|mailing|mail|value|market|assessed|exempt|dollar|price/i;

describe.each([["caldwell", "Caldwell"], ["atascosa", "Atascosa"]])("%s county-published fixture", (slug, name) => {
  const rows = load(`county_published_${slug}_mapped_sample.json`);
  it("carries only fact fields, never owner / mailing / dollar columns", () => {
    expect(rows.length).toBe(25);
    for (const r of rows) for (const k of Object.keys(r)) expect(k).not.toMatch(FORBIDDEN);
  });
  it("has the fields StratMap drops, tagged per-county-record", () => {
    for (const r of rows) {
      expect(Number(r.legalAcres)).toBeGreaterThan(0);
      expect(Number(r.yearBuilt)).toBeGreaterThan(1700);
      expect(Number(r.livingAreaSqft)).toBeGreaterThan(100);
      expect((r.situsParts as { street: string }).street).toBeTruthy();
      expect(r.legalDescription).toBeTruthy();
      expect(r.propertyUseCode).toBeTruthy();
      expect(r.factSources).toMatchObject({ legalAcres: "per-county-record", yearBuilt: "per-county-record" });
    }
  });
  it("attribution travels with the row", () => {
    const attribution = { text: `Source: ${name} Central Appraisal District appraisal records, 2026 certified roll`, label: `per ${name} appraisal district records`, sourceUrl: "https://example.org/export.zip" };
    const rec = tagCountyPublished({ ...(rows[0] as object), countyFips: "48999", landAcres: null } as unknown as CadPropertyRecord, attribution);
    expect(rec.attribution).toEqual(attribution);
    expect(rec.factSources?.legalAcres).toBe("per-county-record");
  });
});

describe("county-published declaration", () => {
  it("requires attribution", () => {
    const c = { fips: "48999", name: "X", cad: "X CAD", format: "pacs", bulkPage: "https://x", tier: "county-published" } as CadCounty;
    expect(() => assertCountyPublishedEntry(c)).toThrow(/attribution/);
    expect(assertCountyPublishedEntry({ ...c, attribution: { text: "t", label: "l", sourceUrl: "u" } }).fips).toBe("48999");
  });
});
