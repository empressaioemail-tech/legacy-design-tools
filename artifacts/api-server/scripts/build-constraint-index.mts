#!/usr/bin/env tsx
/**
 * Build the parcel constraint index for ONE county (fixes find_parcels
 * constraint_projection_missing). Operator-run; writes production rows.
 *
 *   DATABASE_URL=<cortex store> pnpm --filter @workspace/api-server exec \
 *     tsx scripts/build-constraint-index.mts --county=48021            # dry run
 *   ... --county=48021 --write                                          # writes
 *
 * Needs migration 0094 applied first (tables pe_parcel_constraint_index and
 * pe_parcel_constraint_index_builds). Without --write it reads the bake and
 * prints what it WOULD write; it touches nothing. With --write it records a
 * ledger row first, upserts in batches, removes rows from older builds, and
 * closes the ledger row. Safe to re-run.
 */
import {
  buildConstraintIndexForCounty,
  createDrizzleConstraintBuildStore,
  type ConstraintBuildStore,
} from "../src/lib/parcelConstraintIndexBuild";

const args = process.argv.slice(2);
const county = args.find((a) => a.startsWith("--county="))?.slice("--county=".length) ?? "";
const write = args.includes("--write");
if (!/^\d{5}$/.test(county)) {
  console.error("usage: build-constraint-index.mts --county=<5-digit fips> [--write]");
  process.exit(2);
}

const real = await createDrizzleConstraintBuildStore();
const store: ConstraintBuildStore = write
  ? real
  : {
      ...real,
      insertLedgerStarted: async () => undefined,
      upsertRows: async () => undefined,
      deleteSupersededRows: async () => 0,
      finishLedger: async () => undefined,
    };

const result = await buildConstraintIndexForCounty({
  countyFips: county,
  invocation: `build-constraint-index.mts ${args.join(" ")}`,
  store,
});
console.log(JSON.stringify({ mode: write ? "write" : "dry-run", county, result }, null, 2));
process.exit(result.ok ? 0 : 1);
