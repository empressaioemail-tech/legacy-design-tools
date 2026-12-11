/**
 * Batch load of normalized TxGIO parcel records into `txgio_parcel`.
 *
 * Replace semantics per county: `replaceCountyParcels` deletes the
 * county's rows and streams the new ones IN ONE TRANSACTION, so a
 * mid-county failure — a projection error on feature 900, a dropped
 * connection, an OOM — can never leave a county deleted with nothing
 * loaded. Before 2026-08-08 the delete ran outside any transaction and
 * that window was real; the statewide sweep made mid-county failure a
 * realistic outcome rather than a hypothetical one, since 57 counties
 * ship coordinates the parser now (correctly) refuses.
 *
 * Insert batches still carry ON CONFLICT DO UPDATE so a resumed load
 * after a partial failure is idempotent without a second delete, and so
 * two features sharing a (county, tileKey, featureIndex) key cannot
 * duplicate. A feature is inserted once per grid cell its bbox
 * intersects (see `geo.ts`), so `rowsInserted` >= features loaded;
 * `featuresLoaded` counts distinct features.
 *
 * Callers pass a drizzle handle so the CLI (own pool from
 * DATABASE_URL) and tests (`withTestSchema`) share this code — same
 * pattern as `../ingest.ts` (`CadIngestDb`).
 */

import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { txgioParcel } from "@workspace/db/schema";
import type { TxgioParcelRecord } from "./parse";
import {
  TXGIO_PARCEL_WRITER,
  judgeSwap,
  measureSwapLoss,
  assertCount,
  type SwapJudgement,
  type SwapMeasure,
} from "../swapGuard";

/** Minimal structural slice of a drizzle node-postgres database. */
export type TxgioIngestDb = Pick<
  NodePgDatabase<Record<string, unknown>>,
  "insert" | "delete" | "execute"
>;

/**
 * A handle that can open a transaction. The CLI's pooled drizzle
 * instance and `withTestSchema`'s test handle both satisfy it; the
 * callback receives a `TxgioIngestDb`-shaped transaction handle.
 */
export interface TxgioTransactionalDb extends TxgioIngestDb {
  transaction<T>(fn: (tx: TxgioIngestDb) => Promise<T>): Promise<T>;
}

/**
 * Rows are fat (GeoJSON polygon jsonb), so batches are smaller than
 * the cad_property default of 1000.
 */
export const TXGIO_DEFAULT_BATCH_SIZE = 250;

export async function deleteCountyParcels(
  db: TxgioIngestDb,
  countyFips: string,
): Promise<void> {
  await db
    .delete(txgioParcel)
    .where(sql`${txgioParcel.countyFips} = ${countyFips}`);
}

/**
 * Rows currently stored for a county. Used by the dry run to predict
 * how many rows an apply would DELETE, so a dry/apply pair is
 * comparable rather than a bare "0 (dry-run)".
 */
export async function countCountyParcels(
  db: TxgioIngestDb,
  countyFips: string,
): Promise<number> {
  const result = (await db.execute(
    sql`SELECT count(*)::int AS n FROM ${txgioParcel}
        WHERE ${txgioParcel.countyFips} = ${countyFips}`,
  )) as unknown as { rows: Array<{ n?: unknown }> };
  const n = result.rows?.[0]?.n;
  return typeof n === "number" ? n : Number(n ?? 0);
}

/**
 * Distinct county FIPS that currently have at least one row in
 * `txgio_parcel`. This is store truth for CLI `--list` LOADED state —
 * not the hand-maintained `TXGIO_COUNTIES` map (that map remains for
 * `jurisdictions.ts` geometry composition only).
 */
export async function listLoadedCountyFips(
  db: TxgioIngestDb,
): Promise<string[]> {
  const result = (await db.execute(
    sql`SELECT DISTINCT ${txgioParcel.countyFips} AS fips FROM ${txgioParcel}
        ORDER BY 1`,
  )) as unknown as { rows: Array<{ fips?: unknown }> };
  return (result.rows ?? [])
    .map((r) => String(r.fips ?? "").trim())
    .filter((f) => f.length > 0);
}

