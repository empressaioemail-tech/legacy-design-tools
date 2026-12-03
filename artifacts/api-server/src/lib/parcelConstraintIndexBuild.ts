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
 * Rails this build can fill: acreage, landUse and zoning from the tier-1 bake.
 * Not filled here, and left in their honest state (never invented): flood and
 * specialDistrict (their atoms live in the substrate store, not this one; the
 * cell is `unknown`), cityLimits and the zoning-absence half that depends on
 * `landing_parcel_jurisdiction` (no row read, so null disposition), etj
 * (declared ahead), and the three CAD dollar rails and yearBuilt (empty in the
 * bake). A filter on one of those comes back notEvaluated or
 * constraint_rail_unmeasured, never as a match.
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

export const CONSTRAINT_BUILD_TIER1_ADAPTER_KEY = "node-facets:tier1";
export const CONSTRAINT_BUILD_BATCH = 2_000;

/** Half-open place_key range for one county: `node:48021:` up to `node:48021;`. */
export function placeKeyRangeForCounty(countyFips: string): { lo: string; hi: string } {
  return { lo: `node:${countyFips}:`, hi: `node:${countyFips};` };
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
): ConstraintIndexColumns | null {
  const propId = propIdFromPlaceKey(bake.placeKey, countyFips);
  if (!propId) return null;
  const projected = projectConstraintCells({
    parcelNodeId: `${countyFips}:${propId}`,
    countyFips,
    propId,
    tier1: bake.payloadJson,
    bakeSnapshotAt: bake.snapshotAt ? new Date(bake.snapshotAt).toISOString() : null,
    jurisdictionDisposition: null,
    flood: null,
    specialDistrict: null,
  });
  return columnsFromProjection(projected, ctx);
}

/** The slice of the database handle the build needs; a test can fake it. */
export type ConstraintBuildStore = {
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
  | { ok: true; buildRunId: string; bakeRowsRead: number; rowsWritten: number; removed: number }
  | { ok: false; refused: true; reason: string }
  | { ok: false; refused?: false; buildRunId: string; error: string };

/**
 * Build (or rebuild) one county's index. Order is the ledger rule: the
 * `started` row is written BEFORE any index row, so a build that cannot write
 * its ledger does not run. Superseded rows (parcels the bake no longer has)
 * are removed only after the whole county walked clean.
 */
export async function buildConstraintIndexForCounty(input: {
  countyFips: string;
  invocation: string;
  store: ConstraintBuildStore;
  now?: () => Date;
  batchSize?: number;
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
  const buildRunId = randomUUID();
  const startedAt = now();
  await store.insertLedgerStarted({ buildRunId, countyFips, startedAt, invocation: input.invocation });

  const { lo, hi } = placeKeyRangeForCounty(countyFips);
  const limit = input.batchSize ?? CONSTRAINT_BUILD_BATCH;
  let after: string | null = null;
  let bakeRowsRead = 0;
  let rowsWritten = 0;
  let snapshotMax: Date | null = null;
  let propLo: string | null = null;
  let propHi: string | null = null;
  try {
    for (;;) {
      const batch = await store.readBakeBatch({ lo, hi, after, limit });
      if (batch.length === 0) break;
      bakeRowsRead += batch.length;
      after = batch[batch.length - 1]!.placeKey;
      const rows: ConstraintIndexColumns[] = [];
      for (const bake of batch) {
        const row = indexRowFromBake(bake, countyFips, { buildRunId, builtAt: startedAt });
        if (!row) continue;
        rows.push(row);
        if (row.bakeSnapshotAt && (!snapshotMax || row.bakeSnapshotAt > snapshotMax)) {
          snapshotMax = row.bakeSnapshotAt;
        }
        if (propLo === null || row.propId < propLo) propLo = row.propId;
        if (propHi === null || row.propId > propHi) propHi = row.propId;
      }
      if (rows.length > 0) {
        await store.upsertRows(rows);
        rowsWritten += rows.length;
      }
      if (batch.length < limit) break;
    }
    if (rowsWritten === 0) {
      const reason = `No tier-1 bake rows exist under ${lo}; nothing was written.`;
      await store.finishLedger({
        buildRunId, outcome: "refused", refusalReason: reason,
        bakeRowsRead, rowsWritten, bakeSnapshotMax: snapshotMax, propIdLo: propLo, propIdHi: propHi,
      });
      return { ok: false, refused: true, reason };
    }
    const removed = await store.deleteSupersededRows({ countyFips, buildRunId });
    await store.finishLedger({
      buildRunId, outcome: "succeeded",
      bakeRowsRead, rowsWritten, bakeSnapshotMax: snapshotMax, propIdLo: propLo, propIdHi: propHi,
    });
    return { ok: true, buildRunId, bakeRowsRead, rowsWritten, removed };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await store
      .finishLedger({
        buildRunId, outcome: "failed",
        bakeRowsRead, rowsWritten, bakeSnapshotMax: snapshotMax, propIdLo: propLo, propIdHi: propHi,
      })
      .catch(() => undefined);
    return { ok: false, buildRunId, error };
  }
}

/** The real store over drizzle. Imported lazily by the CLI so a unit test never needs a database. */
export async function createDrizzleConstraintBuildStore(): Promise<ConstraintBuildStore> {
  const { db, placeLayerSnapshots, peParcelConstraintIndex, peParcelConstraintIndexBuilds } =
    await import("@workspace/db");
  const { and, eq, gt, gte, lt, ne, asc } = await import("drizzle-orm");
  return {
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
