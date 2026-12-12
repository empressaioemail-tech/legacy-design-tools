/**
 * The write half of the parcel constraint index (P-106), which #580 shipped
 * without: the table (migration 0094), the projection (parcelConstraintProjection)
 * and the search (parcelConstraintSearch) existed, and nothing ever wrote a row.
 * That is why find_parcels refuses constraint_projection_missing for Bastrop
 * (48021) and every other county: the table is empty, not stale.
 *
 * This module only READS the tier-1 bake (`place_layer_snapshots`,
 * adapter `node-facets:tier1`) and WRITES `pe_parcel_constraint_index` plus its
 * build ledger `pe_parcel_constraint_index_builds`. It is run by an operator
 * through scripts/build-constraint-index.mts, never from a request path.
 *
 * Rails this build fills from the bake: acreage (baseFacts.acreage.value), landUse
 * (baseFacts.landUse.code), zoningDistrict (zoning.district), and the CAD rails marketValue,
 * landValue, improvementValue (baseFacts.cadRoll.<field>.v) and yearBuilt (baseFacts.yearBuilt.v).
 * The bake stores those CAD cells as { v, source, vintage } objects, not bare numbers.
 * The four rails below are NOT in the bake. They stay unmeasured unless the operator supplies a
 * --parcel-facts-file (parcelFactsFile.ts), exported read-only from the Factory's parcel_record; a
 * parcel the file states a determination for gets that rail filled through the SAME projection cells
 * (flood, specialDistrict, cityLimits) and an etj cell of the same shape; every other parcel is as
 * before. Without the file nothing changes.
 * NOT in the bake, so never filled here without that file and left in their honest state (unknown, never invented):
 * flood and specialDistrict (parcel_record / substrate atoms, not this store), cityLimits and the
 * zoning-absence half (landing_parcel_jurisdiction / parcel_record, no row read), and etj (declared
 * ahead). A filter on one of those is declined with constraint_rail_unmeasured once its county share
 * is over the ceiling, or comes back notEvaluated below it, never as a match.
 */

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  CONSTRAINT_SEARCH_COUNTIES,
} from "./parcelConstraintSearch";
import {
  projectConstraintCells,
  type ConstraintCell,
  type ConstraintProjectionRow,
} from "./parcelConstraintProjection";
import { type ParcelFactRail, type ParcelFacts, type ParcelFactsLoad } from "./parcelFactsFile";

export const CONSTRAINT_BUILD_TIER1_ADAPTER_KEY = "node-facets:tier1";
export const CONSTRAINT_BUILD_BATCH = 1_000;
/** A rebuild that wrote fewer than this share of the rows already there may not delete the rest. */
export const CONSTRAINT_BUILD_SHRINK_FLOOR = 0.9;

/** Half-open place_key range for one county: `node:48021:` up to `node:48021;`. */
export function placeKeyRangeForCounty(countyFips: string): { lo: string; hi: string } {
  return { lo: `node:${countyFips}:`, hi: `node:${countyFips};` };
}

/** parcel_record place_key form of a bake key: `node:48491:R123` -> `48491:R123`. */
export function parcelRecordKeyForProp(countyFips: string, propId: string): string {
  return `${countyFips}:${propId}`;
}

/**
 * Parse a --parcel-keys-file: newline-separated parcel_record place keys "<fips>:<acct>". Blank lines and
 * "#" comments are skipped, whitespace trimmed (a CRLF file works); keys for other counties are ignored.
 */
export function parseParcelKeysFile(text: string, countyFips: string): Set<string> {
  const prefix = `${countyFips}:`;
  const keys = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || !line.startsWith(prefix)) continue;
    keys.add(line);
  }
  return keys;
}

/** The prop id inside a `node:<fips>:<propId>` place key, or null when it is not one. */
export function propIdFromPlaceKey(placeKey: string, countyFips: string): string | null {
  const prefix = `node:${countyFips}:`;
  if (!placeKey.startsWith(prefix)) return null;
  const propId = placeKey.slice(prefix.length).trim();
  // pe_pci_prop_id_chk: blank and "0" are not parcels.
  return propId === "" || propId === "0" ? null : propId;
}

