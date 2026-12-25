/**
 * Authoritative address -> parcel resolution over the self-hosted
 * TxGIO stores (F4d).
 *
 * WHY THIS EXISTS. The buildable-envelope route used to resolve an
 * address to a parcel by geocoding it (OSM/Nominatim) to a lat/lng and
 * then finding the parcel polygon that contains that point. Nominatim
 * silently DEGRADES on a house-number miss: `geocode.ts`'s broaden-on-
 * miss ladder walks full-address -> "City ST ZIP" -> bare ZIP and takes
 * the first hit, and the returned `Geocode` carries NO signal about
 * which rung produced it. A ZIP- or city-centroid hit therefore looks
 * exactly like a rooftop hit, lands kilometres from the real rooftop,
 * falls inside NO parcel (or the wrong one), and the whole flow reports
 * a "miss" for an address whose parcel is sitting right there in the
 * store. Proven: `6026 Marsh Ln, Buda, TX 78610` reported
 * `parcel-unavailable`, yet the parcel EXISTS as node `48209:193340`
 * (situs "6026 MARSH LN, BUDA, TX 78610") and its true coordinate
 * resolves correctly.
 *
 * The county's AUTHORITATIVE address data is already ingested in the
 * SAME database and never consulted:
 *
 *   - `txgio_parcel.situs_address` is the appraisal-district situs
 *     string ("6026 MARSH LN, BUDA, TX 78610"), and the row's `prop_id`
 *     is exactly the node-id suffix. A normalized string match against
 *     situs yields the parcel AND its `parcel_node_id` DIRECTLY — no
 *     geocode, no point-in-polygon.
 *
 *   - `txgio_address` (TxGIO/StratMap statewide Address Points) carries
 *     the AUTHORITATIVE ROOFTOP coordinate for a delivery point, keyed
 *     `(county_fips, full_addr, unit)`. It has no prop-id link, so it
 *     resolves a rooftop lat/lng to feed point-in-parcel — strictly
 *     better than a fuzzy geocode because it is the county's own
 *     rooftop point, not an OSM interpolation.
 *
 * RESOLUTION PREFERENCE (highest authority first):
 *   (i)   explicit request lat/lng — honored verbatim, no geocode.
 *   (ii)  situs-string match against `txgio_parcel` -> parcel node
 *         directly (only when it collapses to ONE prop id).
 *   (iii) `txgio_address` rooftop-coordinate match -> point-in-parcel.
 *   (iv)  fuzzy geocode (Nominatim) — LAST resort, and the caller must
 *         treat a non-rooftop rung as low confidence (never silently
 *         resolve the wrong parcel from a centroid).
 *
 * This module owns (ii) and (iii). The route wires them ahead of the
 * geocode and keeps the geocode as the honest fallback.
 *
 * MATCH ROBUSTNESS. Appraisal situs and StratMap `full_addr` both use
 * USPS-style street-type ABBREVIATIONS (LN, ST, DR, CIR, TRL, ...), the
 * same style a typed query rarely uses ("Lane"/"Street"/"Drive"). The
 * normalizer folds case, collapses whitespace, strips punctuation, drops
 * a trailing unit, and canonicalizes street-type + directional words to
 * the abbreviation, so "6026 Marsh Lane" and "6026 MARSH LN" compare
 * equal. The comparison is done in SQL against a normalized expression
 * so the match is index-friendly-ish (still a scan, but bounded to the
 * county) and consistent with what we store.
 */

import { stateForCounty } from "@workspace/cad-ingest/states";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { db as defaultDb, txgioParcel, txgioAddress } from "@workspace/db";
import {
  pointInGeometry,
  type GeoJsonGeometry,
} from "@workspace/cad-ingest/txgio-geo";
import {
  isStoreParcelPropId,
  parcelNodeId,
  parseParcelNodeId,
  storedPropIdForms,
} from "./parcelNodeId";
import {
  composeDisplaySitusLine,
  formatTxgioDisplaySitus,
  isPunctuationOnlySitus,
  titleCaseCityName,
} from "./situsCompose";
import {
  COUNTY_UNCONFIRMED_DISPLAY,
  type CoverageSource,
} from "./placeCoverageSource";
import {
  normalizeStreetLine,
  normalizeStreetLineCandidates,
  normalizeSitusSearchPrefix,
  buildNormalizedStreetSql,
  parsePlaceSearchLocality,
  canonicalizeCityFirstQuery,
  localityFromStoredAddress,
  placeSearchLocalityMatches,
  hasPlaceSearchLocality,
  streetLineForAddressPointPrefix,
  situsSearchPrefixVariants,
  situsSearchStreetKeys,
  situsCitySplits,
  texasCountyFipsList,
  isOutOfCoverageStateCode,
  normalizeLocalityToken,
  type PlaceSearchLocality,
} from "./txgioAddressNormalize";
import { allStoreCounties } from "./brokerageTxParcels";
import { warmAllTxParcelCountyModes } from "./txParcelCountyExposure";
import { partitionHitsToServed, servedVerdictForFips } from "./servedLookupGate";
import {
  addressSearchContextFipsFromSnapshot,
  coverageUnavailable,
  peekCoverageRegistry,
  warmCoverageRegistry,
} from "./coverage/countyRegistryServe";

/** Re-exported so existing import sites keep working; defined in the
 *  dependency-free `./txgioAddressNormalize` so its pure logic can be
 *  unit-tested without pulling in `@workspace/db`. */
export {
  normalizeStreetLine,
  normalizeSitusSearchPrefix,
  parsePlaceSearchLocality,
  localityFromStoredAddress,
  placeSearchLocalityMatches,
  hasPlaceSearchLocality,
  situsSearchPrefixVariants,
  situsSearchStreetKeys,
  texasCountyFipsList,
};
export type { PlaceSearchLocality };

/** Narrow db surface — injectable for tests (mirrors TxgioStoreDb). */
export type TxgioAddressResolveDb = Pick<
  NodePgDatabase<Record<string, unknown>>,
  "select"
>;

export interface AddressResolveHit {
  /** Canonical parcel node id, `{fips}:{normalizedPropId}` — map identity. */
  parcelNodeId: string;
  /** RAW appraisal prop id as stored in `txgio_parcel.prop_id` (leading
   *  zeros intact) — the key to fetch the parcel's geometry by. */
  rawPropId: string;
  /** How the parcel was resolved. */
  matchSource: "situs";
}

export interface RooftopHit {
  latitude: number;
  longitude: number;
  matchSource: "txgio-address";
}

/**
 * Outcome of the F4e disambiguating, multi-county situs resolve. Exactly
 * one of `hit` / `declined` is meaningful:
 *
 *   - `hit` set  : an AUTHORITATIVE parcel — either a situs that was
 *     unique across all candidate counties, or an ambiguous situs the
 *     geocoded point disambiguated to a single containing candidate.
 *     `resolvedBy` records which.
 *   - `hit` null : no authoritative parcel. `reason` distinguishes an
 *     honest situs MISS (fall through to the geocode/rooftop path) from
 *     an ambiguous situs that the point could NOT disambiguate
 *     (`ambiguous-*` — the caller must DECLINE, never blind-point-guess a
 *     wrong-situs neighbor; commitment #1).
 *
 * Empty-situs parcels (`, ,`) never appear here: the normalizer rejects a
 * house-numberless query key, and the stored empty situs normalizes to a
 * key no house-numbered query can equal.
 */
export interface SitusResolveOutcome {
  hit: AddressResolveHit | null;
  /** Why `hit` is null (only when it is). */
  reason?:
    | "no-situs-match"
    | "ambiguous-no-point"
    | "ambiguous-no-containing-candidate"
    | "ambiguous-multiple-containing-candidates";
  /** How a non-null `hit` was reached — provenance for logging. */
  resolvedBy?: "unique-situs" | "point-disambiguated";
  /** Distinct candidate prop-id count for an ambiguous decline (logging). */
  ambiguousCandidateCount?: number;
}

/** One store county to search + point-disambiguate against. */
export interface SitusCandidateCounty {
  fips: string;
}

interface SitusCandidate {
  countyFips: string;
  propId: string;
  geometry: unknown;
}

/**
 * SQL expression that normalizes a stored situs/full_addr column to the
 * SAME canonical street-line `normalizeStreetLine()` produces for the
 * query, so the comparison is apples-to-apples — SYMMETRICALLY, including
 * street-type + directional canonicalization (the store carries ~13k
 * SPELLED-OUT types like "144 THOMAS PLACE"; abbreviation-only column
 * normalization silently missed them). The expression is generated by
 * `buildNormalizedStreetSql()` from the same token maps the JS normalizer
 * uses, so the two cannot drift, and it matches the functional indexes
 * added in migration 0058 byte-for-byte (both build the expression from
 * that one function).
 *
 * `columnName` is the raw column identifier for the target table
 * (`"situs_address"` or `"full_addr"`); the caller passes the literal
 * so the generated SQL text is stable and index-matching.
 */
function normalizedColumnExpr(columnName: string) {
  return sql.raw(buildNormalizedStreetSql(columnName));
}

/**
 * Push city/ZIP into SQL before LIMIT. JS locality filter after an
 * unfiltered window is how a real row (Bastrop 48021:34137) can exist
 * in the table and still return []. Registry `allStoreCounties()` is
 * not used here: Bastrop is still live-ArcGIS in that list while
 * 74k rows sit in `txgio_parcel`; node-id lookup already ignores the
 * tag. The table is the second derivation.
 *
 * NOT used by {@link searchSitusByStreetKeys} any more (P-172): that
 * function pushes NO locality predicate into SQL at all, so a unique
 * street-key hit can never be discarded by a locality mismatch (a
 * county whose roll leaves `situs_city` null on most rows -- Travis,
 * measured 2026-09-12 -- would otherwise silently drop its own
 * unique, correct hit). Still used by
 * {@link searchSitusByPrefixWithLocality}, the ILIKE fallback that
 * only runs when the exact street-key search already returned no row
 * at all, where over-matching many prefix hits across every store
 * county is the real risk locality narrowing is guarding against.
 */
