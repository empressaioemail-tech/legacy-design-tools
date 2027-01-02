/**
 * Round 3 (2026-12-12). Aerial tiles served from OUR origin.
 *
 * ChatGPT and Grok load the card in sandbox origins that the Mapbox public token's
 * URL restrictions reject (or whose hosts alter the referrer), so a direct
 * api.mapbox.com <img> failed there while it passed on Claude. This route fetches
 * the tile server-side with the token, so the token never reaches a client and no
 * Mapbox URL restriction can reject a viewer.
 *
 * It is NOT an open Mapbox proxy: z/x/y must be plain integers, z is the card's own
 * published range, and the tile must fall inside Texas (the only place Smart Site
 * draws). Anything else is refused before any upstream request.
 *
 * SMARTSITE_CARD_SHARED_MAP (the v2test app only): the shared-map test card zooms from
 * the whole world to 20, so on that app this route answers zoom 0 to 20 anywhere
 * (still plain integers, still inside the 2^z grid), and serves Mapbox's satellite-streets
 * tiles (the same imagery with street and place names baked in) in place of bare satellite,
 * so the shared map shows names with no label layer, no new host and no token in the page.
 * The 3D model's ground (fetchAerialTile) stays bare satellite. Off, the rule above is unchanged.
 */
import type { Express, Request, Response } from "express";
import { GROUND_ZOOM_MAX, GROUND_ZOOM_MIN } from "./card/panel-lib.js";
import { requireMapboxCardToken } from "./mapbox-card-token.js";
import { sharedMapOn } from "./property-card-v2/shared-map.js";

export const TILE_ROUTE = "/tiles/aerial/:z/:x/:y.jpg";
/** A tile never changes meaning for a coordinate; a week at the edge, a day in the browser would also do. */
export const TILE_CACHE_CONTROL = "public, max-age=604800, immutable";
const UPSTREAM_BASE = "https://api.mapbox.com/v4/mapbox.satellite";
/** SMARTSITE_CARD_SHARED_MAP: Mapbox's satellite-streets style as 256 px raster tiles (Static Tiles API). Mapbox only. */
export const STREETS_UPSTREAM_BASE = "https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/tiles/256";

/** The upstream tile URL for the card's route: satellite with street names on the shared map, bare satellite off. */
export function aerialUpstreamUrl(key: string, token: string, streets: boolean): string {
  return streets
    ? `${STREETS_UPSTREAM_BASE}/${key}?access_token=${encodeURIComponent(token)}`
    : `${UPSTREAM_BASE}/${key}.jpg90?access_token=${encodeURIComponent(token)}`;
}
const UPSTREAM_TIMEOUT_MS = 8000;

/** Our own origin: a URL-restricted public token normally allows it, and a server fetch has no Referer of its own. */
export const DEFAULT_TILE_REFERER = "https://mcp.smartsite.cloud";

export function tileReferer(): string {
  return process.env.MAPBOX_TILE_REFERER?.trim() || DEFAULT_TILE_REFERER;
}

/** Optional server-only token (MAPBOX_SERVER_TOKEN) is preferred; the card token is the fallback. */
export function tileUpstreamToken(): string {
  const server = process.env.MAPBOX_SERVER_TOKEN?.trim();
  if (server && !/\s/.test(server)) return server;
  return requireMapboxCardToken();
}
const CACHE_MAX_ENTRIES = 400;

/** Texas with a margin: Smart Site does not draw outside it. */
const BOUNDS = { latMin: 25.5, latMax: 37.0, lonMin: -107.2, lonMax: -93.0 };

export type TileRefusal = "tile_not_integer" | "tile_zoom_out_of_range" | "tile_out_of_range" | "tile_outside_coverage";

function tileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * Math.pow(2, z));
}
function tileY(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return Math.floor((0.5 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / (2 * Math.PI)) * Math.pow(2, z));
}

/** The shared-map test's range (SMARTSITE_CARD_SHARED_MAP): the whole world, zoom 0 to 20. */
export const SHARED_MAP_TILE_ZOOM_MIN = 0;
export const SHARED_MAP_TILE_ZOOM_MAX = 20;

