#!/usr/bin/env node
/**
 * CAD bulk-export ingest CLI.
 *
 * Usage:
 *   pnpm --filter @workspace/cad-ingest cad-ingest -- \
 *     --county=48055 \
 *     [--file=<local file | directory | zip | https URL | gs://bucket/obj>] \
 *                                  # OMIT for open-fetch CADs (e.g. 48491
 *                                  #   WCAD, 48439 TAD, 48113 DCAD): the
 *                                  #   per-CAD bulk source is resolved and
 *                                  #   fetched automatically.
 *                                  #   REQUIRED for manual-download CADs
 *                                  #   (e.g. 48209 Hays — WAF-gated ZIP)
 *                                  #   and PACS counties. gs:// is the
 *                                  #   Cloud Run job's own input path.
 *     [--tax-year=2026]            # REQUIRED for Orion counties (48209/48491)
 *     [--vintage=<label>]          # default: derived from the file name
 *     [--owner-file=<path>]        # Orion owner file override
 *     [--land-file=<path>]         # Orion land file override (state code)
 *     [--segment-file=<path>]      # Orion segment file override
 *     [--improvement-file=<path>]  # PACS improvement-detail override
 *     [--batch-size=1000] [--limit=N] [--dry-run]
 *     [--target=staging|production] # REQUIRED for any non-dry-run
 *     [--backfill-tax-year=2025]   # declared prior-vintage back-fill (Dallas 48113,
 *                                  #   Nick 2026-12-24): load the OLDER roll's rows
 *                                  #   ONLY for accounts the declared (2026) roll does
 *                                  #   not hold; rows keep tax_year 2025 and a
 *                                  #   `backfill:2025` source_vintage. Dry-run needs
 *                                  #   --declared-roll-file=<2026 ACCOUNT_INFO.CSV>.
 *
 * A non-dry-run (a real write) runs only inside a cluster Job on the
 * DigitalOcean job plane — no break-glass laptop run, per the 2026-09-12 ruling
 * (`_decisions/2026-09-12_loaders_get_cloud_jobs_no_break_glass.md`, P-169),
 * carried to DigitalOcean by the 2026-10-07 stage-3 ruling (jobPlane.ts).
 * --target selects STAGING_NEONDB_URL or PRODUCTION_NEONDB_URL; running
 * outside the job refuses LAPTOP_WRITE_FROZEN before
 * any file is even downloaded. --dry-run always works anywhere (parse-only,
 * no store write, no target needed). Every write leaves a `cad_ingest_run`
 * row naming every input file with its sha256 and byte size.
 *
 * Counties: 48453 Travis (PACS), 48021 Bastrop (PACS), 48055 Caldwell
 * (PACS), 48209 Hays (Orion CSV), 48491 Williamson (Orion CSV),
 * 48439 Tarrant (TAD pipe), 48113 Dallas (DCAD certified CSV).
 *
 * bulk_primary counties (48113, 48439) MUST load via cad-export; silent
 * StratMap fallback is forbidden — use stratmap-landuse only with
 * --allow-stratmap-fallback when explicitly intended.
 *
 * The run is exit-bounded: parse + upsert + summary, then exit. Exit
 * code 0 on success (even with skipped malformed rows), 1 on fatal
 * errors or when zero rows parsed, 2 when refused (LAPTOP_WRITE_FROZEN).
 */