function storedSitusLocalitySql(locality: PlaceSearchLocality) {
  const filters: ReturnType<typeof sql>[] = [];
  if (locality.zip) {
    filters.push(sql`${txgioParcel.situsAddress} ~ ${`\\m${locality.zip}\\M`}`);
  }
  if (locality.city && !locality.zip) {
    filters.push(
      sql`strpos(upper(${txgioParcel.situsAddress}), ${locality.city}) > 0`,
    );
  }
  return filters;
}

/**
 * Locality for a stored `txgio_parcel` row, preferring the row's OWN
 * `situs_city` / `situs_state` / `situs_zip` columns over parsing them out
 * of the composed `situs_address` string (P-172 step 4). A county roll can
 * carry a full, correct street line while leaving `situs_city` null on most
 * rows (Travis, measured 2026-09-12: sampled rows including one with a
 * populated street line all had `situs_city` null) -- and separately, a
 * backfilled row's `situs_address` never has the city folded into it (the
 * CAD export keeps them in separate columns), so `localityFromStoredAddress`
 * parsing the composed string would never find a city there either. Falling
 * back to the parsed string ONLY when the row's own columns are blank keeps
 * counties that DO fold the city into `situs_address` (the pre-existing
 * comma-composed shape) working exactly as before.
 */
function localityFromStoredRow(row: {
  situsAddress: string;
  situsCity?: string | null;
  situsState?: string | null;
  situsZip?: string | null;
}): PlaceSearchLocality {
  const ownCity = row.situsCity?.trim();
  const ownState = row.situsState?.trim();
  const ownZip = row.situsZip?.trim();
  // `localityFromStoredAddress` is built for the historical COMMA-COMPOSED
  // shape ("908 PINE ST, BASTROP, TX 78602") and reads everything after the
  // first comma as the locality tail. A CAD-backfilled row's street line
  // (P-172 migration 0100) is a BARE street with no comma at all ("414
  // SPILLER LN") -- the city lives only in the separate situs_city column.
  // Feeding a comma-less string to a function that expects a locality TAIL
  // misparses the street tokens themselves as a bogus city/state, which
  // then reads as a false CONTRADICTION against a query's real city
  // instead of the true "no locality on record" absence. Only parse the
  // address string when it actually has the composed, comma-bearing shape.
  const parsedFromAddress = row.situsAddress.includes(",")
    ? localityFromStoredAddress(row.situsAddress)
    : { city: null, state: null, zip: null };
  if (ownCity || ownState || ownZip) {
    return {
      city: ownCity ? normalizeLocalityToken(ownCity) : parsedFromAddress.city,
      state: ownState ? ownState.toUpperCase() : parsedFromAddress.state,
      zip: ownZip || parsedFromAddress.zip,
    };
  }
  return parsedFromAddress;
}

/** Leading column of `txgio_parcel_situs_norm_idx` / address twin. */
function storeCountyFipsBound(
  column: typeof txgioParcel.countyFips | typeof txgioAddress.countyFips,
) {
  return inArray(column, texasCountyFipsList());
}

/**
 * Resolve an address DIRECTLY to a parcel node id by matching the
 * normalized street line against `txgio_parcel.situs_address` within the
 * county. Returns the hit ONLY when the match collapses to exactly ONE
 * distinct prop id (rows are duplicated one-per-tile-cell in the store,
 * so several rows for the same parcel are expected and deduped). An
 * ambiguous match (two different parcels share a situs string) or no
 * match returns null, and the caller falls through to the rooftop /
 * geocode path — we never guess between two parcels.
 */
export async function resolveParcelBySitus(input: {
  countyFips: string;
  address: string;
  database?: TxgioAddressResolveDb;
}): Promise<AddressResolveHit | null> {
  const keys = normalizeStreetLineCandidates(input.address);
  if (keys.length === 0) return null;
  const database = input.database ?? defaultDb;

  const rows = (await database
    .select({ propId: txgioParcel.propId })
    .from(txgioParcel)
    .where(
      and(
        eq(txgioParcel.countyFips, input.countyFips.trim()),
        inArray(normalizedColumnExpr("situs_address"), keys),
      ),
    )) as { propId: string | null }[];

  const propIds = new Set<string>();
  for (const r of rows) {
    if (r.propId && r.propId.trim()) propIds.add(r.propId.trim());
  }
  if (propIds.size !== 1) return null; // no match, or ambiguous

  const propId = [...propIds][0]!;
  const nodeId = parcelNodeId(input.countyFips.trim(), propId);
  if (!nodeId) return null;
  return { parcelNodeId: nodeId, rawPropId: propId, matchSource: "situs" };
}

/**
 * F4e authoritative situs resolve — the class that finishes F4d. It fixes
 * three residual wrong-parcel / false-decline modes the single-county,
 * unique-only `resolveParcelBySitus` above left open:
 *
 *   1. SHARED-SITUS AMBIGUITY. When several parcels share a situs string
 *      (Hays ~14%, Comal ~5% of situs-bearing parcels), the old resolver
 *      returned null and the route blind-pin-queried the geocode point —
 *      which happily returns a real, adjacent, DIFFERENTLY-ADDRESSED
 *      parcel (e.g. a query for "145 Texas Agate Dr" pinned the neighbor
 *      whose situs is "AMYTHEST DR"). Here we DISAMBIGUATE instead: among
 *      the ambiguous-situs candidates, pick the one whose POLYGON CONTAINS
 *      the geocoded point. Exactly one containing candidate -> that's the
 *      authoritative answer (right situs AND right geometry). None or
 *      several containing -> DECLINE (`hit: null`, `reason: ambiguous-*`);
 *      we NEVER return a wrong-situs neighbor. The point is used only to
 *      choose AMONG situs-correct candidates, never to grab a parcel whose
 *      situs does not match the query.
 *
 *   2. MULTI-COUNTY. County routing bboxes overlap at county lines and
 *      nearest-centroid can pick the WRONG store county (a Hays address
 *      near the Comal line routed to Comal, found nothing, declined). We
 *      search situs across ALL candidate counties in one indexed query; a
 *      UNIQUE hit in ANY of them is authoritative and wins over centroid
 *      distance. (Bounded to the 2 store counties today.)
 *
 *   3. SITUS-BEFORE-GEOCODE. A unique situs (or a point-disambiguated
 *      ambiguous situs) is HIGHER authority than any geocode. This
 *      resolver takes an OPTIONAL point: a unique hit needs no point at
 *      all, so it resolves even when the geocode entirely MISSED — the
 *      caller runs this BEFORE the geocode-quality / geocode-miss gate.
 *
 * INDEX: the situs comparison uses the SAME `normalizedColumnExpr(
 * "situs_address")` the unique resolver uses, now with an `IN (counties)`
 * predicate on `county_fips`. The functional index (migration 0058) is on
 * `(county_fips, <normalized expr>)`, so Postgres still uses it — an
 * equality on the normalized expression combined with a small `IN` list on
 * the leading `county_fips` column is an index/bitmap scan, not a seq scan.
 *
 * Point-in-polygon runs in JS over the SMALL ambiguous candidate set
 * (a handful of parcels), reusing the shared `pointInGeometry` ray-cast
 * (`@workspace/cad-ingest/txgio-geo`) — the same helper the store's pin
 * lookup uses. No PostGIS.
 */
export async function resolveParcelBySitusDisambiguated(input: {
  counties: SitusCandidateCounty[];
  address: string;
  /** Geocoded point, when available — used ONLY to disambiguate an
   *  ambiguous situs among situs-correct candidates. Omit when the geocode
   *  missed; a unique situs still resolves. */
  point?: { latitude: number; longitude: number } | null;
  database?: TxgioAddressResolveDb;
}): Promise<SitusResolveOutcome> {
  const keys = normalizeStreetLineCandidates(input.address);
  if (keys.length === 0) return { hit: null, reason: "no-situs-match" };
  const database = input.database ?? defaultDb;

  const fipsList = [
    ...new Set(
      input.counties.map((c) => c.fips.trim()).filter((f) => f.length > 0),
    ),
  ];
  if (fipsList.length === 0) return { hit: null, reason: "no-situs-match" };

  // ONE indexed query across all candidate counties. Pull geometry too so
  // an ambiguous match can be point-disambiguated without a second round
  // trip; the ambiguous set is a handful of rows, so the geometry payload
  // is small.
  const rows = (await database
    .select({
      countyFips: txgioParcel.countyFips,
      propId: txgioParcel.propId,
      geometry: txgioParcel.geometry,
    })
    .from(txgioParcel)
    .where(
      and(
        inArray(txgioParcel.countyFips, fipsList),
        inArray(normalizedColumnExpr("situs_address"), keys),
      ),
    )) as {
    countyFips: string | null;
    propId: string | null;
    geometry: unknown;
  }[];

  // Distinct (county, propId) candidates — rows are duplicated one-per-
  // tile-cell in the store, so dedupe. Empty/absent prop ids can't identify
  // a parcel and are skipped (never a fabricated node id).
  const byKey = new Map<string, SitusCandidate>();
  for (const r of rows) {
    const fips = r.countyFips?.trim();
    const propId = r.propId?.trim();
    if (!fips || !propId) continue;
    const k = `${fips}:${propId}`;
    if (!byKey.has(k)) {
      byKey.set(k, { countyFips: fips, propId, geometry: r.geometry });
    }
  }
  const candidates = [...byKey.values()];

  if (candidates.length === 0) return { hit: null, reason: "no-situs-match" };

  // UNIQUE across every candidate county -> authoritative, no point needed
  // (wins over any geocode; item 2 + item 3).
  if (candidates.length === 1) {
    const only = candidates[0]!;
    const nodeId = parcelNodeId(only.countyFips, only.propId);
    if (!nodeId) return { hit: null, reason: "no-situs-match" };
    return {
      hit: {
        parcelNodeId: nodeId,
        rawPropId: only.propId,
        matchSource: "situs",
      },
      resolvedBy: "unique-situs",
    };
  }

  // AMBIGUOUS (>1 distinct parcel share the situs; item 1). Disambiguate by
  // the geocoded point: keep only situs-correct candidates whose polygon
  // CONTAINS the point.
  if (
    !input.point ||
    !Number.isFinite(input.point.latitude) ||
    !Number.isFinite(input.point.longitude)
  ) {
    // No point to disambiguate with -> DECLINE (never guess between the
    // situs-correct candidates, and never fall to a wrong-situs neighbor).
    return {
      hit: null,
      reason: "ambiguous-no-point",
      ambiguousCandidateCount: candidates.length,
    };
  }

  const { latitude, longitude } = input.point;
  const containing = candidates.filter((c) =>
    pointInGeometry(longitude, latitude, c.geometry as GeoJsonGeometry),
  );

  if (containing.length === 1) {
    const pick = containing[0]!;
    const nodeId = parcelNodeId(pick.countyFips, pick.propId);
    if (!nodeId) {
      return {
        hit: null,
        reason: "ambiguous-no-containing-candidate",
        ambiguousCandidateCount: candidates.length,
      };
    }
    return {
      hit: {
        parcelNodeId: nodeId,
        rawPropId: pick.propId,
        matchSource: "situs",
      },
      resolvedBy: "point-disambiguated",
    };
  }

  // None or several situs-correct candidates contain the point (e.g. stacked
  // overlapping parcels, or a centroid geocode that falls in no candidate) ->
  // DECLINE honestly. This is CORRECT (commitment #1): an honest decline
  // beats returning a wrong parcel.
  return {
    hit: null,
    reason:
      containing.length === 0
        ? "ambiguous-no-containing-candidate"
        : "ambiguous-multiple-containing-candidates",
    ambiguousCandidateCount: candidates.length,
  };
}

