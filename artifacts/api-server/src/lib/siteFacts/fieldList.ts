/**
 * site-facts/1: the FIXED field list. The document's `facts` object carries exactly these keys, in this set, and
 * nothing else. A key outside the list is never added silently: `validateSiteFacts` (and the builder's own test)
 * fail on it. Adding, renaming or removing a field, or changing a unit, is a breaking change and bumps the schema
 * version (`site-facts/2`).
 */
export const SITE_FACTS_SCHEMA = "site-facts/1" as const;

/** Priority order of the v1 scope: 1 setbacks + front edge + envelope; 2 jurisdiction; 3 flood; 4 lot; 5 soil; 6 on-record only. */
export const SITE_FACTS_FIELD_NAMES = [
  // identity and outline
  "parcelId",
  "address",
  "streetName",
  "county",
  "parcelPolygon",
  "parcelPolygonLocalFt",
  "referencePoint",
  "statePlaneCrs",
  "gridConvergenceDeg",
  // 1. setbacks, front edge, envelope (one unit)
  "setbacksPerSideFt",
  "setbacksPerEdge",
  "frontEdge",
  "envelopeBasis",
  "envelopePolygon",
  "envelopeDimensions",
  "buildableAreaSqFt",
  // 2. jurisdiction and zoning
  "jurisdiction",
  "ieccClimateZone",
  "zoningDistrict",
  // 3. flood
  "floodZone",
  "sfha",
  "floodZones",
  "bfeFt",
  "bfeDatum",
  "groundElevationAtEnvelopeFt",
  // 4. lot
  "lotAreaSqFt",
  "lotDimensions",
  // 5. soil
  "saturatedHydraulicConductivitySurfaceUmPerS",
  "saturatedHydraulicConductivityMinTop150cmUmPerS",
  "bulkDensitySurfaceGPerCm3",
  "bulkDensityWeightedTop150cmGPerCm3",
  "hydrologicSoilGroup",
  "drainageClass",
  "waterTableDepthMinFt",
  "depthToBedrockMinFt",
  "soilCohesionC",
  "soilFrictionAnglePhi",
  "soilUnitWeightGamma",
  // 6. only when on record
  "platBuildingLines",
  "easements",
  "maxLotCoveragePct",
  "maxImperviousCoverPct",
  "maxHeightFt",
  "utilityService",
  "septicOssf",
  // reserved keys. noaaClimateNormals and ashraeDesignConditions are served when the live-facts route carries them (12-23, 12-24); the rest are always not_on_record in v1
  "noaaClimateNormals",
  "ashraeDesignConditions",
  "asce7WindSpeed",
  "atlas14RainfallIntensity5minAnd1hr",
  "groundTemperature",
] as const;

export type SiteFactsFieldName = (typeof SITE_FACTS_FIELD_NAMES)[number];

/** Fields that are ALWAYS `not_on_record` in v1, whatever the record says. */
export const SITE_FACTS_ALWAYS_NOT_ON_RECORD: readonly SiteFactsFieldName[] = [
  "soilCohesionC",
  "soilFrictionAnglePhi",
  "soilUnitWeightGamma",
  "asce7WindSpeed",
  "atlas14RainfallIntensity5minAnd1hr",
  "groundTemperature",
];

export const SITE_FACTS_TOP_LEVEL_KEYS = [
  "schema",
  "parcelId",
  "retrievedAt",
  "sha256",
  "canonicalization",
  "units",
  "doorMode",
  "facts",
  "gaps",
  "followUps",
] as const;

export type SiteFactsValidation = { ok: true } | { ok: false; problems: string[] };

/** Structural check: exact top-level keys, exact `facts` key set, every field carries a status, null means not_on_record. */
export function validateSiteFacts(doc: unknown): SiteFactsValidation {
  const problems: string[] = [];
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, problems: ["document is not an object"] };
  const d = doc as Record<string, unknown>;
  for (const k of Object.keys(d)) if (!(SITE_FACTS_TOP_LEVEL_KEYS as readonly string[]).includes(k)) problems.push(`unknown top-level key: ${k}`);
  for (const k of SITE_FACTS_TOP_LEVEL_KEYS) if (!(k in d)) problems.push(`missing top-level key: ${k}`);
  if (d.schema !== SITE_FACTS_SCHEMA) problems.push(`schema is not ${SITE_FACTS_SCHEMA}`);
  const facts = d.facts as Record<string, unknown> | null;
  if (!facts || typeof facts !== "object") problems.push("facts is not an object");
  else {
    for (const k of Object.keys(facts)) if (!(SITE_FACTS_FIELD_NAMES as readonly string[]).includes(k)) problems.push(`unknown field: ${k}`);
    for (const k of SITE_FACTS_FIELD_NAMES) {
      if (!(k in facts)) {
        problems.push(`missing field: ${k}`);
        continue;
      }
      const f = facts[k] as Record<string, unknown> | null;
      if (k === "setbacksPerSideFt") continue;
      if (!f || typeof f !== "object" || !["on_record", "derived", "not_on_record"].includes(String(f.status))) problems.push(`field ${k} has no valid status`);
      else if (f.status === "not_on_record" && f.value !== null) problems.push(`field ${k} is not_on_record but its value is not null`);
    }
  }
  return problems.length ? { ok: false, problems } : { ok: true };
}