const valueOnlyWhenPresent = <T>(cell: ConstraintCell, value: T | null): T | null =>
  cell.state === "present" ? value : null;

/** The column values of one index row (snake-free: names match the drizzle table). */
export type ConstraintIndexColumns = {
  countyFips: string;
  propId: string;
  parcelNodeId: string;
  builtAt: Date;
  bakeSnapshotAt: Date | null;
  buildRunId: string;
  acreageAcres: string | null;
  acreageState: string;
  landUseCode: string | null;
  landUseState: string;
  cityLimits: string | null;
  cityLimitsState: string;
  etj: string | null;
  etjState: string;
  zoningDistrict: string | null;
  zoningState: string;
  floodZone: string | null;
  floodInSfha: boolean | null;
  floodState: string;
  specialDistrictId: string | null;
  specialDistrictState: string;
  marketValue: number | null;
  marketValueState: string;
  landValue: number | null;
  landValueState: string;
  improvementValue: number | null;
  improvementValueState: string;
  yearBuilt: number | null;
  yearBuiltState: string;
};

/**
 * Projection -> table columns. The DDL checks "a value exists iff the state is
 * present" (pe_pci_*_value_state_chk), so a value is carried only under
 * `present`, whatever the cell happens to hold.
 */
export function columnsFromProjection(
  row: ConstraintProjectionRow,
  ctx: { buildRunId: string; builtAt: Date },
): ConstraintIndexColumns {
  const c = row.cells;
  const flag = c.flood.state === "present" ? c.flood.flag : null;
  return {
    countyFips: row.countyFips,
    propId: row.propId,
    parcelNodeId: row.parcelNodeId,
    builtAt: ctx.builtAt,
    bakeSnapshotAt: row.bakeSnapshotAt ? new Date(row.bakeSnapshotAt) : null,
    buildRunId: ctx.buildRunId,
    acreageAcres: valueOnlyWhenPresent(c.acreage, c.acreage.number)?.toString() ?? null,
    acreageState: c.acreage.state,
    landUseCode: valueOnlyWhenPresent(c.landUse, c.landUse.text),
    landUseState: c.landUse.state,
    cityLimits: valueOnlyWhenPresent(c.cityLimits, c.cityLimits.text),
    cityLimitsState: c.cityLimits.state,
    etj: valueOnlyWhenPresent(c.etj, c.etj.text),
    etjState: c.etj.state,
    zoningDistrict: valueOnlyWhenPresent(c.zoningDistrict, c.zoningDistrict.text),
    zoningState: c.zoningDistrict.state,
    // Flood's determination is the flag; the zone letter rides under it.
    floodZone: flag === null ? null : c.flood.text,
    floodInSfha: flag,
    floodState: c.flood.state,
    specialDistrictId: valueOnlyWhenPresent(c.specialDistrict, c.specialDistrict.text),
    specialDistrictState: c.specialDistrict.state,
    marketValue: valueOnlyWhenPresent(c.marketValue, c.marketValue.number),
    marketValueState: c.marketValue.state,
    landValue: valueOnlyWhenPresent(c.landValue, c.landValue.number),
    landValueState: c.landValue.state,
    improvementValue: valueOnlyWhenPresent(c.improvementValue, c.improvementValue.number),
    improvementValueState: c.improvementValue.state,
    yearBuilt: valueOnlyWhenPresent(c.yearBuilt, c.yearBuilt.number),
    yearBuiltState: c.yearBuilt.state,
  };
}

export type BakeRow = { placeKey: string; payloadJson: unknown; snapshotAt: Date | string | null };