/**
 * Resolve an address to the county's AUTHORITATIVE rooftop coordinate by
 * matching the normalized street line against `txgio_address.full_addr`
 * within the county. Returns the rooftop lat/lng to feed point-in-parcel
 * (strictly better than a fuzzy geocode). Ambiguous (multiple distinct
 * rooftop points for the same normalized label, e.g. a multi-unit
 * building whose units sit at meaningfully different points) or no match
 * returns null. When several rows share the SAME point (the common
 * multi-unit case), any one is returned — the point is identical.
 */
export async function resolveRooftopByAddress(input: {
  countyFips: string;
  address: string;
  database?: TxgioAddressResolveDb;
}): Promise<RooftopHit | null> {
  const keys = normalizeStreetLineCandidates(input.address);
  if (keys.length === 0) return null;
  const database = input.database ?? defaultDb;

  const rows = (await database
    .select({
      latitude: txgioAddress.latitude,
      longitude: txgioAddress.longitude,
    })
    .from(txgioAddress)
    .where(
      and(
        eq(txgioAddress.countyFips, input.countyFips.trim()),
        inArray(normalizedColumnExpr("full_addr"), keys),
      ),
    )) as { latitude: number; longitude: number }[];

  if (rows.length === 0) return null;

  // Collapse to distinct rounded points. Multi-unit buildings repeat the
  // label at one point (fine); meaningfully different points for the same
  // label are ambiguous and we decline to pick.
  const distinct = new Map<string, { latitude: number; longitude: number }>();
  for (const r of rows) {
    if (!Number.isFinite(r.latitude) || !Number.isFinite(r.longitude)) continue;
    const k = `${r.latitude.toFixed(6)},${r.longitude.toFixed(6)}`;
    if (!distinct.has(k)) distinct.set(k, r);
  }
  if (distinct.size !== 1) return null;
  const point = [...distinct.values()][0]!;
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    matchSource: "txgio-address",
  };
}

export interface SitusSearchHit {
  parcelNodeId: string;
  situsAddress: string;
  countyFips: string;
}

function displaySitusFromStoredRow(row: {
  situsAddress: string | null;
  situsCity?: string | null;
  situsState?: string | null;
  situsZip?: string | null;
  countyFips?: string | null;
}): string {
  const raw = row.situsAddress?.trim();
  if (!raw) return "";
  return (
    formatTxgioDisplaySitus({
      situsAddress: raw,
      situsCity: row.situsCity,
      situsState: stateForCounty(row.countyFips, row.situsState),
      situsZip: row.situsZip,
    }) ?? raw
  );
}

/**
 * Resolve situs label for a typed parcel node id (`48021:34137`). Returns a
 * prefix-search hit shape when the store row carries a non-empty situs;
 * null when the parcel is absent or situs is honestly empty (never a
 * fabricated address).
 */
export async function lookupSitusByParcelNodeId(input: {
  parcelNodeId: string;
  database?: TxgioAddressResolveDb;
}): Promise<SitusSearchHit | null> {
  const parsed = parseParcelNodeId(input.parcelNodeId);
  if (!parsed) return null;

  const database = input.database ?? defaultDb;
  const rows = (await database
    .select({
      propId: txgioParcel.propId,
      situsAddress: txgioParcel.situsAddress,
      situsCity: txgioParcel.situsCity,
      situsState: txgioParcel.situsState,
      situsZip: txgioParcel.situsZip,
    })
    .from(txgioParcel)
    .where(
      and(
        eq(txgioParcel.countyFips, parsed.countyFips),
        eq(txgioParcel.propId, parsed.propId),
      ),
    )
    .limit(8)) as {
    propId: string | null;
    situsAddress: string | null;
    situsCity: string | null;
    situsState: string | null;
    situsZip: string | null;
  }[];

  for (const r of rows) {
    const rawPropId = r.propId?.trim();
    const situs = displaySitusFromStoredRow(r);
    if (!rawPropId || !situs) continue;
    const nodeId = parcelNodeId(parsed.countyFips, rawPropId);
    if (nodeId !== input.parcelNodeId.trim()) continue;
    return {
      parcelNodeId: nodeId,
      situsAddress: situs,
      countyFips: parsed.countyFips,
    };
  }

  return null;
}

/**
 * Screen resolve existence check. A typed node id is a hit only when a
 * parcel row matches. Empty situs (null, blank, or the store's
 * punctuation-only ", ," sentinel) is still a hit; the label is the node
 * id. Absent row is null. A store error propagates so the caller refuses;
 * it is never read as an absence. Never fabricates a situs string.
 *
 * `prop_id` is stored RAW (leading zeros intact, cad-ingest txgio parse;
 * a ".00000000" suffix in the numeric-column counties) while the node-id
 * suffix is the normalized form (`parcelNodeId.ts`). The predicate asks for
 * every stored spelling as an exact list ({@link screenLookupPropIdForms}),
 * all served by `txgio_parcel_prop_idx` (county_fips, prop_id), and the
 * post-filter requires the canonical node id rebuilt from the raw row to
 * equal the wanted id.
 */
/** Widest zero-padded prop id the screen lookup asks for (Harris pads to 13, Dallas 48113 to 17). */
export const SCREEN_LOOKUP_MAX_PADDED_WIDTH = 24;

/**
 * Every stored spelling of a node-id suffix, as an exact list: the stored forms (`storedPropIdForms`:
 * the id and its ".00000000" twin) plus, for an all-digit id, each zero-padded spelling up to
 * {@link SCREEN_LOOKUP_MAX_PADDED_WIDTH} digits. Non-numeric ids are asked for as given.
 */
export function screenLookupPropIdForms(propId: string): string[] {
  const forms = new Set(storedPropIdForms(propId));
  const t = propId.trim();
  if (/^\d+$/.test(t)) {
    const bare = t.replace(/^0+(?=\d)/, "");
    for (let w = bare.length; w <= SCREEN_LOOKUP_MAX_PADDED_WIDTH; w++) forms.add(bare.padStart(w, "0"));
  }
  return [...forms];
}

export async function lookupParcelNodeForScreen(input: {
  parcelNodeId: string;
  database?: TxgioAddressResolveDb;
}): Promise<{ parcelNodeId: string; label: string } | null> {
  const parsed = parseParcelNodeId(input.parcelNodeId);
  if (!parsed) return null;

  const database = input.database ?? defaultDb;
  type ScreenRow = { propId: string | null; situsAddress: string | null };
  // Exact, index-served (txgio_parcel_prop_idx) forms only: the id, its ".00000000" twin, and its
  // zero-padded spellings (Harris stores 13 digits, 48113 17). This replaces the old
  // `ltrim(prop_id, '0') = id` arm, which read the county's whole index: 12-19 prod, a Harris stub
  // brief miss ran past the 30 s client abort. The post-filter below still requires the canonical id
  // rebuilt from the raw row to equal the wanted id.
  const rows = (await database
    .select({ propId: txgioParcel.propId, situsAddress: txgioParcel.situsAddress })
    .from(txgioParcel)
    .where(
      and(
        eq(txgioParcel.countyFips, parsed.countyFips),
        inArray(txgioParcel.propId, screenLookupPropIdForms(parsed.propId)),
      ),
    )
    .limit(8)) as ScreenRow[];

  const wanted = input.parcelNodeId.trim();
  for (const r of rows) {
    const rawPropId = r.propId?.trim();
    if (!rawPropId) continue;
    const nodeId = parcelNodeId(parsed.countyFips, rawPropId);
    if (nodeId !== wanted) continue;
    const situs = r.situsAddress?.trim();
    const label = situs && !isPunctuationOnlySitus(situs) ? situs : nodeId;
    return { parcelNodeId: nodeId, label };
  }
  return null;
}

const SITUS_SEARCH_MAX_LIMIT = 10;

/**
 * Wall-clock budget for one `searchPlaceByPrefix` call. Under the 25 s
 * HTTP contract and the 30 s MCP `cortexFetch` abort. A miss that
 * exhausts ILIKE across the store (Rainmaker Cv/Cove on warm cortex)
 * must return `hits: []` inside this window rather than hang.
 */
export const SITUS_SEARCH_BUDGET_MS = 20_000;