/**
 * Store-derived "loaded before" summary label for the ingest CLI.
 * `rowsExisting` comes from `countCountyParcels`; `null` means the dry
 * run had no DATABASE_URL and could not observe the store.
 */
export function storeLoadedLabel(rowsExisting: number | null): string {
  if (rowsExisting === null) return "unknown (no DATABASE_URL)";
  return rowsExisting > 0 ? "yes" : "no";
}

/**
 * Per-county `--list` load state from store observation.
 * `loadedFips === null` means DATABASE_URL was absent — never pretend
 * the hand map is store truth; label UNKNOWN instead.
 */
export function storeListLoadState(
  fips: string,
  loadedFips: ReadonlySet<string> | null,
  absentFromStratmap: boolean,
): "ABSENT" | "LOADED" | "UNKNOWN" | "-     " {
  if (absentFromStratmap) return "ABSENT";
  if (loadedFips === null) return "UNKNOWN";
  return loadedFips.has(fips) ? "LOADED" : "-     ";
}

/**
 * Provenance suffix appended to `source_vintage` on every row whose
 * geometry was converted from a projected source CRS.
 *
 * `source_vintage` is a free-text program label carried opaquely all the
 * way out to the parcel feature the map serves
 * (`artifacts/api-server/src/lib/txgioParcelStore.ts` copies it into
 * `properties.sourceVintage`; nothing anywhere parses or pattern-matches
 * it). That makes it the natural home for this marker and means NO
 * MIGRATION is required: a reprojected King county row reads
 * `stratmap25-landparcels_48269_king_202505+reprojected-from-epsg3857`,
 * which is self-describing at every layer including the served feature,
 * and is queryable with a LIKE if we ever need to find or re-run the
 * converted counties.
 *
 * A dedicated `source_crs` column would be tidier in the abstract, and
 * if a future need arises to filter on it in bulk that is the right
 * shape — but it is a schema migration plus a backfill for a fact that
 * the existing free-text provenance field already carries losslessly, so
 * it is not justified today.
 */
export const REPROJECTED_VINTAGE_SUFFIX = "+reprojected-from-epsg3857";

/**
 * Vintage label for a run, carrying the reprojection marker when the
 * geometry was converted. Pure, so the CLI summary and the stored rows
 * cannot disagree about what was recorded.
 */
export function vintageWithProvenance(
  vintage: string,
  reprojectedFrom?: string,
): string {
  if (!reprojectedFrom) return vintage;
  return `${vintage}${REPROJECTED_VINTAGE_SUFFIX}`;
}

export interface TxgioUpsertOptions {
  /** Basename recorded on every row. */
  sourceFile: string;
  /**
   * Program vintage label recorded on every row. Callers that
   * reprojected must pass the label through `vintageWithProvenance` so
   * the conversion is recorded on the row.
   */
  sourceVintage: string;
  batchSize?: number;
  /** Progress callback, called after each batch. */
  onBatch?: (totalRowsInserted: number) => void;
}

export interface TxgioUpsertSummary {
  featuresLoaded: number;
  rowsInserted: number;
  batches: number;
}

/**
 * PARCEL-TXGIO-REACQ found this live: `geom` (a PostGIS `geometry(Geometry,4326)`
 * column with its own partial GiST index, `txgio_parcel_geom_gist_idx`) carries
 * zero triggers and no generated-column expression -- it was populated ENTIRELY by
 * a separate, uncodified manual backfill, never by this ingest code. Because
 * `replaceCountyParcels` deletes-then-inserts a county atomically, every apply
 * silently wiped `geom` back to NULL for every county it touched, not only the
 * ones (Caldwell) that already started NULL -- this is the TXGIO-GEOM-FIX card.
 *
 * This is the exact formula the reacq close's own manual backfill already
 * validated live across all six program counties (Caldwell: 32781/32781 valid;
 * Travis: 894657/894657 valid). Kept as a raw UPDATE rather than a value expressed
 * inline in the drizzle `.values()` insert: `geometry` is a jsonb column already
 * proven to round-trip correctly through drizzle's typed insert, and this way the
 * SAME derivation runs unconditionally after every batch regardless of whether
 * that batch's rows were fresh inserts or ON CONFLICT updates -- "geom written at
 * insert AND updated on conflict" is satisfied by construction, not by having to
 * keep two code paths in sync.
 */
