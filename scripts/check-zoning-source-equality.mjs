#!/usr/bin/env node
/**
 * zoning_source EQUALITY CHECK (PR #952 deploy gate).
 *
 * PR #952 deletes the ZONING_LAYERS literal and makes the API server read approved
 * rows from factory `zoning_source` at boot. Deploying it against a table that does
 * not hold every former literal entry, unchanged, would silently drop or alter city
 * zoning layers. This script fails (exit 1, JSON report of every mismatch) unless
 * EVERY key of the frozen literal is present as an APPROVED row with the SAME
 * layer URL, layer id, and field mapping. Values are compared, not just keys.
 *
 * APPROVED ROW (the same definition the API server loads, see
 * lib/cad-ingest/src/txgio/zoning-source-read.ts ZONING_SOURCE_APPROVED_SQL and
 * hauska-factory migrations/0031_zoning_source.sql):
 *     status = 'approved' AND layer_kind = 'arcgis-featureserver'
 * Columns compared against the reference entry:
 *     city_key, city_name, county_fips, layer_url, (layer id = trailing /N of layer_url),
 *     field_map (jsonb, deep equal, key order ignored)
 *
 * FROZEN REFERENCE. The literal is deleted by #952, so its values live in
 * scripts/fixtures/zoning-layers-main.reference.json (evaluated from LDT origin/main
 * 98f18716, lib/cad-ingest/src/txgio/zoning-layers.ts). Its LF sha256 is pinned
 * below; a changed fixture aborts with exit 2 so it cannot drift silently.
 *
 * Usage:
 *   node scripts/check-zoning-source-equality.mjs --db-url "$FACTORY_DATABASE_URL_RO"
 *   ZONING_SOURCE_DATABASE_URL=... node scripts/check-zoning-source-equality.mjs
 *   node scripts/check-zoning-source-equality.mjs --rows rows.json   (offline rows)
 *   node scripts/check-zoning-source-equality.mjs --selftest
 * The DB is opened read-only (READ ONLY transaction, SELECT only).
 *
 * Exit: 0 equal | 1 mismatch (JSON report on stdout) | 2 could not run (never a pass).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = join(HERE, "fixtures", "zoning-layers-main.reference.json");
export const FIXTURE_SHA256 =
  "282a0a727dc155e09dc1587029ec8a5602c1cbb979d3fae0d2fa05777acaa809";

export const APPROVED_STATUS = "approved";
export const APPROVED_LAYER_KIND = "arcgis-featureserver";

const SELECT_SQL = `SELECT registry_key, city_key, city_name, county_fips, layer_url,
  layer_kind, field_map, status FROM zoning_source ORDER BY registry_key`;

function fail2(message) {
  console.error(JSON.stringify({ ok: false, couldNotRun: true, message }));
  process.exit(2);
}

export function loadReference() {
  const raw = readFileSync(FIXTURE_PATH, "utf8").replace(/\r\n/g, "\n");
  const sha = createHash("sha256").update(raw).digest("hex");
  if (sha !== FIXTURE_SHA256) {
    throw new Error(
      `reference fixture sha256 ${sha} != pinned ${FIXTURE_SHA256}; the frozen literal changed`,
    );
  }
  return JSON.parse(raw).layers;
}

export function layerIdOf(url) {
  const m = /\/(\d+)\/?$/.exec(String(url ?? "").trim());
  return m ? Number(m[1]) : null;
}

/** Order-insensitive canonical form for jsonb comparison. */
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canon(v[k])]),
    );
  }
  return v;
}

function fieldMapOf(cfg) {
  const { cityKey, cityName, countyFips, layerUrl, ...fm } = cfg;
  void cityKey, cityName, countyFips, layerUrl;
  return fm;
}

/** Pure: reference {registry_key: cfg} vs table rows -> report. */
export function compare(reference, rows) {
  const byKey = new Map(rows.map((r) => [String(r.registry_key).trim(), r]));
  const mismatches = [];
  for (const [key, cfg] of Object.entries(reference)) {
    const row = byKey.get(key);
    if (!row) {
      mismatches.push({ registry_key: key, kind: "missing-row" });
      continue;
    }
    if (row.status !== APPROVED_STATUS) {
      mismatches.push({
        registry_key: key,
        kind: "not-approved",
        expected: APPROVED_STATUS,
        actual: row.status,
      });
      continue;
    }
    if (row.layer_kind !== APPROVED_LAYER_KIND) {
      mismatches.push({
        registry_key: key,
        kind: "layer-kind",
        expected: APPROVED_LAYER_KIND,
        actual: row.layer_kind,
      });
      continue;
    }
    const pairs = [
      ["city_key", cfg.cityKey, String(row.city_key ?? "").trim()],
      ["city_name", cfg.cityName, String(row.city_name ?? "").trim()],
      ["county_fips", cfg.countyFips, String(row.county_fips ?? "").trim()],
      ["layer_url", cfg.layerUrl, String(row.layer_url ?? "").trim()],
      ["layer_id", layerIdOf(cfg.layerUrl), layerIdOf(row.layer_url)],
    ];
    for (const [field, expected, actual] of pairs) {
      if (expected !== actual) {
        mismatches.push({ registry_key: key, kind: field, expected, actual });
      }
    }
    const expectedFm = canon(fieldMapOf(cfg));
    const actualFm = canon(row.field_map ?? {});
    if (!isDeepStrictEqual(expectedFm, actualFm)) {
      const keys = [
        ...new Set([...Object.keys(expectedFm), ...Object.keys(actualFm)]),
      ].filter((k) => !isDeepStrictEqual(expectedFm[k], actualFm[k]));
      mismatches.push({
        registry_key: key,
        kind: "field_map",
        differingKeys: keys.sort(),
        expected: expectedFm,
        actual: actualFm,
      });
    }
  }
  const refKeys = new Set(Object.keys(reference));
  const approvedExtra = rows
    .filter(
      (r) =>
        r.status === APPROVED_STATUS &&
        r.layer_kind === APPROVED_LAYER_KIND &&
        !refKeys.has(String(r.registry_key).trim()),
    )
    .map((r) => r.registry_key)
    .sort();
  return {
    ok: mismatches.length === 0,
    referenceEntries: refKeys.size,
    tableRows: rows.length,
    mismatchCount: mismatches.length,
    mismatches,
    approvedRowsNotInReference: approvedExtra,
  };
}

