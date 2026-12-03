#!/usr/bin/env tsx
/**
 * Build the parcel constraint index for ONE county (fixes find_parcels
 * constraint_projection_missing). Operator-run; writes production rows.
 *
 *   DATABASE_URL=<cortex store> pnpm --filter @workspace/api-server exec \
 *     tsx scripts/build-constraint-index.mts --county=48021            # dry run
 *   ... --county=48021 --write                                          # writes
 *   ... --county=48021 --write --allow-shrink                           # accept a much smaller bake
 *
 * Needs migration 0094 applied first (tables pe_parcel_constraint_index and
 * pe_parcel_constraint_index_builds). Without --write it reads the bake and the
 * existing index and prints wouldWrite / wouldRemove; it writes nothing. With
 * --write it takes a per-county lock, records a ledger row first, upserts in
 * batches, removes rows from older builds (refused when the new build wrote
 * under 90% of the rows already there, unless --allow-shrink), and closes the
 * ledger row. Safe to re-run. A build that fails part-way leaves old and new
 * rows mixed until it is re-run; nothing is deleted before the whole county
 * has been written.
 *
 * Before it does anything it prints which database (host and database name,
 * never the user or password) and which county it is pointed at.
 */
import {
  buildConstraintIndexForCounty,
  createDrizzleConstraintBuildStore,
} from "../src/lib/parcelConstraintIndexBuild";

const args = process.argv.slice(2);
const county = args.find((a) => a.startsWith("--county="))?.slice("--county=".length) ?? "";
const write = args.includes("--write");
const allowShrink = args.includes("--allow-shrink");
if (!/^\d{5}$/.test(county)) {
  console.error("usage: build-constraint-index.mts --county=<5-digit fips> [--write [--allow-shrink]]");
  process.exit(2);
}

/** Host and database name only: no user, no password, no query string. */
function describeTarget(url: string | undefined): { host: string; database: string } {
  if (!url) return { host: "(DATABASE_URL not set)", database: "" };
  try {
    const u = new URL(url);
    return { host: u.host, database: u.pathname.replace(/^\//, "") };
  } catch {
    return { host: "(unparseable DATABASE_URL)", database: "" };
  }
}

const target = describeTarget(process.env.DATABASE_URL);
console.log(
  JSON.stringify({
    event: "build-constraint-index.target",
    mode: write ? "write" : "dry-run",
    county,
    host: target.host,
    database: target.database,
    allowShrink,
  }),
);

const store = await createDrizzleConstraintBuildStore();
const result = await buildConstraintIndexForCounty({
  countyFips: county,
  invocation: `build-constraint-index.mts ${args.join(" ")}`,
  store,
  dryRun: !write,
  allowShrink,
});
console.log(JSON.stringify({ mode: write ? "write" : "dry-run", county, result }, null, 2));
process.exit(result.ok ? 0 : 1);
