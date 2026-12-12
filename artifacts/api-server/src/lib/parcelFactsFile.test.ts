import { describe, expect, it } from "vitest";
import {
  buildConstraintIndexForCounty,
  indexRowFromBake,
  type BakeRow,
  type ConstraintBuildStore,
  type ConstraintIndexColumns,
} from "./parcelConstraintIndexBuild";
import { buildConstraintSearchSql } from "./parcelConstraintSearch";
import { loadParcelFacts, parseParcelFactsLine, type ParcelFacts } from "./parcelFactsFile";

const ctx = { buildRunId: "11111111-1111-4111-8111-111111111111", builtAt: new Date("2026-12-11T00:00:00Z") };
const tier1 = (acres: number) => ({ baseFacts: { acreage: { value: acres, method: "shoelace-wgs84" } } });
const bakeRow = (acct: string): BakeRow => ({ placeKey: `node:48491:${acct}`, payloadJson: tier1(2), snapshotAt: "2026-11-01T00:00:00Z" });
const keys = (...accts: string[]) => new Set(accts.map((a) => `48491:${a}`));

/** Real-shaped lines, as the export in the PR body emits them (one parcel_record parcel per line). */
const LINES = {
  inSfha: { key: "48491:R000123", flood: { sfha: true, zones: ["AE", "X"] }, cityLimits: { status: "incorporated", city: "Georgetown" }, etj: { status: "absent", city: "Georgetown", absentVerified: true }, specialDistrict: { names: ["WILCO MUD 4", "WILCO ESD 1"] } },
  outSfha: { key: "48491:R000124", flood: { sfha: false, zones: ["X"] }, cityLimits: { status: "unincorporated", city: null }, etj: { status: "present", city: "Round Rock" }, specialDistrict: { absentVerified: true } },
  unmeasured: { key: "48491:R000125", flood: null, cityLimits: null, etj: null, specialDistrict: null },
};
const ndjson = (...objs: unknown[]) => objs.map((o) => (typeof o === "string" ? o : JSON.stringify(o))).join("\n") + "\n";
async function* chunks(text: string, size = 17): AsyncGenerator<string> {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}
const rowFor = (acct: string, facts?: ParcelFacts) => indexRowFromBake(bakeRow(acct), "48491", ctx, facts)!;
const factsOf = (line: unknown): ParcelFacts => {
  const r = parseParcelFactsLine(JSON.stringify(line));
  if (!r.ok) throw new Error("fixture line is malformed");
  return r.facts;
};