/** One bake row -> one index row, or null when its key is not a real parcel. */
export function indexRowFromBake(
  bake: BakeRow,
  countyFips: string,
  ctx: { buildRunId: string; builtAt: Date },
  facts?: ParcelFacts,
): ConstraintIndexColumns | null {
  const propId = propIdFromPlaceKey(bake.placeKey, countyFips);
  if (!propId) return null;
  const input = {
    parcelNodeId: `${countyFips}:${propId}`,
    countyFips,
    propId,
    tier1: bake.payloadJson,
    bakeSnapshotAt: bake.snapshotAt ? new Date(bake.snapshotAt).toISOString() : null,
    jurisdictionDisposition: null,
    flood: factsFlood(facts),
    specialDistrict: factsSpecialDistrict(facts),
  };
  const projected = projectConstraintCells(input);
  if (facts?.cityLimits) {
    // Only the cityLimits cell is taken from the jurisdiction input: the same projection also derives
    // zoning from it (unincorporated + no district = verified no municipal zoning), and a facts file
    // for four named rails must not move zoning.
    projected.cells.cityLimits = projectConstraintCells({
      ...input,
      jurisdictionDisposition: facts.cityLimits,
    }).cells.cityLimits;
  }
  if (facts?.etj) projected.cells.etj = etjCell(facts.etj);
  return columnsFromProjection(projected, ctx);
}

function factsFlood(facts: ParcelFacts | undefined) {
  if (!facts?.flood) return null;
  return {
    state: "present" as const,
    inSpecialFloodHazardArea: facts.flood.sfha,
    floodZone: facts.flood.zone,
  };
}

function factsSpecialDistrict(facts: ParcelFacts | undefined) {
  const sd = facts?.specialDistrict;
  if (!sd) return null;
  return sd.kind === "present"
    ? { state: "present" as const, districtId: sd.districtId, districtType: null }
    : { state: "absent" as const, suffix: "parcel-facts-file" };
}

/** The projection leaves etj unread on every row; a facts-file determination fills it, same cell shape. */
function etjCell(etj: NonNullable<ParcelFacts["etj"]>): ConstraintCell {
  return etj.kind === "present"
    ? { state: "present", number: null, text: etj.city, flag: null, basis: "parcel-facts-file-etj" }
    : { state: "absent-verified", number: null, text: null, flag: null, basis: "parcel-facts-file-etj-absence" };
}

/** Per-rail count of rows holding a determination (present or absent-verified) for the four file rails. */
export type FactsRailMeasured = Record<ParcelFactRail, number>;

function addMeasured(out: FactsRailMeasured, r: ConstraintIndexColumns): void {
  const evaluable = (s: string) => s === "present" || s === "absent-verified";
  if (evaluable(r.floodState)) out.flood++;
  if (evaluable(r.cityLimitsState)) out.cityLimits++;
  if (evaluable(r.etjState)) out.etj++;
  if (evaluable(r.specialDistrictState)) out.specialDistrict++;
}

/** What the facts file contributed, reported by a dry run and a write alike. */
export type FactsFileReport = {
  linesRead: number;
  malformed: number;
  ignoredKeys: number;
  duplicateKeys: number;
  unusableByRail: Record<ParcelFactRail, number>;
  /** Rows this build writes that hold a determination, per rail (the number the >50% refusal reads). */
  measuredRows: FactsRailMeasured;
  rowsWritten: number;
};

/** The slice of the database handle the build needs; a test can fake it. */
export type ConstraintBuildStore = {
  /**
   * Take the per-county build lock (pg_try_advisory_lock on a dedicated connection) or return null
   * when another build for the county holds it. The lock is released by `release()` and, if the
   * process dies, by the connection closing.
   */
  tryLockCounty(countyFips: string): Promise<{ release(): Promise<void> } | null>;
  /** Rows now in the index for the county (the shrink guard's baseline). */
  countExistingRows(countyFips: string): Promise<number>;
  /** Existing prop ids for the county, keyset-paged (dry run: what a write would remove). */
  readExistingPropIds(input: { countyFips: string; after: string | null; limit: number }): Promise<string[]>;
  insertLedgerStarted(row: {
    buildRunId: string;
    countyFips: string;
    startedAt: Date;
    invocation: string;
  }): Promise<void>;
  readBakeBatch(input: { lo: string; hi: string; after: string | null; limit: number }): Promise<BakeRow[]>;
  upsertRows(rows: ConstraintIndexColumns[]): Promise<void>;
  deleteSupersededRows(input: { countyFips: string; buildRunId: string }): Promise<number>;
  finishLedger(row: {
    buildRunId: string;
    outcome: "succeeded" | "failed" | "refused";
    refusalReason?: string;
    bakeRowsRead: number;
    rowsWritten: number;
    bakeSnapshotMax: Date | null;
    propIdLo: string | null;
    propIdHi: string | null;
  }): Promise<void>;
};

