/**
 * Thin helper around ArcGIS REST `query` endpoints. Most of the
 * adapters in this sprint hit ArcGIS Feature/Map services because that
 * is what UGRC, INSIDE Idaho, Grand County GIS, Lemhi County GIS, and
 * TCEQ all expose. The shape is consistent enough that one helper
 * covers the common case ("hit a layer with a point and get the
 * intersecting feature attributes back").
 *
 * The helper deliberately:
 *   - takes an injected `fetch` so unit tests can stub the network;
 *   - validates the JSON envelope and surfaces ArcGIS's in-band error
 *     object as a typed throw rather than letting it round-trip as a
 *     "successful" empty response;
 *   - normalizes the resulting feature list to a small subset
 *     (`attributes` + `geometry`) so adapters don't depend on the full
 *     ArcGIS schema;
 *   - retries transient upstream failures (HTTP 408/429/5xx, network
 *     resets) via {@link fetchWithRetry} so a single ArcGIS hiccup
 *     doesn't paint the row red.
 *
 * It does NOT handle paginated responses (the `exceededTransferLimit`
 * flag) — every adapter in this sprint queries by point intersection,
 * which returns at most a handful of rows.
 */

import { AdapterRunError } from "./types";
import { fetchWithRetry } from "./retry";
import { withHostGuard, type HostBreaker } from "./hostBreaker";

/**
 * Opt-in bound for a point query against a host that may stop answering:
 * one wall-clock budget for ALL attempts plus a per-host circuit breaker.
 * See `hostBreaker.ts`. When omitted the helper behaves exactly as before.
 */
export interface ArcGisHostGuard {
  breaker: HostBreaker;
  /** Total wall-clock budget (ms) across every attempt. */
  budgetMs: number;
  /** Attempts inside the budget. Default 2. */
  maxAttempts?: number;
}

/** Minimal GeoJSON FeatureCollection for ArcGIS `f=geojson` responses. */
export type ArcGisGeoJsonFeatureCollection = {
  type: "FeatureCollection";
  features: unknown[];
};

/**
 * Identifying User-Agent the helper sends on every request. See the
 * docstring above the `headers:` block in `arcgisPointQuery` for why
 * — Apache front doors on several of our upstream hosts 406 requests
 * with a missing/unrecognized UA.
 */
const ARC_GIS_USER_AGENT =
  "smartcity-plan-review/1.0 (+https://cortex.empressa.io)";

/** WGS84 bounding box for envelope queries (west/south/east/north). */
export interface ArcGisEnvelopeBbox {
  westLng: number;
  southLat: number;
  eastLng: number;
  northLat: number;
}

export interface ArcGisEnvelopeQueryInput {
  serviceUrl: string;
  bbox: ArcGisEnvelopeBbox;
  /** Comma-separated attribute list ("*" for everything). */
  outFields?: string;
  /** Max features per upstream page (ArcGIS `resultRecordCount`). */
  pageSize?: number;
  /** Spatial reference of the input envelope. Defaults to WGS84 (4326). */
  inSpatialReference?: number;
  /** Output spatial reference for returned geometries. Defaults to WGS84 (4326). */
  outSpatialReference?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Bounded wait + circuit breaker; the budget covers ALL pages. Optional. */
  hostGuard?: ArcGisHostGuard;
  upstreamLabel?: string;
}

export interface ArcGisPointQueryInput {
  serviceUrl: string;
  latitude: number;
  longitude: number;
  /** Comma-separated attribute list ("*" for everything). */
  outFields?: string;
  /** When true, include feature geometries in the response. */
  returnGeometry?: boolean;
  /**
   * Cap the returned features (ArcGIS `resultRecordCount`). Used by the
   * point-containment probe (P-373), which only asks "any feature here?".
   */
  resultRecordCount?: number;
  /** Spatial reference of the input point. Defaults to WGS84 (4326). */
  inSpatialReference?: number;
  /** Output spatial reference for returned geometries. Defaults to WGS84 (4326). */
  outSpatialReference?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Bounded wait + circuit breaker for hosts that can hang. Optional. */
  hostGuard?: ArcGisHostGuard;
  /**
   * Friendly upstream label used in retry / failure messages — e.g.
   * "FEMA NFHL" or "Grand County, UT GIS parcels". Defaults to
   * "ArcGIS" so legacy callers keep the historical wording.
   */
  upstreamLabel?: string;
}

