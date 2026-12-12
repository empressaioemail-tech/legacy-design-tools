#!/usr/bin/env tsx
/**
 * Build the parcel constraint index for ONE county (fixes find_parcels
 * constraint_projection_missing). Operator-run; writes production rows.
 *
 *   DATABASE_URL=<cortex store> pnpm --filter @workspace/api-server exec \
 *     tsx scripts/build-constraint-index.mts --county=48021            # dry run
 *   ... --county=48021 --write                                          # writes
 *   ... --county=48021 --write --allow-shrink                           # accept a much smaller bake
 *   ... --county=48021 --parcel-keys-file=<path>                        # only parcels in parcel_record
 *   ... --county=48021 --parcel-keys-file=<keys> --parcel-facts-file=<ndjson>   # also fill flood, cityLimits, etj, specialDistrict
 *
 * --parcel-facts-file (optional): NDJSON exported read-only from the Factory's parcel_record, one object per
 * parcel; the format, the bounds and what counts as measured are in src/lib/parcelFactsFile.ts. Without it the
 * build is unchanged. With it, keys outside the parcel-keys set are ignored, malformed lines are skipped and
 * counted, and the dry run prints per-rail measured counts. A truncated load (lines or wall clock cap) is refused.
 *
 * --parcel-keys-file: newline-separated parcel_record place keys, "<fips>:<acct>" (no "node:" prefix);
 * a bake row "node:<fips>:<acct>" is written only when its "<fips>:<acct>" is listed. The bake also holds
 * non-parcel accounts, so --write REFUSES without the file; a dry run without it still reports but is
 * unfiltered (and says so). parcel_record lives in the Factory store, a different database: export the
 * keys read-only beforehand; this script never connects to it.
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
import { createReadStream, readFileSync } from "node:fs";
import {
  buildConstraintIndexForCounty,
  createDrizzleConstraintBuildStore,
  parseParcelKeysFile,
} from "../src/lib/parcelConstraintIndexBuild";
import { loadParcelFacts, type ParcelFactsLoad } from "../src/lib/parcelFactsFile";

const args = process.argv.slice(2);
const county = args.find((a) => a.startsWith("--county="))?.slice("--county=".length) ?? "";
const write = args.includes("--write");
const allowShrink = args.includes("--allow-shrink");
const factsPath = args.find((a) => a.startsWith("--parcel-facts-file="))?.slice("--parcel-facts-file=".length) ?? "";
const keysPath = args.find((a) => a.startsWith("--parcel-keys-file="))?.slice("--parcel-keys-file=".length) ?? "";
if (!/^\d{5}$/.test(county)) {
  console.error(
    "usage: build-constraint-index.mts --county=<5-digit fips> [--parcel-keys-file=<path>] [--parcel-facts-file=<path>] [--write [--allow-shrink]]",
  );
  process.exit(2);
}
if (write && !keysPath) {
  console.error("--write requires --parcel-keys-file=<path> (parcel_record place keys, one \"<fips>:<acct>\" per line). Nothing was written.");
  process.exit(2);
}
let parcelKeys: Set<string> | undefined;
if (keysPath) {
  parcelKeys = parseParcelKeysFile(readFileSync(keysPath, "utf8"), county);
  if (parcelKeys.size === 0) {
    console.error(`--parcel-keys-file has no "${county}:<acct>" keys. Nothing was done.`);
    process.exit(2);
  }
} else {
  console.warn(
    "WARNING: no --parcel-keys-file; this dry run is UNFILTERED and will count non-parcel accounts in the bake. " +
      "A --write would be refused.",
  );
}

let parcelFacts: ParcelFactsLoad | undefined;
if (factsPath) {
  parcelFacts = await loadParcelFacts(createReadStream(factsPath, { encoding: "utf8" }), {
    countyFips: county,
    keys: parcelKeys,
  });
  if (parcelFacts.truncated) {
    console.error(`--parcel-facts-file load was cut short (${parcelFacts.truncated}) after ${parcelFacts.linesRead} lines. Nothing was done.`);
    process.exit(2);
  }
  console.log(
    JSON.stringify({
      event: "build-constraint-index.facts-file",
      linesRead: parcelFacts.linesRead,
      malformed: parcelFacts.malformed,
      ignoredKeys: parcelFacts.ignoredKeys,
      duplicateKeys: parcelFacts.duplicateKeys,
      parcels: parcelFacts.facts.size,
      measuredInFile: parcelFacts.measuredInFile,
      unusableByRail: parcelFacts.unusableByRail,
    }),
  );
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
    parcelKeys: parcelKeys ? parcelKeys.size : null,
    parcelFacts: parcelFacts ? parcelFacts.facts.size : null,
  }),
);

const store = await createDrizzleConstraintBuildStore();
const result = await buildConstraintIndexForCounty({
  countyFips: county,
  invocation: `build-constraint-index.mts ${args.join(" ")}`,
  store,
  dryRun: !write,
  allowShrink,
  parcelKeys,
  parcelFacts,
});
console.log(JSON.stringify({ mode: write ? "write" : "dry-run", county, result }, null, 2));
process.exit(result.ok ? 0 : 1);
