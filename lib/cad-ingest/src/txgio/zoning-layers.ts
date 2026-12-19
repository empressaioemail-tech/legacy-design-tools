/**
 * Per-city public zoning-GIS-layer registry for the parcel zoning stamp.
 *
 * The buildable-envelope route reads a parcel's zoning district off
 * `feature.properties.zoningCode` and maps it onto the jurisdiction's
 * setback-district row (districtMapping.ts). The StratMap land-parcel
 * program ships NO zoning, so store-backed parcels arrive zoning-null and
 * the district mapping degrades to the most-conservative fallback. This
 * registry maps a city to the public ArcGIS zoning polygon layer whose
 * district code is point-in-polygon'd onto each parcel at stamp time
 * (see `zoning-stamp.ts` + `zoning-cli.ts`).
 *
 * THE MATCH CONTRACT (why the RAW code is stamped, unmodified): the
 * envelope's `districtCode()` takes the LEADING whitespace token of a
 * setback row's `district_name` and normalizes it (upper, strip
 * non-alphanumeric); `mapDistrict()` matches the parcel's stamped code
 * (same normalization) against it. Georgetown's setback table
 * (`georgetown-tx.json`) uses `district_name` like "RS Residential
 * Single-Family" -> leading token "RS"; Georgetown's zoning GIS `ZONE`
 * field is "RS". So the RAW `ZONE` value stamped verbatim -> normalized
 * "RS" -> exact-matches the "RS ..." setback row. Verified live
 * 2026-07-20 for the rows that existed then (RE/RS/TF/TH/MF-1/MF-2/
 * CN/C-1/C-3/OF/IN); the 5 GIS-only codes (AG/BP/MH/MU-DT/PF) had no
 * setback row at that time and correctly hit the conservative fallback.
 * CORRECTED 2026-09-16 (P-258 lane-c): that verification list named RL as
 * covered, which was never true — Georgetown's single-family rows are
 * RE/RT/RS/RM and no row's leading token normalizes to "RL", so an
 * "RL"-stamped parcel correctly falls back. The rewrite's Section 4.02
 * Equivalency Table maps previous-UDC "RL Residential Low Density" onto
 * current-UDC "RT Residential Traditional", so RL land is covered only
 * through its successor's row. AG/MH/PF/MU-DT are now rowed (adopted
 * 2026-08-11, effective 2026-11-01 rewrite vintage, so they are NOT in
 * force on 2026-09-16); BP and RL remain genuine gaps. See
 * georgetown-tx.json's note for both. DO NOT transform the code before
 * stamping — the leading-token contract does the alignment.
 *
 * AMENDED 2026-09-17 (P-259): "do not transform the code" holds for every
 * layer that publishes a base code directly. A layer that publishes a
 * COMPOUND value (Austin's `ZONING_ZTYPE`: "SF-3-HD-NP", "CS-1-MU-V-NCCD-…")
 * sets `baseCodeParse`, and the transform is exactly ONE step — resolve the
 * longest known base district off the front against that city's own setback
 * vocabulary, discarding nothing (overlays, and any second `/`-joined
 * district, are carried on the parsed result rather than thrown away). The
 * stamped result is still a router-normalized district code, so the
 * leading-token contract above is what does the alignment; the parse only
 * decides WHICH district the layer is asserting for that polygon.
 *
 * The stamp is county-scoped (it updates `txgio_parcel` rows for one
 * county) but zoning is a CITY layer, so each config carries the county
 * whose parcels it stamps. A parcel centroid that falls in no zoning
 * polygon (outside the city, or an un-zoned area) is left NULL — honest
 * fallback, never a guessed district.
 */

import type { ZoningLayerConfig } from "./zoning-layers-types";
export type { ZoningLayerConfig } from "./zoning-layers-types";
export {
  AUSTIN_BASE_CODES,
  AUSTIN_INTERIM_QUALIFIERS,
  PLANNED_DEVELOPMENT_FLAGS,
  PLANNED_DEVELOPMENT_PATTERN,
} from "./zoning-layers-types";
export {
  clearZoningLayersRegistryForTests,
  getZoningLayersRegistry,
  installZoningLayersRegistry,
  isZoningLayersRegistryLoaded,
  getZoningSourceState,
  isZoningSourceUnavailableError,
  markZoningSourceUnavailable,
  ZONING_SOURCE_UNAVAILABLE_CODE,
  ZoningLayersNotLoadedError,
  ZoningSourceUnavailableError,
} from "./zoning-registry";
export type { ZoningSourceState } from "./zoning-registry";
export {
  bootZoningSource,
  loadApprovedZoningLayersFromFactory,
} from "./zoning-registry-boot";
import { getZoningLayersRegistry } from "./zoning-registry";
import {
  installZoningLayersRegistry as installRegistry,
} from "./zoning-registry";
import {
  registryFromApprovedZoningRows,
  type ZoningSourceRow,
} from "./zoning-source-read";

