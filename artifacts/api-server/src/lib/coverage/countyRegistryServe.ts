/**
 * L07: derive routing/serving decisions from the cached `/coverage` registry.
 */

import texasCountyRoster from "../../../data/texas_county_roster_v1.json";
import type { GisLayerBbox } from "../brokerageGisLayers";
import type { TxParcelCounty } from "../brokerageTxParcels";
import { getCoverageClient, type CoverageSnapshot } from "./coverageClient";
import type { CoverageCountyWire, CountyRegistryBbox, CountyRegistryCentroid } from "./wire";

const TXGIO_COLLECTION =
  "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources";

const FIPS_ONLY_PLACEHOLDER_BBOX: GisLayerBbox = {
  westLng: -106.65,
  southLat: 25.84,
  eastLng: -93.51,
  northLat: 36.5,
};
const FIPS_ONLY_PLACEHOLDER_CENTROID = { latitude: 31.0, longitude: -99.5 };

const ROSTER_URL_BY_FIPS = new Map<string, string>(
  (
    texasCountyRoster.counties as { fips: string; geometry?: { download_url?: string | null } }[]
  )
    .map((c) => {
      const url = c.geometry?.download_url?.trim();
      return url ? ([c.fips, url] as const) : null;
    })
    .filter((x): x is readonly [string, string] => x !== null),
);

function rosterStratmapUrl(fips: string): string {
  return (
    ROSTER_URL_BY_FIPS.get(fips) ??
    `${TXGIO_COLLECTION}/stratmap25-landparcels_${fips}_lp.zip`
  );
}

function bboxFromRegistry(b: CountyRegistryBbox | null): GisLayerBbox | null {
  if (!b) return null;
  return { westLng: b.west, southLat: b.south, eastLng: b.east, northLat: b.north };
}

function centroidFromRegistry(c: CountyRegistryCentroid | null): { latitude: number; longitude: number } | null {
  if (!c) return null;
  return { latitude: c.lat, longitude: c.lon };
}

/** ArcGIS field maps for the few counties still served live from county GIS (not a FIPS list). */
export type ArcGisParcelAdapter = Pick<
  TxParcelCounty,
  "normalizeProps" | "rawPropId" | "propIdFields" | "attributesDegraded" | "serviceUrl"
> & { source?: "arcgis" };

const ARCGIS_ADAPTERS: Readonly<Record<string, ArcGisParcelAdapter>> = {
  "48021": {
    serviceUrl:
      "https://maps.co.bastrop.tx.us/server/rest/services/Cadastral_BP/Bastrop_County_Parcels/FeatureServer/0",
    normalizeProps: (p) => {
      const str = (v: unknown): string | null => {
        if (typeof v === "string") {
          const t = v.trim();
          return t && t.toUpperCase() !== "NULL" ? t : null;
        }
        if (typeof v === "number" && Number.isFinite(v)) return String(v);
        return null;
      };
      const joinSitus = (...parts: unknown[]) => {
        const joined = parts.map(str).filter((x): x is string => Boolean(x)).join(" ").trim();
        return joined || null;
      };
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries({
        apn: str(p.prop_id) ?? str(p.prop_id_text),
        situsAddress: joinSitus(p.situs_num, p.situs_street_prefx, p.situs_street, p.situs_street_sufix),
        owner: str(p.file_as_name),
      })) {
        if (v != null) out[k] = v;
      }
      return out;
    },
    rawPropId: (p) => {
      const str = (v: unknown): string | null =>
        typeof v === "string" ? (v.trim() || null) : typeof v === "number" && Number.isFinite(v) ? String(v) : null;
      return str(p.prop_id) ?? str(p.prop_id_text);
    },
    propIdFields: ["prop_id", "prop_id_text"],
  },
  "48055": {
    serviceUrl:
      "https://services.arcgis.com/rVxY74DxxIDrDbc0/arcgis/rest/services/Caldwell_CAD_Parcel_Map/FeatureServer/1",
    attributesDegraded: true,
    normalizeProps: (p) => {
      const str = (v: unknown): string | null => {
        if (typeof v === "string") {
          const t = v.trim();
          return t && t.toUpperCase() !== "NULL" ? t : null;
        }
        if (typeof v === "number" && Number.isFinite(v)) return String(v);
        return null;
      };
      const apn = str(p.Prop_ID) ?? str(p.OLDPROPID);
      return apn ? { apn } : {};
    },
    rawPropId: (p) => {
      const str = (v: unknown): string | null =>
        typeof v === "string" ? (v.trim() || null) : typeof v === "number" && Number.isFinite(v) ? String(v) : null;
      return str(p.Prop_ID);
    },
    propIdFields: ["Prop_ID"],
  },
};