/**
 * Shorter budget for a BARE query (P-172 step 3): no city/state/ZIP was
 * parsed at all, so `searchPlaceByPrefix` cannot narrow to one county and
 * runs its ladder (exact street key, then an ILIKE prefix fallback, then a
 * `txgio_address` address-point fallback) across every store county. Live
 * 2026-09-12: the Property Explorer BFF proxy that is this route's most
 * common caller aborts its own fetch at 5000ms (`pe-situs-search.ts`,
 * `UPSTREAM_TIMEOUT_MS`) — nowhere near the 20 s this route budgets for
 * itself. When the query actually needs the full ladder, the SAME 5.0-5.4 s
 * duration reproduces on every run, which is the proxy's abort firing, not
 * this route's `SET LOCAL statement_timeout`; the proxy manufactures a bare
 * 502 `situs_search_unreachable` and this route's own honest
 * `SITUS_SEARCH_BUDGET_ERROR` never gets a chance to be the answer, because
 * the connection is gone before this budget would ever trip.
 *
 * A 4 s ceiling for the bare case answers (hit or a declared
 * `situs-search-budget-exceeded` miss) comfortably inside that 5 s window
 * every time, turning an unlabelled transport failure into the labelled
 * refuse this module already has a name for. Locality-qualified queries
 * (a caller that already knows a city/state/ZIP) keep the full budget —
 * they are the common MCP shape (30 s abort) and were not the queries
 * timing out live.
 */
export const BARE_SITUS_SEARCH_BUDGET_MS = 4_000;

/** Named refuse when a situs-search query is canceled for budget. */
export const SITUS_SEARCH_BUDGET_ERROR = "situs-search-budget-exceeded";

export class SitusSearchBudgetExceededError extends Error {
  readonly code = SITUS_SEARCH_BUDGET_ERROR;
  constructor() {
    super(SITUS_SEARCH_BUDGET_ERROR);
    this.name = "SitusSearchBudgetExceededError";
  }
}

function isBudgetAbort(err: unknown): boolean {
  if (err instanceof SitusSearchBudgetExceededError) return true;
  const e = err as { code?: string; message?: string };
  if (e.code === "57014") return true;
  const message = e.message ?? "";
  return /statement timeout|canceling statement/i.test(message);
}

type TxgioTxHandle = TxgioAddressResolveDb & {
  execute?: (query: unknown) => Promise<unknown>;
};

type TxgioDbWithTransaction = TxgioAddressResolveDb & {
  transaction: (fn: (tx: TxgioTxHandle) => Promise<unknown>) => Promise<unknown>;
};

function hasTransaction(db: TxgioAddressResolveDb): db is TxgioDbWithTransaction {
  return typeof (db as { transaction?: unknown }).transaction === "function";
}

/**
 * Race `work` against `budgetMs`. Timeout fail-closes to `onTimeout`
 * (empty hits). Does not cancel a mock; production pairs this with
 * `SET LOCAL statement_timeout` so the SQL dies too.
 */
