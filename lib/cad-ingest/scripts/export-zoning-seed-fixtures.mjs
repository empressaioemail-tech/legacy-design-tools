#!/usr/bin/env node
/** One-shot: export ZONING_LAYERS literal to L17 test fixtures. */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

const layersPath = join(ROOT, "src/__tests__/__fixtures__/zoning-layers-seed.json");
const ZONING_LAYERS = JSON.parse(readFileSync(layersPath, "utf8"));
const { AUSTIN_BASE_CODES } = await import("../src/txgio/zoning-layers-types.ts");

function serializeBaseCodeParse(bcp) {
  if (!bcp || typeof bcp !== "object") return undefined;
  const out = { matchMode: "longest-match" };
  if (bcp.knownBaseCodes === AUSTIN_BASE_CODES) out.knownBaseCodesProfile = "austin";
  else if (Array.isArray(bcp.knownBaseCodes)) out.knownBaseCodes = [...bcp.knownBaseCodes];
  if (typeof bcp.plannedDevelopmentPattern === "string") {
    out.plannedDevelopmentPattern = bcp.plannedDevelopmentPattern;
  }
  if (typeof bcp.plannedDevelopmentFlags === "string") {
    out.plannedDevelopmentFlags = bcp.plannedDevelopmentFlags;
  }
  if (Array.isArray(bcp.interimQualifiers)) {
    out.interimQualifiers = [...bcp.interimQualifiers];
  }
  return out;
}

function configToFieldMap(c) {
  const fm = { cityKey: c.cityKey, codeField: c.codeField };
  for (const k of [
    "descriptionField",
    "codeExtractRegex",
    "codeDomainMap",
    "nullDistrictCodes",
    "layerWhere",
  ]) {
    if (c[k] !== undefined) fm[k] = c[k];
  }
  const bcp = serializeBaseCodeParse(c.baseCodeParse);
  if (bcp) fm.baseCodeParse = bcp;
  return fm;
}

const fxDir = join(ROOT, "src/__tests__/__fixtures__");
const rows = Object.entries(ZONING_LAYERS).map(([entryKey, cfg]) => ({
  entry_key: entryKey,
  city_name: cfg.cityName,
  county_fips: cfg.countyFips,
  layer_url: cfg.layerUrl,
  layer_kind: "arcgis-featureserver",
  field_map: configToFieldMap(cfg),
  terms_class: "public-gis",
  attribution: "L17 seed from legacy ZONING_LAYERS literal",
  verified_at: "2026-12-18T00:00:00.000Z",
  status: "approved",
  proposed_by: "seed:zoning-layers-literal",
  proposed_at: "2026-12-18T00:00:00.000Z",
}));

writeFileSync(
  join(fxDir, "zoning-layers-seed.json"),
  `${JSON.stringify(ZONING_LAYERS, null, 2)}\n`,
);
writeFileSync(
  join(fxDir, "zoning-source-seed-rows.json"),
  `${JSON.stringify(rows, null, 2)}\n`,
);
console.log(`wrote ${rows.length} zoning-source seed rows`);