export function registryRowToTxParcelCounty(row: CoverageCountyWire): TxParcelCounty | null {
  const fipsOnly = row.routing === "fips-only";
  let bbox = bboxFromRegistry(row.bbox);
  let centroid = centroidFromRegistry(row.centroid);
  if ((!bbox || !centroid) && !fipsOnly) return null;
  if (!bbox) bbox = FIPS_ONLY_PLACEHOLDER_BBOX;
  if (!centroid) centroid = FIPS_ONLY_PLACEHOLDER_CENTROID;
  const arcgis = ARCGIS_ADAPTERS[row.countyFips];
  if (arcgis) {
    return {
      name: row.name,
      fips: row.countyFips,
      // `source` stays unset for live-ArcGIS counties, as in the pre-registry catalog.
      serviceUrl: arcgis.serviceUrl,
      bbox,
      centroid,
      routing: row.routing === "fips-only" ? "fips-only" : undefined,
      attributesDegraded: arcgis.attributesDegraded,
      normalizeProps: arcgis.normalizeProps,
      rawPropId: arcgis.rawPropId,
      propIdFields: arcgis.propIdFields,
    };
  }
  return {
    name: row.name,
    fips: row.countyFips,
    source: "txgio-store",
    serviceUrl: rosterStratmapUrl(row.countyFips),
    bbox,
    centroid,
    routing: row.routing === "fips-only" ? "fips-only" : undefined,
    normalizeProps: (p) => p,
  };
}

export function catalogFromSnapshot(snapshot: CoverageSnapshot): readonly TxParcelCounty[] {
  if (!snapshot.ok) return [];
  const out: TxParcelCounty[] = [];
  for (const row of snapshot.counties) {
    const county = registryRowToTxParcelCounty(row);
    if (county) out.push(county);
  }
  return out;
}

export function servedFipsFromSnapshot(snapshot: CoverageSnapshot): ReadonlySet<string> {
  if (!snapshot.ok) return new Set();
  const set = new Set<string>();
  for (const row of snapshot.counties) {
    if (row.oneDoorMode === "on") set.add(row.countyFips);
  }
  return set;
}

export function isCountyOneDoorOnInSnapshot(snapshot: CoverageSnapshot, fips: string): boolean {
  if (!snapshot.ok) return false;
  const row = snapshot.counties.find((c) => c.countyFips === fips);
  return row?.oneDoorMode === "on";
}

/**
 * Served = `oneDoorMode === "on"`. `loaded` only says data exists; a county
 * loaded with its switch off (onboarding, awaiting the owner's go) is not served.
 */
export function constraintSearchFipsFromSnapshot(snapshot: CoverageSnapshot): readonly string[] {
  if (!snapshot.ok) return [];
  return snapshot.counties.filter((r) => r.oneDoorMode === "on").map((r) => r.countyFips);
}

export function nearestParcelsFipsFromSnapshot(snapshot: CoverageSnapshot): readonly string[] {
  if (!snapshot.ok) return [];
  return snapshot.counties
    .filter((r) => r.oneDoorMode === "on" && r.routing !== "fips-only")
    .map((r) => r.countyFips);
}

export function addressCountiesFromSnapshot(
  snapshot: CoverageSnapshot,
): ReadonlyMap<string, { fips: string; name: string }> {
  const map = new Map<string, { fips: string; name: string }>();
  if (!snapshot.ok) return map;
  for (const row of snapshot.counties) {
    if (row.addressSource && row.addressSource !== "none") {
      map.set(row.countyFips, { fips: row.countyFips, name: row.name });
    }
  }
  return map;
}

export function addressSearchContextFipsFromSnapshot(snapshot: CoverageSnapshot): readonly string[] {
  if (!snapshot.ok) return [];
  return snapshot.counties.filter((r) => r.routing === "fips-only").map((r) => r.countyFips);
}

export async function warmCoverageRegistry(): Promise<CoverageSnapshot> {
  const client = getCoverageClient();
  await client.warm();
  return client.peek();
}

/** Unreadable OR empty: coverage is unknown, so callers answer "unavailable", never "uncovered". */
export function coverageUnavailable(snapshot: CoverageSnapshot): boolean {
  return !snapshot.ok || snapshot.counties.length === 0;
}

export function peekCoverageRegistry(): CoverageSnapshot {
  return getCoverageClient().peek();
}