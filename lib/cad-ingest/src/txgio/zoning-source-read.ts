import type { BaseCodeParseConfig } from "./zoning-base-code";
import {
  AUSTIN_BASE_CODES,
  AUSTIN_INTERIM_QUALIFIERS,
  PLANNED_DEVELOPMENT_FLAGS,
  PLANNED_DEVELOPMENT_PATTERN,
  type ZoningLayerConfig,
} from "./zoning-layers-types";
import {
  ruledOffZoningLayerHost,
  ZoningLayerHostRefusedError,
} from "./zoning-ruled-off-hosts";

export type ZoningSourceStatus = "candidate" | "approved" | "retired";
export type ZoningSourceLayerKind =
  | "arcgis-featureserver"
  | "file"
  | "hand-sheet";

/** Factory `zoning_source` row shape (L17). */
export interface ZoningSourceRow {
  registry_key: string;
  city_key: string;
  city_name: string;
  county_fips: string;
  layer_url: string;
  layer_kind: ZoningSourceLayerKind;
  field_map: Record<string, unknown>;
  terms_class: string | null;
  attribution: string | null;
  verified_at: string | null;
  status: ZoningSourceStatus;
  proposed_by: string | null;
  proposed_at: string | null;
}

export const ZONING_SOURCE_APPROVED_SQL = `
SELECT
  registry_key,
  city_key,
  city_name,
  county_fips,
  layer_url,
  layer_kind,
  field_map,
  terms_class,
  attribution,
  verified_at,
  status,
  proposed_by,
  proposed_at
FROM zoning_source
WHERE status = 'approved'
  AND layer_kind = 'arcgis-featureserver'
ORDER BY registry_key
`;

function resolveBaseCodeParse(
  raw: unknown,
  entryKey: string,
): BaseCodeParseConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const matchMode = o.matchMode ?? "longest-match";
  if (matchMode !== "longest-match") {
    throw new Error(
      `zoning_source ${entryKey}: field_map.baseCodeParse: unsupported matchMode ${String(matchMode)}`,
    );
  }
  let knownBaseCodes: readonly string[];
  if (o.knownBaseCodesProfile === "austin") {
    knownBaseCodes = AUSTIN_BASE_CODES;
  } else if (Array.isArray(o.knownBaseCodes)) {
    knownBaseCodes = o.knownBaseCodes.map(String);
  } else {
    throw new Error(
      `zoning_source ${entryKey}: field_map.baseCodeParse: knownBaseCodesProfile or knownBaseCodes required`,
    );
  }
  const cfg: BaseCodeParseConfig = { knownBaseCodes };
  if (typeof o.plannedDevelopmentPattern === "string") {
    cfg.plannedDevelopmentPattern = o.plannedDevelopmentPattern;
  } else {
    cfg.plannedDevelopmentPattern = PLANNED_DEVELOPMENT_PATTERN;
  }
  if (typeof o.plannedDevelopmentFlags === "string") {
    cfg.plannedDevelopmentFlags = o.plannedDevelopmentFlags;
  } else {
    cfg.plannedDevelopmentFlags = PLANNED_DEVELOPMENT_FLAGS;
  }
  if (Array.isArray(o.interimQualifiers)) {
    cfg.interimQualifiers = o.interimQualifiers.map(String);
  } else if (o.knownBaseCodesProfile === "austin") {
    cfg.interimQualifiers = AUSTIN_INTERIM_QUALIFIERS;
  }
  return cfg;
}

function stringField(
  fieldMap: Record<string, unknown>,
  key: string,
  entryKey: string,
): string {
  const v = fieldMap[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new Error(
      `zoning_source ${entryKey}: field_map.${key} must be a non-empty string`,
    );
  }
  return v.trim();
}

/** Map one approved DB row to {@link ZoningLayerConfig}; refuses ruled-off layer URLs. */
export function zoningSourceRowToLayerConfig(
  row: ZoningSourceRow,
): ZoningLayerConfig {
  const ruledOff = ruledOffZoningLayerHost(row.layer_url);
  if (ruledOff) {
    throw new ZoningLayerHostRefusedError(ruledOff.id, row.layer_url);
  }
  const fm = row.field_map;
  const entryKey = row.registry_key.trim();
  const cityKey = row.city_key.trim();
  if (!cityKey) {
    throw new Error(`zoning_source row missing city_key (${entryKey || "?"})`);
  }
  const cfg: ZoningLayerConfig = {
    cityKey,
    cityName: row.city_name.trim(),
    countyFips: row.county_fips.trim(),
    layerUrl: row.layer_url.trim(),
    codeField: stringField(fm, "codeField", entryKey),
  };
  if (typeof fm.descriptionField === "string" && fm.descriptionField.trim()) {
    cfg.descriptionField = fm.descriptionField.trim();
  }
  if (typeof fm.codeExtractRegex === "string" && fm.codeExtractRegex.trim()) {
    cfg.codeExtractRegex = fm.codeExtractRegex.trim();
  }
  if (fm.codeDomainMap && typeof fm.codeDomainMap === "object") {
    cfg.codeDomainMap = fm.codeDomainMap as Record<string, string>;
  }
  if (Array.isArray(fm.nullDistrictCodes)) {
    cfg.nullDistrictCodes = fm.nullDistrictCodes.map(String);
  }
  if (typeof fm.layerWhere === "string" && fm.layerWhere.trim()) {
    cfg.layerWhere = fm.layerWhere.trim();
  }
  if (typeof fm.parcelIdField === "string" && fm.parcelIdField.trim()) {
    cfg.parcelIdField = fm.parcelIdField.trim();
  }
  if (
    typeof fm.parcelIdDiscriminatorField === "string" &&
    fm.parcelIdDiscriminatorField.trim()
  ) {
    cfg.parcelIdDiscriminatorField = fm.parcelIdDiscriminatorField.trim();
  }
  if (Array.isArray(fm.parcelIdDiscriminatorValues)) {
    cfg.parcelIdDiscriminatorValues = fm.parcelIdDiscriminatorValues.map(
      String,
    );
  }
  if (typeof fm.subareaField === "string" && fm.subareaField.trim()) {
    cfg.subareaField = fm.subareaField.trim();
  }
  if (fm.baseCodeParse !== undefined) {
    cfg.baseCodeParse = resolveBaseCodeParse(fm.baseCodeParse, entryKey);
  }
  return cfg;
}

export interface ZoningSourceQueryClient {
  query<T = ZoningSourceRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/** Approved arcgis-featureserver rows only; candidates and retired never return. */
export async function fetchApprovedZoningSourceRows(
  client: ZoningSourceQueryClient,
): Promise<ZoningSourceRow[]> {
  const { rows } = await client.query(ZONING_SOURCE_APPROVED_SQL);
  return rows;
}

export function registryFromApprovedZoningRows(
  rows: readonly ZoningSourceRow[],
): Record<string, ZoningLayerConfig> {
  const out: Record<string, ZoningLayerConfig> = {};
  for (const row of rows) {
    if (row.status !== "approved") {
      throw new Error(
        `zoning_source ${row.registry_key}: candidate/retired row must not be installed`,
      );
    }
    const key = row.registry_key.trim();
    if (!key) throw new Error("zoning_source row missing registry_key");
    if (out[key]) {
      throw new Error(`duplicate zoning_source registry_key ${key}`);
    }
    out[key] = zoningSourceRowToLayerConfig(row);
  }
  return out;
}