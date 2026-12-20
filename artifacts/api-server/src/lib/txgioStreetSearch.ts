/**
 * Bare-street parcel set search. House-number prefix search stays on
 * situs-search. This path is the "everyone on Pine St" case.
 *
 * Locality or countyFips is required. An unbounded contains across the
 * store is the hang this refuse exists to prevent.
 *
 * Truncation is a field.
 */

import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { db as defaultDb, txgioParcel } from "@workspace/db";
import { parcelNodeId } from "./parcelNodeId";
import {
  buildNormalizedStreetSql,
  DIRECTIONAL_ABBR,
  STREET_TYPE_ABBR,
  localityFromStoredAddress,
  normalizeStreetLine,
  parsePlaceSearchLocality,
  placeSearchLocalityMatches,
  situsSearchBareStreetVariants,
  texasCountyFipsList,
  type PlaceSearchLocality,
} from "./txgioAddressNormalize";
import { formatTxgioDisplaySitus } from "./situsCompose";

export const STREET_SEARCH_CAP = 50;

export type StreetSearchHit = {
  parcelNodeId: string;
  situsAddress: string;
  countyFips: string;
};

export type StreetSearchOk = {
  hits: StreetSearchHit[];
  cap: number;
  received: number;
  truncated: boolean;
  /** exact = every hit is the queried street. fuzzy = name-fragment match. */
  match: "exact" | "fuzzy";
  /** Distinct streets present in the returned hits. Empty when there are no hits. */
  streets: string[];
  /** Present only when match is fuzzy. Names the silence this field exists to kill. */
  matchBasis?: "name-fragment";
};

export type StreetSearchRefuse = {
  refused: true;
  code: "bare_street_unbounded" | "bare_street_not_a_street" | "street_search_timeout";
  reason: string;
};

export type StreetSearchResult = StreetSearchOk | StreetSearchRefuse;

export type StreetSearchDb = Pick<
  NodePgDatabase<Record<string, unknown>>,
  "select"
>;

