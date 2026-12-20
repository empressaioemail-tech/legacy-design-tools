/**
 * Canonical parcel node identity (map 10x rebuild, Wave D1).
 *
 * `parcel_node_id = "{county_fips}:{normalizeCadPropId(prop_id)}"`
 *   e.g. "48021:47822"
 *
 * This is the ONE id the browse tile layer (parcels baked into PMTiles
 * from the self-hosted `txgio_parcel` store) and the live-detail layer
 * (fresh county-ArcGIS polygons) both stamp, so feature-state highlight
 * and click-to-resolve can key on the same value regardless of which
 * layer served the feature.
 *
 * Why county-qualified + CAD-normalized:
 *   - County FIPS makes it globally unique across Texas (raw appraisal
 *     prop ids collide across counties).
 *   - `normalizeCadPropId` (leading-zeros-stripped) is the SAME key the
 *     `cad:*` Brief adapters join `cad_property` on, so a parcel's node
 *     id lines up with its appraisal-roll row for free.
 *   - It survives geometry re-ingest, unlike the shapefile
 *     `feature_index`, which is assigned at load time.
 *
 * This module is intentionally dependency-free (no `@workspace/db`) so
 * BOTH api-server emit paths import ONE implementation:
 *   - `brokerageTxParcels.ts`  (live county-ArcGIS provider) is db-free
 *      by design and must stay that way.
 *   - `txgioParcelStore.ts`    (self-hosted store reader) is db-backed.
 *   - the future PMTiles bake job will import the same helper.
 *
 * `cadPropertyLookup.ts` re-exports `normalizeCadPropId` from here for
 * backward compatibility, so its existing import sites keep working.
 */

/**
 * Normalize an appraisal-district prop id to the `cad_property` store's
 * key form: leading zeros stripped from an all-digit id, left untouched
 * otherwise (non-numeric ids are kept verbatim). Mirrors
 * `@workspace/cad-ingest`'s `stripLeadingZeros`.
 */
export function normalizeCadPropId(propId: string): string {
  let t = propId.trim();
  // Numeric-column StratMap loads (Montgomery 48339 and six others) store "66064.00000000"; the canonical
  // id is "66064", as the factory mints it (txgio-prop-id.mjs: strip a trailing .0+ from a purely numeric
  // id). Only a purely numeric id with an all-zero fraction is touched.
  const suffixed = /^(\d+)\.0+$/.exec(t);
  if (suffixed) t = suffixed[1]!;
  if (!/^\d+$/.test(t)) return t;
  return t.replace(/^0+(?=\d)/, "");
}

/**
 * Whether a TxGIO `prop_id` names a real parcel key for containment bind
 * (mirrors `pe_pci_prop_id_chk`: blank and normalized `"0"` are not parcels).
 */
export function isStoreParcelPropId(propId: string | null | undefined): boolean {
  const raw = (propId ?? "").trim();
  if (!raw) return false;
  const normalized = normalizeCadPropId(raw);
  return normalized.length > 0 && normalized !== "0";
}

/**
 * Build the canonical `parcel_node_id` from a county FIPS and a RAW prop
 * id (each emit path passes the raw id it already has; normalization is
 * applied here so both paths produce identical ids for the same parcel).
 *
 * Honesty: returns `null` when either input is missing/empty (or the
 * county FIPS is not a plausible 5-digit code). A parcel with no prop id
 * cannot be node-identified and must NOT get a fabricated id — callers
 * omit `parcel_node_id` from the feature rather than stamp a guess.
 */
export function parcelNodeId(
  countyFips: string | null | undefined,
  propId: string | null | undefined,
): string | null {
  const fips = (countyFips ?? "").trim();
  const raw = (propId ?? "").trim();
  if (!fips || !raw) return null;
  const normalized = normalizeCadPropId(raw);
  if (!normalized) return null;
  return `${fips}:${normalized}`;
}

const PARCEL_NODE_ID_RE = /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Parse a canonical parcel node id into county FIPS + prop-id suffix. */
export function parseParcelNodeId(
  nodeId: string,
): { countyFips: string; propId: string } | null {
  const trimmed = nodeId.trim();
  if (!PARCEL_NODE_ID_RE.test(trimmed)) return null;
  const idx = trimmed.indexOf(":");
  return {
    countyFips: trimmed.slice(0, idx),
    propId: trimmed.slice(idx + 1),
  };
}

/** The zero-fraction suffix some StratMap counties carry on the stored `prop_id`. */
const STORED_PADDED_SUFFIX = ".00000000";

/**
 * The `txgio_parcel.prop_id` spellings one parcel identity can be stored
 * under. Montgomery (48339) loads its prop id as `"100000.00000000"` (the
 * StratMap DBF writes a float), while the canonical id every served surface
 * names it by is `48339:100000`. The identity fetch (`eq(prop_id, …)`) must
 * reach the row from EITHER spelling, so it asks for both. A bare integer
 * yields [integer, integer + suffix]; an id already carrying the suffix yields
 * [suffix form, integer]; anything else (non-numeric, a leading-zero county
 * id) is asked for as given. Order is stable; the first form is the one the
 * caller passed.
 */
export function storedPropIdForms(propId: string): string[] {
  const t = propId.trim();
  if (!t) return [];
  if (t.endsWith(STORED_PADDED_SUFFIX)) {
    const integerForm = t.slice(0, -STORED_PADDED_SUFFIX.length);
    return /^\d+$/.test(integerForm) ? [t, integerForm] : [t];
  }
  return /^\d+$/.test(t) ? [t, `${t}${STORED_PADDED_SUFFIX}`] : [t];
}
