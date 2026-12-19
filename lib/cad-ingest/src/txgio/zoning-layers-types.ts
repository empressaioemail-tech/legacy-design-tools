import type { BaseCodeParseConfig } from "./zoning-base-code";

export interface ZoningLayerConfig {
  cityKey: string;
  cityName: string;
  countyFips: string;
  layerUrl: string;
  codeField: string;
  descriptionField?: string;
  codeExtractRegex?: string;
  codeDomainMap?: Record<string, string>;
  baseCodeParse?: BaseCodeParseConfig;
  nullDistrictCodes?: string[];
  layerWhere?: string;
  parcelIdField?: string;
  parcelIdDiscriminatorField?: string;
  parcelIdDiscriminatorValues?: string[];
  subareaField?: string;
}

export const AUSTIN_BASE_CODES = [
  "SF-1",
  "SF-2",
  "SF-3",
  "SF-4A",
  "SF-4B",
  "SF-5",
  "SF-6",
  "MF-1",
  "MF-2",
  "MF-3",
  "MF-4",
  "MF-5",
  "MF-6",
  "CS",
  "CS-1",
  "GR",
  "LI",
  "RR",
  "P",
  "LO",
  "LA",
  "LR",
  "MH",
  "DR",
  "CBD",
  "GO",
  "DMU",
  "NO",
  "IP",
  "W/LO",
  "CH",
  "AV",
  "MI",
  "AG",
  "R&D",
  "CR",
  "L",
] as const;

export const PLANNED_DEVELOPMENT_PATTERN =
  "^(PUD|PDD|PD|PC|P-?U-?D)([\\s-].*)?$";
export const PLANNED_DEVELOPMENT_FLAGS = "i";

export const AUSTIN_INTERIM_QUALIFIERS = ["I"] as const;