/** Pure validation, so the route and the tests share one rule. `anywhere` is the shared-map test's wider rule. */
export function parseTileCoords(
  zRaw: unknown,
  xRaw: unknown,
  yRaw: unknown,
  opts: { anywhere?: boolean } = {},
): { ok: true; z: number; x: number; y: number } | { ok: false; refusal: TileRefusal } {
  const isInt = (v: unknown): v is string => typeof v === "string" && /^[0-9]{1,8}$/.test(v);
  if (!isInt(zRaw) || !isInt(xRaw) || !isInt(yRaw)) return { ok: false, refusal: "tile_not_integer" };
  const z = Number(zRaw);
  const x = Number(xRaw);
  const y = Number(yRaw);
  const [zMin, zMax] = opts.anywhere ? [SHARED_MAP_TILE_ZOOM_MIN, SHARED_MAP_TILE_ZOOM_MAX] : [GROUND_ZOOM_MIN, GROUND_ZOOM_MAX];
  if (z < zMin || z > zMax) return { ok: false, refusal: "tile_zoom_out_of_range" };
  const side = Math.pow(2, z);
  if (x >= side || y >= side) return { ok: false, refusal: "tile_out_of_range" };
  if (opts.anywhere) return { ok: true, z, x, y };
  if (
    x < tileX(BOUNDS.lonMin, z) ||
    x > tileX(BOUNDS.lonMax, z) ||
    y < tileY(BOUNDS.latMax, z) ||
    y > tileY(BOUNDS.latMin, z)
  ) {
    return { ok: false, refusal: "tile_outside_coverage" };
  }
  return { ok: true, z, x, y };
}

const cache = new Map<string, Buffer>();
export function _clearTileCacheForTests(): void {
  cache.clear();
}

/** One aerial tile for server-side use (the card's 3D model bundles its own), under the same coverage rule and cache. */
export async function fetchAerialTile(z: number, x: number, y: number): Promise<Buffer | null> {
  const parsed = parseTileCoords(String(z), String(x), String(y));
  if (!parsed.ok) return null;
  const key = `${parsed.z}/${parsed.x}/${parsed.y}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let token: string;
  try {
    token = tileUpstreamToken();
  } catch {
    return null;
  }
  try {
    const upstream = await fetch(`${UPSTREAM_BASE}/${key}.jpg90?access_token=${encodeURIComponent(token)}`, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: { Referer: tileReferer() + "/", Origin: tileReferer() },
    });
    if (!upstream.ok) return null;
    const body = Buffer.from(await upstream.arrayBuffer());
    cache.set(key, body);
    if (cache.size > CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return body;
  } catch {
    return null;
  }
}

export async function handleTileRequest(req: Request, res: Response): Promise<void> {
  const shared = sharedMapOn();
  // The shared map (MapLibre) fetch()es tiles from a sandboxed frame whose origin is "null", so it needs CORS; the
  // classic card's <img> tiles never did. Off, no header is added.
  if (shared) res.setHeader("Access-Control-Allow-Origin", "*");
  const parsed = parseTileCoords(req.params.z, req.params.x, req.params.y, { anywhere: shared });
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.refusal });
    return;
  }
  const key = `${parsed.z}/${parsed.x}/${parsed.y}`;
  // The named tiles are cached apart from the bare ones fetchAerialTile hands the 3D ground.
  const cacheKey = shared ? `streets/${key}` : key;
  const send = (body: Buffer) => {
    res.setHeader("Content-Type", body[0] === 0x89 && body[1] === 0x50 ? "image/png" : "image/jpeg");
    res.setHeader("Cache-Control", TILE_CACHE_CONTROL);
    // The widget is a cross-origin sandbox; a host that sets COEP needs this to embed the image.
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).end(body);
  };
  const hit = cache.get(cacheKey);
  if (hit) {
    cache.delete(cacheKey);
    cache.set(cacheKey, hit);
    send(hit);
    return;
  }
  let token: string;
  try {
    token = tileUpstreamToken();
  } catch {
    res.status(503).json({ error: "tile_source_not_configured" });
    return;
  }
  try {
    const upstream = await fetch(
      aerialUpstreamUrl(key, token, shared),
      {
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        headers: { Referer: tileReferer() + "/", Origin: tileReferer() },
      },
    );
    if (!upstream.ok) {
      // The status is logged so the next failure is diagnosable; the url and token never are.
      console.warn(JSON.stringify({ event: "tile_upstream_not_ok", status: upstream.status }));
      res.status(upstream.status === 404 ? 404 : 502).json({ error: "tile_unavailable" });
      return;
    }
    const body = Buffer.from(await upstream.arrayBuffer());
    cache.set(cacheKey, body);
    if (cache.size > CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    send(body);
  } catch (err) {
    console.warn(JSON.stringify({ event: "tile_upstream_failed", name: err instanceof Error ? err.name : "unknown" }));
    res.status(502).json({ error: "tile_unavailable" });
  }
}

export function registerTileProxy(app: Express): void {
  app.get(TILE_ROUTE, (req, res) => {
    void handleTileRequest(req, res);
  });
}
