/**
 * Derived `txgio-store` county entries (Nick 2026-12-16: no hard-coded county
 * lists, a newly loaded Texas county needs no code change).
 *
 * Every county in the statewide roster (`data/texas_county_roster_v1.json`,
 * 254 rows, each with its StratMap resource URL) becomes a `txgio-store`
 * entry, with its routing bbox and centroid from
 * `data/tx_county_geometry_v1.json` (Census 2023 boundary + internal point;
 * generator and provenance: `scripts/gen-tx-county-geometry.mjs`).
 *
 * BEING IN THIS TABLE DOES NOT EXPOSE A COUNTY. Exposure is decided by the
 * one-door mode for the county (`txParcelCountyExposure.ts`): only `on`
 * counties are routable/served by the envelope, Property Explorer draw and
 * store-county situs paths (ruling 09-27: a county is served only from the
 * ledger-derived set).
 *
 * The 11 hand-written entries in `brokerageTxParcels.ts` keep their tuned
 * bbox/centroid/`routing`; a derived entry is generated only for a fips that
 * has no hand entry.
 */

import texasCountyRoster from "../../data/texas_county_roster_v1.json";
import txCountyGeometry from "../../data/tx_county_geometry_v1.json";
import type { TxParcelCounty } from "./brokerageTxParcels";

export interface RosterCountyLike {
  fips: string;
  name: string;
  geometry?: { download_url?: string | null } | null;
}

export interface CountyGeometryLike {
  bbox: { westLng: number; southLat: number; eastLng: number; northLat: number };
  centroid: { latitude: number; longitude: number };
}

/**
 * Pure derivation (the tests feed it fixtures). A roster county with no
 * geometry row or no StratMap URL is skipped, not guessed.
 */
export function deriveTxgioStoreCounties(
  roster: readonly RosterCountyLike[],
  geometry: Readonly<Record<string, CountyGeometryLike>>,
  handListedFips: ReadonlySet<string>,
): TxParcelCounty[] {
  const out: TxParcelCounty[] = [];
  for (const c of roster) {
    if (handListedFips.has(c.fips)) continue;
    const g = geometry[c.fips];
    const url = c.geometry?.download_url;
    if (!g || !url) continue;
    out.push({
      name: c.name,
      fips: c.fips,
      source: "txgio-store",
      serviceUrl: url,
      bbox: g.bbox,
      centroid: g.centroid,
      normalizeProps: (p) => p,
    });
  }
  return out.sort((a, b) => a.fips.localeCompare(b.fips));
}

export function deriveFromBundledRoster(handListedFips: ReadonlySet<string>): TxParcelCounty[] {
  return deriveTxgioStoreCounties(
    texasCountyRoster.counties as unknown as RosterCountyLike[],
    txCountyGeometry.counties as unknown as Record<string, CountyGeometryLike>,
    handListedFips,
  );
}