export type ConstraintBuildResult =
  | {
      ok: true;
      buildRunId: string;
      bakeRowsRead: number;
      excludedNotInParcelRecord: number | null;
      rowsWritten: number;
      removed: number;
      factsFile?: FactsFileReport;
    }
  | {
      ok: true;
      dryRun: true;
      bakeRowsRead: number;
      /** Bake rows with a usable prop id whose "<fips>:<acct>" is not in the parcel_record key set; null = no key set given (unfiltered). */
      excludedNotInParcelRecord: number | null;
      wouldWrite: number;
      wouldRemove: number;
      factsFile?: FactsFileReport;
    }
  | { ok: false; refused: true; reason: string }
  | { ok: false; refused?: false; buildRunId: string; error: string };

/**
 * Build (or rebuild) one county's index. Order is the ledger rule: the
 * `started` row is written BEFORE any index row, so a build that cannot write
 * its ledger does not run. Superseded rows (parcels the bake no longer has)
 * are removed only after the whole county walked clean.
 *
 * Guards:
 * - One build per county at a time: a per-county advisory lock is taken before the ledger row, and a
 *   second build for the same county is refused, not queued.
 * - Shrink guard: if the rebuild wrote fewer than 90% of the rows already in the index, the delete of
 *   superseded rows is NOT run (the run ends as a recorded refusal) unless `allowShrink` is set. A
 *   bake that came back short must not wipe a good index.
 * - Dry run (`dryRun`): reads the bake and the existing index, writes nothing, takes no lock, and
 *   reports `wouldWrite` (distinct parcels the bake would write) and `wouldRemove` (existing rows a
 *   write would delete).
 *
 * Mixed state on failure: there is no staging table or swap. Rows are upserted batch by batch, so a
 * build that fails part-way leaves the index holding some parcels from the new build and the rest from
 * the previous one (never an empty or shorter-than-before index: nothing is deleted until the whole
 * county has been written). The ledger row ends `failed`; re-running the same command is idempotent
 * and completes the swap. A search served mid-run sees the old values for parcels not yet rewritten.
 */
export async function buildConstraintIndexForCounty(input: {
  countyFips: string;
  invocation: string;
  store: ConstraintBuildStore;
  now?: () => Date;
  batchSize?: number;
  dryRun?: boolean;
  allowShrink?: boolean;
  /**
   * parcel_record place keys ("<fips>:<acct>") for the county. When given, only bake rows whose key is
   * in the set are written. A write REFUSES without it (the bake holds non-parcel accounts, e.g.
   * node:48491:100001); a dry run without it still reports but is unfiltered.
   */
  parcelKeys?: ReadonlySet<string>;
  /** The loaded --parcel-facts-file. Absent = the build is exactly as before. */
  parcelFacts?: ParcelFactsLoad;
}): Promise<ConstraintBuildResult> {
  const { countyFips, store } = input;
  const now = input.now ?? (() => new Date());
  if (!(CONSTRAINT_SEARCH_COUNTIES as readonly string[]).includes(countyFips)) {
    return {
      ok: false,
      refused: true,
      reason: `County ${countyFips} is not one of the v1 constraint-search counties (${CONSTRAINT_SEARCH_COUNTIES.join(", ")}).`,
    };
  }
  const dryRun = input.dryRun === true;
  if (input.parcelFacts?.truncated) {
    return {
      ok: false,
      refused: true,
      reason:
        `The --parcel-facts-file load was cut short (${input.parcelFacts.truncated}) after ${input.parcelFacts.linesRead} lines; ` +
        "a partial file would leave some parcels unmeasured for no reason. Nothing was done.",
    };
  }
  if (!dryRun && (!input.parcelKeys || input.parcelKeys.size === 0)) {
    return {
      ok: false,
      refused: true,
      reason:
        'A write needs --parcel-keys-file (the county parcel_record place keys, one "<fips>:<acct>" per line); ' +
        "without it the bake's non-parcel accounts would be written. Nothing was written.",
    };
  }
  const lock = dryRun ? null : await store.tryLockCounty(countyFips);
  if (!dryRun && !lock) {
    return {
      ok: false,
      refused: true,
      reason: `Another constraint-index build for county ${countyFips} is running (its lock is held); this one did not start.`,
    };
  }
  try {
    return await runBuild({ ...input, now, dryRun });
  } finally {
    await lock?.release().catch(() => undefined);
  }
}