export async function upsertTxgioParcels(
  db: TxgioIngestDb,
  records: AsyncIterable<TxgioParcelRecord> | Iterable<TxgioParcelRecord>,
  opts: TxgioUpsertOptions,
): Promise<TxgioUpsertSummary> {
  const batchSize = opts.batchSize ?? TXGIO_DEFAULT_BATCH_SIZE;
  type InsertRow = typeof txgioParcel.$inferInsert;
  let batch: InsertRow[] = [];
  let featuresLoaded = 0;
  let rowsInserted = 0;
  let batches = 0;

  async function flush(): Promise<void> {
    if (batch.length === 0) return;
    await db
      .insert(txgioParcel)
      .values(batch)
      .onConflictDoUpdate({
        target: [
          txgioParcel.countyFips,
          txgioParcel.tileKey,
          txgioParcel.featureIndex,
        ],
        set: {
          propId: sql`excluded.prop_id`,
          geoId: sql`excluded.geo_id`,
          ownerName: sql`excluded.owner_name`,
          situsAddress: sql`excluded.situs_address`,
          situsCity: sql`excluded.situs_city`,
          situsState: sql`excluded.situs_state`,
          situsZip: sql`excluded.situs_zip`,
          geometry: sql`excluded.geometry`,
          westLng: sql`excluded.west_lng`,
          southLat: sql`excluded.south_lat`,
          eastLng: sql`excluded.east_lng`,
          northLat: sql`excluded.north_lat`,
          sourceFile: sql`excluded.source_file`,
          sourceVintage: sql`excluded.source_vintage`,
          ingestedAt: sql`now()`,
        },
      });

    // `sql.param(...)`, not plain `${...}` interpolation: drizzle's default
    // array interpolation SPREADS a JS array into one placeholder per
    // element ($1, $2, ...) for IN-clause convenience, which is not what
    // `unnest` needs -- `sql.param` forces a single bound parameter and lets
    // node-postgres's own array serialization produce a real `{...}` literal.
    const countyFipsKeys = sql.param(batch.map((r) => r.countyFips));
    const tileKeys = sql.param(batch.map((r) => r.tileKey));
    const featureIndexKeys = sql.param(batch.map((r) => r.featureIndex));
    await db.execute(sql`
      UPDATE ${txgioParcel} AS t
         SET geom = ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(t.geometry::text), 4326))
        FROM unnest(${countyFipsKeys}::text[], ${tileKeys}::text[], ${featureIndexKeys}::int[])
          AS v(county_fips, tile_key, feature_index)
       WHERE t.county_fips = v.county_fips
         AND t.tile_key = v.tile_key
         AND t.feature_index = v.feature_index
    `);

    rowsInserted += batch.length;
    batches += 1;
    batch = [];
    opts.onBatch?.(rowsInserted);
  }

  for await (const rec of records) {
    featuresLoaded += 1;
    for (const tileKey of rec.tileKeys) {
      batch.push({
        countyFips: rec.countyFips,
        tileKey,
        featureIndex: rec.featureIndex,
        propId: rec.propId,
        geoId: rec.geoId,
        ownerName: rec.ownerName,
        situsAddress: rec.situsAddress,
        situsCity: rec.situsCity,
        situsState: rec.situsState,
        situsZip: rec.situsZip,
        geometry: rec.geometry as unknown as Record<string, unknown>,
        westLng: rec.bbox.westLng,
        southLat: rec.bbox.southLat,
        eastLng: rec.bbox.eastLng,
        northLat: rec.bbox.northLat,
        sourceFile: opts.sourceFile,
        sourceVintage: opts.sourceVintage,
      });
      if (batch.length >= batchSize) await flush();
    }
  }
  await flush();

  return { featuresLoaded, rowsInserted, batches };
}