function escapeIlikeLiteral(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function normalizedColumnExpr(columnName: "situs_address") {
  return sql.raw(buildNormalizedStreetSql(columnName));
}

function spaceBoundedNeedles(variant: string) {
  const needle = escapeIlikeLiteral(variant);
  return [
    sql`${normalizedColumnExpr("situs_address")} ILIKE ${needle + "%"}`,
    sql`${normalizedColumnExpr("situs_address")} ILIKE ${"% " + needle + "%"}`,
    sql`${normalizedColumnExpr("situs_address")} ILIKE ${"% " + needle}`,
  ];
}

/**
 * A plain token every raw situs of this street must contain, for a cheap
 * prefilter ahead of the normalised-expression match. The match expression is
 * a 35-deep regexp_replace chain with leading-wildcard ILIKEs, so on its own it
 * walks every parcel row of the county evaluating the chain: Bastrop
 * ("Pine St", countyFips 48021) ran past the 8 s budget and refused
 * street_search_timeout. The normaliser only rewrites direction and street-type
 * words and strips periods, so the longest name token that is neither of those
 * survives verbatim in the raw text. Returns null when no such token exists
 * (then there is no prefilter, which is the old behaviour).
 */
export function streetNamePrefilterToken(variants: ReadonlyArray<string>): string | null {
  const name = variants[variants.length - 1];
  if (!name) return null;
  const reserved = new Set([
    ...Object.keys(DIRECTIONAL_ABBR),
    ...Object.values(DIRECTIONAL_ABBR),
    ...Object.keys(STREET_TYPE_ABBR),
    ...Object.values(STREET_TYPE_ABBR),
  ]);
  let best: string | null = null;
  for (const token of name.split(" ")) {
    if (!/^[A-Z0-9]{3,}$/.test(token) || reserved.has(token)) continue;
    if (best === null || token.length > best.length) best = token;
  }
  return best;
}

/** Street search answers or refuses within this budget (QA 2026-09-29, fix register C2). */
export const STREET_SEARCH_BUDGET_MS = 8000;
/** The indexed first pass gets at most this much of the budget. */
export const STREET_SEARCH_PHASE1_MS = 3000;

/** Counties a normalised city falls in, most parcels first, from the Factory's daily city_county_counts. */
async function countiesForCity(city: string): Promise<string[]> {
  try {
    const res = (await defaultDb.execute(
      sql`select county_fips from city_county_counts where city_normalised = ${city} order by parcel_count desc limit 3`,
    )) as unknown as { rows?: { county_fips: string }[] };
    // Was `/^d{5}$/` (a literal "ddddd" match -- never true for any real FIPS), which silently
    // emptied this function's result on EVERY call, re-opening the exact C2 unbounded-scan
    // timeout ("Water St, Bastrop") the city-counties narrowing was built to close, because the
    // caller's fallback to `texasCountyFipsList()` (all 254 counties) fired every time. Fixed to
    // the digit class; see test/txgioStreetSearch.test.ts's falsifier.
    return (res.rows ?? []).map((row) => row.county_fips).filter((f) => /^\d{5}$/.test(f));
  } catch {
    return [];
  }
}

/**
 * GATE 3 / ZIP-to-county ruling (operator, 2026-10-07): "The Census ZCTA-to-county
 * relationship file is the authority ... A split ZIP is never decided from the ZIP alone: the
 * address resolves to its parcel, and the parcel's county wins. The ZIP only narrows the
 * search; a split ZIP such as 78654 searches every county it touches."
 *
 * Every county the ZCTA overlaps AT ALL, from the Census relationship file
 * (`census_zcta_county_rel`, loaded by hauska-factory's `acquire-zcta-county.mjs`,
 * `source_vintage='2020'`) -- not truncated to a top-N like `countiesForCity`'s
 * parcel-count vote, because narrowing by an authoritative federal boundary file
 * is not the same risk as narrowing by our own sparse served rows (Phase 0 audit
 * section 3, P3: "ZIP-to-county is voted from our own sparse parcel rows: 53.6%
 * of 2,864 ZIPs were over-confident"). This function only NARROWS the candidate
 * counties scanned; each hit's actual county still comes from the parcel's own
 * `txgio_parcel.county_fips` row (below), never from this list.
 */
async function countiesForZip(zip: string): Promise<string[]> {
  try {
    const res = (await defaultDb.execute(
      sql`select county_fips from census_zcta_county_rel where zcta5 = ${zip}`,
    )) as unknown as { rows?: { county_fips: string }[] };
    return (res.rows ?? []).map((row) => row.county_fips).filter((f) => /^\d{5}$/.test(f));
  } catch {
    return [];
  }
}

function clampCap(raw: number | undefined): number {
  return Math.min(
    Math.max(Math.floor(raw ?? STREET_SEARCH_CAP), 1),
    STREET_SEARCH_CAP,
  );
}

export function sliceStreetHits(
  hits: StreetSearchHit[],
  cap: number,
): { hits: StreetSearchHit[]; truncated: boolean } {
  const truncated = hits.length > cap;
  return { hits: hits.slice(0, cap), truncated };
}

/** House-number-stripped street from a stored situs. Null if unparseable. */
export function streetNameFromSitus(situs: string): string | null {
  const line = normalizeStreetLine(situs);
  if (!line) return null;
  const tokens = line.split(" ").filter(Boolean);
  if (tokens.length < 2) return null;
  return tokens.slice(1).join(" ");
}

/**
 * Keep the broad PINE-token match. Declare it when the hits are not the
 * queried street. Falsifier: four fragment streets with match absent or exact.
 */
export function declareStreetMatch(
  hits: ReadonlyArray<StreetSearchHit>,
  query: string,
): Pick<StreetSearchOk, "match" | "streets" | "matchBasis"> {
  const variants = new Set(situsSearchBareStreetVariants(query));
  const streets: string[] = [];
  for (const hit of hits) {
    const name = streetNameFromSitus(hit.situsAddress);
    if (name && !streets.includes(name)) streets.push(name);
  }
  const exact =
    streets.length === 0 || streets.every((street) => variants.has(street));
  if (exact) return { match: "exact", streets };
  return { match: "fuzzy", streets, matchBasis: "name-fragment" };
}

export async function searchParcelsByBareStreet(input: {
  query: string;
  cap?: number;
  countyFips?: string;
  database?: StreetSearchDb;
  /** Test seam; defaults to city_county_counts. */
  resolveCityCounties?: (city: string) => Promise<string[]>;
  /** Test seam; defaults to census_zcta_county_rel. */
  resolveZipCounties?: (zip: string) => Promise<string[]>;
}): Promise<StreetSearchResult> {
  const variants = situsSearchBareStreetVariants(input.query);
  if (variants.length === 0) {
    return {
      refused: true,
      code: "bare_street_not_a_street",
      reason:
        "q is not a bare street. A house-number-prefixed query belongs on situs-search.",
    };
  }

  const locality = parsePlaceSearchLocality(input.query);
  const countyFips = input.countyFips?.trim() ?? "";
  const hasCounty = /^\d{5}$/.test(countyFips);
  const hasBound = Boolean(locality.city || locality.zip || hasCounty);
  if (!hasBound) {
    return {
      refused: true,
      code: "bare_street_unbounded",
      reason:
        "Bare street search requires a city, ZIP, or countyFips. Refusing an unbounded contains.",
    };
  }

  const cap = clampCap(input.cap);
  const database = input.database ?? defaultDb;
  const needleClauses = variants.flatMap(spaceBoundedNeedles);

  // A city with no county used to scan every Texas county with no index and
  // no time limit, so "Water St, Bastrop" timed out (fix register C2). Bound
  // the city to its counties first; keep the city filter when a county is given.
  const cityCounties =
    !hasCounty && locality.city ? await (input.resolveCityCounties ?? countiesForCity)(locality.city) : [];
  // ZIP-to-county ruling (2026-10-07): narrow by the Census ZCTA relationship file, never decide
  // from the ZIP alone. A split ZIP (78654: Burnet + Travis) searches every county it names here
  // -- the actual county served for each hit still comes from that parcel's own row below.
  const zipCounties =
    !hasCounty && locality.zip ? await (input.resolveZipCounties ?? countiesForZip)(locality.zip) : [];
  const countyScope: SQL[] = [];
  const localityFilters: SQL[] = [];
  if (hasCounty) {
    countyScope.push(eq(txgioParcel.countyFips, countyFips));
    localityFilters.push(...countyScope);
    if (locality.city) {
      localityFilters.push(sql`strpos(upper(${txgioParcel.situsAddress}), ${locality.city}) > 0`);
    }
  } else {
    // Combine city and ZIP narrowing (either source that resolved counties bounds the scan;
    // when both resolve, search every county either one names -- a narrower intersection could
    // wrongly exclude a real county if the two sources disagree at the margin, and the ruling's
    // own words are "the ZIP only narrows the search", not "the ZIP and the city must agree on
    // the search"). Only when NEITHER resolves anything does this fall back to all 254 Texas
    // counties, same as before this change.
    const candidateCounties = Array.from(new Set([...cityCounties, ...zipCounties]));
    // Phase 1 (indexed) keeps only a county bound that was actually resolved; the
    // all-254-county fallback is for the complete scan alone.
    if (candidateCounties.length > 0) {
      countyScope.push(inArray(txgioParcel.countyFips, candidateCounties));
    }
    localityFilters.push(
      inArray(txgioParcel.countyFips, candidateCounties.length > 0 ? candidateCounties : texasCountyFipsList()),
    );
    if (locality.zip) {
      localityFilters.push(
        sql`${txgioParcel.situsAddress} ~ ${`\\m${locality.zip}\\M`}`,
      );
    }
    if (locality.city) {
      localityFilters.push(
        sql`strpos(upper(${txgioParcel.situsAddress}), ${locality.city}) > 0`,
      );
    }
  }

  const prefilterToken = streetNamePrefilterToken(variants);
  const prefilter = prefilterToken
    ? [
        sql`replace(upper(${txgioParcel.situsAddress}), '.', '') like ${"%" + escapeIlikeLiteral(prefilterToken) + "%"}`,
      ]
    : [];

  type ScanRow = {
    countyFips: string | null;
    propId: string | null;
    situsAddress: string | null;
    situsCity: string | null;
    situsState: string | null;
    situsZip: string | null;
  };
  const timedOut = Symbol("timeout");
  const startedAt = Date.now();
  const budgetLeft = () => STREET_SEARCH_BUDGET_MS - (Date.now() - startedAt);

  /**
   * One bounded scan. The race alone only stops WAITING; the statement kept
   * running on the pool connection (a county-wide regexp chain), so a slow street
   * piled up work behind it. When the handle can open a transaction, the
   * statement_timeout is set server-side so the database cancels the scan too.
   */
  const scan = async (
    filters: ReadonlyArray<SQL>,
    ms: number,
  ): Promise<ScanRow[] | typeof timedOut> => {
    const build = (handle: StreetSearchDb) =>
      handle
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
            ...prefilter,
            needleClauses.length === 1 ? needleClauses[0]! : or(...needleClauses),
            ...filters,
          ),
        )
        // Over-fetch: several tile rows can belong to one parcel, so a cap+1 limit
        // before de-duplication under-filled the set and misreported truncation.
        .limit((cap + 1) * 4) as unknown as Promise<ScanRow[]>;
    const txCapable = database as unknown as {
      transaction?: <T>(fn: (tx: StreetSearchDb & { execute: (q: SQL) => Promise<unknown> }) => Promise<T>) => Promise<T>;
    };
    const run: Promise<ScanRow[]> =
      typeof txCapable.transaction === "function"
        ? txCapable.transaction(async (tx) => {
            await tx.execute(sql`select set_config('statement_timeout', ${String(Math.max(ms, 1))}, true)`);
            return build(tx);
          })
        : build(database);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run,
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), ms);
        }),
      ]);
    } catch (err) {
      // 57014 = query_canceled: the server-side statement_timeout fired.
      if ((err as { code?: string } | null)?.code === "57014") return timedOut;
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const toHits = (rows: ScanRow[]): Map<string, StreetSearchHit> => {
    // The queried street first, then fragment matches (WATER ST before COOL WATER DR).
    const primary = variants[0]!;
    const ranked = [...rows].sort((a, b) => {
      const rank = (situs: string | null) => (situs && streetNameFromSitus(situs) === primary ? 0 : 1);
      return rank(a.situsAddress) - rank(b.situsAddress);
    });
    const byParcel = new Map<string, StreetSearchHit>();
    for (const r of ranked) {
      const fips = r.countyFips?.trim();
      const propId = r.propId?.trim();
      const rawSitus = r.situsAddress?.trim();
      if (!fips || !propId || !rawSitus) continue;
      if (
        (locality.city || locality.zip) &&
        !placeSearchLocalityMatches(localityFromStoredAddress(rawSitus), locality)
      ) {
        continue;
      }
      const situs =
        formatTxgioDisplaySitus({
          situsAddress: rawSitus,
          situsCity: r.situsCity,
          situsState: r.situsState,
          situsZip: r.situsZip,
        }) ?? rawSitus;
      const nodeId = parcelNodeId(fips, propId);
      if (!nodeId) continue;
      if (!byParcel.has(nodeId)) {
        byParcel.set(nodeId, { parcelNodeId: nodeId, situsAddress: situs, countyFips: fips });
      }
    }
    return byParcel;
  };

  // PHASE 1: ride the situs_city / situs_zip indexes (migration 0108). Those
  // columns are about 40 percent NULL, so this can MISS a parcel; it is only the
  // fast first answer. A city with no county in city_county_counts used to fall
  // through to all 254 counties and an unindexed scan of ~15M rows, which is how
  // "Town Center Blvd, Jarrell" (Williamson) timed out.
  let byParcel = new Map<string, StreetSearchHit>();
  if (locality.city || locality.zip) {
    const indexed: SQL[] = [...countyScope];
    if (locality.city) {
      indexed.push(sql`upper(${txgioParcel.situsCity}) = ${locality.city}`);
    }
    if (locality.zip) {
      indexed.push(sql`${txgioParcel.situsZip} = ${locality.zip}`);
    }
    const first = await scan(indexed, Math.min(STREET_SEARCH_PHASE1_MS, budgetLeft()));
    if (first !== timedOut) byParcel = toHits(first);
  }

  // PHASE 2: only when the indexed pass found nothing. Complete (matches a NULL
  // situs_city) but slow, so it runs on whatever budget is left.
  if (byParcel.size === 0) {
    const second = await scan(localityFilters, Math.max(budgetLeft(), 1000));
    if (second === timedOut) {
      return {
        refused: true,
        code: "street_search_timeout",
        reason: "The street search did not finish in time. Add a ZIP or a county to narrow it.",
      };
    }
    byParcel = toHits(second);
  }

  const { hits, truncated } = sliceStreetHits(
    [...byParcel.values()],
    cap,
  );
  return {
    hits,
    cap,
    received: hits.length,
    truncated,
    ...declareStreetMatch(hits, input.query),
  };
}

export type { PlaceSearchLocality };
