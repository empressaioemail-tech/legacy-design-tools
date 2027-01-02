/**
 * GET /card/browse ("find a lot"): the shared-map card opened with no lot chosen, for smartsite.cloud/look and a partner's
 * embed. Only with SMARTSITE_CARD_SHARED_MAP on (routes.ts answers 404 otherwise). This file is the pure part: the query
 * and the no-lot payload.
 *
 *   ?lat=&lng=&z=   the starting view (both lat and lng, or neither); default the Austin metro at zoom 9
 *   ?p=<parcelId>   open straight on that lot ("All lots" still goes back to browsing)
 *   ?gestures=page  the card is the page's main viewer: inline gestures are full screen's (also on /card/p; pageGestures)
 */

import type { CardV2Browse, CardV2BrowsePayload } from "../property-card-v2-contract.js";
import { PUBLIC_PARCEL_ID_RE } from "./public-parcel-url.js";

/** Downtown Austin, at a zoom that shows about the metro. */
export const BROWSE_DEFAULT_CENTER: [number, number] = [-97.7431, 30.2672];
export const BROWSE_DEFAULT_ZOOM = 9;
/** The shared map's own range (map-shared.ts SHARED_MAP_MAX_ZOOM). */
export const BROWSE_ZOOM_MIN = 0;
export const BROWSE_ZOOM_MAX = 20;

export type BrowseQuery = { center: [number, number]; zoom: number; parcelId: string | null };

/** A plain decimal, as a URL would carry it: no exponent, no hex, no spaces. */
const DECIMAL_RE = /^-?\d{1,3}(\.\d{1,12})?$/;
const one = (v: unknown): string | null => (typeof v === "string" ? v.trim() : null);
function decimal(v: unknown, min: number, max: number): number | null {
  const s = one(v);
  if (!s || !DECIMAL_RE.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** The query, read leniently: anything missing or malformed falls back to the default, never an error. */
export function parseBrowseQuery(query: Record<string, unknown>): BrowseQuery {
  const lat = decimal(query.lat, -85, 85);
  const lng = decimal(query.lng, -180, 180);
  const zoom = decimal(query.z, BROWSE_ZOOM_MIN, BROWSE_ZOOM_MAX);
  const p = one(query.p);
  return {
    center: lat !== null && lng !== null ? [lng, lat] : BROWSE_DEFAULT_CENTER,
    zoom: zoom ?? BROWSE_DEFAULT_ZOOM,
    parcelId: p && PUBLIC_PARCEL_ID_RE.test(p) ? p : null,
  };
}

/** The browse block every browse payload carries; origins are the frame-ancestors list (routes.ts cardFrameAncestors). */
export function browseInfo(q: Pick<BrowseQuery, "center" | "zoom">, frameAncestors: string): CardV2Browse {
  return { center: q.center, zoom: q.zoom, origins: frameAncestors.split(/\s+/).filter(Boolean) };
}

/** The card with no lot: the map's tiles and the starting view. */
export function browsePayload(browse: CardV2Browse, tiles: { aerial: string; parcels: string | null }, attribution: string): CardV2BrowsePayload {
  return { v: 2, view: "browse", browse, map: { tiles: { aerial: tiles.aerial, parcels: tiles.parcels, flood: null }, attribution }, channel: "public" };
}

/** ?gestures=page, exactly; anything else (or nothing) keeps the chat's gesture rule. */
export function pageGestures(query: Record<string, unknown>): { gestures?: "page" } {
  return query.gestures === "page" ? { gestures: "page" } : {};
}

/**
 * The only pages trusted as a signed-in bridge parent: Smart Site's own web app. Exact origins, no wildcard. This is NOT
 * the frame-ancestors list (routes.ts cardFrameAncestors), which stays as it is for embedding: a partner may frame the
 * card, but a partner page answering as the signed-in session could feed it forged signed-in results.
 */
export const BRIDGE_PARENT_ORIGINS: readonly string[] = ["https://smartsite.cloud", "https://www.smartsite.cloud"];

/**
 * ?bridge=parent on /card/p and /card/browse: the card's tool calls go to the page that frames it (page.ts), which
 * answers them with its own signed-in session. The parent is trusted only from BRIDGE_PARENT_ORIGINS. Else null.
 */
export function parentBridge(query: Record<string, unknown>): string[] | null {
  return query.bridge === "parent" ? [...BRIDGE_PARENT_ORIGINS] : null;
}
