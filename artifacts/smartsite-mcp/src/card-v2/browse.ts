/**
 * Card v2 "find a lot" (browse) mode: the shared-map card (SMARTSITE_CARD_SHARED_MAP) opened on GET /card/browse with
 * no lot chosen. The classic card never uses this file: app.ts reaches it only under __SS_BROWSE__, which the build
 * sets true for the shared-map page alone, so the classic page is built without it.
 *
 * Everything here is pure (no DOM at load time): what the page hands the card, which parent origins may talk to it, the
 * messages it sends and takes, and the hint under the controls.
 */

/** What /card/browse puts on the payload: the starting view and the origins that may drive the card. */
export type BrowseInfo = { center: [number, number]; zoom: number; origins: string[] };

/**
 * The shared-map card: the flood study drawing starts ON when the lot has a study on record (Nick 01-01), as the classic
 * card does; Layers > Flood study turns it off. A lot with no study has no Flood study layer, and nothing is ever run for
 * it. The one switch.
 */
export const SHARED_STUDY_ON_BY_DEFAULT = true;

/**
 * Neighbours' lot lines are drawn from this zoom (MapLibre, 512 px tiles); below it the hint says zoom in, and only the
 * open lot's own outline shows. The archive has lines from 10, but at 10 to 13 a town's lots are a solid grey mass that
 * hides the streets (Nick 01-01 review of the z12 screenshot).
 */
export const BROWSE_LOTS_FROM_ZOOM = 14;

/** Lot lines stay thin (1 px or less) up to zoom 16, then widen a little for the close-up (MapLibre line-width). */
export const PARCEL_LINE_WIDTH: unknown[] = ["interpolate", ["linear"], ["zoom"], 14, 0.6, 16, 1, 18, 1.4];

/**
 * Whether one of the web app's parcel layers shows on the shared map (map-shared.ts applyParcels). "GIS Parcel
 * Boundary" alone decides the lot lines; the land-use fill also needs "Zoning / land use". The flood study never hides
 * them: it did in #1036, and the box stayed ticked over a map with no lot lines.
 */
export function parcelLayerOn(isFill: boolean, o: { parcels: boolean; zoning: boolean }): boolean {
  return o.parcels && (!isFill || o.zoning);
}

export const BROWSE_HINT_ZOOM_IN = "Zoom in to see the lots";
export const BROWSE_HINT_TAP = "Tap a lot to open it";

/** The parcel-id property of the web app's parcel tiles (hauska-map config.ts PARCEL_PROMOTE_ID). */
export const PARCEL_ID_PROPERTY = "parcel_node_id";

/** The ids the card host serves (card-host/public-parcel-url.ts PUBLIC_PARCEL_ID_RE). */
const PARCEL_ID_RE = /^48\d{3}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function parcelIdOk(v: unknown): v is string {
  return typeof v === "string" && PARCEL_ID_RE.test(v);
}

/** A local test page (the evidence script); the server only ever sends https origins (routes.ts FRAME_ORIGIN_RE). */
const LOCAL_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/;