describe("facts file -> index columns", () => {
  it("flood sfha true is present with the flag true; the is_true predicate reads exactly those columns", () => {
    const row = rowFor("R000123", factsOf(LINES.inSfha));
    expect(row.floodState).toBe("present");
    expect(row.floodInSfha).toBe(true);
    expect(row.floodZone).toBe("AE");
    const sql = buildConstraintSearchSql({ countyFips: "48491", filters: [{ rail: "flood", op: "is_true" }], cap: 10 });
    expect(JSON.stringify(sql)).toContain("flood_state = 'present' and flood_in_sfha is true");
  });
  it("flood sfha false is present with the flag false (is_false matches it, is_true does not)", () => {
    const row = rowFor("R000124", factsOf(LINES.outSfha));
    expect(row.floodState).toBe("present");
    expect(row.floodInSfha).toBe(false);
    expect(row.floodZone).toBe("X");
    const sql = buildConstraintSearchSql({ countyFips: "48491", filters: [{ rail: "flood", op: "is_false" }], cap: 10 });
    expect(JSON.stringify(sql)).toContain("flood_state = 'present' and flood_in_sfha is false");
  });
  it("cityLimits incorporated and unincorporated land in the table's closed grammar, eq reads that column", () => {
    const inCity = rowFor("R000123", factsOf(LINES.inSfha));
    expect(inCity.cityLimitsState).toBe("present");
    expect(inCity.cityLimits).toBe("in-city");
    const out = rowFor("R000124", factsOf(LINES.outSfha));
    expect(out.cityLimitsState).toBe("present");
    expect(out.cityLimits).toBe("unincorporated");
    const sql = buildConstraintSearchSql({ countyFips: "48491", filters: [{ rail: "cityLimits", op: "eq", text: "in-city" }], cap: 10 });
    expect(JSON.stringify(sql)).toContain("city_limits_state = 'present' and city_limits = $2");
    expect(JSON.stringify(sql)).toContain("in-city");
  });
  it("cityLimits does not move zoning (the jurisdiction input also feeds the zoning cell)", () => {
    const without = rowFor("R000124");
    const withFacts = rowFor("R000124", factsOf(LINES.outSfha));
    expect(withFacts.zoningState).toBe(without.zoningState);
  });
  it("etj present stores the city; a verified etj absence is measured absent; special district likewise", () => {
    const present = rowFor("R000124", factsOf(LINES.outSfha));
    expect(present.etjState).toBe("present");
    expect(present.etj).toBe("Round Rock");
    expect(present.specialDistrictState).toBe("absent-verified");
    expect(present.specialDistrictId).toBeNull();
    const absent = rowFor("R000123", factsOf(LINES.inSfha));
    expect(absent.etjState).toBe("absent-verified");
    expect(absent.etj).toBeNull();
    expect(absent.specialDistrictState).toBe("present");
    expect(absent.specialDistrictId).toBe("WILCO ESD 1");
  });
  it("null rails stay unmeasured: no value, no flag, state is what it was without the file", () => {
    const row = rowFor("R000125", factsOf(LINES.unmeasured));
    expect(row.floodState).not.toBe("present");
    expect(row.floodInSfha).toBeNull();
    expect(row.cityLimitsState).not.toBe("present");
    expect(row.etjState).toBe("unread");
    expect(row.specialDistrictState).toBe("unknown");
    expect(factsOf(LINES.unmeasured)).toEqual({});
  });
  it("an absence the source did not verify is unmeasured, not absent", () => {
    const unverified = factsOf({ key: "48491:R1", etj: { status: "absent", city: null }, specialDistrict: { absentVerified: false } });
    expect(unverified.etj).toBeUndefined();
    expect(unverified.specialDistrict).toBeUndefined();
    const row = rowFor("R1", unverified);
    expect(row.etjState).toBe("unread");
    expect(row.specialDistrictState).toBe("unknown");
  });
});

