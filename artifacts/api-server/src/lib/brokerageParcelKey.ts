/**
 * Universal parcel-key capture — provider-neutral join key (was 75i task 7,
 * Cotality-CLIP-canonical; widened when the Cotality OAuth rail went dark).
 *
 * Key precedence:
 *   1. Explicit CLIP paste — stays a bare CLIP key (legacy key space).
 *   2. Cotality CLIP resolution — attempted ONLY when property credentials
 *      are configured, bounded by a short timeout; failure falls through
 *      instead of failing capture (a dark vendor never breaks capture).
 *   3. County APN — `apn:<countyFips>:<apn>` from the public county
 *      appraisal-district point lookup (`brokerageParcelApn.ts`): live
 *      county ArcGIS for the #242 counties, the self-hosted TxGIO
 *      parcel geometry store for Hays/Comal (provider "txgio").
 *   4. Geo key — `geo:<lat-5dp>,<lng-5dp>`, always available once the
 *      input geocodes or carries coordinates.
 *
 * DEGRADATION IS DECLARED. When the county host fails (hangs, refuses, or is
 * being skipped by its circuit breaker) the capture does NOT silently become
 * a geo key with a null county: it answers within the short county budget,
 * resolves the county WITHOUT the host (our own TxGIO parcel store by
 * point-in-polygon, else the static county routing table) and returns
 * `degraded: { reason, host, ... }` so the caller can tell.
 *
 * Existing stored bare-CLIP keys remain valid; `parcelKeyKind` classifies
 * any stored key. Component fields (clip / apn / countyFips / lat / lng /
 * address) ride alongside the key so a later re-key or merge is possible.
 * County-GIS-derived keys carry provenance (provider, sourceUrl,
 * retrievedAt). Adapters are optional enrichment; the key primitive is
 * reusable (Mox).
 */

import {
  resolveCotalityClip,
  readCotalityAppCredentials,
  type CotalityClipContext,
} from "@workspace/adapters/national/cotalityClient";
import { geocodeAddress } from "@workspace/site-context/server";
import {
  resolveCountyApnByPoint,
  resolveCountyApnSource,
  countySourcesContainingPoint,
} from "./brokerageParcelApn";
import { HostUnavailableError } from "@workspace/adapters/hostBreaker";
import type { ParcelGeometryPointLookup } from "@workspace/adapters/types";
import { makeTxgioParcelPointLookup } from "./txgioParcelStore";

export type ParcelKeySource =
  | "address-geocode"
  | "clip-paste"
  | "coordinates"
  | "auto-detect";

export type ParcelKeyKind = "clip" | "apn" | "geo";

export interface ParcelKeyProvenance {
  provider: "cotality" | "county-gis" | "txgio" | "user-paste" | "geocode";
  sourceUrl: string | null;
  retrievedAt: string;
}

export interface ParcelKeyCaptureInput {
  address?: string | null;
  clip?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  city?: string | null;
  state?: string | null;
  source?: ParcelKeySource;
}

/**
 * Declared degradation on a parcel-key answer (additive: absent when the
 * county lookup ran normally).
 *   - COUNTY_HOST_UNAVAILABLE : the county host timed out, refused the
 *     connection, or was skipped because its breaker is open (`hostReason`
 *     says which).
 *   - COUNTY_LOOKUP_FAILED    : the host answered with an error (HTTP 5xx,
 *     ArcGIS error envelope, bad JSON).
 */
export interface ParcelKeyDegraded {
  reason: "COUNTY_HOST_UNAVAILABLE" | "COUNTY_LOOKUP_FAILED";
  /** Host that failed, e.g. `maps.co.bastrop.tx.us`; null when unknown. */
  host: string | null;
  /** For COUNTY_HOST_UNAVAILABLE: BREAKER_OPEN | TIMEOUT | CONNECT_FAILED. */
  hostReason: "BREAKER_OPEN" | "TIMEOUT" | "CONNECT_FAILED" | null;
  /** What the answer was built from instead. */
  fallback:
    | "txgio-store-apn"
    | "txgio-store-county"
    | "routing-table-county"
    | "none";
  message: string;
}

/** How `countyFips` was determined when it was not by the live county host. */
export type CountyResolvedBy =
  | "county-gis"
  | "txgio-store-pip"
  | "routing-table-estimate";