export interface TxgioReplaceSummary extends TxgioUpsertSummary {
  /** Rows the county held before the replace (all deleted). */
  rowsDeleted: number;
  /** P-328 measurement the guard judged. */
  guard: SwapJudgement;
}

export interface TxgioReplaceOptions extends TxgioUpsertOptions {
  /**
   * Operator authorisation token (`writer:scope:affected/population`),
   * normally from the CLI flag or DESTRUCTIVE_WRITE_AUTHORISATION. Absent
   * means no override: a swap losing more than 5% of the county refuses.
   */
  blastRadiusOverride?: string | null;
  /**
   * TEST-ONLY. Overrides `TXGIO_SWAP_LOCK_TIMEOUT` for this call (same
   * knob and validation as the address swap's).
   */
  lockTimeoutOverride?: string;
  /**
   * TEST-ONLY. Invoked after the load is verified, BEFORE commit, to hold
   * the transaction open deterministically.
   */
  onBeforeCommit?: () => Promise<void>;
}

/** Namespace prefix for the swap's transaction-scoped advisory lock (per writer + county). */
export const TXGIO_SWAP_LOCK_NAMESPACE_PREFIX = "txgio_parcel|";

/**
 * Fail FAST on a peer's lock rather than queueing behind a county-sized
 * swap; mirrors `ADDRESS_SWAP_LOCK_TIMEOUT`.
 */
export const TXGIO_SWAP_LOCK_TIMEOUT = "10s";

/**
 * Transaction-scoped, blocking advisory lock on (writer, county): two
 * swaps of one county SERIALIZE, so each measures the state the other left,
 * never a state it is about to change. Same schema-qualified hashing idiom
 * as the address swap. Released by COMMIT/ROLLBACK/connection loss.
 */