export type { ZoningSourceRow } from "./zoning-source-read";

/** Install approved `zoning_source` rows (tests + local boot without DB round-trip). */
export function installZoningLayersFromApprovedRows(
  rows: readonly ZoningSourceRow[],
): void {
  installRegistry(registryFromApprovedZoningRows(rows));
}

/**
 * Approved rows from factory `zoning_source`; populated at boot or in tests.
 * Replaces the deleted compile-time literal (L17).
 */
export const ZONING_LAYERS: Record<string, ZoningLayerConfig> = new Proxy(
  {} as Record<string, ZoningLayerConfig>,
  {
    get(_target, prop) {
      const reg = getZoningLayersRegistry();
      if (prop === "then") return undefined;
      if (typeof prop === "symbol") {
        if (prop === Symbol.toStringTag) return "Object";
        return (reg as Record<symbol, unknown>)[prop];
      }
      return reg[prop as keyof typeof reg];
    },
    ownKeys() {
      return Reflect.ownKeys(getZoningLayersRegistry());
    },
    getOwnPropertyDescriptor(_target, prop) {
      const reg = getZoningLayersRegistry();
      if (
        typeof prop === "string" &&
        Object.prototype.hasOwnProperty.call(reg, prop)
      ) {
        return {
          configurable: true,
          enumerable: true,
          value: reg[prop],
          writable: false,
        };
      }
      return undefined;
    },
  },
);

export function resolveZoningLayer(input: string): ZoningLayerConfig | undefined {
  const key = input.trim().toLowerCase();
  if (ZONING_LAYERS[key]) return ZONING_LAYERS[key];
  return Object.values(ZONING_LAYERS).find(
    (c) => c.cityName.toLowerCase() === key || c.countyFips === key,
  );
}

/**
 * The jurisdiction key a stamped value resolves to, read through this registry's
 * own `cityKey` field — so a value naming an ENTRY resolves to the jurisdiction
 * that entry declares, and every other value passes through unchanged.
 *
 * WHY THIS EXISTS (P-406, 2026-09-22). This map is keyed by ENTRY NAME; an
 * entry's `cityKey` is the jurisdiction that entry serves. For 23 of its 26
 * entries the two strings are identical, which makes the distinction invisible.
 * For the three entries that carry ONE city across SEVERAL counties it is not:
 *
 *     elgin-tx-travis      -> elgin-tx     (Elgin:  48021 Bastrop + 48453 Travis)
 *     austin-tx-williamson -> austin-tx    (Austin: 48453 Travis + 48491 Williamson
 *     austin-tx-hays       -> austin-tx             + 48209 Hays)
 *
 * A stamped value is *meant* to be a jurisdiction key, and `elgin-tx-travis`
 * exists precisely so the Travis Elgin cohort stamps `elgin-tx` (see that
 * entry's own comment). But the entry name is structurally indistinguishable
 * from a key to any consumer that only compares strings, both spellings resolve
 * in `ZONING_LAYERS` itself, and a writer that stamps the name instead of the
 * `cityKey` is accepted silently. Measured live on the serving path 2026-09-22:
 * the record cell for `48453:959606` (Elgin, Travis side) carries
 * `elgin-tx-travis`; `isElginCityJurisdiction` accepts only `elgin-tx` and
 * `elgin-development-code`; so the ratified Elgin development-code table was
 * never reached and the parcel refused `no-district` while PROD drew it R-3.
 *
 * A value that names no entry is returned unchanged — trimmed and lowercased,
 * which is the form every table key in this site is already in, and in its OWN
 * separator convention — so every single-county key, every table-owning key
 * (`elgin-development-code`, `bastrop-development-code`) and every
 * unregistered city passes through byte-identically. The lookup tries the
 * value's own form first and its hyphen form second, never the reverse, so the
 * hyphen fallback cannot re-spell a value that already named an entry; it only
 * reaches entry names written underscore-normalized (`elgin_tx_travis`), which
 * is the spelling `resolveZoningJurisdiction` normalizes away before returning
 * and no current writer emits, but which `readKey` on the record rail would
 * pass through untouched. Nothing is invented: null/blank in, null out.
 */
export function canonicalZoningJurisdictionKey(
  value: string | null | undefined,
): string | null {
  const key = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!key) return null;
  const entry = ZONING_LAYERS[key] ?? ZONING_LAYERS[key.replace(/_/g, "-")];
  if (!entry) return key;
  // Same separator convention back out: the two forms reach the same setback
  // table (`normalizeJurisdictionKey` hyphenates), and the derivation echoes
  // the key it refused on, so a key that is not a multi-county entry name
  // must not change spelling here.
  return key.includes("_") ? entry.cityKey.replace(/-/g, "_") : entry.cityKey;
}