export interface ParcelKeyCaptureDeps {
  fetchImpl?: typeof fetch;
  parcelPointLookup?: ParcelGeometryPointLookup;
  /** Bound on our own store lookup (ms). Default 2500. */
  storeLookupTimeoutMs?: number;
}

export interface ParcelKeyCaptureResult {
  /** Canonical join key: bare CLIP, `apn:<fips>:<apn>`, or `geo:<lat>,<lng>`. */
  parcelKey: string;
  keyKind: ParcelKeyKind;
  /** Cotality CLIP when resolved (or pasted); null when the vendor is dark. */
  clip: string | null;
  /** County appraisal-district parcel id when resolved via county GIS. */
  apn: string | null;
  /** Five-digit county FIPS accompanying `apn`. */
  countyFips: string | null;
  source: ParcelKeySource;
  latitude: number;
  longitude: number;
  address: string | null;
  city: string | null;
  state: string | null;
  county: string | null;
  censusTractFips: string | null;
  provenance: ParcelKeyProvenance;
  /**
   * Present only when the county lookup failed or was skipped. Additive:
   * existing clients ignore it; new clients MUST read it before trusting
   * a null `apn`.
   */
  degraded?: ParcelKeyDegraded;
  /** Present when `countyFips` is set: which source decided the county. */
  countyResolvedBy?: CountyResolvedBy;
}

const CLIP_RE = /^\d{10,}$/;

/**
 * Upper bound on the CLIP resolution attempt. A dark or slow vendor must
 * not stall capture; on timeout the capture falls through to APN/geo.
 */