async function runBuild(input: {
  countyFips: string;
  invocation: string;
  store: ConstraintBuildStore;
  now: () => Date;
  batchSize?: number;
  dryRun: boolean;
  allowShrink?: boolean;
  parcelKeys?: ReadonlySet<string>;
  parcelFacts?: ParcelFactsLoad;
}): Promise<ConstraintBuildResult> {
  const { countyFips, store, dryRun, parcelKeys, parcelFacts } = input;
  let excluded = 0;
  const buildRunId = randomUUID();
  const startedAt = input.now();
  const existingBefore = await store.countExistingRows(countyFips);
  if (!dryRun) {
    await store.insertLedgerStarted({ buildRunId, countyFips, startedAt, invocation: input.invocation });
  }

  const { lo, hi } = placeKeyRangeForCounty(countyFips);
  const limit = input.batchSize ?? CONSTRAINT_BUILD_BATCH;
  let after: string | null = null;
  let bakeRowsRead = 0;
  let rowsWritten = 0;
  const seen = new Set<string>();
  const factsMeasured: FactsRailMeasured = { flood: 0, cityLimits: 0, etj: 0, specialDistrict: 0 };
  let snapshotMax: Date | null = null;
  let propLo: string | null = null;
  let propHi: string | null = null;
  const refuse = async (reason: string): Promise<ConstraintBuildResult> => {
    if (!dryRun) {
      await store.finishLedger({
        buildRunId, outcome: "refused", refusalReason: reason,
        bakeRowsRead, rowsWritten, bakeSnapshotMax: snapshotMax, propIdLo: propLo, propIdHi: propHi,
      });
    }
    return { ok: false, refused: true, reason };
  };
  try {
    for (;;) {
      const batch = await store.readBakeBatch({ lo, hi, after, limit });
      if (batch.length === 0) break;
      bakeRowsRead += batch.length;
      after = batch[batch.length - 1]!.placeKey;
      // One upsert may not name the same (county, prop id) twice, and two place keys can trim to the
      // same prop id: keep the last in the batch.
      const byProp = new Map<string, ConstraintIndexColumns>();
      for (const bake of batch) {
        const propId = propIdFromPlaceKey(bake.placeKey, countyFips);
        const row = indexRowFromBake(
          bake,
          countyFips,
          { buildRunId, builtAt: startedAt },
          propId ? parcelFacts?.facts.get(parcelRecordKeyForProp(countyFips, propId)) : undefined,
        );
        if (!row) continue;
        if (parcelKeys && !parcelKeys.has(parcelRecordKeyForProp(countyFips, row.propId))) {
          excluded++;
          continue;
        }
        byProp.set(row.propId, row);
      }
      const rows = [...byProp.values()];
      for (const row of rows) {
        if (row.bakeSnapshotAt && (!snapshotMax || row.bakeSnapshotAt > snapshotMax)) {
          snapshotMax = row.bakeSnapshotAt;
        }
        if (propLo === null || row.propId < propLo) propLo = row.propId;
        if (propHi === null || row.propId > propHi) propHi = row.propId;
        if (parcelFacts && !seen.has(row.propId)) addMeasured(factsMeasured, row);
        seen.add(row.propId);
      }
      if (rows.length > 0 && !dryRun) {
        await store.upsertRows(rows);
      }
      rowsWritten = seen.size;
      if (batch.length < limit) break;
    }
    if (rowsWritten === 0) {
      return refuse(
        bakeRowsRead === 0
          ? `No tier-1 bake rows exist under ${lo}; nothing was written.`
          : excluded > 0
            ? `Read ${bakeRowsRead} tier-1 bake rows under ${lo}, but none were in parcel_record (${excluded} excluded); nothing was written.`
            : `Read ${bakeRowsRead} tier-1 bake rows under ${lo}, but none had a usable parcel id; nothing was written.`,
      );
    }
    const factsFile: FactsFileReport | undefined = parcelFacts
      ? {
          linesRead: parcelFacts.linesRead,
          malformed: parcelFacts.malformed,
          ignoredKeys: parcelFacts.ignoredKeys,
          duplicateKeys: parcelFacts.duplicateKeys,
          unusableByRail: parcelFacts.unusableByRail,
          measuredRows: factsMeasured,
          rowsWritten: rowsWritten,
        }
      : undefined;
    if (dryRun) {
      let wouldRemove = 0;
      let cursor: string | null = null;
      for (;;) {
        const ids = await store.readExistingPropIds({ countyFips, after: cursor, limit: 5_000 });
        if (ids.length === 0) break;
        for (const id of ids) if (!seen.has(id)) wouldRemove++;
        cursor = ids[ids.length - 1]!;
        if (ids.length < 5_000) break;
      }
      return {
        ok: true,
        dryRun: true,
        bakeRowsRead,
        excludedNotInParcelRecord: parcelKeys ? excluded : null,
        wouldWrite: rowsWritten,
        wouldRemove,
        ...(factsFile ? { factsFile } : {}),
      };
    }
    if (
      !input.allowShrink &&
      existingBefore > 0 &&
      rowsWritten < existingBefore * CONSTRAINT_BUILD_SHRINK_FLOOR
    ) {
      return refuse(
        `This build wrote ${rowsWritten} rows but the index held ${existingBefore} for county ${countyFips} ` +
          `(under ${Math.round(CONSTRAINT_BUILD_SHRINK_FLOOR * 100)}%); older rows were NOT removed. ` +
          `Re-run with --allow-shrink if the smaller bake is correct.`,
      );
    }
    const removed = await store.deleteSupersededRows({ countyFips, buildRunId });
    await store.finishLedger({
      buildRunId, outcome: "succeeded",
      bakeRowsRead, rowsWritten, bakeSnapshotMax: snapshotMax, propIdLo: propLo, propIdHi: propHi,
    });
    return {
      ok: true,
      buildRunId,
      bakeRowsRead,
      excludedNotInParcelRecord: parcelKeys ? excluded : null,
      rowsWritten,
      removed,
      ...(factsFile ? { factsFile } : {}),
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (!dryRun) {
      await store
        .finishLedger({
          buildRunId, outcome: "failed",
          bakeRowsRead, rowsWritten, bakeSnapshotMax: snapshotMax, propIdLo: propLo, propIdHi: propHi,
        })
        .catch(() => undefined);
    }
    return { ok: false, buildRunId, error };
  }
}

/** The real store over drizzle. Imported lazily by the CLI so a unit test never needs a database. */
export async function createDrizzleConstraintBuildStore(): Promise<ConstraintBuildStore> {
  const { db, placeLayerSnapshots, peParcelConstraintIndex, peParcelConstraintIndexBuilds } =
    await import("@workspace/db");
  const { and, eq, gt, gte, lt, ne, asc } = await import("drizzle-orm");
  const { pool } = await import("@workspace/db");
  const { count } = await import("drizzle-orm");
  return {
    async tryLockCounty(countyFips) {
      // A session-level advisory lock lives on one connection: hold a dedicated pooled client until release.
      const client = await pool.connect();
      try {
        const res = await client.query(
          "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
          [`pe_parcel_constraint_index:${countyFips}`],
        );
        if (res.rows[0]?.locked !== true) {
          client.release();
          return null;
        }
      } catch (err) {
        client.release();
        throw err;
      }
      return {
        async release() {
          try {
            await client.query("SELECT pg_advisory_unlock(hashtext($1))", [
              `pe_parcel_constraint_index:${countyFips}`,
            ]);
          } finally {
            client.release();
          }
        },
      };
    },
    async countExistingRows(countyFips) {
      const [row] = await db
        .select({ n: count() })
        .from(peParcelConstraintIndex)
        .where(eq(peParcelConstraintIndex.countyFips, countyFips));
      return Number(row?.n ?? 0);
    },
    async readExistingPropIds({ countyFips, after, limit }) {
      const rows = await db
        .select({ propId: peParcelConstraintIndex.propId })
        .from(peParcelConstraintIndex)
        .where(
          and(
            eq(peParcelConstraintIndex.countyFips, countyFips),
            after ? gt(peParcelConstraintIndex.propId, after) : sql`true`,
          ),
        )
        .orderBy(asc(peParcelConstraintIndex.propId))
        .limit(limit);
      return rows.map((r) => r.propId);
    },
    async insertLedgerStarted(row) {
      await db.insert(peParcelConstraintIndexBuilds).values({
        buildRunId: row.buildRunId,
        countyFips: row.countyFips,
        startedAt: row.startedAt,
        invocation: row.invocation,
        outcome: "started",
      });
    },
    async readBakeBatch({ lo, hi, after, limit }) {
      const rows = await db
        .select({
          placeKey: placeLayerSnapshots.placeKey,
          payloadJson: placeLayerSnapshots.payloadJson,
          snapshotAt: placeLayerSnapshots.snapshotAt,
        })
        .from(placeLayerSnapshots)
        .where(
          and(
            eq(placeLayerSnapshots.adapterKey, CONSTRAINT_BUILD_TIER1_ADAPTER_KEY),
            after ? gt(placeLayerSnapshots.placeKey, after) : gte(placeLayerSnapshots.placeKey, lo),
            lt(placeLayerSnapshots.placeKey, hi),
          ),
        )
        .orderBy(asc(placeLayerSnapshots.placeKey))
        .limit(limit);
      return rows;
    },
    async upsertRows(rows) {
      await db
        .insert(peParcelConstraintIndex)
        .values(rows)
        .onConflictDoUpdate({
          target: [peParcelConstraintIndex.countyFips, peParcelConstraintIndex.propId],
          set: {
            parcelNodeId: sql`excluded.parcel_node_id`,
            builtAt: sql`excluded.built_at`,
            bakeSnapshotAt: sql`excluded.bake_snapshot_at`,
            buildRunId: sql`excluded.build_run_id`,
            acreageAcres: sql`excluded.acreage_acres`,
            acreageState: sql`excluded.acreage_state`,
            landUseCode: sql`excluded.land_use_code`,
            landUseState: sql`excluded.land_use_state`,
            cityLimits: sql`excluded.city_limits`,
            cityLimitsState: sql`excluded.city_limits_state`,
            etj: sql`excluded.etj`,
            etjState: sql`excluded.etj_state`,
            zoningDistrict: sql`excluded.zoning_district`,
            zoningState: sql`excluded.zoning_state`,
            floodZone: sql`excluded.flood_zone`,
            floodInSfha: sql`excluded.flood_in_sfha`,
            floodState: sql`excluded.flood_state`,
            specialDistrictId: sql`excluded.special_district_id`,
            specialDistrictState: sql`excluded.special_district_state`,
            marketValue: sql`excluded.market_value`,
            marketValueState: sql`excluded.market_value_state`,
            landValue: sql`excluded.land_value`,
            landValueState: sql`excluded.land_value_state`,
            improvementValue: sql`excluded.improvement_value`,
            improvementValueState: sql`excluded.improvement_value_state`,
            yearBuilt: sql`excluded.year_built`,
            yearBuiltState: sql`excluded.year_built_state`,
          },
        });
    },
    async deleteSupersededRows({ countyFips, buildRunId }) {
      const res = await db
        .delete(peParcelConstraintIndex)
        .where(
          and(
            eq(peParcelConstraintIndex.countyFips, countyFips),
            ne(peParcelConstraintIndex.buildRunId, buildRunId),
          ),
        )
        .returning({ propId: peParcelConstraintIndex.propId });
      return res.length;
    },
    async finishLedger(row) {
      await db
        .update(peParcelConstraintIndexBuilds)
        .set({
          finishedAt: new Date(),
          outcome: row.outcome,
          refusalReason: row.refusalReason ?? null,
          bakeRowsRead: row.bakeRowsRead,
          rowsWritten: row.rowsWritten,
          bakeSnapshotMax: row.bakeSnapshotMax,
          propIdLo: row.propIdLo,
          propIdHi: row.propIdHi,
        })
        .where(eq(peParcelConstraintIndexBuilds.buildRunId, row.buildRunId));
    },
  };
}