describe("loadParcelFacts", () => {
  it("skips and counts malformed lines, keeps the good ones across chunk boundaries", async () => {
    const text = ndjson(
      LINES.inSfha,
      "{not json",
      { key: "48491:R9", flood: { sfha: "yes", zones: [] } },
      { key: "bad key", flood: null },
      "[1,2]",
      LINES.outSfha,
    );
    const load = await loadParcelFacts(chunks(text), { countyFips: "48491", keys: keys("R000123", "R000124") });
    expect(load.malformed).toBe(4);
    expect(load.facts.size).toBe(2);
    expect(load.linesRead).toBe(6);
    expect(load.measuredInFile).toEqual({ flood: 2, cityLimits: 2, etj: 2, specialDistrict: 2 });
  });
  it("ignores keys outside the key set and other counties, and counts them", async () => {
    const text = ndjson(LINES.inSfha, LINES.outSfha, { key: "48055:R1", flood: { sfha: true, zones: ["AE"] } });
    const load = await loadParcelFacts(chunks(text), { countyFips: "48491", keys: keys("R000123") });
    expect([...load.facts.keys()]).toEqual(["48491:R000123"]);
    expect(load.ignoredKeys).toBe(2);
  });
  it("a build writes facts only for keys in the set", async () => {
    const load = await loadParcelFacts(chunks(ndjson(LINES.inSfha, LINES.outSfha)), { countyFips: "48491", keys: keys("R000123") });
    const written: ConstraintIndexColumns[] = [];
    const store: ConstraintBuildStore = {
      tryLockCounty: async () => ({ release: async () => undefined }),
      countExistingRows: async () => 0,
      readExistingPropIds: async () => [],
      insertLedgerStarted: async () => undefined,
      readBakeBatch: async ({ after }) => (after ? [] : [bakeRow("R000123"), bakeRow("R000124")]),
      upsertRows: async (rows) => void written.push(...rows),
      deleteSupersededRows: async () => 0,
      finishLedger: async () => undefined,
    };
    const r = await buildConstraintIndexForCounty({
      countyFips: "48491", invocation: "t", store, dryRun: true, parcelKeys: keys("R000123", "R000124"), parcelFacts: load,
    });
    expect(r).toMatchObject({ ok: true, dryRun: true, wouldWrite: 2 });
    const report = (r as { factsFile?: { measuredRows: Record<string, number>; malformed: number } }).factsFile!;
    // R000124 is in the parcel-keys set but its facts line was not in the facts key set: unmeasured.
    expect(report.measuredRows).toEqual({ flood: 1, cityLimits: 1, etj: 1, specialDistrict: 1 });
    expect(report.malformed).toBe(0);
    expect(written).toHaveLength(0);
  });
  it("bounds a line longer than the cap (no unbounded buffer), counts it, and recovers on the next line", async () => {
    const huge = JSON.stringify({ key: "48491:R5", flood: { sfha: true, zones: ["A".repeat(500)] } });
    const text = huge + "\n" + ndjson(LINES.inSfha);
    const load = await loadParcelFacts(chunks(text, 64), { countyFips: "48491", keys: keys("R000123", "R5"), maxLineChars: 400 });
    expect(load.malformed).toBe(1);
    expect(load.facts.size).toBe(1);
  });
  it("stops at the total-lines cap and says so", async () => {
    const text = ndjson(LINES.inSfha, LINES.outSfha, LINES.unmeasured);
    const load = await loadParcelFacts(chunks(text), { countyFips: "48491", maxLines: 2 });
    expect(load.truncated).toBe("max-lines");
    expect(load.linesRead).toBe(2);
  });
  it("stops at the wall clock and says so", async () => {
    let t = 0;
    const load = await loadParcelFacts(chunks(ndjson(LINES.inSfha, LINES.outSfha), 8), {
      countyFips: "48491", maxWallMs: 100, now: () => (t += 60),
    });
    expect(load.truncated).toBe("wall-clock");
  });
  it("a truncated load is refused by the build, nothing is touched", async () => {
    const load = await loadParcelFacts(chunks(ndjson(LINES.inSfha)), { countyFips: "48491", maxLines: 0 });
    const calls: string[] = [];
    const store = new Proxy({}, { get: (_t, p) => () => void calls.push(String(p)) }) as ConstraintBuildStore;
    const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, dryRun: true, parcelFacts: load });
    expect(r).toMatchObject({ ok: false, refused: true });
    expect(calls).toEqual([]);
  });
  it("without a facts file the build result has no factsFile section (behaviour unchanged)", async () => {
    const store: ConstraintBuildStore = {
      tryLockCounty: async () => null,
      countExistingRows: async () => 0,
      readExistingPropIds: async () => [],
      insertLedgerStarted: async () => undefined,
      readBakeBatch: async ({ after }) => (after ? [] : [bakeRow("R000123")]),
      upsertRows: async () => undefined,
      deleteSupersededRows: async () => 0,
      finishLedger: async () => undefined,
    };
    const r = await buildConstraintIndexForCounty({ countyFips: "48491", invocation: "t", store, dryRun: true, parcelKeys: keys("R000123") });
    expect(r).toMatchObject({ ok: true, wouldWrite: 1 });
    expect("factsFile" in (r as object)).toBe(false);
  });
});