const CLIP_RESOLVE_TIMEOUT_MS = (() => {
  const raw = Number(process.env.PARCEL_KEY_CLIP_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 4000;
})();

export function formatApnParcelKey(countyFips: string, apn: string): string {
  return `apn:${countyFips}:${apn}`;
}

export function formatGeoParcelKey(latitude: number, longitude: number): string {
  return `geo:${latitude.toFixed(5)},${longitude.toFixed(5)}`;
}

/**
 * Classify a stored parcel key. Existing rows hold bare Cotality CLIPs
 * (10+ digits); those keys stay valid as-is. Unknown shapes classify as
 * null so callers can treat legacy oddities conservatively.
 */
export function parcelKeyKind(key: string): ParcelKeyKind | null {
  const k = key.trim();
  if (!k) return null;
  if (k.startsWith("apn:")) return "apn";
  if (k.startsWith("geo:")) return "geo";
  if (CLIP_RE.test(k)) return "clip";
  return null;
}

function censusTractFromClipContext(ctx: CotalityClipContext): string | null {
  const raw = (ctx.raw as Record<string, unknown> | undefined)?.censusTractFips;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/**
 * Attempt CLIP resolution without ever throwing. Returns null when the
 * vendor credentials are absent, the resolver fails, or it exceeds the
 * timeout — capture then falls through to the neutral key forms.
 */
async function tryResolveClip(args: {
  latitude: number;
  longitude: number;
  address: string | null;
  city: string | null;
  state: string | null;
}): Promise<CotalityClipContext | null> {
  if (!readCotalityAppCredentials("property")) return null;
  try {
    return await resolveCotalityClip({
      latitude: args.latitude,
      longitude: args.longitude,
      address: args.address,
      city: args.city,
      state: args.state,
      signal: AbortSignal.timeout(CLIP_RESOLVE_TIMEOUT_MS),
      adapterKeyForLog: "brokerage:parcel-key-capture",
    });
  } catch {
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([p.catch(() => null), timeout]).finally(() =>
    clearTimeout(timer),
  );
}

interface CountyWithoutHost {
  countyFips: string;
  countyName: string;
  countyResolvedBy: CountyResolvedBy;
  apn: { apn: string; sourceUrl: string } | null;
}

/**
 * Resolve the county (and an APN when our own store has the parcel) for a
 * point WITHOUT the county host. Candidates are every routed county whose
 * bbox contains the point (at most a handful, bounded); each is asked, in
 * parallel and under one timeout, whether our TxGIO store holds a parcel
 * polygon containing the point. Exactly one yes is authoritative. Otherwise
 * the county falls back to the static routing table (nearest centroid) and
 * is labelled an ESTIMATE; no APN is invented.
 */
async function resolveCountyWithoutHost(
  lat: number,
  lon: number,
  deps: ParcelKeyCaptureDeps,
): Promise<CountyWithoutHost | null> {
  const lookup = deps.parcelPointLookup ?? makeTxgioParcelPointLookup();
  const timeoutMs = deps.storeLookupTimeoutMs ?? 2500;
  const candidates = countySourcesContainingPoint(lat, lon).slice(0, 4);
  const hits = await Promise.all(
    candidates.map(async (c) => ({
      county: c,
      hit: await withTimeout(lookup(c.fips, lat, lon), timeoutMs),
    })),
  );
  const containing = hits.filter((h) => h.hit);
  if (containing.length === 1) {
    const { county, hit } = containing[0]!;
    return {
      countyFips: county.fips,
      countyName: county.name,
      countyResolvedBy: "txgio-store-pip",
      apn: hit ? { apn: hit.propId, sourceUrl: hit.sourceUrl || county.serviceUrl } : null,
    };
  }
  const routed = resolveCountyApnSource(lat, lon);
  if (!routed) return null;
  return {
    countyFips: routed.fips,
    countyName: routed.name,
    countyResolvedBy: "routing-table-estimate",
    apn: null,
  };
}

function describeDegradation(
  err: unknown,
  lat: number,
  lon: number,
): Pick<ParcelKeyDegraded, "reason" | "host" | "hostReason" | "message"> {
  if (err instanceof HostUnavailableError) {
    return {
      reason: "COUNTY_HOST_UNAVAILABLE",
      host: err.host,
      hostReason: err.reason,
      message: err.message,
    };
  }
  const county = resolveCountyApnSource(lat, lon);
  let host: string | null = null;
  try {
    host = county && county.lookup === "arcgis" ? new URL(county.serviceUrl).host : null;
  } catch {
    host = null;
  }
  return {
    reason: "COUNTY_LOOKUP_FAILED",
    host,
    hostReason: null,
    message: err instanceof Error ? err.message : String(err),
  };
}

export async function captureParcelKey(
  input: ParcelKeyCaptureInput,
  deps: ParcelKeyCaptureDeps = {},
): Promise<ParcelKeyCaptureResult> {
  const pastedClip = input.clip?.trim() ?? "";
  if (pastedClip && CLIP_RE.test(pastedClip)) {
    const lat = input.latitude ?? 0;
    const lon = input.longitude ?? 0;
    return {
      parcelKey: pastedClip,
      keyKind: "clip",
      clip: pastedClip,
      apn: null,
      countyFips: null,
      source: "clip-paste",
      latitude: Number.isFinite(lat) ? lat! : 0,
      longitude: Number.isFinite(lon) ? lon! : 0,
      address: input.address ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      county: null,
      censusTractFips: null,
      provenance: {
        provider: "user-paste",
        sourceUrl: null,
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  let lat = input.latitude ?? null;
  let lon = input.longitude ?? null;
  let address = input.address?.trim() ?? null;
  let city = input.city ?? null;
  let state = input.state ?? null;

  if ((!Number.isFinite(lat) || !Number.isFinite(lon)) && address) {
    const geo = await geocodeAddress(address);
    if (geo) {
      lat = geo.latitude;
      lon = geo.longitude;
      city = geo.jurisdictionCity ?? city;
      state = geo.jurisdictionState ?? state;
    }
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error("parcel_key_capture_requires_address_or_coordinates");
  }

  const source: ParcelKeySource =
    input.source ?? (address ? "address-geocode" : "coordinates");

  const base = {
    source,
    latitude: lat!,
    longitude: lon!,
    address,
    city,
    state,
  };

  // 1. Cotality CLIP — only when configured; never fails capture.
  const clipCtx = await tryResolveClip({
    latitude: lat!,
    longitude: lon!,
    address,
    city,
    state,
  });
  if (clipCtx) {
    return {
      ...base,
      parcelKey: clipCtx.clip,
      keyKind: "clip",
      clip: clipCtx.clip,
      apn: null,
      countyFips: null,
      county: clipCtx.county ?? null,
      censusTractFips: censusTractFromClipContext(clipCtx),
      provenance: {
        provider: "cotality",
        sourceUrl: null,
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  // 2. County-GIS APN — public-record neutral key.
  let degradedCause: ReturnType<typeof describeDegradation> | null = null;
  try {
    const apnHit = await resolveCountyApnByPoint({
      latitude: lat!,
      longitude: lon!,
      fetchImpl: deps.fetchImpl,
      // Store-backed counties (Hays/Comal): resolve against the
      // self-hosted TxGIO parcel geometry.
      parcelPointLookup: deps.parcelPointLookup ?? makeTxgioParcelPointLookup(),
    });
    if (apnHit) {
      return {
        ...base,
        parcelKey: formatApnParcelKey(apnHit.countyFips, apnHit.apn),
        keyKind: "apn",
        clip: null,
        apn: apnHit.apn,
        countyFips: apnHit.countyFips,
        county: apnHit.countyName,
        censusTractFips: null,
        countyResolvedBy: apnHit.provider === "txgio" ? "txgio-store-pip" : "county-gis",
        provenance: {
          provider: apnHit.provider,
          sourceUrl: apnHit.sourceUrl,
          retrievedAt: apnHit.retrievedAt,
        },
      };
    }
  } catch (err) {
    // County upstream failure — never silent: resolve without the host and
    // DECLARE the degradation on the answer.
    degradedCause = describeDegradation(err, lat!, lon!);
  }

  if (degradedCause) {
    let fb: CountyWithoutHost | null = null;
    try {
      fb = await resolveCountyWithoutHost(lat!, lon!, deps);
    } catch {
      fb = null;
    }
    const degraded = (
      fallback: ParcelKeyDegraded["fallback"],
    ): ParcelKeyDegraded => ({ ...degradedCause!, fallback });
    if (fb?.apn) {
      // Our own parcel store holds the parcel: a real APN, provenance
      // says "txgio" (self-hosted TxGIO/StratMap), NOT county GIS.
      return {
        ...base,
        parcelKey: formatApnParcelKey(fb.countyFips, fb.apn.apn),
        keyKind: "apn",
        clip: null,
        apn: fb.apn.apn,
        countyFips: fb.countyFips,
        county: fb.countyName,
        censusTractFips: null,
        countyResolvedBy: fb.countyResolvedBy,
        degraded: degraded("txgio-store-apn"),
        provenance: {
          provider: "txgio",
          sourceUrl: fb.apn.sourceUrl,
          retrievedAt: new Date().toISOString(),
        },
      };
    }
    return {
      ...base,
      parcelKey: formatGeoParcelKey(lat!, lon!),
      keyKind: "geo",
      clip: null,
      apn: null,
      countyFips: fb?.countyFips ?? null,
      county: fb?.countyName ?? null,
      censusTractFips: null,
      ...(fb ? { countyResolvedBy: fb.countyResolvedBy } : {}),
      degraded: degraded(
        !fb
          ? "none"
          : fb.countyResolvedBy === "txgio-store-pip"
            ? "txgio-store-county"
            : "routing-table-county",
      ),
      provenance: {
        provider: "geocode",
        sourceUrl: null,
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  // 3. Geo key — always available once coordinates exist.
  return {
    ...base,
    parcelKey: formatGeoParcelKey(lat!, lon!),
    keyKind: "geo",
    clip: null,
    apn: null,
    countyFips: null,
    county: null,
    censusTractFips: null,
    provenance: {
      provider: "geocode",
      sourceUrl: null,
      retrievedAt: new Date().toISOString(),
    },
  };
}

export function extractClipFromSiteContext(
  layers: Array<{ layerKind: string; status: string; payload?: Record<string, unknown> }>,
): string | null {
  for (const layer of layers) {
    if (layer.status !== "ok" || !layer.payload) continue;
    const clip = layer.payload.clip;
    if (typeof clip === "string" && clip.trim()) return clip.trim();
    const parcel = layer.payload.parcel as
      | { properties?: Record<string, unknown> }
      | undefined;
    const fromProps = parcel?.properties?.clip;
    if (typeof fromProps === "string" && fromProps.trim()) return fromProps.trim();
  }
  return null;
}
