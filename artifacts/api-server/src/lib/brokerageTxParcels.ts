/**
 * Central Texas county-GIS parcels provider — LIVE parcel polygons for the
 * `parcels` gis-layer from public county ArcGIS services, routed IN FRONT
 * of the dormant (dead-keyed) Cotality Spatial Tile branch in
 * `brokerageGisLayers.ts`. Cotality code is untouched and remains the
 * fallback for requests outside the supported counties (or when
 * `TX_PARCEL_PROVIDER=off`).
 *
 * Live-ArcGIS counties (endpoints live-probed 2026-07-13; all serve
 * `f=geojson` with `outSR=4326`):
 *
 *   Bexar      48029  Parcels MapServer/0             (native SR 2278)
 *   Bastrop    48021  Bastrop_County_Parcels FS/0     (native SR 2277)
 *   Caldwell   48055  Caldwell_CAD_Parcel_Map FS/1    (attribute-thin)
 *
 * Store-backed counties (feat/txgio-parcel-geometry) — served from the
 * self-hosted `txgio_parcel` store (TxGIO/StratMap Land Parcels, loaded by
 * the txgio-ingest CLI; `source: "txgio-store"`, provider `"txgio"`).
 * Hays/Comal/Bell/McLennan/Guadalupe have no live queryable county GIS;
 * Travis and Williamson were FLIPPED off their live TCAD/WCAD ArcGIS
 * services (F4h) once their geometry, rooftop, and CAD land-use were all
 * present in prod, for identity consistency with the baked tiles + the
 * authoritative situs/rooftop resolution path (and to drop the live
 * round-trip):
 *
 *   Hays       48209  txgio_parcel (stratmap25, WGS84)
 *   Comal      48091  txgio_parcel (stratmap25, WGS84)
 *   Bell       48027  txgio_parcel (promoted from staging)
 *   McLennan   48309  txgio_parcel (promoted from staging)
 *   Guadalupe  48187  txgio_parcel (promoted from staging)
 *   Travis     48453  txgio_parcel (situs ~10% -> rides rooftop path)
 *   Williamson 48491  txgio_parcel (situs ~94% -> full situs + rooftop)
 *
 * TxGIO carries no land-use attributes, so store-backed features are
 * decorated at serve time with `landUseCode` / `landUseDescription`
 * batch-joined from the local `cad_property` roll (one indexed query
 * per response — see `txgioParcelStore.ts`), matching the normalized
 * shape below. Counties whose roll has no use codes (Comal: no CAD
 * rows; Hays: NULL codes until the Orion Land-file ingest lands) emit
 * no land-use props and render neutral — honest, not fabricated.
 *
 * County attributes are normalized to a compact feature-properties shape
 * (apn / situsAddress / owner / landUseCode / landUseDescription where the
 * county provides them) plus provenance (`provider: "county-gis"`,
 * countyFips, sourceUrl, retrievedAt) and `notSurveyGrade: true` — county
 * appraisal-district GIS parcels are informational, not survey grade, per
 * the counties' own disclaimers. There is no CLIP on this path and none is
 * fabricated.
 *
 * Failure honesty: a county upstream failure propagates as an
 * `AdapterRunError` naming the county service — it does NOT silently fall
 * through to the dead-keyed Cotality branch (whose 502 would misattribute
 * the failure).
 *
 * Caching: read-through via the neutral `tx_parcel_tile_cache` table
 * (0051), keyed `(tile_key, county_fips)` with the same snapped-bbox
 * `tileKey()` helper the Cotality tile cache uses. TTL 30 days
 * (`TX_PARCEL_TILE_CACHE_TTL_MS` to override, `0` disables). Bbox queries
 * only — pin queries are uncached, mirroring the Cotality path.
 */

import {
  arcgisEnvelopeQueryGeoJson,
  arcgisPointQuery,
  arcgisPointQueryGeoJson,
  arcgisWhereQueryGeoJson,
  type ArcGisGeoJsonFeatureCollection,
} from "@workspace/adapters/arcgis";
import { AdapterRunError } from "@workspace/adapters/types";
import { COUNTY_HOST_GUARD } from "@workspace/adapters/txCountyApn";
import { HostUnavailableError } from "@workspace/adapters/hostBreaker";
import { tileKey, getTxParcelTile, putTxParcelTile } from "./brokerageGisCache";
import {
  queryTxgioParcelsGeoJson,
  queryTxgioParcelByPropId,
  countyStoreContainsPoint,
  txgioSourceUrl,
  TXGIO_PARCEL_DISCLAIMER,
  type TxgioStoreDb,
} from "./txgioParcelStore";
import type { GisLayerBbox } from "./brokerageGisLayers";
import { parcelNodeId } from "./parcelNodeId";

/**
 * Feature cap per request — matches the Cotality parcels path
 * (VIEWPORT_PAGE_SIZE 50 x MAX_VIEWPORT_PAGES 4 = 200).
 */
export const TX_PARCEL_FEATURE_CAP = 200;

/**
 * Upstream page size. `arcgisEnvelopeQueryGeoJson` pages up to 4 times, so
 * 50/page caps the merge at TX_PARCEL_FEATURE_CAP and sets `truncated`
 * when a 5th page would have been needed.
 */
const TX_PARCEL_PAGE_SIZE = 50;

export const TX_COUNTY_PARCEL_DISCLAIMER =
  "County appraisal-district GIS parcels are informational and not survey grade. Verify boundaries with a licensed surveyor.";

export type TxParcelProviderMode = "county-gis" | "off";

/**
 * Provider selection. Default "county-gis"; `TX_PARCEL_PROVIDER=off`
 * disables the county path without a code redeploy (requests then flow to
 * the existing Cotality branch exactly as before this provider existed).
 */
export function txParcelProviderMode(
  envValue: string | undefined = process.env.TX_PARCEL_PROVIDER,
): TxParcelProviderMode {
  return (envValue ?? "").trim().toLowerCase() === "off" ? "off" : "county-gis";
}

type GeoJsonFeature = {
  type?: string;
  geometry?: unknown;
  properties?: Record<string, unknown>;
};