/** The browse block of a card payload, or null when the card was not opened from /card/browse. */
export function parseBrowse(data: unknown): BrowseInfo | null {
  const b = rec(rec(data)?.browse);
  if (!b) return null;
  const c = b.center;
  if (!Array.isArray(c) || c.length !== 2 || !finite(c[0]) || !finite(c[1]) || !finite(b.zoom)) return null;
  const origins = Array.isArray(b.origins) ? b.origins.filter((o): o is string => typeof o === "string" && (/^https:\/\//.test(o) || LOCAL_ORIGIN_RE.test(o))) : [];
  return { center: [c[0], c[1]], zoom: b.zoom, origins };
}

/**
 * Whether a message origin is on the list, read the way frame-ancestors reads it: an exact origin, or "https://*.host"
 * for any subdomain of host (not host itself). The port must match too. "null" (an opaque origin) never matches.
 */
export function originAllowed(origin: unknown, list: readonly string[]): boolean {
  if (typeof origin !== "string" || origin === "null") return false;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  if (o.origin !== origin) return false;
  for (const entry of list) {
    if (entry === origin) return true;
    const m = /^(https?):\/\/\*\.([a-z0-9.-]+?)(?::(\d{1,5}))?$/i.exec(entry);
    if (!m) continue;
    if (o.protocol !== `${m[1]!.toLowerCase()}:` || o.port !== (m[3] ?? "")) continue;
    const host = m[2]!.toLowerCase();
    if (o.hostname.endsWith("." + host) && o.hostname.length > host.length + 1) return true;
  }
  return false;
}

/** The parcel a parent's {type:"smartsite:open", parcelId} names, or null for anything else. */
export function openMessageParcel(data: unknown): string | null {
  const d = rec(data);
  if (!d || d.type !== "smartsite:open") return null;
  const id = typeof d.parcelId === "string" ? d.parcelId.trim() : "";
  return parcelIdOk(id) ? id : null;
}

/** What the card tells its parent once it takes smartsite:open (the page may wait for it before naming a lot). */
export function readyMessage(): { type: "smartsite:ready" } {
  return { type: "smartsite:ready" };
}

/** What the card tells its parent when a lot opens. */
export function lotMessage(parcelId: string, address: string | null): { type: "smartsite:lot"; parcelId: string; address: string | null } {
  return { type: "smartsite:lot", parcelId, address };
}

/**
 * Where the card may post: the parent's own origin when the browser names it (location.ancestorOrigins) and it is on
 * the list; else every exact origin on the list (postMessage delivers only to the one that matches the parent).
 */
export function postTargets(list: readonly string[], parentOrigin: string | null | undefined): string[] {
  if (parentOrigin) return originAllowed(parentOrigin, list) ? [parentOrigin] : [];
  return list.filter((o) => !o.includes("*"));
}

/** The line under the controls while browsing. */
export function browseHint(zoom: number): string {
  return zoom < BROWSE_LOTS_FROM_ZOOM ? BROWSE_HINT_ZOOM_IN : BROWSE_HINT_TAP;
}

/**
 * What a tap on a lot does: open it, unless it is the lot already open (or one already on its way). With a lot open, a
 * tap on another lot switches straight to it, the same as the parent's smartsite:open.
 */
export function tapOpens(tapped: string | null, openId: string | null, pendingId: string | null): boolean {
  return tapped !== null && tapped !== openId && tapped !== pendingId;
}

/**
 * The page's gesture mode. "page" (?gestures=page on /card/browse or /card/p, for a page whose main viewer is the card:
 * /look, a partner's embed): inline gestures are full screen's, a plain wheel zooms and one finger pans. Anything else is
 * the chat's rule: one finger and a plain wheel scroll the page, ctrl+wheel or two fingers move the map.
 */
export function gestureMode(data: unknown): "page" | "chat" {
  return rec(data)?.gestures === "page" ? "page" : "chat";
}

/** The parcel id of a tapped tile feature: the baked property, else the promoted feature id. */
export function featureParcelId(feature: { id?: unknown; properties?: Record<string, unknown> | null } | null | undefined): string | null {
  if (!feature) return null;
  const v = feature.properties?.[PARCEL_ID_PROPERTY] ?? feature.id;
  return parcelIdOk(v) ? v : null;
}

/** "All lots": four small squares, the card's icon weight. */
export const ALL_LOTS_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>`;

/**
 * The hint sits centred at the bottom of the map, just above the Mapbox chip (inline: chip at 12 px, 28 px tall; full
 * screen: chip at 116 px). The badge and the button stack are at the top, so it never meets them at any width.
 */
export const BROWSE_CSS = `
.m-hint { position: absolute; left: 50%; bottom: 48px; transform: translateX(-50%); z-index: 11; max-width: calc(100% - 24px); box-sizing: border-box; padding: 6px 12px; border-radius: var(--ss-r-full); background: var(--ss-panel); color: var(--ss-text); border: 1px solid var(--ss-line); box-shadow: var(--ss-sh-2); font: 600 var(--ss-fs-13, 13px)/1.3 var(--ss-font); text-align: center; pointer-events: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#card.is-full .m-hint { bottom: 152px; }
.m-hint[hidden] { display: none; }
`;

/** What map-shared.ts adds to the map for browse mode (the classic map.ts has none of it). */
export type BrowseMap = {
  browse(o: { tiles: { aerial: string | null; parcels: string | null; flood: string | null }; view: { center: [number, number]; zoom: number } | null; onPick: (parcelId: string) => void }): void;
  browseSay(text: string | null): void;
};