export interface ArcGisFeature {
  attributes: Record<string, unknown>;
  geometry?: Record<string, unknown> | null;
}

export interface ArcGisQueryResult {
  features: ArcGisFeature[];
  /** Effective field types as ArcGIS reports them; useful for debugging. */
  fields?: ReadonlyArray<{ name: string; type: string }>;
  /** Raw envelope for debugging — adapters should not depend on this. */
  raw: unknown;
}

const POINT_QUERY_HEADERS = {
  "User-Agent": ARC_GIS_USER_AGENT,
  Accept: "application/json, */*;q=0.1",
};

/** fetchWithRetry for the point queries, optionally under a host guard. */
function pointFetch(
  url: string,
  input: ArcGisPointQueryInput,
  label: string,
): ReturnType<typeof fetchWithRetry> {
  const run = (fetchImpl: typeof fetch | undefined, signal: AbortSignal | undefined, maxAttempts?: number) =>
    fetchWithRetry(
      url,
      { signal, headers: POINT_QUERY_HEADERS },
      {
        fetchImpl,
        signal,
        upstreamLabel: label,
        captureThrowsAsResult: true,
        ...(maxAttempts ? { maxAttempts } : {}),
      },
    );
  const guard = input.hostGuard;
  if (!guard) return run(input.fetchImpl, input.signal);
  return withHostGuard({
    url,
    breaker: guard.breaker,
    budgetMs: guard.budgetMs,
    fetchImpl: input.fetchImpl,
    signal: input.signal,
    work: async (b) => {
      const out = await run(b.fetchImpl, b.signal, guard.maxAttempts ?? 2);
      // A synthesized 599 means the fetch threw (connect failure): count it.
      if (out.throwExcerpt) {
        throw new AdapterRunError("network-error", out.throwExcerpt);
      }
      return out;
    },
  });
}

/**
 * Query an ArcGIS service layer for features intersecting the given
 * point. Throws an {@link AdapterRunError} on any deterministic upstream
 * failure (HTTP non-2xx after retries, ArcGIS error envelope, malformed
 * JSON).
 */
export async function arcgisPointQuery(
  input: ArcGisPointQueryInput,
): Promise<ArcGisQueryResult> {
  const sr = input.inSpatialReference ?? 4326;
  const outSr = input.outSpatialReference ?? 4326;
  const label = input.upstreamLabel ?? "ArcGIS";
  const url = new URL(`${input.serviceUrl.replace(/\/$/, "")}/query`);
  url.searchParams.set("f", "json");
  url.searchParams.set(
    "geometry",
    JSON.stringify({
      x: input.longitude,
      y: input.latitude,
      spatialReference: { wkid: sr },
    }),
  );
  url.searchParams.set("geometryType", "esriGeometryPoint");
  url.searchParams.set("inSR", String(sr));
  url.searchParams.set("outSR", String(outSr));
  url.searchParams.set("spatialRel", "esriSpatialRelIntersects");
  url.searchParams.set("outFields", input.outFields ?? "*");
  url.searchParams.set(
    "returnGeometry",
    input.returnGeometry ? "true" : "false",
  );
  if (input.resultRecordCount !== undefined) {
    url.searchParams.set("resultRecordCount", String(input.resultRecordCount));
  }

  const {
    response: res,
    attempts,
    bodyExcerpt,
    throwExcerpt,
  } = await pointFetch(url.toString(), input, label);
  if (!res.ok) {
    if (throwExcerpt) {
      // The request never got a response back — DNS resolution, TLS
      // handshake, connection establishment, or stream read failed
      // before the upstream's HTTP layer answered. `throwExcerpt`
      // names the underlying network failure mode (e.g. `ENOTFOUND
      // getaddrinfo gis.grandcountyutah.net`) so the operator can
      // choose the mitigation off the pill alone.
      throw new AdapterRunError(
        "network-error",
        `${label} did not get a response after ${attempts} attempt${attempts === 1 ? "" : "s"}. Network error: ${throwExcerpt}. Use Force refresh to retry.`,
      );
    }
    // QA-22 reopen: append the upstream body excerpt so the layer-
    // failure pill carries the ArcGIS error envelope's `message`
    // (or a Cloudflare interstitial / maintenance-window banner /
    // empty body) — operators don't need Cloud Run access to choose
    // between schema-drift and transient-blip diagnoses.
    const suffix = bodyExcerpt ? ` Upstream response: ${bodyExcerpt}` : "";
    throw new AdapterRunError(
      "upstream-error",
      `${label} responded with HTTP ${res.status} after ${attempts} attempt${attempts === 1 ? "" : "s"}.${suffix} Use Force refresh to retry.`,
    );
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    throw new AdapterRunError(
      "parse-error",
      `${label} response was not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!json || typeof json !== "object") {
    throw new AdapterRunError(
      "parse-error",
      `${label} response was not a JSON object`,
    );
  }
  // ArcGIS surfaces in-band errors as `{ error: { code, message } }`
  // with HTTP 200. Translate to an upstream-error so the adapter
  // fails deterministically.
  const errorEnv = (json as { error?: { code?: number; message?: string } })
    .error;
  if (errorEnv) {
    throw new AdapterRunError(
      "upstream-error",
      `${label} error ${errorEnv.code ?? "?"}: ${errorEnv.message ?? "unknown"}`,
    );
  }

  const featuresRaw = (json as { features?: unknown }).features;
  if (!Array.isArray(featuresRaw)) {
    throw new AdapterRunError(
      "parse-error",
      `${label} response missing \`features\` array`,
    );
  }
  const features: ArcGisFeature[] = featuresRaw.map((f) => {
    const feat = f as { attributes?: unknown; geometry?: unknown };
    return {
      attributes:
        feat.attributes && typeof feat.attributes === "object"
          ? (feat.attributes as Record<string, unknown>)
          : {},
      geometry:
        feat.geometry && typeof feat.geometry === "object"
          ? (feat.geometry as Record<string, unknown>)
          : null,
    };
  });
  const fieldsRaw = (json as { fields?: unknown }).fields;
  const fields = Array.isArray(fieldsRaw)
    ? (fieldsRaw as ReadonlyArray<{ name: string; type: string }>)
    : undefined;
  return { features, fields, raw: json };
}