export interface TxParcelCounty {
  /** Human name, e.g. "Travis". */
  name: string;
  /** Five-digit county FIPS, e.g. "48453". */
  fips: string;
  /**
   * Where the county's parcels come from — a live county ArcGIS
   * service (default) or the self-hosted `txgio_parcel` store.
   */
  source?: "arcgis" | "txgio-store";
  /**
   * "arcgis": layer URL (query endpoint is `<serviceUrl>/query`).
   * "txgio-store": the TxGIO per-county resource URL — provenance only.
   */
  serviceUrl: string;
  /** Generous WGS84 bounding box for county routing. */
  bbox: GisLayerBbox;
  /** Approximate county centroid, for nearest-centroid overlap resolution. */
  centroid: { latitude: number; longitude: number };
  /** True when the service exposes little beyond geometry + parcel id. */
  attributesDegraded?: boolean;
  /** County-specific attribute normalization ("arcgis" only). */
  normalizeProps: (props: Record<string, unknown>) => Record<string, unknown>;
  /**
   * Extract the RAW appraisal-district prop id from this county's feature
   * properties — the field that keys `cad_property` / `txgio_parcel`
   * (leading zeros unstripped; normalized centrally by `parcelNodeId`).
   *
   * This is DELIBERATELY the primary prop-id field only, NOT the
   * geo_id / QuickRefID / OLDPROPID fallbacks `apn` may carry: those are
   * different identifier spaces and would not line up with the same
   * parcel served from the self-hosted store. Returns null when the
   * county's prop id is absent, so the feature gets no fabricated node
   * id. "arcgis" counties only ("txgio-store" counties are stamped in
   * `txgioParcelStore.ts` from the store's own `prop_id` column).
   */
  rawPropId?: (props: Record<string, unknown>) => string | null;
  /**
   * The county service's OWN field name(s) for the parcel identifier
   * `rawPropId` above reads — used to build an ArcGIS `where` clause that
   * resolves a parcel by IDENTITY (P-373), not by a point. Ordered:
   * the first field that answers wins. Only "arcgis" counties need it
   * (a store county is keyed by `txgio_parcel.prop_id` directly).
   */
  propIdFields?: readonly string[];
  /**
   * How a request reaches this county. "point-and-fips" (default): by a
   * point/bbox (nearest-centroid and point-in-polygon routing, the situs
   * candidate sets) AND by a parcel node id's FIPS. "fips-only": by node-id
   * FIPS alone (the buildable-envelope identity hop and the parcel
   * fetch-by-prop-id), never by a point. Used for a county onboarded to the
   * one-door reader whose generous bbox would otherwise pull a live
   * neighbour's border parcels into its store by centroid distance.
   */
  routing?: "point-and-fips" | "fips-only";
}

/** True when a point/bbox may route to this county (see `TxParcelCounty.routing`). */
function pointRouted(county: TxParcelCounty): boolean {
  return county.routing !== "fips-only";
}