/**
 * All wired cityKeys for a county FIPS. Always a Set — never assume one.
 * Empty set means no zoning layer is registered for that county.
 */
export function wiredZoningCityKeys(countyFips: string): Set<string> {
  const fips = countyFips.trim();
  return new Set(
    Object.values(ZONING_LAYERS)
      .filter((z) => z.countyFips === fips)
      .map((z) => z.cityKey),
  );
}

export interface ZoningJurisdictionParcel {
  /** Stamped cityKey from the PIP-matched layer (`austin-tx`). */
  zoningJurisdiction?: string | null;
  /** Optional situs city — FALLBACK only when stamped jurisdiction is null. */
  situsCity?: string | null;
  countyFips?: string | null;
}

/**
 * Resolve the zoning jurisdiction for ONE parcel.
 *
 * PIP membership is authoritative: when `zoning_jurisdiction` was stamped
 * from the matched city layer, return that cityKey. Unincorporated / no
 * match → null (honest fact, not a failure).
 *
 * `situs_city` is a FALLBACK tiebreaker only (rare overlapping-layer or
 * pre-migration rows). When used, the caller's `onSitusFallback` may log.
 * Returns hyphen cityKey form matching ZONING_LAYERS / setback tables.
 *
 * P-273. THE REGISTRY CHECK USED TO VALIDATE NOTHING:
 *
 *     if (stamped && ZONING_LAYERS[stamped]) return stamped;
 *     if (stamped) return stamped; // unknown-but-stamped key still wins over guess
 *
 * Both branches returned the same expression, so whenever `stamped` was
 * truthy one of them fired and the `ZONING_LAYERS[stamped]` test constrained
 * nothing. It read as a registry validation and was not one: a stamped key
 * nothing registered (a city whose layer was retired, a typo'd stamp, a
 * pre-registry row) was indistinguishable from one this build can route.
 *
 * The "unknown-but-stamped wins over guess" rule itself is RIGHT and is kept:
 * the stamp is point-in-polygon evidence that the parcel is in that city, and
 * dropping it to null would throw the evidence away and hand the parcel to
 * the situs guess. What was missing was the DISCLOSURE the registry check was
 * supposed to make. It is now made through `onUnregisteredStamp`, so the two
 * cases are tellable apart by the caller:
 *
 *   registered       -> return the key, no callback
 *   NOT registered   -> return the key, callback fires with the reason
 *
 * Verify by violation: `nowhere-tx` must fire the callback and `austin-tx`
 * (registered) must not.
 */
export function resolveZoningJurisdiction(
  parcel: ZoningJurisdictionParcel,
  opts?: {
    onSitusFallback?: (info: {
      cityKey: string;
      situsCity: string;
      countyFips: string;
    }) => void;
    /**
     * P-273. A stamped `zoning_jurisdiction` that `ZONING_LAYERS` does not
     * carry. The key is still returned (see above) — this reports the fact so
     * a run can count it instead of silently routing the parcel to no table.
     */
    onUnregisteredStamp?: (info: {
      cityKey: string;
      countyFips: string;
    }) => void;
  },
): string | null {
  const stamped = typeof parcel.zoningJurisdiction === "string"
    ? parcel.zoningJurisdiction.trim().toLowerCase().replace(/_/g, "-")
    : "";
  if (stamped && ZONING_LAYERS[stamped]) return stamped;
  if (stamped) {
    // P-273: the registry test above decides WHETHER this is reported. Before
    // this, nothing downstream could tell this case from a registered stamp.
    opts?.onUnregisteredStamp?.({
      cityKey: stamped,
      countyFips:
        typeof parcel.countyFips === "string" ? parcel.countyFips.trim() : "",
    });
    return stamped; // unknown-but-stamped key still wins over guess
  }

  const situs = typeof parcel.situsCity === "string"
    ? parcel.situsCity.trim()
    : "";
  const fips = typeof parcel.countyFips === "string"
    ? parcel.countyFips.trim()
    : "";
  if (!situs || !fips) return null;

  const wired = wiredZoningCityKeys(fips);
  if (wired.size === 0) return null;

  const situsNorm = situs.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (const cityKey of wired) {
    const layer = ZONING_LAYERS[cityKey];
    if (!layer) continue;
    const nameNorm = layer.cityName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (situsNorm === nameNorm || situsNorm.includes(nameNorm)) {
      opts?.onSitusFallback?.({
        cityKey,
        situsCity: situs,
        countyFips: fips,
      });
      return cityKey;
    }
  }
  return null;
}

/**
 * @deprecated Use {@link resolveZoningJurisdiction} (per-parcel) or
 * {@link wiredZoningCityKeys} (county Set). County-level "sole city" was
 * the wrong model — every county is multi-city; this always returns null.
 */
export function soleZoningJurisdictionKey(_countyFips: string): string | null {
  return null;
}