function referenceRowsFull(reference) {
  return Object.entries(reference).map(([registry_key, cfg]) => ({
    registry_key,
    city_key: cfg.cityKey,
    city_name: cfg.cityName,
    county_fips: cfg.countyFips,
    layer_url: cfg.layerUrl,
    layer_kind: APPROVED_LAYER_KIND,
    field_map: structuredClone(fieldMapOf(cfg)),
    status: APPROVED_STATUS,
  }));
}

export function selftest() {
  const reference = loadReference();
  const checks = [];
  const record = (name, pass, detail) => checks.push({ name, pass, detail });

  const full = referenceRowsFull(reference);
  const rFull = compare(reference, full);
  record("full fixture passes", rFull.ok && rFull.mismatchCount === 0, rFull.mismatchCount);

  const keys = Object.keys(reference);
  const missingKey = keys[0];
  const changedKey = keys[1];
  const mutated = full
    .filter((r) => r.registry_key !== missingKey)
    .map((r) => {
      if (r.registry_key !== changedKey) return r;
      return { ...r, field_map: { ...r.field_map, codeField: "ZZ_CHANGED" } };
    });
  const rBad = compare(reference, mutated);
  record(
    "one missing row is reported",
    rBad.mismatches.some(
      (m) => m.registry_key === missingKey && m.kind === "missing-row",
    ),
    missingKey,
  );
  record(
    "one changed field_map is reported",
    rBad.mismatches.some(
      (m) =>
        m.registry_key === changedKey &&
        m.kind === "field_map" &&
        m.differingKeys.includes("codeField"),
    ),
    changedKey,
  );
  record("mutated set fails overall", !rBad.ok && rBad.mismatchCount === 2, rBad.mismatchCount);

  const k2 = keys[2];
  const k3 = keys[3];
  const k4 = keys[4];
  const rMore = compare(
    reference,
    full.map((r) => {
      if (r.registry_key === k2) return { ...r, layer_url: `${r.layer_url}9` };
      if (r.registry_key === k3) return { ...r, status: "candidate" };
      if (r.registry_key === k4) return { ...r, layer_kind: "file" };
      return r;
    }),
  );
  const kinds = new Set(rMore.mismatches.map((m) => m.kind));
  record(
    "changed url + layer id, candidate status, wrong kind are reported",
    kinds.has("layer_url") &&
      kinds.has("layer_id") &&
      kinds.has("not-approved") &&
      kinds.has("layer-kind"),
    [...kinds].join(","),
  );

  record(
    "empty table fails with every key missing",
    compare(reference, []).mismatchCount === keys.length,
    keys.length,
  );

  const ok = checks.every((c) => c.pass);
  return { ok, fixtureSha256: FIXTURE_SHA256, checks };
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function fetchRows(dsn) {
  const require = createRequire(
    join(HERE, "..", "lib", "cad-ingest", "package.json"),
  );
  const pg = require("pg");
  const client = new pg.Client({
    connectionString: dsn,
    options: "-c default_transaction_read_only=on",
  });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query(SELECT_SQL);
    await client.query("ROLLBACK");
    return rows;
  } finally {
    await client.end();
  }
}

async function main() {
  if (process.argv.includes("--selftest")) {
    let report;
    try {
      report = selftest();
    } catch (err) {
      fail2(`selftest could not run: ${err.message}`);
    }
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }
  let reference;
  try {
    reference = loadReference();
  } catch (err) {
    fail2(err.message);
  }
  let rows;
  const rowsFile = argValue("--rows");
  if (rowsFile) {
    rows = JSON.parse(readFileSync(rowsFile, "utf8"));
  } else {
    const dsn = (
      argValue("--db-url") ||
      process.env.ZONING_SOURCE_DATABASE_URL ||
      process.env.FACTORY_DATABASE_URL_RO ||
      ""
    ).trim();
    if (!dsn) {
      fail2(
        "no database url: pass --db-url, or set ZONING_SOURCE_DATABASE_URL / FACTORY_DATABASE_URL_RO",
      );
    }
    try {
      rows = await fetchRows(dsn);
    } catch (err) {
      fail2(`cannot read zoning_source: ${err.message}`);
    }
  }
  const report = compare(reference, rows);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