function str(v: unknown): string | null {
  if (typeof v === "string") {
    const t = v.trim();
    if (!t || t.toUpperCase() === "NULL") return null;
    return t;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/** Join situs parts (number, prefix, street, suffix) into one line. */
function joinSitus(...parts: unknown[]): string | null {
  const joined = parts
    .map((p) => str(p))
    .filter((p): p is string => Boolean(p))
    .join(" ")
    .trim();
  return joined || null;
}

function withoutNulls(
  props: Record<string, unknown | null>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * Supported counties. Live-ArcGIS entries were probed 2026-07-13; the
 * store-backed entries carry their bbox from the ingested/promoted
 * `txgio_parcel` geometry. Bbox overlaps at county lines are resolved by
 * nearest centroid (see `resolveTxParcelCounty`).
 */
export const TX_PARCEL_COUNTIES: readonly TxParcelCounty[] = [
  {
    name: "Travis",
    fips: "48453",
    source: "txgio-store",
    // FLIPPED from the live TCAD ArcGIS service to the self-hosted TxGIO
    // store (F4h). Travis geometry is promoted to prod `txgio_parcel`
    // (894,657 rows / 828,773 distinct parcels), rooftop points to
    // `txgio_address` (433,031 rows), and land-use joins from `cad_property`
    // (453k coded), so store-backed resolution gives full identity
    // consistency with the baked tiles and drops the live TCAD round-trip.
    // Travis rides the ROOFTOP path, not situs: TCAD situs is mostly blank
    // (the appraisal roll stores ", TX 78xxx" with no street for ~90% of
    // parcels), so only ~10% of Travis is situs-matchable and the address
    // path resolves via the `txgio_address` rooftop coordinate. serviceUrl
    // is the TxGIO program resource (provenance only).
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48453_lp.zip",
    // Routing bbox from the prod txgio_parcel geometry
    // (min/max over all Travis rows: [-98.1856, 30.0224, -97.3695, 30.6416]),
    // padded. Centroid is the parcel-MASS centroid (mean of per-parcel bbox
    // centers over the 828,773 distinct parcels), NOT the bbox midpoint — the
    // nearest-centroid tiebreak in resolveTxParcelCounty needs the mass point
    // so Travis places correctly against Williamson's (north) and Hays'
    // (southwest) overlapping bboxes. Travis parcel mass is dense in east
    // Austin, so the mass centroid sits east of the county area-center; this
    // maximizes correct routing (~85% of sampled Travis parcels resolve to
    // Travis vs. ~64% on the old arcgis geometric-centroid entry). The
    // residual west/north edge (SW Austin near the Hays line, north Austin
    // near the Williamson line) resolves to the neighbor store under
    // nearest-centroid; that never returns a WRONG parcel (the neighbor store
    // filters by its own county_fips and has no Travis rows -> honest
    // no-coverage), and the multi-county situs pre-pass (which searches ALL
    // containing store counties) recovers any situs-bearing border address
    // regardless of centroid distance.
    bbox: { westLng: -98.19, southLat: 30.01, eastLng: -97.36, northLat: 30.65 },
    centroid: { latitude: 30.3595, longitude: -97.6719 },
    normalizeProps: (p) => p,
  },
  {
    name: "Williamson",
    fips: "48491",
    source: "txgio-store",
    // FLIPPED from the live WCAD ArcGIS service to the self-hosted TxGIO
    // store (F4h). Williamson geometry is promoted to prod `txgio_parcel`
    // (304,298 rows / 282,983 distinct parcels), rooftop points to
    // `txgio_address` (345,111 rows), and land-use joins from `cad_property`
    // (287k coded). Unlike Travis, WCAD situs IS populated
    // ("14501 TEMPLEMORE CV, AUSTIN, TX 78717") — ~94% situs-matchable — so
    // Williamson gets FULL situs + rooftop authority: the situs pre-pass
    // resolves an address DIRECTLY to its parcel node id (no geocode), and
    // rooftop covers the rest. serviceUrl is the TxGIO program resource.
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48491_lp.zip",
    // Routing bbox from the prod txgio_parcel geometry
    // (min/max over all Williamson rows: [-98.0500, 30.4028, -97.1549,
    // 30.9045]), padded. Parcel-MASS centroid over the 282,983 distinct
    // parcels. Routing accuracy ~94% of sampled Williamson parcels resolve to
    // Williamson (vs. ~76% on the old arcgis geometric-centroid entry); the
    // residual south edge (near the Travis line) that nearest-centroid hands
    // to Travis is fully recovered for address resolution by the multi-county
    // situs pre-pass, since WCAD situs is unique and situs wins over centroid
    // distance.
    bbox: { westLng: -98.06, southLat: 30.39, eastLng: -97.14, northLat: 30.91 },
    centroid: { latitude: 30.5926, longitude: -97.7093 },
    normalizeProps: (p) => p,
  },
  {
    name: "Bexar",
    fips: "48029",
    source: "txgio-store",
    // FLIPPED from the live BCAD ArcGIS service (maps.bexar.org Parcels
    // MapServer/0) to the self-hosted TxGIO store (F4i), the LAST metro
    // county to flip. Bexar geometry is in prod `txgio_parcel`
    // (747,206 rows / 703,258 distinct parcels), rooftop points to
    // `txgio_address` (710,316 rows, all carrying coordinates — San Antonio
    // addresses confirmed geocoded). BCAD situs IS populated
    // ("6519 TAHOKA ST , SAN ANTONIO, TX 78227") — ~91.9% situs-matchable —
    // so Bexar gets FULL situs + rooftop authority (like Williamson/Hays/
    // Comal): the situs pre-pass resolves an address DIRECTLY to its parcel
    // node id (no geocode), and rooftop covers the rest. serviceUrl is the
    // TxGIO program resource (provenance only).
    //
    // Bexar prop_id is a plain all-numeric appraisal id (1-7 digits, no
    // "R" prefix, unlike WCAD/TCAD): 741,269 of 747,206 rows are all-digit
    // (113 carry leading zeros, stripped by normalizeCadPropId). The
    // ~5,937 non-digit ids are negative sentinels (e.g. "-1021", "-1") on
    // ROW/placeholder parcels — kept verbatim by normalizeCadPropId (they
    // fail /^\d+$/) so they never collide with a real parcel node id, and
    // they carry no cad_property row so they render neutral. Identity is
    // stamped by txgioParcelStore.ts from the store's own `prop_id` column,
    // so no arcgis field-mapping or rawPropId is needed here.
    //
    // LAND-USE COLOR PENDING: Bexar cad_property is 0 rows (a PARALLEL
    // ingest is loading it), so store-backed Bexar features carry no
    // landUseCode/landUseDescription and render neutral until that lands.
    // This is NOT a resolution regression — the old arcgis path returned an
    // inline PropUse code, but resolution correctness (situs -> node id,
    // rooftop -> parcel) does not depend on land-use; the choropleth color
    // follows automatically when cad_property lands (the serve-time join in
    // txgioParcelStore.ts already keys on the same normalized prop id).
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48029_lp.zip",
    // Routing bbox from the prod txgio_parcel geometry
    // (min/max over all Bexar rows: [-98.8100, 29.1144, -98.1170, 29.7606]),
    // padded. Centroid is the parcel-MASS centroid (mean of per-parcel bbox
    // centers over the 747,206 rows), NOT the bbox midpoint — the
    // nearest-centroid tiebreak in resolveTxParcelCounty needs the mass
    // point so Bexar places correctly against Comal's (NE), Guadalupe's (E),
    // and Hays' (NE corner) overlapping bboxes. Bexar parcel mass is dense
    // in the San Antonio urban core, so the mass centroid sits north/central
    // of the bbox midpoint. Routing sampled over 3,000 random Bexar parcel
    // centers: ~94.5% resolve to Bexar; the ~5.5% residual is the E/NE
    // border straddle handed to Guadalupe (~3%) and Comal (~2.5%) stores
    // under nearest-centroid — honest no-coverage there, never a WRONG
    // parcel (the neighbor store filters by its own county_fips and has no
    // Bexar rows), and the multi-county situs pre-pass recovers any
    // situs-bearing border address regardless of centroid distance. The
    // reverse leak is negligible: sampled Guadalupe/Hays parcels misroute
    // to Bexar 0.00%, Comal only 0.47% (7 of 1,500) on the shared line.
    bbox: { westLng: -98.82, southLat: 29.10, eastLng: -98.11, northLat: 29.77 },
    centroid: { latitude: 29.4775, longitude: -98.5324 },
    normalizeProps: (p) => p,
  },
  {
    name: "Bastrop",
    fips: "48021",
    serviceUrl:
      "https://maps.co.bastrop.tx.us/server/rest/services/Cadastral_BP/Bastrop_County_Parcels/FeatureServer/0",
    bbox: { westLng: -97.55, southLat: 29.9, eastLng: -96.95, northLat: 30.45 },
    centroid: { latitude: 30.104, longitude: -97.31 },
    // Probed fields: prop_id, file_as_name (owner), situs_num/situs_street
    // (note county's "situs_street_sufix" spelling), land_val/imprv_val/
    // market, legal_acreage. NOTE: the old host gis.bastropcountytx.gov is
    // DEAD; this is the live maps.co.bastrop.tx.us service.
    normalizeProps: (p) =>
      withoutNulls({
        apn: str(p.prop_id) ?? str(p.prop_id_text),
        situsAddress: joinSitus(
          p.situs_num,
          p.situs_street_prefx,
          p.situs_street,
          p.situs_street_sufix,
        ),
        owner: str(p.file_as_name),
      }),
    // prop_id_text is the same Bastrop prop id as text — a valid fallback,
    // not a different id space (unlike geo_id/QuickRefID above).
    rawPropId: (p) => str(p.prop_id) ?? str(p.prop_id_text),
    propIdFields: ["prop_id", "prop_id_text"],
  },
  {
    name: "Hays",
    fips: "48209",
    source: "txgio-store",
    // No live queryable Hays county GIS — served from the self-hosted
    // TxGIO store. serviceUrl is the program resource (provenance).
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48209_lp.zip",
    // Routing bbox from the stratmap25 Hays shapefile header
    // ([-98.2975, 29.7525, -97.7089, 30.3565]), padded. Matches the
    // txCountyApn entry.
    bbox: { westLng: -98.31, southLat: 29.74, eastLng: -97.7, northLat: 30.37 },
    centroid: { latitude: 30.058, longitude: -98.031 },
    normalizeProps: (p) => p,
  },
  {
    name: "Comal",
    fips: "48091",
    source: "txgio-store",
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48091_lp.zip",
    // Routing bbox from the stratmap25 Comal shapefile header
    // ([-98.6463, 29.5942, -97.9991, 30.0380]), padded. Matches the
    // txCountyApn entry.
    bbox: { westLng: -98.66, southLat: 29.58, eastLng: -97.99, northLat: 30.05 },
    centroid: { latitude: 29.808, longitude: -98.278 },
    normalizeProps: (p) => p,
  },
  {
    name: "Bell",
    fips: "48027",
    source: "txgio-store",
    // No live queryable Bell county GIS — served from the self-hosted TxGIO
    // store (promoted from txgio_parcel_staging). serviceUrl is provenance.
    // No cad_property (land-use) or txgio_address rows for this county yet, so
    // features resolve by geometry and render neutral (no land-use color, no
    // rooftop/situs authority) — geocode-point resolution only, honest per
    // the store's not-survey-grade posture.
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48027_lp.zip",
    // Routing bbox from the promoted staging geometry
    // (west/south/east/north min/max: [-97.9219, 30.7371, -97.0633, 31.4063]),
    // padded. Centroid is the parcel-MASS centroid (mean of per-parcel bbox
    // centers), not the bbox midpoint, so the nearest-centroid tiebreak in
    // resolveTxParcelCounty places Bell's mass correctly against Williamson's
    // overlapping bbox to the south (verified: ~98% of sampled Bell parcels
    // resolve to Bell).
    bbox: { westLng: -97.94, southLat: 30.72, eastLng: -97.05, northLat: 31.42 },
    centroid: { latitude: 31.0744, longitude: -97.5432 },
    normalizeProps: (p) => p,
  },
  {
    name: "McLennan",
    fips: "48309",
    source: "txgio-store",
    // No live queryable McLennan county GIS — served from the TxGIO store
    // (promoted from staging). No land-use/address rows yet: geometry-only,
    // neutral render, geocode-point resolution. serviceUrl is provenance.
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48309_lp.zip",
    // Routing bbox from the promoted staging geometry
    // ([-97.6054, 31.2454, -96.7968, 31.8632]), padded. Parcel-MASS centroid
    // (verified: ~99% of sampled McLennan parcels resolve to McLennan).
    bbox: { westLng: -97.62, southLat: 31.23, eastLng: -96.78, northLat: 31.88 },
    centroid: { latitude: 31.544, longitude: -97.1794 },
    normalizeProps: (p) => p,
  },
  {
    name: "Guadalupe",
    fips: "48187",
    source: "txgio-store",
    // No live queryable Guadalupe county GIS — served from the TxGIO store
    // (promoted from staging). No land-use/address rows yet: geometry-only,
    // neutral render, geocode-point resolution. serviceUrl is provenance.
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48187_lp.zip",
    // Routing bbox from the promoted staging geometry
    // ([-98.3120, 29.3653, -97.6310, 29.8580]), padded. Parcel-MASS centroid
    // (mean of per-parcel bbox centers). NOTE: Guadalupe's routing bbox
    // overlaps Comal (48091), Bexar (48029), and Caldwell (48055) at their
    // shared borders. The mass centroid lifts correct resolution to ~95% of
    // sampled Guadalupe parcels, but the nearest-centroid heuristic cannot
    // fully separate the New-Braunfels-area interleave: a small number of
    // border points (notably some genuine Comal parcels near New Braunfels)
    // still resolve here and will read as no-coverage against the Guadalupe
    // store. This is the known limit of bbox+centroid pre-routing for
    // interleaved store counties; true separation needs point-in-polygon
    // pre-resolution (out of scope for this router change). See the F4g PR
    // description and the promote runbook.
    bbox: { westLng: -98.33, southLat: 29.35, eastLng: -97.62, northLat: 29.87 },
    centroid: { latitude: 29.6026, longitude: -98.075 },
    normalizeProps: (p) => p,
  },
  {
    name: "Caldwell",
    fips: "48055",
    serviceUrl:
      "https://services.arcgis.com/rVxY74DxxIDrDbc0/arcgis/rest/services/Caldwell_CAD_Parcel_Map/FeatureServer/1",
    bbox: { westLng: -97.95, southLat: 29.5, eastLng: -97.3, northLat: 30.1 },
    centroid: { latitude: 29.837, longitude: -97.62 },
    // Attribute-thin: geometry + Prop_ID only (probed). Marked degraded so
    // consumers know attributes beyond the parcel id are unavailable.
    attributesDegraded: true,
    normalizeProps: (p) =>
      withoutNulls({
        apn: str(p.Prop_ID) ?? str(p.OLDPROPID),
      }),
    // Node id keys on the current Prop_ID only (OLDPROPID is superseded).
    rawPropId: (p) => str(p.Prop_ID),
    // P-373: the live Caldwell CAD service is the ONLY source of Caldwell
    // parcel GEOMETRY (the store holds its situs rows with no polygon —
    // the county's known geometry gap), so identity resolution needs a
    // `where` on the service's own field. Probed 2026-09-19: Prop_ID is
    // an integer field, so the unquoted literal form answers first.
    propIdFields: ["Prop_ID"],
  },
  {
    name: "Burnet",
    fips: "48053",
    source: "txgio-store",
    // ONE DOOR (burnet_publish_without_bake item 5). Burnet is published
    // through the one-door reader with no bake; its geometry is in prod
    // `txgio_parcel` (59,785 rows / 49,243 distinct props, every row with
    // geom). This entry lets the buildable-envelope identity hop
    // (`parcel-source-absent-in-county` before) fetch a Burnet parcel by
    // prop id. It is FIPS-ONLY on purpose: measured 2026-10-15, 14,708
    // Travis and 1,682 Williamson parcels inside Burnet's bbox sit nearer
    // Burnet's mass centroid than their own, so point routing would hand
    // those live-county parcels to the Burnet store. Point routing for
    // Burnet waits for point-in-polygon pre-resolution to cover it.
    routing: "fips-only",
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48053_lp.zip",
    // Bbox from prod txgio_parcel (min/max over all Burnet rows:
    // [-98.4594, 30.4262, -97.8275, 31.0349]), padded. Parcel-MASS centroid
    // (mean of per-row bbox centers). Neither is used for routing while the
    // entry is fips-only; they are recorded for when it is not.
    bbox: { westLng: -98.47, southLat: 30.41, eastLng: -97.82, northLat: 31.05 },
    centroid: { latitude: 30.6849, longitude: -98.2484 },
    normalizeProps: (p) => p,
  },
  {
    name: "Wichita",
    fips: "48485",
    source: "txgio-store",
    // No live queryable Wichita county GIS — served from the self-hosted
    // TxGIO store (57,417 parcels loaded). serviceUrl is provenance.
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48485_lp.zip",
    // Routing bbox from the stratmap25 Wichita shapefile header
    // (202503 vintage; [-98.9532, 33.8340, -98.4220, 34.2019], read by ranged
    // GET of the zip's .shp 2026-12-16), padded. Centroid is the header-bbox
    // midpoint. No registered county borders Wichita, so no overlap
    // arbitration is needed.
    bbox: { westLng: -98.97, southLat: 33.82, eastLng: -98.41, northLat: 34.21 },
    centroid: { latitude: 34.018, longitude: -98.688 },
    normalizeProps: (p) => p,
  },
  {
    name: "Montgomery",
    fips: "48339",
    source: "txgio-store",
    // No live queryable Montgomery county GIS — served from the self-hosted
    // TxGIO store. serviceUrl is provenance. NOTE the store keeps prop_id as
    // "100000.00000000" while the canonical node id is "48339:100000"; the
    // identity fetch (`queryTxgioParcelByPropId`) matches both spellings
    // (see `storedPropIdForms`).
    serviceUrl:
      "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48339_lp.zip",
    // Routing bbox from the stratmap25 Montgomery shapefile header
    // (202507 vintage; [-95.8302, 30.0270, -95.0967, 30.6303], read by ranged
    // GET of the zip's .shp 2026-12-16), padded. Centroid is the header-bbox
    // midpoint. No registered county borders Montgomery (Harris, Walker,
    // Grimes, Waller, Liberty, San Jacinto are not in this table).
    bbox: { westLng: -95.84, southLat: 30.01, eastLng: -95.08, northLat: 30.64 },
    centroid: { latitude: 30.329, longitude: -95.463 },
    normalizeProps: (p) => p,
  },
];

function bboxContains(bbox: GisLayerBbox, lat: number, lng: number): boolean {
  return (
    lng >= bbox.westLng &&
    lng <= bbox.eastLng &&
    lat >= bbox.southLat &&
    lat <= bbox.northLat
  );
}

/**
 * Resolve which supported county a request falls in: take the bbox
 * centroid (or the pin), collect the counties whose routing bbox contains
 * it, and — since generous county bboxes overlap at county lines — pick
 * the containing county whose centroid is nearest. Null means "not a
 * supported Central TX county" and the caller falls through to the
 * existing Cotality branch.
 */
export function resolveTxParcelCounty(input: {
  bbox?: GisLayerBbox;
  latitude?: number;
  longitude?: number;
}): TxParcelCounty | null {
  let lat: number | undefined;
  let lng: number | undefined;
  if (input.bbox) {
    lat = (input.bbox.southLat + input.bbox.northLat) / 2;
    lng = (input.bbox.westLng + input.bbox.eastLng) / 2;
  } else if (
    Number.isFinite(input.latitude) &&
    Number.isFinite(input.longitude)
  ) {
    lat = input.latitude;
    lng = input.longitude;
  }
  if (lat === undefined || lng === undefined) return null;

  let best: TxParcelCounty | null = null;
  let bestDist = Infinity;
  for (const county of TX_PARCEL_COUNTIES) {
    if (!pointRouted(county)) continue;
    if (!bboxContains(county.bbox, lat, lng)) continue;
    const dLat = lat - county.centroid.latitude;
    const dLng = lng - county.centroid.longitude;
    const dist = dLat * dLat + dLng * dLng;
    if (dist < bestDist) {
      best = county;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Outcome of the F4j point-in-polygon county pre-resolution.
 *   - `county` set, `resolvedBy: "pip"`      : exactly one store county's
 *     parcel fabric CONTAINS the point — authoritative, correct even on a
 *     straddle where nearest-centroid picks the wrong side.
 *   - `county` set, `resolvedBy: "pip-tightest"` : several store counties
 *     reported containment (should not happen for real, non-overlapping
 *     parcels); the tightest containing parcel's county wins.
 *   - `county` set, `resolvedBy: "centroid-fallback"` : NO candidate
 *     county's fabric was MEASURED to contain the point (a genuine gap /
 *     ROW, a live-ArcGIS county that answered "not mine", or a probe that
 *     did not answer at all) — fall back to the existing nearest-centroid
 *     router so the live-ArcGIS counties and the Cotality fall-through keep
 *     working unchanged. The label says the county was chosen by proximity,
 *     never by containment.
 *   - `county` null                          : not a supported county at all.
 */
export interface PipCountyResolution {
  county: TxParcelCounty | null;
  resolvedBy: "pip" | "pip-tightest" | "live-pip" | "centroid-fallback" | "none";
}

/**
 * The answer to "does this county's fabric contain the point?" — THREE
 * values, never two (P-382).
 *
 *   - `contains`          : the layer ANSWERED and a parcel covers the point.
 *   - `does-not-contain`  : the layer ANSWERED and no parcel covers the point.
 *                           (Also the layer's own declared empty coverage:
 *                           it answered "nothing here".)
 *   - `unknown`           : the layer did NOT answer. `reason` NAMES the
 *                           county and the upstream failure that stopped it.
 *
 * P-373 collapsed `unknown` into `does-not-contain` by catching every throw
 * and returning `false`. Because the caller read a bare boolean, "this county
 * is down" arrived as "this county does not own the point" — and with two
 * candidate counties, one erroring and one genuinely containing, the errored
 * county's `false` left exactly one `true` and the point was routed with
 * `resolvedBy: "live-pip"` to a county that was never asked. A measurement that
 * did not happen is not a negative; that is what this type makes
 * unrepresentable, and why the caller never sees a boolean again.
 */
export type ArcGisContainment =
  | { state: "contains" }
  | { state: "does-not-contain" }
  | { state: "unknown"; reason: string };

/**
 * Does a LIVE county's own ArcGIS parcel layer contain the point?
 * (P-373, made three-valued by P-382.) The live mirror of
 * {@link countyStoreContainsPoint}: one bounded point-intersect query with
 * geometry switched OFF, so it costs one small read and answers containment
 * only.
 *
 * Only a HELD point on a county line where the errored county might own the
 * point is worth a refusal, so this does not throw and does not refuse by
 * itself: it returns the third value with the failure named, and
 * {@link resolvePointCountyByPip} — the only caller — declines to earn
 * `live-pip` while any candidate is `unknown`.
 *
 * A MISS is not a throw: the adapter answers a non-intersecting point with
 * zero features, which is the `does-not-contain` branch below. A thrown
 * `AdapterRunError` coded `no-coverage` (the adapters' deterministic
 * "this layer does not apply here" verdict) is likewise an ANSWER about the
 * point, so it maps to `does-not-contain` too; every other throw is an
 * `unknown`. Folding `no-coverage` into `unknown` instead would make a live
 * county unrouteable on every genuine gap/ROW — the opposite defect.
 */
export async function countyArcGisContainsPoint(input: {
  county: TxParcelCounty;
  latitude: number;
  longitude: number;
  fetchImpl?: typeof fetch;
}): Promise<ArcGisContainment> {
  const propIdField = input.county.propIdFields?.[0];
  try {
    const res = await arcgisPointQuery({
      serviceUrl: input.county.serviceUrl,
      latitude: input.latitude,
      longitude: input.longitude,
      outFields: propIdField ?? "OBJECTID",
      returnGeometry: false,
      resultRecordCount: 1,
      upstreamLabel: txCountyProviderLabel(input.county),
      fetchImpl: input.fetchImpl,
      hostGuard: COUNTY_HOST_GUARD,
    });
    return res.features.length > 0
      ? { state: "contains" }
      : { state: "does-not-contain" };
  } catch (err) {
    if (err instanceof AdapterRunError && err.code === "no-coverage") {
      return { state: "does-not-contain" };
    }
    return {
      state: "unknown",
      reason: `${txCountyProviderLabel(input.county)} containment probe did not answer (${describeProbeFailure(err)})`,
    };
  }
}

/**
 * One-line, operator-actionable description of why a probe failed: the
 * adapter's own error code when there is one (so `network-error` reads
 * differently from `timeout`), plus the upstream's message.
 */
function describeProbeFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof AdapterRunError) return `${err.code}: ${message}`;
  const name = err instanceof Error ? err.name : "Error";
  return `${name}: ${message}`;
}

/**
 * POINT-IN-POLYGON county pre-resolution (F4j). Fixes straddle mis-routing
 * that bbox + nearest-centroid cannot: an address on a county line whose
 * geocode point sits inside county A's parcel but closer to county B's
 * centroid was routed to B, queried against B's store, found nothing, and
 * DECLINED — even though A's parcel is right there (the live-verified New
 * Braunfels / Comal failure: 1400 Common St at ~29.72,-98.10 is a Comal
 * parcel but nearest-centroid picked Guadalupe).
 *
 * Algorithm:
 *   1. Candidate counties = every STORE county whose routing bbox contains
 *      the point (already the {@link storeCountiesContainingPoint} set —
 *      2-3 on a straddle).
 *   2. Probe each candidate's store for a parcel whose GEOMETRY CONTAINS the
 *      point ({@link countyStoreContainsPoint} — one bounded, index-using
 *      grid-cell query + JS ray cast per candidate). The county whose parcel
 *      contains the point IS the authoritative county.
 *   3. Exactly one containing county -> route there (`pip`). Several (only
 *      for overlapping parcels, not real fabric) -> the tightest containing
 *      parcel's county (`pip-tightest`).
 *   4. NO store county contains it -> ask each LIVE contract county whose
 *      bbox contains the point whether its own fabric contains it
 *      ({@link countyArcGisContainsPoint}, P-373). Exactly one `contains`
 *      and NO `unknown` -> route there (`live-pip`). Several -> refuse to
 *      choose (a named refuse beats guessing a neighbour). A probe that did
 *      not answer is not a "no" (P-382): `live-pip` is withheld rather than
 *      awarded to the one county that happened to answer.
 *   5. Still nothing (a genuine gap/ROW, a live county that answered "not
 *      mine", or a live candidate that never answered) -> fall back to the
 *      nearest-centroid {@link resolveTxParcelCounty} (`centroid-fallback`)
 *      so the pre-F4j behavior is unchanged where nothing MEASURED owns the
 *      point.
 *
 * This NEVER makes routing looser (commitment #1): a point that no store
 * OR live county contains is NOT force-routed anywhere — it falls back to
 * the nearest-centroid router, exactly as before, and a point in a genuine
 * gap honestly declines downstream. It only makes MORE points route to the
 * county that actually owns them.
 *
 * Perf: bounded to the 2-3 candidate store counties on a straddle, each a
 * single-cell indexed query returning a handful of rows, plus (only when
 * no store county contains the point) one small geometry-free point query
 * per containing live county — 1-2 counties today. No full-county scan.
 * Probes run concurrently.
 */
export async function resolvePointCountyByPip(input: {
  latitude: number;
  longitude: number;
  database?: TxgioStoreDb;
  fetchImpl?: typeof fetch;
}): Promise<PipCountyResolution> {
  const { latitude, longitude } = input;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return { county: null, resolvedBy: "none" };
  }

  const candidates = storeCountiesContainingPoint(latitude, longitude);
  if (candidates.length > 0) {
    const probes = await Promise.all(
      candidates.map(async (county) => ({
        county,
        hit: await countyStoreContainsPoint({
          countyFips: county.fips,
          latitude,
          longitude,
          database: input.database,
        }),
      })),
    );
    const containing = probes.filter(
      (p): p is { county: TxParcelCounty; hit: NonNullable<typeof p.hit> } =>
        p.hit !== null,
    );
    if (containing.length === 1) {
      return { county: containing[0]!.county, resolvedBy: "pip" };
    }
    if (containing.length > 1) {
      // Overlapping parcels across candidate counties (not expected for real
      // fabric) — prefer the tightest containing parcel's county.
      containing.sort((a, b) => a.hit.bboxAreaDeg2 - b.hit.bboxAreaDeg2);
      return { county: containing[0]!.county, resolvedBy: "pip-tightest" };
    }
  }

  // No STORE county's parcel contains the point. Before the nearest-
  // centroid router gets a vote, ask the LIVE contract counties whose
  // bbox contains the point whether their OWN fabric contains it
  // (P-373). A store-tagged county is not the only county a point can be
  // in: Caldwell serves live CAD geometry while its `txgio_parcel` rows
  // carry no polygon, so a Caldwell point on the Hays bbox edge used to
  // fall through to the centroid router (Hays is nearer to the point than
  // Lockhart is) and came back `no-coverage` — the county that actually
  // owns the parcel was never asked.
  const liveCandidates = countiesContainingPoint(latitude, longitude).filter(
    (c) => c.source !== "txgio-store",
  );
  if (liveCandidates.length > 0) {
    const probes = await Promise.all(
      liveCandidates.map(async (county) => ({
        county,
        containment: await countyArcGisContainsPoint({
          latitude,
          longitude,
          county,
          fetchImpl: input.fetchImpl,
        }),
      })),
    );
    const containing = probes.filter((p) => p.containment.state === "contains");
    const unknown = probes.filter((p) => p.containment.state === "unknown");
    // `live-pip` is EARNED only by a COMPLETE measurement: exactly one
    // candidate's fabric contains the point and every other candidate
    // ANSWERED. A probe that did not answer is not a "no" (P-382), so with
    // any `unknown` in the set the point is not routed by live fabric — it
    // falls through to the same nearest-centroid router it used before
    // P-373, whose own `resolvedBy` label declares that the county was
    // picked by proximity and not by containment.
    if (containing.length === 1 && unknown.length === 0) {
      return { county: containing[0]!.county, resolvedBy: "live-pip" };
    }
    // Several live fabrics report containment (overlapping county-line
    // parcels, or one county's fabric spilling over the line). Which one
    // owns the point is NOT determinable from bbox + a containment flag,
    // so DECLINE to choose rather than guess a neighbour: the caller
    // serves its own named no-coverage decline.
    if (containing.length > 1) {
      return { county: null, resolvedBy: "none" };
    }
  }

  // No store OR live county's parcel contains the point (genuine gap/ROW).
  // Fall back to the existing nearest-centroid router — behavior identical
  // to pre-F4j.
  const fallback = resolveTxParcelCounty({ latitude, longitude });
  return {
    county: fallback,
    resolvedBy: fallback ? "centroid-fallback" : "none",
  };
}

/**
 * All store-backed (self-hosted `txgio_parcel`) counties whose routing
 * bbox contains the point — the candidate set for the F4e multi-county
 * situs resolve. Unlike {@link resolveTxParcelCounty} this returns EVERY
 * containing store county (not just the nearest centroid), so a situs
 * that is unique in ANY of them can win over centroid distance and a
 * point near a county line is never mis-routed to the wrong store
 * (item 2). Live-ArcGIS counties are excluded: situs lives only in the
 * store, so they have no situs path (and stay on the pin-query path).
 */
export function storeCountiesContainingPoint(
  latitude: number,
  longitude: number,
): TxParcelCounty[] {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  return TX_PARCEL_COUNTIES.filter(
    (c) =>
      c.source === "txgio-store" &&
      pointRouted(c) &&
      bboxContains(c.bbox, latitude, longitude),
  );
}

/**
 * EVERY supported county whose routing bbox contains the point, whatever
 * its parcel SOURCE — the candidate set for an address/identity resolve
 * that must reach a live-ArcGIS county too (P-373).
 *
 * The routing TAG is not evidence about what the Store holds: Bastrop is
 * still live-ArcGIS in this table while 74k rows sit in `txgio_parcel`,
 * and Caldwell's store rows carry `situs_address` but no polygon. The
 * situs/address INDEX is the store table (statewide), so a resolve that
 * reads it must consider every containing county, not just the
 * store-tagged ones — otherwise a Caldwell address' situs is never
 * consulted and the address falls to a geocode whose point lands in
 * another county (the P-373 `no-parcel` class).
 *
 * Bboxes are generous and overlap at county lines, so this set is
 * deliberately a SUPERSET: callers use it to QUERY the index and then
 * require a single answer (see `resolveParcelBySitusDisambiguated`), never
 * to pick a county by proximity.
 */
export function countiesContainingPoint(
  latitude: number,
  longitude: number,
): TxParcelCounty[] {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  return TX_PARCEL_COUNTIES.filter(
    (c) => pointRouted(c) && bboxContains(c.bbox, latitude, longitude),
  );
}

/**
 * Every store-backed county — the fallback candidate set for the situs
 * resolve when there is NO geocoded point to route by (a geocode MISS).
 * A unique situs still resolves without a point, and the set is bounded
 * (2 counties today), so a full-store situs query is cheap and correct.
 */
export function allStoreCounties(): TxParcelCounty[] {
  return TX_PARCEL_COUNTIES.filter((c) => c.source === "txgio-store" && pointRouted(c));
}

export function txCountyProviderLabel(county: TxParcelCounty): string {
  return county.source === "txgio-store"
    ? `${county.name} County parcels (TxGIO/StratMap)`
    : `${county.name} County GIS parcels`;
}

export function txCountyAdapterKey(county: TxParcelCounty): string {
  return county.source === "txgio-store"
    ? `txgio:parcels:${county.fips}`
    : `county-gis:parcels:${county.fips}`;
}

/** Provider-appropriate not-survey-grade disclaimer for the layer result. */
export function txCountyDisclaimer(county: TxParcelCounty): string {
  return county.source === "txgio-store"
    ? TXGIO_PARCEL_DISCLAIMER
    : TX_COUNTY_PARCEL_DISCLAIMER;
}

/**
 * Normalize a county GeoJSON feature: keep the (already WGS84) geometry,
 * replace the raw county attributes with the compact normalized shape plus
 * provenance. No `clip` — there is none on this path.
 */
export function normalizeTxCountyFeatures(
  county: TxParcelCounty,
  features: unknown[],
  retrievedAt: string,
): unknown[] {
  const out: unknown[] = [];
  for (const raw of features) {
    const feature = raw as GeoJsonFeature;
    if (!feature || typeof feature !== "object" || !feature.geometry) continue;
    const rawProps = feature.properties ?? {};
    // Canonical parcel node identity — the ONE id the browse tile layer
    // and this live-detail layer both key on. Derived from countyFips +
    // the county's RAW appraisal prop id via the shared helper, so the
    // same parcel served live here and baked from the txgio store carries
    // an IDENTICAL parcel_node_id. Omitted (never faked) when the county
    // exposes no prop id.
    const nodeId = parcelNodeId(county.fips, county.rawPropId?.(rawProps));
    out.push({
      type: "Feature",
      geometry: feature.geometry,
      properties: {
        ...county.normalizeProps(rawProps),
        ...(nodeId ? { parcel_node_id: nodeId } : {}),
        provider: "county-gis",
        countyFips: county.fips,
        countyName: county.name,
        sourceUrl: county.serviceUrl,
        retrievedAt,
        notSurveyGrade: true,
        ...(county.attributesDegraded ? { attributesDegraded: true } : {}),
      },
    });
  }
  return out;
}

export interface TxCountyParcelsResult {
  geojson: ArcGisGeoJsonFeatureCollection;
  featureCount: number;
  /**
   * How the features were selected: `"pin"` (a point intersect),
   * `"bbox"` (a viewport), or `"identity"` (a `where` clause on the
   * parcel's OWN appraisal id — P-373's resolve-by-identity read, which
   * asks for one known parcel rather than "whatever is here").
   */
  queryMode: "pin" | "bbox" | "identity";
  truncated?: boolean;
  /**
   * Set ONLY when the county's own host was down/skipped and the features
   * came from our self-hosted TxGIO store instead. `provider`/`serviceUrl`
   * then name the store (honest provenance), `degraded` follows the
   * `GisLayerEndpoint` pattern, and `degradedDetail` names the host.
   */
  degraded?: boolean;
  degradedReason?: string;
  degradedDetail?: CountyHostDegradedDetail;
  provider?: string;
  serviceUrl?: string;
}

export interface CountyHostDegradedDetail {
  host: string;
  hostReason: "BREAKER_OPEN" | "TIMEOUT" | "CONNECT_FAILED";
  fallback: "txgio-store-parcels";
}

/**
 * Query a supported county's ArcGIS parcel layer for the viewport (bbox)
 * or pin, normalize, and cache (bbox only). Throws `AdapterRunError`
 * naming the county service on upstream failure or empty coverage.
 */
export async function queryTxCountyParcelsGeoJson(input: {
  county: TxParcelCounty;
  bbox?: GisLayerBbox;
  latitude?: number;
  longitude?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<TxCountyParcelsResult> {
  const { county } = input;
  const isBbox = Boolean(input.bbox);
  const label = txCountyProviderLabel(county);

  // Store-backed counties (no live county GIS): serve from the local
  // txgio_parcel table. No tile cache — the table IS the store. The
  // store reader throws the same named AdapterRunError shape on empty
  // coverage, keeping failure honesty identical to the live path.
  if (county.source === "txgio-store") {
    return await queryTxgioParcelsGeoJson({
      countyFips: county.fips,
      countyName: county.name,
      bbox: input.bbox,
      latitude: input.latitude,
      longitude: input.longitude,
    });
  }

  if (isBbox && input.bbox && !input.forceRefresh) {
    const key = tileKey("parcels", input.bbox);
    const hit = await getTxParcelTile(key, county.fips);
    if (hit?.payload && typeof hit.payload === "object") {
      const cached = hit.payload as Partial<TxCountyParcelsResult>;
      if (cached.geojson?.type === "FeatureCollection") {
        return {
          geojson: cached.geojson,
          featureCount:
            hit.featureCount ??
            cached.featureCount ??
            cached.geojson.features.length,
          queryMode: cached.queryMode ?? "bbox",
          truncated: cached.truncated,
        };
      }
    }
  }

  let upstream: ArcGisGeoJsonFeatureCollection & { truncated?: boolean };
  try {
  if (isBbox && input.bbox) {
    upstream = await arcgisEnvelopeQueryGeoJson({
      serviceUrl: county.serviceUrl,
      bbox: input.bbox,
      outFields: "*",
      pageSize: TX_PARCEL_PAGE_SIZE,
      upstreamLabel: label,
      fetchImpl: input.fetchImpl,
      hostGuard: { ...COUNTY_HOST_GUARD, budgetMs: COUNTY_HOST_GUARD.budgetMs * 2 },
    });
  } else {
    if (!Number.isFinite(input.latitude) || !Number.isFinite(input.longitude)) {
      throw new AdapterRunError(
        "parse-error",
        "latitude and longitude are required for pin-intersect parcel queries",
      );
    }
    upstream = await arcgisPointQueryGeoJson({
      serviceUrl: county.serviceUrl,
      latitude: input.latitude!,
      longitude: input.longitude!,
      outFields: "*",
      upstreamLabel: label,
      fetchImpl: input.fetchImpl,
      hostGuard: COUNTY_HOST_GUARD,
    });
  }
  } catch (err) {
    if (!(err instanceof HostUnavailableError)) throw err;
    // The county host is down or being skipped. Serve OUR OWN parcel
    // geometry (self-hosted TxGIO/StratMap store) and SAY SO; if the store
    // has nothing here, fail with the host-unavailable error, never a hang.
    let stored: Awaited<ReturnType<typeof queryTxgioParcelsGeoJson>>;
    try {
      stored = await queryTxgioParcelsGeoJson({
        countyFips: county.fips,
        countyName: county.name,
        bbox: input.bbox,
        latitude: input.latitude,
        longitude: input.longitude,
      });
    } catch {
      throw err;
    }
    return {
      ...stored,
      provider: `${county.name} County parcels (TxGIO/StratMap, self-hosted; county GIS host unavailable)`,
      serviceUrl: txgioSourceUrl(county.fips),
      degraded: true,
      degradedReason: "COUNTY_HOST_UNAVAILABLE",
      degradedDetail: {
        host: err.host,
        hostReason: err.reason,
        fallback: "txgio-store-parcels",
      },
    };
  }

  let truncated = Boolean(upstream.truncated);
  let rawFeatures = upstream.features;
  if (rawFeatures.length > TX_PARCEL_FEATURE_CAP) {
    rawFeatures = rawFeatures.slice(0, TX_PARCEL_FEATURE_CAP);
    truncated = true;
  }

  const retrievedAt = new Date().toISOString();
  const features = normalizeTxCountyFeatures(county, rawFeatures, retrievedAt);

  if (features.length === 0) {
    throw new AdapterRunError(
      "no-coverage",
      `${label} returned no parcel polygons for this query.`,
    );
  }

  const result: TxCountyParcelsResult = {
    geojson: { type: "FeatureCollection", features },
    featureCount: features.length,
    queryMode: isBbox ? "bbox" : "pin",
    truncated: truncated || undefined,
  };

  if (isBbox && input.bbox) {
    const key = tileKey("parcels", input.bbox);
    await putTxParcelTile(key, county.fips, result, result.featureCount);
  }

  return result;
}

/**
 * Resolve ONE parcel by its IDENTITY — the county's own appraisal prop id —
 * from whichever source that county serves (P-373).
 *
 * WHY THIS EXISTS. Two of the three P-373 parcels are unreachable by point:
 * a Caldwell address' situs index answers the parcel (`48055:40428`) while
 * the fuzziest point for the same address sits in a NEIGHBOUR (`35983`), and
 * Caldwell's `txgio_parcel` rows carry `situs_address` but NO polygon (the
 * county's known geometry gap) — so the store can name the parcel but cannot
 * draw it. The county's own CAD service can do both, and it is the same
 * authority the map already reads live. This function is the one place that
 * turns `{fips, propId}` into a polygon, store-backed or live.
 *
 * Returns `null` when the parcel is genuinely absent from that county — a
 * true miss the caller may fall through on. An UPSTREAM failure is never
 * swallowed into a null: the first real error is rethrown so a serving
 * surface reports it instead of silently answering "no parcel".
 */
export async function queryTxCountyParcelByPropId(input: {
  county: TxParcelCounty;
  propId: string;
  fetchImpl?: typeof fetch;
}): Promise<TxCountyParcelsResult | null> {
  const { county } = input;
  const propId = input.propId.trim();
  if (!propId) return null;

  if (county.source === "txgio-store") {
    return await queryTxgioParcelByPropId({
      countyFips: county.fips,
      countyName: county.name,
      propId,
    });
  }

  const label = txCountyProviderLabel(county);
  const fields = county.propIdFields ?? [];
  let firstError: unknown = null;
  for (const field of fields) {
    // The prop id's literal TYPE is a property of the county's own schema
    // (Caldwell's Prop_ID is an integer; Bastrop's prop_id_text is a
    // string), so try the bare form then the quoted one and let the
    // service reject the wrong one rather than guessing per county.
    for (const literal of [propId, `'${propId}'`]) {
      let upstream: ArcGisGeoJsonFeatureCollection;
      try {
        upstream = await arcgisWhereQueryGeoJson({
          serviceUrl: county.serviceUrl,
          where: `${field}=${literal}`,
          outFields: "*",
          upstreamLabel: label,
          fetchImpl: input.fetchImpl,
        });
      } catch (err) {
        firstError ??= err;
        continue;
      }
      if (upstream.features.length === 0) continue;
      const features = normalizeTxCountyFeatures(
        county,
        upstream.features,
        new Date().toISOString(),
      );
      if (features.length === 0) continue;
      return {
        geojson: { type: "FeatureCollection", features },
        featureCount: features.length,
        queryMode: "identity",
      };
    }
  }
  if (firstError) throw firstError;
  return null;
}