/** Point-intersect query returning a GeoJSON FeatureCollection (`f=geojson`). */
export async function arcgisPointQueryGeoJson(
  input: ArcGisPointQueryInput,
): Promise<ArcGisGeoJsonFeatureCollection> {
  const sr = input.inSpatialReference ?? 4326;
  const outSr = input.outSpatialReference ?? 4326;
  const label = input.upstreamLabel ?? "ArcGIS";
  const url = new URL(`${input.serviceUrl.replace(/\/$/, "")}/query`);
  url.searchParams.set("f", "geojson");
  url.searchParams.set(
    "geometry",
    JSON.stringify({
      x: input.longitude,
      y: input.latitude,
      spatialReference: { wkid: sr },
    }),
  );
  url.searchParams.set("geometryType", "esriGeometryPoint");
  url.searchParams.set("inSR", String(sr));
  url.searchParams.set("outSR", String(outSr));
  url.searchParams.set("spatialRel", "esriSpatialRelIntersects");
  url.searchParams.set("outFields", input.outFields ?? "*");
  url.searchParams.set("returnGeometry", "true");

  const {
    response: res,
    attempts,
    bodyExcerpt,
    throwExcerpt,
  } = await pointFetch(url.toString(), input, label);
  if (!res.ok) {
    if (throwExcerpt) {
      throw new AdapterRunError(
        "network-error",
        `${label} did not get a response after ${attempts} attempt${attempts === 1 ? "" : "s"}. Network error: ${throwExcerpt}. Use Force refresh to retry.`,
      );
    }
    const suffix = bodyExcerpt ? ` Upstream response: ${bodyExcerpt}` : "";
    throw new AdapterRunError(
      "upstream-error",
      `${label} responded with HTTP ${res.status} after ${attempts} attempt${attempts === 1 ? "" : "s"}.${suffix} Use Force refresh to retry.`,
    );
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    throw new AdapterRunError(
      "parse-error",
      `${label} GeoJSON response was not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!json || typeof json !== "object") {
    throw new AdapterRunError(
      "parse-error",
      `${label} GeoJSON response was not a JSON object`,
    );
  }
  const errorEnv = (json as { error?: { code?: number; message?: string } })
    .error;
  if (errorEnv) {
    throw new AdapterRunError(
      "upstream-error",
      `${label} error ${errorEnv.code ?? "?"}: ${errorEnv.message ?? "unknown"}`,
    );
  }
  const fc = json as ArcGisGeoJsonFeatureCollection;
  if (fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) {
    throw new AdapterRunError(
      "parse-error",
      `${label} GeoJSON response missing FeatureCollection.features`,
    );
  }
  return fc;
}

export interface ArcGisWhereQueryInput {
  serviceUrl: string;
  /**
   * ArcGIS `where` clause over the layer's OWN field names, e.g.
   * `Prop_ID=40428`. Callers own the field spelling (and its literal
   * type) — this helper only transports it.
   */
  where: string;
  /** Comma-separated attribute list ("*" for everything). */
  outFields?: string;
  /** When true, include feature geometries in the response. Default true. */
  returnGeometry?: boolean;
  /** A hard cap on returned features (ArcGIS `resultRecordCount`). */
  resultRecordCount?: number;
  /** Output spatial reference for returned geometries. Defaults to WGS84 (4326). */
  outSpatialReference?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  upstreamLabel?: string;
}

/**
 * Attribute-`where` query returning a GeoJSON FeatureCollection
 * (`f=geojson`) — the read that resolves a parcel by its OWN
 * appraisal-district identifier instead of by a point.
 *
 * P-373: a point that pin-queries a neighbour (or a county whose store
 * carries no geometry) must not be the only way to reach a parcel the
 * record already identifies. Never paginated: an identifier matches one
 * parcel, and a caller that needs to cap asks for `resultRecordCount`.
 */
export async function arcgisWhereQueryGeoJson(
  input: ArcGisWhereQueryInput,
): Promise<ArcGisGeoJsonFeatureCollection> {
  const outSr = input.outSpatialReference ?? 4326;
  const label = input.upstreamLabel ?? "ArcGIS";
  const url = new URL(`${input.serviceUrl.replace(/\/$/, "")}/query`);
  url.searchParams.set("f", "geojson");
  url.searchParams.set("where", input.where);
  url.searchParams.set("outSR", String(outSr));
  url.searchParams.set("outFields", input.outFields ?? "*");
  url.searchParams.set(
    "returnGeometry",
    input.returnGeometry === false ? "false" : "true",
  );
  if (input.resultRecordCount !== undefined) {
    url.searchParams.set("resultRecordCount", String(input.resultRecordCount));
  }

  const {
    response: res,
    attempts,
    bodyExcerpt,
    throwExcerpt,
  } = await fetchWithRetry(
    url.toString(),
    {
      signal: input.signal,
      headers: {
        "User-Agent": ARC_GIS_USER_AGENT,
        Accept: "application/json, */*;q=0.1",
      },
    },
    {
      fetchImpl: input.fetchImpl,
      signal: input.signal,
      upstreamLabel: label,
      captureThrowsAsResult: true,
    },
  );
  if (!res.ok) {
    if (throwExcerpt) {
      throw new AdapterRunError(
        "network-error",
        `${label} did not get a response after ${attempts} attempt${attempts === 1 ? "" : "s"}. Network error: ${throwExcerpt}. Use Force refresh to retry.`,
      );
    }
    const suffix = bodyExcerpt ? ` Upstream response: ${bodyExcerpt}` : "";
    throw new AdapterRunError(
      "upstream-error",
      `${label} responded with HTTP ${res.status} after ${attempts} attempt${attempts === 1 ? "" : "s"}.${suffix} Use Force refresh to retry.`,
    );
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    throw new AdapterRunError(
      "parse-error",
      `${label} GeoJSON response was not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!json || typeof json !== "object") {
    throw new AdapterRunError(
      "parse-error",
      `${label} GeoJSON response was not a JSON object`,
    );
  }
  const errorEnv = (json as { error?: { code?: number; message?: string } })
    .error;
  if (errorEnv) {
    throw new AdapterRunError(
      "upstream-error",
      `${label} error ${errorEnv.code ?? "?"}: ${errorEnv.message ?? "unknown"}`,
    );
  }
  const fc = json as ArcGisGeoJsonFeatureCollection;
  if (fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) {
    throw new AdapterRunError(
      "parse-error",
      `${label} GeoJSON response missing FeatureCollection.features`,
    );
  }
  return fc;
}

const DEFAULT_ENVELOPE_PAGE_SIZE = 500;

/**
 * Envelope-intersect query returning a GeoJSON FeatureCollection (`f=geojson`).
 * Paginates through ArcGIS `exceededTransferLimit` until the viewport is
 * exhausted or `maxPages` is reached (default 4 → up to 2000 features).
 */
export async function arcgisEnvelopeQueryGeoJson(
  input: ArcGisEnvelopeQueryInput,
): Promise<ArcGisGeoJsonFeatureCollection & { truncated?: boolean }> {
  if (input.hostGuard) {
    const guard = input.hostGuard;
    return withHostGuard({
      url: input.serviceUrl,
      breaker: guard.breaker,
      budgetMs: guard.budgetMs,
      fetchImpl: input.fetchImpl,
      signal: input.signal,
      work: (b) =>
        arcgisEnvelopeQueryGeoJson({
          ...input,
          hostGuard: undefined,
          fetchImpl: b.fetchImpl,
          signal: b.signal,
        }),
    });
  }
  const sr = input.inSpatialReference ?? 4326;
  const outSr = input.outSpatialReference ?? 4326;
  const label = input.upstreamLabel ?? "ArcGIS";
  const pageSize = input.pageSize ?? DEFAULT_ENVELOPE_PAGE_SIZE;
  const maxPages = 4;
  const merged: unknown[] = [];
  let truncated = false;

  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    const url = new URL(`${input.serviceUrl.replace(/\/$/, "")}/query`);
    url.searchParams.set("f", "geojson");
    url.searchParams.set(
      "geometry",
      JSON.stringify({
        xmin: input.bbox.westLng,
        ymin: input.bbox.southLat,
        xmax: input.bbox.eastLng,
        ymax: input.bbox.northLat,
        spatialReference: { wkid: sr },
      }),
    );
    url.searchParams.set("geometryType", "esriGeometryEnvelope");
    url.searchParams.set("inSR", String(sr));
    url.searchParams.set("outSR", String(outSr));
    url.searchParams.set("spatialRel", "esriSpatialRelIntersects");
    url.searchParams.set("outFields", input.outFields ?? "*");
    url.searchParams.set("returnGeometry", "true");
    url.searchParams.set("resultOffset", String(offset));
    url.searchParams.set("resultRecordCount", String(pageSize));

    const {
      response: res,
      attempts,
      bodyExcerpt,
      throwExcerpt,
    } = await fetchWithRetry(
      url.toString(),
      {
        signal: input.signal,
        headers: {
          "User-Agent": ARC_GIS_USER_AGENT,
          Accept: "application/json, */*;q=0.1",
        },
      },
      {
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        upstreamLabel: label,
        captureThrowsAsResult: true,
      },
    );
    if (!res.ok) {
      if (throwExcerpt) {
        throw new AdapterRunError(
          "network-error",
          `${label} did not get a response after ${attempts} attempt${attempts === 1 ? "" : "s"}. Network error: ${throwExcerpt}. Use Force refresh to retry.`,
        );
      }
      const suffix = bodyExcerpt ? ` Upstream response: ${bodyExcerpt}` : "";
      throw new AdapterRunError(
        "upstream-error",
        `${label} responded with HTTP ${res.status} after ${attempts} attempt${attempts === 1 ? "" : "s"}.${suffix} Use Force refresh to retry.`,
      );
    }

    let json: unknown;
    try {
      json = await res.json();
    } catch (err) {
      throw new AdapterRunError(
        "parse-error",
        `${label} GeoJSON response was not JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!json || typeof json !== "object") {
      throw new AdapterRunError(
        "parse-error",
        `${label} GeoJSON response was not a JSON object`,
      );
    }
    const errorEnv = (json as { error?: { code?: number; message?: string } })
      .error;
    if (errorEnv) {
      throw new AdapterRunError(
        "upstream-error",
        `${label} error ${errorEnv.code ?? "?"}: ${errorEnv.message ?? "unknown"}`,
      );
    }
    const fc = json as ArcGisGeoJsonFeatureCollection;
    if (fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) {
      throw new AdapterRunError(
        "parse-error",
        `${label} GeoJSON response missing FeatureCollection.features`,
      );
    }
    merged.push(...fc.features);

    const exceeded = Boolean(
      (json as { exceededTransferLimit?: boolean }).exceededTransferLimit,
    );
    if (!exceeded || fc.features.length < pageSize) {
      return {
        type: "FeatureCollection",
        features: merged,
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (page === maxPages - 1) {
      truncated = true;
    }
  }

  return {
    type: "FeatureCollection",
    features: merged,
    truncated: true,
  };
}