import { parseArgs } from "node:util";
import { mkdtemp, stat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { resolveCounty, assertCountyPublishedEntry, CAD_COUNTIES, type CadFormat } from "./counties";
import { resolveCadBulkSource, resolvePacsEntries, PacsEntryNotFoundError } from "./sources";
import { resolveCadRollRoute } from "./routing";
import { formatSourceVintage } from "./tier";
import type { CadPropertyRecord, ParseCounters } from "./types";
import { newCounters } from "./types";
import { parsePacsExport } from "./pacs/parser";
import { classifyOrionHeader, parseOrionExport } from "./orion/parser";
import { parseTadPropertyExport } from "./vendors/tad-propertydata/parser";
import { parseDcadCertifiedExport } from "./vendors/dcad-certified/parser";
import { HeaderIndex, readCsvRows } from "./csv";
import { upsertCadProperties, DEFAULT_BATCH_SIZE } from "./ingest";
import { tryResolveDeclaredCadBackfill } from "./vintage";
import {
  filterBackfillRecords,
  loadDeclaredPropIds,
  newBackfillCounters,
  readDeclaredPropIdsFromAccountInfo,
} from "./backfill";
import { deriveVintage, downloadFromGcs, downloadToFile, isGcsUri, isUrl } from "./download";
import {
  extractCadDrop,
  ORION_ENTRY_FILTER,
  pacsEntryFilterFor,
  TAD_ENTRY_FILTER,
  DCAD_ENTRY_FILTER,
} from "./zip";
import { resolveTargetDatabaseUrl } from "./targetEnv";
import { isClusterJobExecution, LAPTOP_WRITE_FROZEN, LAPTOP_WRITE_FROZEN_MESSAGE } from "./jobPlane";
import { finishCadIngestRun, hashInputFile, startCadIngestRun, type InputFileRecord } from "./runRecord";
import { createFileRecordWriter, markAbsentFromDeclaredDrop } from "./rollMembership";
import { tagCountyPublishedStream } from "./countyPublishedTag";
import { CadPropertyWriteLockedError, takeCadPropertyWriteLock } from "@workspace/db/cadPropertyWriteLock";
import { directNeonUrl } from "@workspace/db/directNeonUrl";

const { Pool } = pg;

function log(msg: string): void {
  console.log(`[cad-ingest] ${msg}`);
}

function fail(msg: string): never {
  console.error(`[cad-ingest] ERROR: ${msg}`);
  process.exit(1);
}

function supportedCountyHint(): string {
  return Object.values(CAD_COUNTIES)
    .map((c) => `${c.fips} ${c.name}`)
    .join(", ");
}

async function pathKind(p: string): Promise<"file" | "dir" | "missing"> {
  try {
    const s = await stat(p);
    return s.isDirectory() ? "dir" : "file";
  } catch {
    return "missing";
  }
}

async function readHeader(filePath: string): Promise<HeaderIndex | null> {
  for await (const row of readCsvRows(filePath)) {
    return new HeaderIndex(row);
  }
  return null;
}

interface ResolvedInputs {
  /** PACS APPRAISAL_INFO / Orion property / TAD pipe / DCAD account file. */
  propertyFile: string;
  improvementFile?: string;
  ownerFile?: string;
  landFile?: string;
  segmentFile?: string;
  /** DCAD RES_DETAIL.CSV */
  resDetailFile?: string;
  /** DCAD ACCOUNT_APPRL_YEAR.CSV */
  apprlYearFile?: string;
}

function zipEntryFilter(format: CadFormat, fips?: string) {
  if (format === "pacs") return pacsEntryFilterFor(fips);
  if (format === "tad-propertydata") return TAD_ENTRY_FILTER;
  if (format === "dcad-certified") return DCAD_ENTRY_FILTER;
  return ORION_ENTRY_FILTER;
}

async function discoverFiles(
  format: CadFormat,
  files: string[],
  fips?: string,
): Promise<ResolvedInputs> {
  if (format === "pacs") {
    if (fips) {
      try {
        const declared = resolvePacsEntries(files, fips);
        if (declared) {
          return {
            propertyFile: declared.infoFile,
            improvementFile: declared.improvementDetailFile,
          };
        }
      } catch (err) {
        if (err instanceof PacsEntryNotFoundError) fail(err.message);
        throw err;
      }
    }
    const info = files.find((f) => /APPRAISAL_INFO\.TXT$/i.test(f));
    if (!info) {
      fail(
        "no *APPRAISAL_INFO.TXT found in the input. PACS counties need the " +
          "CAD's appraisal-export drop (e.g. Bastrop's DATA-EXPORT-*.zip, " +
          "not the vendor-copy TSV zip).",
      );
    }
    const detail = files.find((f) =>
      /APPRAISAL_IMPROVEMENT_DETAIL\.TXT$/i.test(f),
    );
    return { propertyFile: info, improvementFile: detail };
  }

  if (format === "tad-propertydata") {
    const txt = files.find((f) => /\.txt$/i.test(f));
    if (!txt) {
      fail(
        "no PropertyData .txt found in the input — expected TAD " +
          "PropertyData(Delimited) pipe file.",
      );
    }
    return { propertyFile: txt };
  }

  if (format === "dcad-certified") {
    const accountInfo = files.find((f) => /ACCOUNT_INFO\.CSV$/i.test(f));
    if (!accountInfo) {
      fail(
        "no ACCOUNT_INFO.CSV found in the input — expected DCAD certified " +
          "comma-delimited export files.",
      );
    }
    return {
      propertyFile: accountInfo,
      resDetailFile: files.find((f) => /RES_DETAIL\.CSV$/i.test(f)),
      apprlYearFile: files.find((f) => /ACCOUNT_APPRL_YEAR\.CSV$/i.test(f)),
      landFile: files.find((f) => /^LAND\.CSV$/i.test(basename(f))),
    };
  }

  // Orion: classify by header columns.
  const out: Partial<ResolvedInputs> = {};
  for (const f of files) {
    if (!/\.(txt|csv)$/i.test(f)) continue;
    const header = await readHeader(f);
    if (header === null) continue;
    const kind = classifyOrionHeader(header);
    if (kind === "property" && out.propertyFile === undefined) {
      out.propertyFile = f;
    } else if (kind === "owner" && out.ownerFile === undefined) {
      out.ownerFile = f;
    } else if (kind === "land" && out.landFile === undefined) {
      out.landFile = f;
    } else if (kind === "segment" && out.segmentFile === undefined) {
      out.segmentFile = f;
    }
  }
  if (out.propertyFile === undefined) {
    fail(
      "no Orion property file found in the input (expected a CSV with " +
        "PropertyID/MarketValue/Situs columns).",
    );
  }
  return out as ResolvedInputs;
}

function bulkPrimaryFailure(countyName: string, fips: string): never {
  fail(
    `${countyName} (${fips}) is bulk_primary — cad-export is the required ` +
      "source tier. Pass --file=<local export> or ensure the open-fetch " +
      "bulk source is registered. Silent StratMap fallback is forbidden; " +
      "use stratmap-landuse with --allow-stratmap-fallback only when " +
      "explicitly intended.",
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const { values } = parseArgs({
    args,
    options: {
      county: { type: "string" },
      file: { type: "string" },
      "tax-year": { type: "string" },
      vintage: { type: "string" },
      "owner-file": { type: "string" },
      "land-file": { type: "string" },
      "segment-file": { type: "string" },
      "improvement-file": { type: "string" },
      "batch-size": { type: "string" },
      limit: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      target: { type: "string" },
      "backfill-tax-year": { type: "string" },
      "declared-roll-file": { type: "string" },
    },
  });

  if (!values.county) {
    fail(
      "usage: cad-ingest --county=<fips|name> [--file=<path-or-url>] " +
        "[--tax-year=NNNN] [--vintage=label] [--dry-run]",
    );
  }
  const county = resolveCounty(values.county);
  if (!county) {
    fail(`unknown county "${values.county}" — supported: ${supportedCountyHint()}`);
  }

  const route = resolveCadRollRoute(county.fips);
  const bulkSource = resolveCadBulkSource(county.fips);

  // Declared prior-vintage back-fill (Nick 2026-12-24): validate everything BEFORE any
  // download or store access. The back-fill year must be the county's declared one.
  const backfillArg = values["backfill-tax-year"];
  const backfill =
    backfillArg !== undefined ? tryResolveDeclaredCadBackfill(county.fips) : null;
  if (backfillArg !== undefined) {
    if (!backfill) {
      fail(
        `--backfill-tax-year: ${county.name} (${county.fips}) has no declared back-fill (DECLARED_CAD_BACKFILL)`,
      );
    }
    if (Number(backfillArg) !== backfill.taxYear) {
      fail(
        `--backfill-tax-year=${backfillArg} is not the declared back-fill year ${backfill.taxYear} for ${county.name}`,
      );
    }
    if (values["tax-year"] !== undefined) {
      fail("--backfill-tax-year cannot be combined with --tax-year (the rows state their own year)");
    }
    if (!values.file) {
      fail(
        `--backfill-tax-year requires --file=<the ${backfill.taxYear} export>: the open-fetch default is the declared ${backfill.declaredTaxYear} drop`,
      );
    }
    if (county.format !== "dcad-certified") {
      fail(`--backfill-tax-year is wired for the dcad-certified format only, not ${county.format}`);
    }
    if ((values["dry-run"] ?? false) && !values["declared-roll-file"]) {
      fail(
        `a --backfill-tax-year dry-run needs --declared-roll-file=<the ${backfill.declaredTaxYear} ACCOUNT_INFO.CSV> (a dry-run has no store to read the declared accounts from)`,
      );
    }
  } else if (values["declared-roll-file"] !== undefined) {
    fail("--declared-roll-file is only meaningful with --backfill-tax-year");
  }

  if (!values.file) {
    if (route.bulkPrimary && !bulkSource) {
      bulkPrimaryFailure(county.name, county.fips);
    }
    if (!bulkSource) {
      fail(
        `--file is required for ${county.name} (${county.fips}): no ` +
          "open-fetch bulk source is registered for it. Pass the local " +
          "export drop with --file=<path>.",
      );
    }
    if (bulkSource.mode === "manual-download") {
      fail(
        `${county.name} (${county.fips}) is a manual-download CAD — its ` +
          `bulk roll is not an open HTTP fetch.\n  Source page: ${bulkSource.page}\n  ${bulkSource.instructions}`,
      );
    }
  }

  const dryRun = values["dry-run"] ?? false;

  // P-169 / A-132 (no break-glass, 2026-09-12), on the DigitalOcean job plane
  // since Phase 1 B0-3 (2026-10-07): a write (anything that is not --dry-run)
  // runs only inside a cluster Job (jobPlane.ts). This refuses BEFORE any file
  // is downloaded, extracted, or parsed for a write run.
  let databaseUrl: string | undefined;
  if (!dryRun) {
    if (!values.target) {
      fail(
        "--target=staging|production is required for a write run " +
          "(pass --dry-run to parse locally without one).",
      );
    }
    if (!isClusterJobExecution(process.env)) {
      console.error(
        JSON.stringify({
          event: "cad-ingest.refused",
          code: LAPTOP_WRITE_FROZEN,
          message: LAPTOP_WRITE_FROZEN_MESSAGE,
        }),
      );
      process.exit(2);
    }
    // Gate 4 / P4 (2026-10-07): STAGING_NEONDB_URL / PRODUCTION_NEONDB_URL are
    // BOTH pooled (coordinator-verified: tested only for "-pooler" in the
    // value, never printed). cad_property's write lock refuses a pooled
    // connection outright (pg_try_advisory_lock is session-scoped; a Neon
    // -pooler host can hand the next statement a different server
    // connection). So this writer's own connection -- the one it writes
    // cad_property through AND takes the lock on -- is the DIRECT host,
    // derived from whichever URL was configured, never the pooled one.
    databaseUrl = directNeonUrl(resolveTargetDatabaseUrl(process.env, values.target));
  }

  const startedAt = Date.now();
  const workDir = await mkdtemp(join(tmpdir(), "cad-ingest-"));

  let inputs: ResolvedInputs;
  let sourceFile: string;

  if (!values.file) {
    if (bulkSource?.mode === "open-fetch") {
      log(`open-fetch bulk source: ${bulkSource.datasets.length} dataset(s)`);
      const partial: Partial<ResolvedInputs> = {};
      for (const ds of bulkSource.datasets) {
        const local = await downloadToFile(ds.url, workDir, log, `${ds.kind}.csv`);
        if (ds.kind === "property") partial.propertyFile = local;
        else if (ds.kind === "owner") partial.ownerFile = local;
        else if (ds.kind === "land") partial.landFile = local;
        else if (ds.kind === "segment") partial.segmentFile = local;
      }
      if (partial.propertyFile === undefined) {
        fail("open-fetch source declared no property dataset");
      }
      inputs = partial as ResolvedInputs;
      sourceFile = basename(inputs.propertyFile);
    } else if (bulkSource?.mode === "open-fetch-zip") {
      log(`open-fetch-zip: ${bulkSource.label}`);
      let localZip: string;
      try {
        localZip = await downloadToFile(bulkSource.url, workDir, log, bulkSource.label);
      } catch (err) {
        if (route.bulkPrimary) {
          console.error("[cad-ingest] open-fetch failed:", err);
          bulkPrimaryFailure(county.name, county.fips);
        }
        throw err;
      }
      sourceFile = bulkSource.label;
      const extracted = await extractCadDrop(
        localZip,
        workDir,
        zipEntryFilter(county.format, county.fips),
        log,
      );
      inputs = await discoverFiles(county.format, extracted, county.fips);
    } else {
      bulkPrimaryFailure(county.name, county.fips);
    }
  } else {
    let input = values.file;
    if (isGcsUri(input)) {
      // P-169: the Cloud Run job's only input path. No laptop path into
      // the database — the job downloads the operator/lane-uploaded
      // export from GCS using its attached service account's ADC.
      input = await downloadFromGcs(input, workDir, log);
    } else if (isUrl(input)) {
      try {
        input = await downloadToFile(input, workDir, log);
      } catch (err) {
        if (route.bulkPrimary) {
          console.error("[cad-ingest] URL fetch failed:", err);
          bulkPrimaryFailure(county.name, county.fips);
        }
        throw err;
      }
    }
    sourceFile = basename(input);

    const kind = await pathKind(input);
    if (kind === "missing") fail(`input not found: ${input}`);
    if (kind === "file" && /\.zip$/i.test(input)) {
      const extracted = await extractCadDrop(
        input,
        workDir,
        zipEntryFilter(county.format, county.fips),
        log,
      );
      inputs = await discoverFiles(county.format, extracted, county.fips);
    } else if (kind === "dir") {
      const names = await readdir(input);
      inputs = await discoverFiles(
        county.format,
        names.map((n) => join(input, n)),
        county.fips,
      );
    } else {
      inputs = { propertyFile: input };
    }
  }

  async function resolveOverride(
    value: string | undefined,
  ): Promise<string | undefined> {
    if (value === undefined) return undefined;
    return isUrl(value) ? await downloadToFile(value, workDir, log) : value;
  }
  const improvementOverride = await resolveOverride(values["improvement-file"]);
  const ownerOverride = await resolveOverride(values["owner-file"]);
  const landOverride = await resolveOverride(values["land-file"]);
  const segmentOverride = await resolveOverride(values["segment-file"]);
  if (improvementOverride) inputs.improvementFile = improvementOverride;
  if (ownerOverride) inputs.ownerFile = ownerOverride;
  if (landOverride) inputs.landFile = landOverride;
  if (segmentOverride) inputs.segmentFile = segmentOverride;

  const taxYearArg =
    values["tax-year"] !== undefined ? Number(values["tax-year"]) : undefined;
  if (taxYearArg !== undefined && !Number.isInteger(taxYearArg)) {
    fail(`--tax-year must be an integer, got "${values["tax-year"]}"`);
  }
  if (county.format === "orion" && taxYearArg === undefined) {
    fail(
      `--tax-year is required for ${county.name} (Orion exports do not ` +
        "carry the roll year in-row; it is in the drop's name)",
    );
  }

  const dropLabel =
    values.vintage ?? deriveVintage(values.file ?? sourceFile);
  const sourceVintage = formatSourceVintage({
    tier: county.tier ?? "cad-export",
    adapter: route.adapterKind ?? county.format,
    drop: dropLabel,
    ...(backfill ? { backfill: backfill.taxYear } : {}),
  });
  const limit = values.limit !== undefined ? Number(values.limit) : undefined;

  log(`county=${county.fips} (${county.name} / ${county.cad}) format=${county.format}`);
  if (route.bulkPrimary) {
    log(`routing: bulk_primary preferred_tier=cad-export adapter=${route.adapterKind}`);
  }
  log(`property file: ${inputs.propertyFile}`);
  if (inputs.improvementFile) log(`improvement detail: ${inputs.improvementFile}`);
  if (inputs.resDetailFile) log(`res detail: ${inputs.resDetailFile}`);
  if (inputs.apprlYearFile) log(`apprl year: ${inputs.apprlYearFile}`);
  if (inputs.ownerFile) log(`owner file: ${inputs.ownerFile}`);
  if (inputs.landFile) log(`land file: ${inputs.landFile}`);
  if (inputs.segmentFile) log(`segment file: ${inputs.segmentFile}`);
  log(`source_vintage=${sourceVintage}${taxYearArg !== undefined ? ` tax-year=${taxYearArg}` : ""}`);

  const counters: ParseCounters = newCounters();
  let records: AsyncGenerator<CadPropertyRecord, ParseCounters>;

  if (county.format === "pacs") {
    records = parsePacsExport(
      {
        countyFips: county.fips,
        infoFile: inputs.propertyFile,
        improvementDetailFile: inputs.improvementFile,
        limit,
        countyPublished: county.tier === "county-published",
      },
      counters,
    );
  } else if (county.format === "tad-propertydata") {
    records = parseTadPropertyExport(
      {
        countyFips: county.fips,
        propertyFile: inputs.propertyFile,
        limit,
      },
      counters,
    );
  } else if (county.format === "dcad-certified") {
    records = parseDcadCertifiedExport(
      {
        countyFips: county.fips,
        accountInfoFile: inputs.propertyFile,
        resDetailFile: inputs.resDetailFile,
        apprlYearFile: inputs.apprlYearFile,
        landFile: inputs.landFile,
        limit,
        countyPublished: county.tier === "county-published",
      },
      counters,
    );
  } else {
    records = parseOrionExport(
      {
        countyFips: county.fips,
        propertyFile: inputs.propertyFile,
        taxYear: taxYearArg as number,
        ownerFile: inputs.ownerFile,
        landFile: inputs.landFile,
        segmentFile: inputs.segmentFile,
        limit,
        countyPublished: county.tier === "county-published",
      },
      counters,
    );
  }

  if (county.tier === "county-published") {
    records = tagCountyPublishedStream(records, assertCountyPublishedEntry(county).attribution!) as unknown as typeof records;
  }

  // Back-fill: only accounts the declared roll does not hold reach the upsert. The declared
  // account set is read lazily (dry-run: from the declared export file; write run: from the
  // store, under the write lock) before the first record is pulled.
  const backfillCounters = newBackfillCounters();
  const declaredRoll: { ids: Set<string> | null } = { ids: null };
  if (backfill) {
    const source = records;
    records = (async function* () {
      yield* filterBackfillRecords(source, {
        backfill,
        declaredPropIds: declaredRoll.ids as Set<string>,
        counters: backfillCounters,
      });
      return counters;
    })();
  }

  let rowsUpserted = 0;
  let rowsMarkedAbsent: number | undefined;
  if (dryRun) {
    if (backfill) {
      declaredRoll.ids = await readDeclaredPropIdsFromAccountInfo(
        values["declared-roll-file"] as string,
        backfill.declaredTaxYear,
      );
      log(`declared ${backfill.declaredTaxYear} accounts: ${declaredRoll.ids.size}`);
    }
    for await (const _rec of records) {
      // parse-only
    }
  } else {
    const pool = new Pool({ connectionString: databaseUrl });

    // Gate 4 / P4 (audit 2026-10-07): cad_property write lock. One pinned
    // connection, checked out BEFORE any write and held for the whole run,
    // so a second cad-ingest (or the identifier-backfill or p124 repair
    // writer) on the SAME county refuses CAD_PROPERTY_WRITE_LOCKED instead
    // of racing this one the way two writers raced on Tarrant's
    // cad_property (91,931 unexplained rows, audit P4).
    const lockClient = await pool.connect();
    let cadPropertyLock: Awaited<ReturnType<typeof takeCadPropertyWriteLock>> | undefined;
    try {
      cadPropertyLock = await takeCadPropertyWriteLock(lockClient, county.fips);
    } catch (err) {
      lockClient.release();
      await pool.end();
      if (err instanceof CadPropertyWriteLockedError) {
        console.error(
          JSON.stringify({
            event: "cad-ingest.refused",
            code: err.code,
            message: err.message,
          }),
        );
        process.exit(2);
      }
      throw err;
    }

    // P-169 load manifest: every input file this run reads, named with its
    // sha256 and byte size, in a queryable row (see runRecord.ts header —
    // P-171 is exactly the class of investigation this closes off).
    const roleByFile: Array<[string | undefined, string]> = [
      [inputs.propertyFile, "property"],
      [inputs.improvementFile, "improvement-detail"],
      [inputs.ownerFile, "owner"],
      [inputs.landFile, "land"],
      [inputs.segmentFile, "segment"],
      [inputs.resDetailFile, "res-detail"],
      [inputs.apprlYearFile, "apprl-year"],
    ];
    const files: InputFileRecord[] = [];
    for (const [path, role] of roleByFile) {
      if (!path) continue;
      const { sha256, bytes } = await hashInputFile(path);
      files.push({ role, name: basename(path), sha256, bytes });
    }
    const runId = await startCadIngestRun(pool, {
      countyFips: county.fips,
      target: values.target as string,
      files,
      taxYear: taxYearArg ?? backfill?.taxYear,
      sourceVintage,
    });
    log(`run record: ${runId} (${files.length} input file(s) hashed)`);
    try {
      const db = drizzle(pool);
      if (backfill) {
        declaredRoll.ids = await loadDeclaredPropIds(
          db,
          county.fips,
          backfill.declaredTaxYear,
        );
        log(`declared ${backfill.declaredTaxYear} accounts in store: ${declaredRoll.ids.size}`);
      }
      const summary = await upsertCadProperties(db, records, {
        sourceFile,
        sourceVintage,
        batchSize:
          values["batch-size"] !== undefined
            ? Number(values["batch-size"])
            : DEFAULT_BATCH_SIZE,
        onBatch: (total) => {
          if (total % 50_000 < DEFAULT_BATCH_SIZE) log(`upserted ${total} rows...`);
        },
      });
      rowsUpserted = summary.rowsUpserted;

      // P-178: the declared-roll marking step. Runs POST-UPSERT, never
      // inside upsertCadProperties -- see rollMembership.ts's own header.
      // Scoped by tax_year, so only for formats that resolve one (Orion
      // counties always do, enforced above; others skip this step
      // unchanged, matching every county's pre-P-178 behaviour).
      let markedAbsentPropIds: string[] | undefined;
      if (taxYearArg !== undefined) {
        const recordPath = join(await mkdtemp(join(tmpdir(), "cad-roll-membership-")), `${runId}.jsonl`);
        const record = createFileRecordWriter(recordPath);
        const marked = await markAbsentFromDeclaredDrop(pool, {
          countyFips: county.fips,
          taxYear: taxYearArg,
          declaredSourceFile: sourceFile,
          record,
        });
        markedAbsentPropIds = marked.markedPropIds;
        rowsMarkedAbsent = markedAbsentPropIds.length;
        log(
          `roll membership: ${markedAbsentPropIds.length} account(s) marked absent-from-declared-drop (record: ${recordPath})`,
        );
      }

      await finishCadIngestRun(pool, runId, {
        status: "success",
        rowsRead: counters.rowsRead,
        rowsParsed: counters.rowsParsed,
        rowsUpserted,
        rowsSkipped: counters.rowsSkipped,
        markedAbsentPropIds,
      });
    } catch (err) {
      await finishCadIngestRun(pool, runId, {
        status: "error",
        rowsRead: counters.rowsRead,
        rowsParsed: counters.rowsParsed,
        rowsSkipped: counters.rowsSkipped,
        error: String((err as Error)?.message ?? err),
      });
      throw err;
    } finally {
      await cadPropertyLock?.release();
      lockClient.release();
      await pool.end();
    }
  }

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  log("---- ingest summary ----");
  log(`county:          ${county.fips} (${county.name})`);
  log(`source file:     ${sourceFile}`);
  log(`source vintage:  ${sourceVintage}`);
  log(`rows read:       ${counters.rowsRead}`);
  log(`rows parsed:     ${counters.rowsParsed}`);
  log(`rows upserted:   ${dryRun ? "0 (dry-run)" : rowsUpserted}`);
  log(`rows skipped:    ${counters.rowsSkipped} (malformed)`);
  log(
    `rows marked absent: ${dryRun ? "0 (dry-run)" : (rowsMarkedAbsent ?? "n/a (no tax-year scope)")}`,
  );
  log(`duplicate rows:  ${counters.duplicateRows} (same prop+year in file)`);
  if (backfill) {
    log(
      `back-fill ${backfill.taxYear}:   ${backfillCounters.backfilled} loaded, ` +
        `${backfillCounters.skippedPresentInDeclared} skipped (account is in the declared ${backfill.declaredTaxYear} roll)`,
    );
  }
  log(`duration:        ${seconds}s`);
  if (counters.skipSamples.length > 0) {
    log(`skip samples:    ${counters.skipSamples.join(" | ")}`);
  }
  if (counters.rowsParsed === 0) {
    fail("zero rows parsed — wrong file or layout drift; nothing ingested");
  }
}

main().catch((err) => {
  console.error("[cad-ingest] FATAL:", err);
  process.exit(1);
});