async function takeTxgioSwapLock(tx: TxgioIngestDb, countyFips: string): Promise<void> {
  const namespace = `${TXGIO_SWAP_LOCK_NAMESPACE_PREFIX}${countyFips}`;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${namespace} || '|' || current_schema(), 0))`,
  );
}

type TxgioRecords = AsyncIterable<TxgioParcelRecord> | Iterable<TxgioParcelRecord>;

/**
 * Source of incoming records. A plain iterable is BUFFERED before the
 * delete (single pass, memory = the county). A factory is called twice --
 * a key-only measuring pass, then the load pass -- so a large county is
 * never held in memory (a fat-polygon county OOMs if buffered).
 */
export type TxgioRecordSource = TxgioRecords | (() => TxgioRecords);

/** Stable identity of a parcel row: trimmed prop_id; null when absent or the publisher's "0". */
export function txgioParcelKey(propId: string | null | undefined): string | null {
  const k = (propId ?? "").trim();
  return k === "" || k === "0" ? null : k;
}

export interface TxgioIncomingScan {
  features: number;
  rows: number;
  keys: Set<string>;
  unkeyedRows: number;
}

/** Drains a record stream into counts and the key set (no geometry retained). */
export async function scanTxgioIncoming(records: TxgioRecords): Promise<TxgioIncomingScan> {
  const scan: TxgioIncomingScan = { features: 0, rows: 0, keys: new Set(), unkeyedRows: 0 };
  for await (const rec of records) {
    scan.features += 1;
    const n = rec.tileKeys.length;
    scan.rows += n;
    const key = txgioParcelKey(rec.propId);
    if (key === null) scan.unkeyedRows += n;
    else scan.keys.add(key);
  }
  return scan;
}

/** Existing rows grouped by stable key, then the P-328 loss measurement. */
export async function measureTxgioCountySwap(
  db: TxgioIngestDb,
  countyFips: string,
  scan: TxgioIncomingScan,
): Promise<SwapMeasure> {
  const result = (await db.execute(
    sql`SELECT prop_id AS k, count(*)::int AS n FROM ${txgioParcel}
        WHERE ${txgioParcel.countyFips} = ${countyFips} GROUP BY prop_id`,
  )) as unknown as { rows: Array<{ k: string | null; n: unknown }> };
  // Normalise in JS so grouping keys collapse exactly the way incoming keys do.
  const merged = new Map<string | null, number>();
  for (const r of result.rows ?? []) {
    const key = txgioParcelKey(r.k);
    merged.set(key, (merged.get(key) ?? 0) + Number(r.n));
  }
  const groups = [...merged].map(([key, rows]) => ({ key, rows }));
  return measureSwapLoss(groups, scan.keys, scan.unkeyedRows, scan.rows);
}

/**
 * Replace one county's parcel rows ATOMICALLY: measure, guard, delete and
 * stream the new ones inside a single transaction.
 *
 * P-328 (2026-12): BEFORE the delete the county's existing rows are keyed
 * by prop_id and compared to the incoming set. Existing rows whose key is
 * absent from the incoming read are "lost"; if they exceed 5% of the
 * county the swap refuses (BLAST_RADIUS_EXCEEDED, transaction rolled back,
 * nothing written) unless the exact override token is supplied. After the
 * delete the deleted count must equal the measured existing count; after
 * the insert the inserted count, and the county's stored row count, must
 * equal the incoming row count. Any mismatch rolls back.
 *
 * Parse work still happens inside the transaction: a projection error from
 * `normalizeTxgioFeature` mid-stream rolls the delete back.
 */
export async function replaceCountyParcels(
  db: TxgioTransactionalDb,
  countyFips: string,
  source: TxgioRecordSource,
  opts: TxgioReplaceOptions,
): Promise<TxgioReplaceSummary> {
  return await db.transaction(async (tx) => {
    const lockTimeout = opts.lockTimeoutOverride ?? TXGIO_SWAP_LOCK_TIMEOUT;
    if (!/^\d+(ms|s|min|h|d)?$/.test(lockTimeout)) {
      throw new Error(`replaceCountyParcels: invalid lockTimeoutOverride ${JSON.stringify(lockTimeout)}`);
    }
    await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${lockTimeout}'`));
    // Lock BEFORE measuring: the count/keys below are only meaningful while
    // no peer can change this county.
    await takeTxgioSwapLock(tx, countyFips);

    // Resolve the incoming set BEFORE touching the table.
    let loadFrom: () => TxgioRecords;
    let scan: TxgioIncomingScan;
    if (typeof source === "function") {
      scan = await scanTxgioIncoming(source());
      loadFrom = source;
    } else {
      const buffered: TxgioParcelRecord[] = [];
      for await (const rec of source) buffered.push(rec);
      scan = await scanTxgioIncoming(buffered);
      loadFrom = () => buffered;
    }

    const measure = await measureTxgioCountySwap(tx, countyFips, scan);
    const guard = judgeSwap({
      writer: TXGIO_PARCEL_WRITER,
      scope: countyFips,
      measure,
      override: opts.blastRadiusOverride ?? null,
    });
    if (guard.refusal) throw guard.refusal;

    const del = (await tx.execute(
      sql`DELETE FROM ${txgioParcel} WHERE ${txgioParcel.countyFips} = ${countyFips}`,
    )) as unknown as { rowCount?: number | null };
    const rowsDeleted = del.rowCount ?? -1;
    assertCount("txgio_parcel rows deleted", rowsDeleted, measure.existing);

    const summary = await upsertTxgioParcels(tx, loadFrom(), opts);
    assertCount("txgio_parcel rows inserted", summary.rowsInserted, scan.rows);
    assertCount("txgio_parcel features loaded", summary.featuresLoaded, scan.features);
    assertCount(
      "txgio_parcel rows stored for county",
      await countCountyParcels(tx, countyFips),
      scan.rows,
    );
    await opts.onBeforeCommit?.();
    return { ...summary, rowsDeleted, guard };
  });
}