export async function withSitusSearchBudget<T>(
  work: () => Promise<T>,
  opts: { budgetMs: number; onTimeout: T; onBudget?: () => void },
): Promise<T> {
  const budgetMs = opts.budgetMs;
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    opts.onBudget?.();
    return opts.onTimeout;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const markBudget = () => {
    timedOut = true;
    opts.onBudget?.();
  };
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      markBudget();
      resolve(opts.onTimeout);
    }, budgetMs);
  });

  try {
    return await Promise.race([
      work().catch((err: unknown) => {
        if (timedOut || isBudgetAbort(err)) {
          markBudget();
          return opts.onTimeout;
        }
        throw err;
      }),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function startSitusQuery<T>(
  db: TxgioAddressResolveDb,
  timeoutMs: number,
  query: (db: TxgioAddressResolveDb) => Promise<T>,
): Promise<T> {
  if (!hasTransaction(db)) {
    return query(db);
  }
  return db.transaction(async (tx) => {
    if (typeof tx.execute === "function") {
      await tx.execute(
        sql.raw(
          "SET LOCAL statement_timeout = " +
            String(Math.max(1, Math.floor(timeoutMs))),
        ),
      );
    }
    return query(tx);
  }) as Promise<T>;
}

async function runBoundedSitusQuery<T>(
  remainingMs: number,
  database: TxgioAddressResolveDb | undefined,
  query: (db: TxgioAddressResolveDb) => Promise<T>,
  onTimeout: T,
  onBudget?: () => void,
): Promise<T> {
  if (remainingMs <= 0) {
    onBudget?.();
    return onTimeout;
  }
  const db = database ?? defaultDb;
  try {
    return await withSitusSearchBudget(
      () => startSitusQuery(db, remainingMs, query),
      { budgetMs: remainingMs, onTimeout, onBudget },
    );
  } catch (err) {
    if (isBudgetAbort(err)) {
      onBudget?.();
      return onTimeout;
    }
    throw err;
  }
}

/** Escape `%` and `_` for a literal ILIKE prefix pattern. */
function escapeIlikeLiteral(prefix: string): string {
  return prefix.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/**
 * A prefix match on the normalized street expression that the
 * `(county_fips, <normalized>)` btree indexes (0058) can actually range-scan.
 *
 * WHY. `<normalized> ILIKE '7 HUISACHE%'` is case-INSENSITIVE, so Postgres can
 * only derive an index range from the pattern's leading NON-LETTER characters:
 * live EXPLAIN 2026-10-13 shows `Index Cond: <normalized> >= '7 ' AND < '7!'`
 * with the ILIKE as a Filter. Every situs in all 254 counties that starts with
 * "7 " is fetched from the heap and has the whole regexp chain re-evaluated —
 * 3,274 ms for one parcel-situs prefix (EXPLAIN ANALYZE, txgio_parcel 16.4M
 * rows), past the 4 s bare-query budget once the street-key and address-point
 * steps are added, so the Find box answered `situs-search-budget-exceeded` for
 * "7 huisache" while "7 HUISACHE LN, WIMBERLEY" sits in the table.
 *
 * WHAT. The normalized expression is `upper(...)` with upper-case USPS
 * abbreviations, and the query prefix is upper-cased by the same normalizer,
 * so for the printable-ASCII head of the prefix a case-SENSITIVE `LIKE` is
 * the same predicate — and LIKE's whole fixed prefix becomes the index range
 * (database collation C.UTF-8): `>= '7 HUISACHE' AND < '7 HUISACHF'`, 9 ms.
 * The original ILIKE stays beside it as the predicate of record, so this can
 * only narrow the rows the index hands over, never widen what matches. A
 * prefix with no printable-ASCII head gets no range and behaves as before.
 */
function indexRangePrefix(
  column: "situs_address" | "full_addr",
  prefix: string,
) {
  const head = /^[\x20-\x7E]*/.exec(prefix)?.[0] ?? "";
  // A lower-case letter would make case-sensitive LIKE stricter than ILIKE
  // against the upper-cased column. The normalizer never emits one; refuse
  // to narrow past it rather than trust that.
  const safe = head.replace(/[a-z][\s\S]*$/, "");
  if (!safe.trim()) return null;
  return sql`${normalizedColumnExpr(column)} LIKE ${`${escapeIlikeLiteral(safe)}%`}`;
}

/** `<normalized> ILIKE prefix%`, plus its index-range twin when one exists. */
function normalizedPrefixMatch(
  column: "situs_address" | "full_addr",
  prefix: string,
) {
  const ilike = sql`${normalizedColumnExpr(column)} ILIKE ${`${escapeIlikeLiteral(prefix)}%`}`;
  const range = indexRangePrefix(column, prefix);
  return range ? and(range, ilike)! : ilike;
}

/**
 * REVERTED (P-177, 2026-09-13). P-175 briefly resolved a gate-blocked
 * county's parcel-situs hit to the CAD-account-keyed node its published
 * Geographic ID names (`loadSitusCrosswalk`/`situsNodeId`, removed here).
 * Live-verified wrong the same day, by the P-175 overseer review: the
 * account-keyed node has no `parcel_record`/`parcel_record_cell` rows at
 * all (that store is keyed by TxGIO prop_id verbatim, everywhere), so the
 * "fixed" resolver was routing the customer to a hollow card with no flood
 * cell, while the actual defect -- the TxGIO-keyed node serving the WRONG
 * account's dollars and label -- went untouched (P-177 fixes THAT, in
 * `nodeFacetBakeTier1ConformantCli.ts`, not here).
 *
 * The TxGIO-keyed node IS the Hays node: it has the polygon and the cells.
 * A parcel-situs hit resolves to it exactly like any other county's, via
 * plain `parcelNodeId(fips, propId)` below -- no crosswalk lookup at this
 * layer, ever again. See P-177's overseer ruling (option A).
 */

/**
 * The counties whose search answers use county context (2026-12-05, Burnet Phase 1). Two behaviours are
 * scoped to them, so no other county's answer moves (operator: Burnet only until Phase 2):
 *  - a situs row with NO city (TxGIO ", , TX") may match a query city when that county is confirmed to
 *    hold that city (see {@link countiesConfirmingCity});
 *  - the comma-less city/street split fallback in {@link searchPlaceByPrefix} hands back only these.
 * Phase 2 widens this one list after each county's blank-city rate is measured.
 */
/** Counties whose blank-city / comma-less split rules apply (registry `addressSource`). */
export function addressSearchContextCounties(): readonly string[] {
  return addressSearchContextFipsFromSnapshot(peekCoverageRegistry());
}

/**
 * Which of `countyFips` hold at least one parcel whose own situs names `city` (the `situs_city` column, or
 * the composed `, CITY,` segment of `situs_address`). One bounded LIMIT 1 read per county, in county
 * order. A county that does not answer is simply not confirmed (fail closed). This is the "county
 * context": a blank-city row is accepted for a typed city only in a county that demonstrably contains it.
 */
async function countiesConfirmingCity(input: {
  database: TxgioAddressResolveDb;
  countyFips: string[];
  city: string;
}): Promise<Set<string>> {
  const confirmed = new Set<string>();
  const fips = [...new Set(input.countyFips)].sort();
  const reads = fips.map(async (county) => {
    try {
      const rows = (await input.database
        .select({ countyFips: txgioParcel.countyFips })
        .from(txgioParcel)
        .where(
          and(
            eq(txgioParcel.countyFips, county),
            or(
              sql`upper(${txgioParcel.situsCity}) = ${input.city}`,
              sql`strpos(upper(${txgioParcel.situsAddress}), ${`, ${input.city},`}) > 0`,
            ),
          ),
        )
        .limit(1)) as { countyFips: string | null }[];
      if (rows.length > 0) confirmed.add(county);
    } catch (err) {
      if (!isBudgetAbort(err)) throw err;
    }
  });
  await Promise.all(reads);
  return confirmed;
}

/** A blank-city row against the query's other fields: only a KNOWN, different ZIP or state excludes it. */
function blankCityRowMayMatch(stored: PlaceSearchLocality, query: PlaceSearchLocality): boolean {
  if (query.zip && stored.zip && stored.zip !== query.zip) return false;
  if (query.state && stored.state && stored.state !== query.state) return false;
  return true;
}

/**
 * Exact street-key situs lookup across store counties, optionally filtered by
 * parsed city/state/ZIP. Used when the MCP/FE sends a full address so prefix
 * ILIKE does not return the wrong county's homonym street.
 */
export async function searchSitusByStreetKeys(input: {
  keys: string[];
  limit?: number;
  locality?: PlaceSearchLocality;
  database?: TxgioAddressResolveDb;
}): Promise<SitusSearchHit[]> {
  const keys = [...new Set(input.keys.map((k) => k.trim()).filter(Boolean))];
  if (keys.length === 0) return [];

  const limit = Math.min(
    Math.max(Math.floor(input.limit ?? SITUS_SEARCH_MAX_LIMIT), 1),
    SITUS_SEARCH_MAX_LIMIT,
  );

  const database = input.database ?? defaultDb;
  const locality = input.locality ?? { city: null, state: null, zip: null };

  // P-172: NO locality predicate in SQL here (contrast searchSitusByPrefix-
  // WithLocality below, which still pushes one). An exact street-key match
  // is already narrow -- the risk this used to guard against (over-matching
  // many prefix hits) does not apply to an equality match -- and pushing the
  // filter into SQL is exactly what let a real, correct, UNIQUE row get
  // discarded before it ever reached JS: Travis leaves `situs_city` null on
  // most of its roll (measured 2026-09-12) and never folds a city into
  // `situs_address` for a CAD-backfilled row, so `strpos(situs_address,
  // city) > 0` can be false for the one and only parcel a street key
  // matches. Locality is applied in JS below, and ONLY narrows when there is
  // more than one candidate to narrow among.
  const rows = (await database
    .select({
      countyFips: txgioParcel.countyFips,
      propId: txgioParcel.propId,
      situsAddress: txgioParcel.situsAddress,
      situsCity: txgioParcel.situsCity,
      situsState: txgioParcel.situsState,
      situsZip: txgioParcel.situsZip,
    })
    .from(txgioParcel)
    .where(
      and(
        storeCountyFipsBound(txgioParcel.countyFips),
        inArray(normalizedColumnExpr("situs_address"), keys),
      ),
    )
    .limit(limit * 16)) as {
    countyFips: string | null;
    propId: string | null;
    situsAddress: string | null;
    situsCity: string | null;
    situsState: string | null;
    situsZip: string | null;
  }[];

  const byParcel = new Map<
    string,
    SitusSearchHit & { locality: PlaceSearchLocality }
  >();
  for (const r of rows) {
    const fips = r.countyFips?.trim();
    const propId = r.propId?.trim();
    const situs = r.situsAddress?.trim();
    if (!fips || !propId || !situs) continue;
    // P-177: plain parcelNodeId, no crosswalk -- see the block comment above
    // searchSitusByStreetKeys.
    const nodeId = parcelNodeId(fips, propId);
    if (!nodeId) continue;
    if (!byParcel.has(nodeId)) {
      const display = displaySitusFromStoredRow(r);
      byParcel.set(nodeId, {
        parcelNodeId: nodeId,
        situsAddress: display,
        countyFips: fips,
        locality: localityFromStoredRow({
          situsAddress: situs,
          situsCity: r.situsCity,
          situsState: r.situsState,
          situsZip: r.situsZip,
        }),
      });
    }
  }

  const candidates = [...byParcel.values()];
  if (candidates.length === 0) return [];

  // UNIQUE street-key match: locality can only fail this hit closed when the
  // CANDIDATE'S OWN recorded locality actively contradicts the query (real
  // evidence of a homonym street in a different place — "908 Pine" is a
  // genuine Bastrop AND a genuine Georgetown parcel, and a query asking for
  // Bastrop must never silently resolve to the Georgetown row just because
  // it was the only row a particular mock/search happened to return).
  // A candidate whose OWN locality is UNKNOWN (situs_city null AND no city
  // segment in situs_address — the measured Travis shape) carries no such
  // evidence: an absence is not a contradiction, so it never filters out
  // the one parcel this street key can mean (P-172 step 4 + step 5
  // non-vacuity: "a locality that matches nothing never filters out a
  // unique street-key hit" — read as "matches nothing" = the record has
  // nothing to match against, not "the record names somewhere else").
  if (candidates.length === 1) {
    const [only] = candidates;
    // Field-by-field: a contradiction requires BOTH sides to carry a value
    // for the SAME field and disagree. `placeSearchLocalityMatches` is not
    // reused here on purpose -- it fails closed when the STORED side is
    // merely missing a field the query supplied (its job, disambiguating
    // several real candidates), which would wrongly read "candidate has no
    // recorded state" as a contradiction against "query said TX" even when
    // the one field both sides DO know (city) matches perfectly.
    const knownContradiction =
      (Boolean(locality.city) &&
        Boolean(only!.locality.city) &&
        locality.city !== only!.locality.city) ||
      (Boolean(locality.state) &&
        Boolean(only!.locality.state) &&
        locality.state !== only!.locality.state) ||
      (Boolean(locality.zip) &&
        Boolean(only!.locality.zip) &&
        locality.zip !== only!.locality.zip);
    if (knownContradiction) return [];
    return [
      {
        parcelNodeId: only!.parcelNodeId,
        situsAddress: only!.situsAddress,
        countyFips: only!.countyFips,
      },
    ];
  }

  // AMBIGUOUS (several distinct parcels share this street key): locality
  // narrows among them when supplied. An empty result here is an honest
  // "none of these match that city/zip", not a reason to fall back to the
  // full ambiguous set.
  const strip = (c: (typeof candidates)[number]): SitusSearchHit => ({
    parcelNodeId: c.parcelNodeId,
    situsAddress: c.situsAddress,
    countyFips: c.countyFips,
  });
  if (!hasPlaceSearchLocality(locality)) {
    return candidates.slice(0, limit).map(strip);
  }
  // County context (Burnet, 2026-12-05): a row whose OWN city is blank cannot match a query city by
  // string, and the filter below would drop it. It is kept when its county is confirmed to hold that
  // city. Rows with a known, different city are never rescued, and no county outside the street-key
  // candidates (or outside the context set) is consulted.
  let confirmed = new Set<string>();
  if (locality.city) {
    const blank = candidates.filter(
      (c) => !c.locality.city && addressSearchContextCounties().includes(c.countyFips),
    );
    if (blank.length > 0) {
      confirmed = await countiesConfirmingCity({
        database,
        countyFips: blank.map((c) => c.countyFips),
        city: locality.city,
      });
    }
  }
  const filtered = candidates.filter(
    (c) =>
      placeSearchLocalityMatches(c.locality, locality) ||
      (!c.locality.city &&
        confirmed.has(c.countyFips) &&
        blankCityRowMayMatch(c.locality, locality)),
  );
  return filtered.slice(0, limit).map(strip);
}

/**
 * Prefix search over store-backed situs addresses for PE typeahead.
 * Matches the normalized first-comma segment of `situs_address` across
 * every `txgio-store` county. Dedupes tile-cell duplicates per parcel.
 */
export async function searchSitusByPrefix(input: {
  query: string;
  limit?: number;
  database?: TxgioAddressResolveDb;
}): Promise<SitusSearchHit[]> {
  const prefix = normalizeSitusSearchPrefix(input.query);
  if (!prefix) return [];

  const limit = Math.min(
    Math.max(Math.floor(input.limit ?? SITUS_SEARCH_MAX_LIMIT), 1),
    SITUS_SEARCH_MAX_LIMIT,
  );

  const database = input.database ?? defaultDb;

  const rows = (await database
    .select({
      countyFips: txgioParcel.countyFips,
      propId: txgioParcel.propId,
      situsAddress: txgioParcel.situsAddress,
      situsCity: txgioParcel.situsCity,
      situsState: txgioParcel.situsState,
      situsZip: txgioParcel.situsZip,
    })
    .from(txgioParcel)
    .where(
      and(
        storeCountyFipsBound(txgioParcel.countyFips),
        normalizedPrefixMatch("situs_address", prefix),
      ),
    )
    .limit(limit * 8)) as {
    countyFips: string | null;
    propId: string | null;
    situsAddress: string | null;
    situsCity: string | null;
    situsState: string | null;
    situsZip: string | null;
  }[];

  const byParcel = new Map<string, SitusSearchHit>();
  for (const r of rows) {
    const fips = r.countyFips?.trim();
    const propId = r.propId?.trim();
    const situs = displaySitusFromStoredRow(r);
    if (!fips || !propId || !situs) continue;
    const nodeId = parcelNodeId(fips, propId);
    if (!nodeId) continue;
    if (!byParcel.has(nodeId)) {
      byParcel.set(nodeId, {
        parcelNodeId: nodeId,
        situsAddress: situs,
        countyFips: fips,
      });
    }
    if (byParcel.size >= limit) break;
  }

  return [...byParcel.values()];
}

/**
 * Prefix situs search with city/state/ZIP filter — used when exact street-key
 * lookup misses (CAD situs often omits the street-type suffix the user typed).
 * Still fail-closed: never falls back to an unfiltered cross-county prefix.
 */
async function searchSitusByPrefixWithLocality(input: {
  query: string;
  limit?: number;
  locality: PlaceSearchLocality;
  database?: TxgioAddressResolveDb;
}): Promise<SitusSearchHit[]> {
  const prefixes = situsSearchPrefixVariants(input.query);
  if (prefixes.length === 0) return [];

  const limit = Math.min(
    Math.max(Math.floor(input.limit ?? SITUS_SEARCH_MAX_LIMIT), 1),
    SITUS_SEARCH_MAX_LIMIT,
  );

  const database = input.database ?? defaultDb;
  const patterns = prefixes.map(
    (p) => normalizedPrefixMatch("situs_address", p),
  );

  const rows = (await database
    .select({
      countyFips: txgioParcel.countyFips,
      propId: txgioParcel.propId,
      situsAddress: txgioParcel.situsAddress,
      situsCity: txgioParcel.situsCity,
      situsState: txgioParcel.situsState,
      situsZip: txgioParcel.situsZip,
    })
    .from(txgioParcel)
    .where(
      and(
        storeCountyFipsBound(txgioParcel.countyFips),
        patterns.length === 1 ? patterns[0]! : or(...patterns),
        ...storedSitusLocalitySql(input.locality),
      ),
    )
    .limit(limit * 8)) as {
    countyFips: string | null;
    propId: string | null;
    situsAddress: string | null;
    situsCity: string | null;
    situsState: string | null;
    situsZip: string | null;
  }[];

  const byParcel = new Map<string, SitusSearchHit>();
  for (const r of rows) {
    const fips = r.countyFips?.trim();
    const propId = r.propId?.trim();
    const rawSitus = r.situsAddress?.trim();
    if (!fips || !propId || !rawSitus) continue;
    if (
      !placeSearchLocalityMatches(
        localityFromStoredAddress(rawSitus),
        input.locality,
      )
    ) {
      continue;
    }
    // P-177: plain parcelNodeId, no crosswalk -- see the block comment above
    // searchSitusByStreetKeys.
    const nodeId = parcelNodeId(fips, propId);
    if (!nodeId) continue;
    if (!byParcel.has(nodeId)) {
      byParcel.set(nodeId, {
        parcelNodeId: nodeId,
        situsAddress: displaySitusFromStoredRow(r),
        countyFips: fips,
      });
    }
    if (byParcel.size >= limit) break;
  }

  return [...byParcel.values()];
}

export interface AddressPointSearchHit {
  parcelNodeId: null;
  situsAddress: string;
  countyFips: string;
  latitude: number;
  longitude: number;
  source: "address-point";
}

/**
 * P-175 (2026-09-12). An address point the parcel-situs ladder found no hit
 * for, but whose rooftop coordinate falls inside exactly one TxGIO parcel
 * (bound by {@link bindAddressPointByContainment}). The common shape: a city
 * has assigned the house number, the appraisal district has not yet written
 * it onto the roll, so no situs string matches, but the parcel geometry
 * (and its account, once crosswalked for a gate-blocked county) already
 * exists.
 */
export interface AddressPointContainmentHit {
  parcelNodeId: string;
  situsAddress: string;
  countyFips: string;
  latitude: number;
  longitude: number;
  source: "address-point-containment";
}

export type PlaceSearchHit =
  | (SitusSearchHit & { source: "parcel-situs" })
  | AddressPointSearchHit
  | AddressPointContainmentHit;

/**
 * Empty hits carry a class so a budget refuse is not a "not a place", and
 * — P-107 / OPS-16 A-072 — so a query outside every place Smart Site
 * covers is not a "not a place" either. `out_of_coverage` and `no-hit` are
 * honest opposites: the first means Smart Site never had any business
 * looking, the second means it looked, in coverage, and found nothing.
 *
 * P-205 / P-210 (OPS-24) add a THIRD and FOURTH class, one county-scoped
 * rather than state-scoped:
 *
 *   - `county_out_of_coverage`: the honest county-level analogue of
 *     `out_of_coverage` — a real, confirmed answer that this Texas county
 *     is not in the serving ledger. Only ever returned when an injected
 *     {@link CoverageSource} positively confirms it; see
 *     `placeCoverageSource.ts`. Unreachable with today's default source
 *     (no such source exists yet; P-210 is still open) but the type exists
 *     now so a follow-on lane's answer has somewhere to land without a
 *     second round of type plumbing.
 *   - `coverage_check_unavailable`: the FAIL-CLOSED decline. Returned
 *     whenever a coverage answer was needed (hits empty, budget not
 *     exhausted, not already caught by the state-level check) and the
 *     injected source could not produce `covered` or `not-covered`. This is
 *     NOT `no-hit` — `no-hit` is a positive claim ("looked, in coverage,
 *     found nothing") and this lane must never make that claim without a
 *     real coverage answer backing it (operator ruling, 2026-09-14: a
 *     stub/absent source must fail closed, never fall through to `no-hit`
 *     and never assume covered).
 */
export type SitusSearchMissClass =
  | "no-hit"
  | "out_of_coverage"
  | "county_out_of_coverage"
  | "county_unconfirmed"
  | "coverage_check_unavailable"
  | typeof SITUS_SEARCH_BUDGET_ERROR;

export type PlaceSearchResult = {
  hits: PlaceSearchHit[];
  missClass?: SitusSearchMissClass;
  /**
   * Present only when `missClass` is `"out_of_coverage"`: the recognised
   * out-of-coverage state/territory code the query parsed to (e.g. "AZ").
   * P-107 / OPS-16 A-072.
   */
  outOfCoverageState?: string;
  /** Present only when `missClass` is `"county_out_of_coverage"`. P-205/P-210. */
  outOfCoverageCounty?: { countyFips: string; countyName: string; state: string };
  /** Present only when `missClass` is `"coverage_check_unavailable"`: why the coverage source could not answer. P-205/P-210. */
  coverageCheckUnavailableReason?: string;
  /** L07: retrieval-api `/coverage` refusal when the county registry is unreadable. */
  refusalCode?: string | null;
  /** Present on `county_unconfirmed` and on MCP-enriched misses. Never the outage sentence. */
  missClassDisplayText?: string;
};

function formatAddressPointLabel(row: {
  fullAddr: string | null;
  postComm: string | null;
  state: string | null;
  postCode: string | null;
  countyFips?: string | null;
}): string {
  const street = row.fullAddr?.trim() ?? "";
  if (!street) return "";
  const city = row.postComm?.trim() ? titleCaseCityName(row.postComm.trim()) : null;
  const state = stateForCounty(row.countyFips, row.state?.trim() || "TX");
  const zip = row.postCode?.trim() || null;
  return (
    composeDisplaySitusLine({
      situsAddress: street,
      situsCity: city,
      situsState: state,
      situsZip: zip,
    }) ?? street
  );
}

/**
 * Prefix search over authoritative TxGIO/StratMap address points (`txgio_address`).
 * Travis and other counties carry rooftop coords here when `txgio_parcel.situs`
 * is empty or city-less.
 */
export async function searchAddressPointsByPrefix(input: {
  query: string;
  limit?: number;
  locality?: PlaceSearchLocality;
  database?: TxgioAddressResolveDb;
}): Promise<AddressPointSearchHit[]> {
  const locality =
    input.locality ?? parsePlaceSearchLocality(input.query);
  const prefix = normalizeSitusSearchPrefix(
    streetLineForAddressPointPrefix(input.query),
  );
  if (!prefix) return [];

  const limit = Math.min(
    Math.max(Math.floor(input.limit ?? SITUS_SEARCH_MAX_LIMIT), 1),
    SITUS_SEARCH_MAX_LIMIT,
  );

  const database = input.database ?? defaultDb;

  const localityFilters: ReturnType<typeof sql>[] = [];
  if (locality.zip) {
    localityFilters.push(
      sql`trim(${txgioAddress.postCode}) = ${locality.zip}`,
    );
  }
  if (locality.city) {
    localityFilters.push(
      sql`upper(trim(${txgioAddress.postComm})) = ${locality.city}`,
    );
  }
  if (locality.state) {
    localityFilters.push(
      sql`upper(trim(${txgioAddress.state})) = ${locality.state}`,
    );
  }

  const rows = (await database
    .select({
      countyFips: txgioAddress.countyFips,
      fullAddr: txgioAddress.fullAddr,
      postComm: txgioAddress.postComm,
      state: txgioAddress.state,
      postCode: txgioAddress.postCode,
      latitude: txgioAddress.latitude,
      longitude: txgioAddress.longitude,
    })
    .from(txgioAddress)
    .where(
      and(
        storeCountyFipsBound(txgioAddress.countyFips),
        normalizedPrefixMatch("full_addr", prefix),
        ...localityFilters,
      ),
    )
    .limit(limit * 8)) as {
    countyFips: string | null;
    fullAddr: string | null;
    postComm: string | null;
    state: string | null;
    postCode: string | null;
    latitude: number;
    longitude: number;
  }[];

  const byLabel = new Map<string, AddressPointSearchHit>();
  for (const r of rows) {
    const fips = r.countyFips?.trim();
    const label = formatAddressPointLabel(r);
    if (!fips || !label) continue;
    if (
      !Number.isFinite(r.latitude) ||
      !Number.isFinite(r.longitude)
    ) {
      continue;
    }
    const key = `${fips}|${label.toLowerCase()}`;
    if (!byLabel.has(key)) {
      byLabel.set(key, {
        parcelNodeId: null,
        situsAddress: label,
        countyFips: fips,
        latitude: r.latitude,
        longitude: r.longitude,
        source: "address-point",
      });
    }
    if (byLabel.size >= limit) break;
  }

  return [...byLabel.values()];
}

/**
 * ADDRESS-POINT CONTAINMENT BIND (P-175, 2026-09-12).
 *
 * `txgio_address` carries a rooftop point for an address the CAD roll has
 * not yet written a house number for -- the common shape is a newly platted,
 * still-vacant lot: the city assigns the number before the appraisal
 * district does. Today such a point resolves with no `parcelNodeId` at all
 * (an {@link AddressPointSearchHit}) and reads `located-unbound` downstream
 * (smartsite-mcp's `splitFindParcelHits`): the address is known, no parcel
 * string matches it, and the geometry that actually contains the point is
 * never consulted. It is right there, though -- `txgio_parcel.geom` is
 * PostGIS-native and GIST-indexed (`txgio_parcel_geom_gist_idx`, migration
 * 0095) over the SAME county. One `ST_Contains` query, county-scoped, binds
 * the point directly. Zero or more than one containing parcel (a genuine
 * miss, or overlapping slivers) leaves the hit unbound rather than
 * guessing, per this file's standing commitment #1.
 *
 * DELIBERATELY NOT CROSSWALKED, unlike a parcel-situs hit ever was again
 * after P-177 (2026-09-13): an earlier version of THIS function routed the
 * bound TxGIO id through a per-county crosswalk on the theory that the
 * tier-1 bake serves parcel_record_cell under the crosswalked (CAD-account)
 * node id. Live-verified false: `parcel_record`/`parcel_record_cell` is
 * keyed by `txgio_parcel.prop_id` VERBATIM for every county, gate-blocked
 * or not (confirmed 2026-09-12 against production -- the crosswalk-target
 * nodes for all four vacant Sturgeon lots carry ZERO parcel_record_cell
 * rows, while their raw TxGIO nodes already carry a real flood cell). The
 * crosswalk exists to resolve a NUMBER COLLISION between two different
 * accounts sharing one bare-numeric id (the 629/Mesa-Verde chimera, where
 * TxGIO prop_id 97658 happens to equal an unrelated CAD PropertyID) --
 * it does not apply here: an address point with no parcel-situs hit at
 * all has no competing account to collide with. Binding to the raw TxGIO
 * id keeps this parcel on the node the bake actually serves (flood,
 * zoning, situs already present); the house number itself is not yet on
 * the CAD roll under any key, crosswalked or not, and stays a known gap
 * in the served card's OWN label (find_parcel's hit still carries the
 * correct house-numbered address from the address point itself).
 */
async function bindAddressPointByContainment(
  hit: AddressPointSearchHit,
  database: TxgioAddressResolveDb,
): Promise<PlaceSearchHit> {
  const rows = (await database
    .select({ propId: txgioParcel.propId })
    .from(txgioParcel)
    .where(
      and(
        eq(txgioParcel.countyFips, hit.countyFips),
        sql`${txgioParcel.geom} is not null`,
        sql`${txgioParcel.geom} && ST_SetSRID(ST_MakePoint(${hit.longitude}, ${hit.latitude}), 4326)`,
        sql`ST_Contains(${txgioParcel.geom}, ST_SetSRID(ST_MakePoint(${hit.longitude}, ${hit.latitude}), 4326))`,
      ),
    )
    .limit(3)) as { propId: string | null }[];

  const propIds = new Set<string>();
  for (const r of rows) {
    const propId = r.propId?.trim();
    if (propId && isStoreParcelPropId(propId)) propIds.add(propId);
  }
  if (propIds.size !== 1) return hit; // none or ambiguous (overlap): leave unbound, honest.

  const [txgioPropId] = [...propIds];
  const nodeId = parcelNodeId(hit.countyFips, txgioPropId);
  if (!nodeId) return hit;

  return {
    parcelNodeId: nodeId,
    situsAddress: hit.situsAddress,
    countyFips: hit.countyFips,
    latitude: hit.latitude,
    longitude: hit.longitude,
    source: "address-point-containment",
  };
}

/** Counties a ZIP touches (Census ZCTA relationship file). Never throws; [] means "no evidence". */
async function countiesForZipRel(database: unknown, zip: string): Promise<string[]> {
  try {
    const exec = (database as { execute?: (q: unknown) => Promise<unknown> }).execute;
    if (typeof exec !== "function") return [];
    const res = (await exec.call(
      database,
      sql`select county_fips from census_zcta_county_rel where zcta5 = ${zip}`,
    )) as { rows?: { county_fips: string }[] };
    return (res.rows ?? []).map((r) => r.county_fips).filter((f) => /^\d{5}$/.test(f));
  } catch {
    return [];
  }
}

/** Counties a normalised city falls in (`city_county_counts`, Factory daily). */
async function countiesForCityRel(database: unknown, city: string): Promise<string[]> {
  try {
    const exec = (database as { execute?: (q: unknown) => Promise<unknown> }).execute;
    if (typeof exec !== "function") return [];
    const res = (await exec.call(
      database,
      sql`select county_fips from city_county_counts where city_normalised = ${city} order by parcel_count desc limit 3`,
    )) as { rows?: { county_fips: string }[] };
    return (res.rows ?? []).map((r) => r.county_fips).filter((f) => /^\d{5}$/.test(f));
  } catch {
    return [];
  }
}

/**
 * S08 miss path: decide no-hit / out-of-coverage / county-unconfirmed from the
 * warmed served-county registry plus local ZIP (`census_zcta_county_rel`) or
 * city (`city_county_counts`) — never a remote geo coverage check.
 */
async function resolveLocalCoverageMiss(input: {
  locality: PlaceSearchLocality;
  database?: TxgioAddressResolveDb;
  resolveZipCounties?: (zip: string) => Promise<string[]>;
  resolveCityCounties?: (city: string) => Promise<string[]>;
}): Promise<PlaceSearchResult> {
  const snap = peekCoverageRegistry();
  const registryGate = servedVerdictForFips("", snap);
  if (registryGate.kind === "unavailable") {
    return {
      hits: [],
      missClass: "coverage_check_unavailable",
      coverageCheckUnavailableReason: registryGate.reason,
      refusalCode: registryGate.refusalCode,
    };
  }

  const database = input.database ?? defaultDb;
  let countyCandidates: string[] = [];
  if (input.locality.zip) {
    countyCandidates = await (
      input.resolveZipCounties ?? ((z) => countiesForZipRel(database, z))
    )(input.locality.zip);
  }
  if (countyCandidates.length === 0 && input.locality.city) {
    countyCandidates = await (
      input.resolveCityCounties ?? ((c) => countiesForCityRel(database, c))
    )(input.locality.city);
  }

  const unique = [...new Set(countyCandidates)];
  if (unique.length === 0) {
    return {
      hits: [],
      missClass: "county_unconfirmed",
      missClassDisplayText: COUNTY_UNCONFIRMED_DISPLAY,
    };
  }

  const verdicts = unique.map((fips) => servedVerdictForFips(fips, snap));
  const served = verdicts.filter((v) => v.kind === "served");
  const unserved = verdicts.filter((v) => v.kind === "unserved");

  if (served.length === unique.length) {
    return { hits: [], missClass: "no-hit" };
  }

  if (unserved.length === unique.length && unique.length === 1) {
    const lone = unserved[0]!;
    return {
      hits: [],
      missClass: "county_out_of_coverage",
      outOfCoverageCounty: {
        countyFips: lone.countyFips,
        countyName: lone.countyName,
        state: stateForCounty(lone.countyFips, input.locality.state ?? "TX"),
      },
    };
  }

  return {
    hits: [],
    missClass: "county_unconfirmed",
    missClassDisplayText: COUNTY_UNCONFIRMED_DISPLAY,
  };
}

/**
 * Merge parcel-situs prefix hits with authoritative address-point hits for PE
 * typeahead. Parcel situs wins ordering; address points fill gaps (Travis Simsbrook).
 *
 * Each store query is raced against the remaining {@link SITUS_SEARCH_BUDGET_MS}
 * (20 s, under the 25 s HTTP / 30 s MCP abort). A miss fail-closes to `[]`
 * rather than hanging on ILIKE. Hits already found are kept if a later query
 * times out (Pine must still resolve). Production also `SET LOCAL
 * statement_timeout` so the SQL dies; `allStoreCounties()` is not used as a
 * county bound because it still tags Bastrop as ArcGIS and would drop 48021.
 */
export async function searchPlaceByPrefix(input: {
  query: string;
  limit?: number;
  database?: TxgioAddressResolveDb;
  /** Test override. Production uses {@link SITUS_SEARCH_BUDGET_MS}. */
  budgetMs?: number;
  /**
   * P-205 / P-210. Test/injection seam for the county-coverage decision on
   * an otherwise-empty result. Production default is
   * {@link retrievalApiCoverageSource}, which calls an endpoint that does
   * not exist server-side yet and therefore always resolves
   * `indeterminate` today — see `placeCoverageSource.ts`'s header for why
   * that is the correct default rather than a gap to paper over.
   */
  coverageSource?: CoverageSource;
  /** Test seam: counties a ZIP touches. Defaults to `census_zcta_county_rel`. */
  resolveZipCounties?: (zip: string) => Promise<string[]>;
  /** Test seam: counties a city falls in. Defaults to `city_county_counts`. */
  resolveCityCounties?: (city: string) => Promise<string[]>;
}): Promise<PlaceSearchResult> {
  const limit = Math.min(
    Math.max(Math.floor(input.limit ?? SITUS_SEARCH_MAX_LIMIT), 1),
    SITUS_SEARCH_MAX_LIMIT,
  );
  // Written city-first ("Jarrell TX 76537 Williamson County 100 W FM 487") the query is rewritten to
  // street-first form once, so the locality parse, the street keys and the prefix fallbacks all agree.
  const query = canonicalizeCityFirstQuery(input.query);
  const locality = parsePlaceSearchLocality(query);
  // P-172 step 3: a BARE query (no city/state/ZIP parsed at all) cannot be
  // narrowed to one county and runs the full ladder across every store
  // county; measured live 2026-09-12, this is exactly the shape that raced
  // past the Property Explorer proxy's 5000ms abort and came back as a bare,
  // unlabelled 502 (see BARE_SITUS_SEARCH_BUDGET_MS). A locality-qualified
  // query keeps the caller's own budget (or the 20 s default) since it was
  // not the one timing out and MCP callers can wait longer.
  const budgetMs = hasPlaceSearchLocality(locality)
    ? (input.budgetMs ?? SITUS_SEARCH_BUDGET_MS)
    : Math.min(input.budgetMs ?? SITUS_SEARCH_BUDGET_MS, BARE_SITUS_SEARCH_BUDGET_MS);
  const started = Date.now();
  const remainingMs = () => Math.max(0, budgetMs - (Date.now() - started));
  let budgetExhausted = false;
  const onBudget = () => {
    budgetExhausted = true;
  };

  /**
   * S08 / P-205. Reached only when the ordinary search found nothing and
   * the budget was not the reason. The served-county registry (L07) plus local
   * ZIP/city→county tables decide the outcome; the remote geo coverage check is
   * not called on this path (slow remote calls must not masquerade as outages for
   * genuine no-matches).
   */
  const resolveCoverageMiss = async (): Promise<PlaceSearchResult> =>
    resolveLocalCoverageMiss({
      locality,
      database: input.database,
      resolveZipCounties: input.resolveZipCounties,
      resolveCityCounties: input.resolveCityCounties,
    });

  const finish = (rawHits: PlaceSearchHit[]): Promise<PlaceSearchResult> => {
    // Served-county gate (owner ruling 2026-12-19): a hit outside registry-`on` + the legacy set is
    // never handed back; when every hit is unserved the answer is the named county decline, before
    // any brief. Unreadable registry: unavailable, never hits.
    let hits = rawHits;
    if (rawHits.length > 0) {
      const snap = peekCoverageRegistry();
      if (coverageUnavailable(snap)) {
        return Promise.resolve({
          hits: [],
          missClass: "coverage_check_unavailable",
          coverageCheckUnavailableReason: snap.refusalReason ?? "county registry unreadable or empty",
          refusalCode: snap.refusalCode,
        });
      }
      const gated = partitionHitsToServed(rawHits, snap);
      hits = gated.served;
      if (hits.length === 0 && gated.firstUnserved) {
        return Promise.resolve({
          hits: [],
          missClass: "county_out_of_coverage",
          outOfCoverageCounty: {
            ...gated.firstUnserved,
            state: stateForCounty(gated.firstUnserved.countyFips, "TX"),
          },
        });
      }
    }
    if (hits.length > 0) return Promise.resolve({ hits });
    if (budgetExhausted) {
      return Promise.resolve({ hits: [], missClass: SITUS_SEARCH_BUDGET_ERROR });
    }
    return resolveCoverageMiss();
  };

  /**
   * P-107 / OPS-16 A-072. An explicit, recognised out-of-state token means
   * this query cannot resolve in a Texas-only store no matter what the DB
   * holds — fire the honest out-of-coverage miss BEFORE running a single
   * query, rather than letting it fall through the ordinary situs / prefix
   * / address-point ladder to an indistinguishable `no-hit`. This is the
   * exact collapse the card measured: `no-hit` reads as "this address does
   * not exist" whether the store looked, in coverage, and found nothing,
   * or never had any business looking in the first place. A query with no
   * parsed state, or an unrecognised two-letter token, is left alone and
   * still runs the ordinary search below (see isOutOfCoverageStateCode).
   */
  if (isOutOfCoverageStateCode(locality.state)) {
    return {
      hits: [],
      missClass: "out_of_coverage",
      outOfCoverageState: locality.state!,
    };
  }

  await warmCoverageRegistry();
  const registrySnap = peekCoverageRegistry();
  if (coverageUnavailable(registrySnap)) {
    return {
      hits: [],
      missClass: "coverage_check_unavailable",
      coverageCheckUnavailableReason:
        registrySnap.refusalReason ?? "county registry unreadable or empty",
      refusalCode: registrySnap.refusalCode,
    };
  }

  const keys = situsSearchStreetKeys(query);
  const situsHitsRaw =
    keys.length > 0
      ? await runBoundedSitusQuery(
          remainingMs(),
          input.database,
          (database) =>
            searchSitusByStreetKeys({
              keys,
              limit,
              locality: hasPlaceSearchLocality(locality) ? locality : undefined,
              database,
            }),
          [],
          onBudget,
        )
      : [];
  const needPrefixFallback =
    situsHitsRaw.length === 0 && !budgetExhausted;
  const prefixHits =
    needPrefixFallback && hasPlaceSearchLocality(locality)
      ? await runBoundedSitusQuery(
          remainingMs(),
          input.database,
          (database) =>
            searchSitusByPrefixWithLocality({
              query,
              limit,
              locality,
              database,
            }),
          [],
          onBudget,
        )
      : needPrefixFallback
        ? await runBoundedSitusQuery(
            remainingMs(),
            input.database,
            (database) => searchSitusByPrefix({ ...input, query, limit, database }),
            [],
            onBudget,
          )
        : [];
  // Burnet (2026-12-05): a comma-less address whose city cannot be told from its street
  // ("1504 Mountain Dew Horseshoe Bay TX") reads as no locality, or as the wrong split. Only when the
  // ordinary ladder found nothing, try every street/city split and keep a hit the store itself
  // confirms (the stored city equals the split's city, or is blank in a confirmed county) in a context
  // county. A query the ordinary parse anchored (comma, ZIP, or a state with a city) never gets here.
  let splitHits: SitusSearchHit[] = [];
  const unanchored = !locality.city || !(locality.state || locality.zip);
  if (
    situsHitsRaw.length === 0 &&
    prefixHits.length === 0 &&
    !budgetExhausted &&
    unanchored
  ) {
    for (const split of situsCitySplits(query)) {
      // The ordinary parse already tried the split it chose (its city, from the tail).
      if (locality.city && split.city === locality.city) continue;
      const found = await runBoundedSitusQuery(
        remainingMs(),
        input.database,
        (database) =>
          searchSitusByStreetKeys({
            keys: situsSearchStreetKeys(split.street),
            limit,
            locality: { city: split.city, state: split.state, zip: split.zip },
            database,
          }),
        [] as SitusSearchHit[],
        onBudget,
      );
      splitHits = found.filter((h) => addressSearchContextCounties().includes(h.countyFips));
      if (splitHits.length > 0) break;
    }
  }
  const situsHits = (
    situsHitsRaw.length > 0 ? situsHitsRaw : prefixHits.length > 0 ? prefixHits : splitHits
  ).map((h) => ({
    ...h,
    source: "parcel-situs" as const,
  }));

  const seenLookup = new Set(
    situsHits.map((h) => h.situsAddress.trim().toLowerCase()),
  );
  const remaining = Math.max(limit - situsHits.length, 0);
  const addressHits =
    remaining > 0 && !budgetExhausted
      ? await runBoundedSitusQuery(
          remainingMs(),
          input.database,
          (database) =>
            searchAddressPointsByPrefix({
              ...input,
              query,
              limit: remaining,
              locality: hasPlaceSearchLocality(locality) ? locality : undefined,
              database,
            }),
          [],
          onBudget,
        )
      : [];

  // P-175: the parcel-situs ladder found nothing at all (the CAD roll has
  // no house number for this address yet, e.g. a just-platted vacant lot),
  // so an address point's rooftop coordinate is worth binding by
  // containment. Bounded to the same remaining budget; a timeout or a
  // query error fails open to the unbound hit (today's behaviour), never
  // blocks the response.
  const boundAddressHits =
    situsHits.length === 0 && addressHits.length > 0 && !budgetExhausted
      ? await runBoundedSitusQuery(
          remainingMs(),
          input.database,
          async (database) =>
            Promise.all(
              addressHits.map((hit) =>
                bindAddressPointByContainment(hit, database),
              ),
            ),
          addressHits,
          onBudget,
        )
      : addressHits;

  const merged: PlaceSearchHit[] = [...situsHits];
  for (const hit of boundAddressHits) {
    const key = hit.situsAddress.trim().toLowerCase();
    if (seenLookup.has(key)) continue;
    seenLookup.add(key);
    merged.push(hit);
    if (merged.length >= limit) break;
  }
  return await finish(merged);
}

/**
 * Resolve an address to an authoritative rooftop across every store county.
 * Used when county routing from a fuzzy geocode would miss the correct table.
 */
export async function resolveRooftopAcrossCounties(input: {
  address: string;
  database?: TxgioAddressResolveDb;
}): Promise<(RooftopHit & { countyFips: string }) | null> {
  const keys = normalizeStreetLineCandidates(input.address);
  if (keys.length === 0) return null;
  const database = input.database ?? defaultDb;
  await warmAllTxParcelCountyModes();
  const fipsList = allStoreCounties().map((c) => c.fips);
  if (fipsList.length === 0) return null;

  const rows = (await database
    .select({
      countyFips: txgioAddress.countyFips,
      latitude: txgioAddress.latitude,
      longitude: txgioAddress.longitude,
    })
    .from(txgioAddress)
    .where(
      and(
        inArray(txgioAddress.countyFips, fipsList),
        inArray(normalizedColumnExpr("full_addr"), keys),
      ),
    )) as {
    countyFips: string | null;
    latitude: number;
    longitude: number;
  }[];

  if (rows.length === 0) return null;

  const distinct = new Map<
    string,
    { countyFips: string; latitude: number; longitude: number }
  >();
  for (const r of rows) {
    const fips = r.countyFips?.trim();
    if (!fips || !Number.isFinite(r.latitude) || !Number.isFinite(r.longitude)) {
      continue;
    }
    const k = `${r.latitude.toFixed(6)},${r.longitude.toFixed(6)}`;
    if (!distinct.has(k)) {
      distinct.set(k, {
        countyFips: fips,
        latitude: r.latitude,
        longitude: r.longitude,
      });
    }
  }
  if (distinct.size !== 1) return null;
  const point = [...distinct.values()][0]!;
  return {
    countyFips: point.countyFips,
    latitude: point.latitude,
    longitude: point.longitude,
    matchSource: "txgio-address",
  };
}

/** Exposed for unit tests. */
export const __internal = {
  normalizedColumnExpr,
  escapeIlikeLiteral,
  withSitusSearchBudget,
  isBudgetAbort,
  runBoundedSitusQuery,
};
