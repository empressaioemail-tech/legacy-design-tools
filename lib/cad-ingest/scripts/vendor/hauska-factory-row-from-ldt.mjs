/**
 * Vendored from hauska-factory @ 2dcfe4e8196641c91e0d6a3618cf0b4990b0d767
 * (feat/zoning-source-table / factory PR #664 row-model.mjs + layer-url inferLayerKind).
 * Used only by export-zoning-seed-fixtures.mjs — do not edit by hand; re-vendor on factory pin bump.
 */
import { createHash } from "node:crypto";

const FIELD_MAP_KEYS = new Set([
  "codeField",
  "descriptionField",
  "codeExtractRegex",
  "codeDomainMap",
  "nullDistrictCodes",
  "layerWhere",
  "baseCodeParse",
  "stampMethod",
  "jurisdictionRole",
  "parcelIdField",
  "parcelIdDiscriminatorField",
  "parcelIdDiscriminatorValues",
  "subareaField",
]);

function inferLayerKind(layerUrl) {
  const u = String(layerUrl).trim();
  if (/\.pdf($|\?)/i.test(u)) return "file";
  if (/\/(MapServer|FeatureServer)\//i.test(u) || /arcgis\.com/i.test(u)) {
    return "arcgis-featureserver";
  }
  return "file";
}

export function fieldMapFromLayerConfig(cfg) {
  const out = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (FIELD_MAP_KEYS.has(k) && v !== undefined) out[k] = v;
  }
  if (!out.codeField) {
    const err = new Error(`layer config for ${cfg.cityKey ?? "?"} is missing codeField`);
    err.code = "ZONING_FIELD_MAP_INCOMPLETE";
    throw err;
  }
  return out;
}

export function rowFromLdtConfig(
  registryKey,
  cfg,
  { proposedBy = "zoning-source-seed", termsClass = "registered", proposedAt } = {},
) {
  const layerUrl = String(cfg.layerUrl ?? "").trim();
  const at = proposedAt ?? new Date().toISOString();
  const row = {
    registry_key: registryKey,
    city_key: cfg.cityKey,
    city_name: cfg.cityName,
    county_fips: String(cfg.countyFips),
    layer_url: layerUrl,
    layer_kind: inferLayerKind(layerUrl),
    field_map: fieldMapFromLayerConfig(cfg),
    terms_class: termsClass,
    attribution: "legacy-design-tools ZONING_LAYERS seed",
    verified_at: null,
    status: "approved",
    proposed_by: proposedBy,
    proposed_at: at,
    approved_by: proposedBy,
    approved_at: at,
  };
  row.content_sha256 = createHash("sha256")
    .update(
      JSON.stringify({
        registry_key: row.registry_key,
        city_key: row.city_key,
        city_name: row.city_name,
        county_fips: row.county_fips,
        layer_url: row.layer_url.replace(/\/+$/, ""),
        layer_kind: row.layer_kind,
        field_map: row.field_map,
        terms_class: row.terms_class,
        attribution: row.attribution,
        status: row.status,
        proposed_by: row.proposed_by,
      }),
    )
    .digest("hex");
  return row;
}