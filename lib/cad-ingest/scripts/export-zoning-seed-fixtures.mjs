#!/usr/bin/env node
/**
 * Export ZONING_LAYERS seed JSON to L17 test fixtures using factory rowFromLdtConfig
 * (hauska-factory 2dcfe4e8196641c91e0d6a3618cf0b4990b0d767 — vendored in ./vendor/).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rowFromLdtConfig } from "./vendor/hauska-factory-row-from-ldt.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

const layersPath = join(
  ROOT,
  "src/__tests__/__fixtures__/zoning-layers-seed.json",
);
const ZONING_LAYERS = JSON.parse(readFileSync(layersPath, "utf8"));
const seededAt = "2026-12-18T00:00:00.000Z";

function toLdtFixtureRow(factoryRow) {
  return {
    registry_key: factoryRow.registry_key,
    city_key: factoryRow.city_key,
    city_name: factoryRow.city_name,
    county_fips: factoryRow.county_fips,
    layer_url: factoryRow.layer_url,
    layer_kind: factoryRow.layer_kind,
    field_map: factoryRow.field_map,
    terms_class: factoryRow.terms_class,
    attribution: factoryRow.attribution,
    verified_at: factoryRow.verified_at,
    status: factoryRow.status,
    proposed_by: factoryRow.proposed_by,
    proposed_at: seededAt,
  };
}

const fxDir = join(ROOT, "src/__tests__/__fixtures__");
const rows = Object.entries(ZONING_LAYERS).map(([registryKey, cfg]) =>
  toLdtFixtureRow(
    rowFromLdtConfig(registryKey, cfg, {
      proposedAt: seededAt,
    }),
  ),
);

writeFileSync(
  join(fxDir, "zoning-layers-seed.json"),
  `${JSON.stringify(ZONING_LAYERS, null, 2)}\n`,
);
writeFileSync(
  join(fxDir, "zoning-source-seed-rows.json"),
  `${JSON.stringify(rows, null, 2)}\n`,
);
console.log(`wrote ${rows.length} zoning-source seed rows (factory rowFromLdtConfig)`);