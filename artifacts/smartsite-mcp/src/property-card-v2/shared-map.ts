/**
 * SMARTSITE_CARD_SHARED_MAP: a TEST of the card's 2D map drawn by MapLibre, the web app's map engine, in place of the
 * card's own tile map (src/card-v2/map.ts). Off by default and on only in the v2test app spec. With it off nothing here
 * changes a byte the server sends: the classic card page, GROUND_TILE_URL_TEMPLATE, no parcel tiles, the tile proxy's
 * Texas zoom 14 to 19 rule and the same CSP.
 *
 * With it on:
 *   - the card page is dist/card-v2-shared-map/index.html (scripts/card-v2/build.mjs builds both);
 *   - the aerial tiles come from THIS app's own tile proxy (SMARTSITE_MCP_PUBLIC_URL), so the test app's proxy, not
 *     production's, answers the wider range, and the proxy allows zoom 0 to 20 anywhere (tile-proxy.ts);
 *   - the card gets the web app's parcel PMTiles archive for the lot lines, read from the web app's tile manifest and
 *     used only when it is on PARCEL_TILES_ORIGIN, which the CSP already declares;
 *   - the CSP adds this app's origin (the tile proxy) to both lists.
 */

import { parcelTilesOriginFromEnv } from "../parcel-tiles-origin.js";

export const SHARED_MAP_ENV_NAME = "SMARTSITE_CARD_SHARED_MAP";

/** Read the same way as SMARTSITE_CARD_V2_DEMO_DATA (more-data.ts): "1" or "true", off otherwise. */
export function sharedMapOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const s = env.SMARTSITE_CARD_SHARED_MAP?.trim().toLowerCase();
  return s === "1" || s === "true";
}

/** This app's public origin, the host of its own tile proxy. */
export function sharedMapTileOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const base = (env.SMARTSITE_MCP_PUBLIC_URL?.trim() || "https://mcp.smartsite.cloud").replace(/\/+$/, "");
  try {
    return new URL(base).origin;
  } catch {
    return "https://mcp.smartsite.cloud";
  }
}

export function sharedMapAerialTemplate(env: NodeJS.ProcessEnv = process.env): string {
  return `${sharedMapTileOrigin(env)}/tiles/aerial/{z}/{x}/{y}.jpg`;
}

/** Origins the shared map adds to the card's CSP (connect and resource). None when the flag is off. */
export function sharedMapCspOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  return sharedMapOn(env) ? [sharedMapTileOrigin(env)] : [];
}

/** The web app's parcel tile manifest (hauska-map config.ts TILES_MANIFEST_URL, served at smartsite.cloud/tiles.json). */
export const DEFAULT_PARCEL_MANIFEST_URL = "https://smartsite.cloud/tiles.json";
const MANIFEST_TTL_MS = 10 * 60_000;
/**
 * A failed read is tried again after this, not after the ten minutes a good one is kept: a slow first read (a cold
 * start) used to leave every card for ten minutes with no lot lines while "GIS Parcel Boundary" stayed ticked.
 */
export const MANIFEST_RETRY_MS = 30_000;
const MANIFEST_TIMEOUT_MS = 4_000;
/** url: the archive to send now; good: whether the last read succeeded (a failed one keeps the last good url). */
let manifestCache: { at: number; url: string | null; good: boolean } | null = null;

export function _clearSharedMapCacheForTests(): void {
  manifestCache = null;
}

/** The archive URL from a manifest body, or null unless it is a .pmtiles file on the declared parcel tile origin. */
export function parcelArchiveFromManifest(body: unknown, tilesOrigin: string | null): string | null {
  if (!tilesOrigin || !body || typeof body !== "object") return null;
  const url = (body as { url?: unknown }).url;
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    if (u.origin !== tilesOrigin || !/\.pmtiles$/i.test(u.pathname)) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** The parcel PMTiles archive for the card's lot lines, cached ten minutes; null when the flag is off or it cannot be read. */
export async function sharedMapParcelTiles(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (!sharedMapOn(env)) return null;
  if (manifestCache && Date.now() - manifestCache.at < (manifestCache.good ? MANIFEST_TTL_MS : MANIFEST_RETRY_MS)) return manifestCache.url;
  let origin: string | null = null;
  try {
    origin = parcelTilesOriginFromEnv();
  } catch {
    origin = null;
  }
  let url: string | null = null;
  try {
    const res = await fetchImpl(env.SMARTSITE_PARCEL_TILES_MANIFEST_URL?.trim() || DEFAULT_PARCEL_MANIFEST_URL, {
      signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
      headers: { Accept: "application/json" },
    });
    if (res.ok) url = parcelArchiveFromManifest(await res.json(), origin);
  } catch {
    url = null;
  }
  // A failed read keeps serving the last archive that was read (it is still there; the manifest only moves to a new one).
  manifestCache = url ? { at: Date.now(), url, good: true } : { at: Date.now(), url: manifestCache?.url ?? null, good: false };
  return manifestCache.url;
}

/** The card's map tiles: the classic ones with the flag off, the shared map's with it on. */
export async function cardMapTiles(
  classicAerial: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ aerial: string; parcels: string | null; flood: null }> {
  if (!sharedMapOn(env)) return { aerial: classicAerial, parcels: null, flood: null };
  return { aerial: sharedMapAerialTemplate(env), parcels: await sharedMapParcelTiles(env), flood: null };
}
