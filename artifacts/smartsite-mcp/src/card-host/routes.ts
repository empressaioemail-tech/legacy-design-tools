/**
 * The dedicated card host.
 *
 *   GET  /card/p/<parcelId>[?in=page]     the public card (signed out, no study), channel "public"; in=page (set by
 *                                         Smart Site's own parcel page) adds hostPage: the lot bar, studies ask to sign in,
 *                                         and "Place a house", which asks the same
 *   GET  /card/k/<key>[?frame=envelope]   a share-key card: the same card as in=page (lot bar, studies ask to sign in),
 *                                         plus that key's study overlay (ready, with its PDF), the "what you can build"
 *                                         button and, while the key's owner has paid for it, the full read's
 *                                         public-record facts (full-read.ts). With frame=envelope (set by the Naevus
 *                                         envelope) it is view-only, channel "envelope". Share gives this same link
 *   GET  /card/k/<key>/report/flood.pdf   the PDF of the flood study, only for a live key that carries it
 *   ?view=3d (on /p or /k): the card opens on its 3D view instead of the map.
 *   ?gestures=page (on /p, /k or /browse): the card is the page's main viewer (/look, a partner's embed), so the shared-map
 *   card's inline gestures are full screen's: a plain wheel zooms, one finger pans. Unset, the chat's rule.
 *   ?frame=envelope (on /p or /k): view-only, never the page's lot bar, and NO frame-ancestors. The Naevus envelope page
 *   runs in a CSP sandbox without allow-same-origin, so its origin is opaque and no frame-ancestors value can match it.
 *   These answers carry no sign-in, cookie, form or paid action (Nick ruled 12-27: both /p and /k, as Naevus asked).
 *   Every other request keeps the frame-ancestors list (cardFrameAncestors: SS_CARD_FRAME_ANCESTORS, or the default).
 *   GET  (same URLs)?format=text          a facts summary of at most 8 KB (X-Max-Bytes); Accept: text/plain
 *                                         also works. The edge cache (Cloudflare) ignores Vary: Accept, so only
 *                                         ?format=text is shared-cached; negotiated answers are private.
 *   POST (same URLs)/call                 the in-page host's tools/call; site_model, and flood_map on a study key
 *   GET  /card/browse[?lat=&lng=&z=][&p=<parcelId>]   "find a lot" (browse.ts): the shared-map card with no lot chosen,
 *                                         for smartsite.cloud/look and a partner's embed. A tapped lot (or one the parent
 *                                         names with smartsite:open) opens as the public lot card (the same as /card/p?in=page)
 *                                         in the same map. Only with SMARTSITE_CARD_SHARED_MAP on (deps.browse); else 404
 *   POST /card/browse/call                its tools/call: open_lot {parcelId} (that lot's card payload) and site_model
 *   ?bridge=parent on /card/p and /card/browse: the card's tools/call goes up to the framing page instead (page.ts), which
 *                                         runs it in its own signed-in session; a parent that never answers falls back
 *                                         to the public /call above. This server still holds no sign-in. The parent is
 *                                         trusted only from BRIDGE_PARENT_ORIGINS (browse.ts: smartsite.cloud, exact),
 *                                         never from the wider frame-ancestors list.
 *
 * No sign-in, no cookies, nothing that charges. Framable by the frame-ancestors list only. No owner, value or sale figure in anything
 * served (withheld.ts).
 */

import express, { type Express, type Request, type Response } from "express";

import { GROUND_TILE_URL_TEMPLATE } from "../card/panel-lib.js";
import { PLAN_FIT_ORIGIN } from "../card/answer-first-html.js";
import type { CardV2Browse, CardV2FactGroup, CardV2FloodArea, CardV2Link, CardV2Payload, CardV2Study } from "../property-card-v2-contract.js";
import { exportFileName, formatsFor } from "../export-formats.js";
import { MAP_ATTRIBUTION, bboxOf } from "../property-card-v2/shape.js";
import type { ToolResult } from "../tools-types.js";
import { fullValue, withFullRead } from "./full-read.js";
import { CARD_TEXT_MAX_BYTES, cardFactsText, type StudyHeadline } from "./facts-text.js";
import { cardKeyUrl, lookupCardKey, type CardKeyStore } from "./keys.js";
import { browseInfo, browsePayload, pageGestures, parentBridge, parseBrowseQuery } from "./browse.js";
import { hostedCardPage } from "./page.js";
import type { PublicCard, PublicCardRead } from "./public-card.js";
import { PUBLIC_PARCEL_ID_RE } from "./public-parcel-url.js";
import { safeSummary, withoutWithheld } from "./withheld.js";

/**
 * Naevus envelopes, Smart Site's own pages (hauska-map frames /card/p), and Centex Blueprint, which frames
 * smartsite.cloud/look: frame-ancestors checks every ancestor, so the outer site must be listed here too.
 */
export const DEFAULT_CARD_FRAME_ANCESTORS =
  "https://naevus.io https://*.naevus.io https://smartsite.cloud https://www.smartsite.cloud https://centexblueprint.net https://www.centexblueprint.net";

/** An https origin, optionally with a leading "*." label and a port. No path, no keyword, no bare scheme. */
const FRAME_ORIGIN_RE = /^https:\/\/(\*\.)?([a-z0-9-]+\.)+[a-z][a-z0-9-]*(:\d{1,5})?$/i;

/**
 * The one frame-ancestors list: SS_CARD_FRAME_ANCESTORS (space-separated origins), or the default. It replaces the
 * default, it does not add to it. Anything that is not an https origin is dropped; with nothing left, the default.
 */
export function cardFrameAncestors(value: string | undefined = process.env.SS_CARD_FRAME_ANCESTORS): string {
  const origins = (value ?? "").split(/\s+/).filter((o) => FRAME_ORIGIN_RE.test(o));
  return origins.length ? origins.join(" ") : DEFAULT_CARD_FRAME_ANCESTORS;
}

/**
 * The only tools every hosted card page may call. Never a paid action, a study run or a licensed item. A share key that
 * carries the flood study also gets flood_map, the study's drawing (handled in the route).
 */
export const CARD_PAGE_TOOLS: ReadonlySet<string> = new Set(["site_model"]);

const PAGE_STUDIES: readonly CardV2Study[] = (
  [["siteplan", "Site plan"], ["feasibility", "Feasibility"], ["flood", "Flood and drainage"]] as const
).map(([kind, label]) => ({ kind, label, state: "not_started", usesCredits: false, readyAt: null }));

/** Sign in, then this property's studies: the same link form as the public parcel page's own actions. */
export function pageSignInUrl(parcelId: string): string {
  const back = new URLSearchParams({ parcelNodeId: parcelId, tool: "reports", intent: "study" });
  return `${PLAN_FIT_ORIGIN}/?signin=1&returnTo=${encodeURIComponent(`/map?${back.toString()}`)}`;
}

export type CardHostDeps = {
  publicCard(parcelId: string): Promise<PublicCardRead>;
  floodAreas(center: [number, number] | null): Promise<CardV2FloodArea[]>;
  /** A chunk of the terrain model. overlay false: bare ground, never water. */
  siteModel(parcelId: string, offset: number, overlay: boolean): Promise<ToolResult>;
  studyHeadline(parcelId: string): Promise<StudyHeadline | null>;
  /** A chunk of the flood study's map layers. Asked only for a key that carries the study. Never charges. */
  floodMap(parcelId: string, offset: number): Promise<ToolResult>;
  /** The flood study's PDF as already made. Asked only for a key that carries the study. Never charges. */
  floodReport(parcelId: string): Promise<Buffer | null>;
  /** The carried full-read facts when the key's owner has paid for them now; null serves the public card. */
  fullRead(ownerUserId: string, parcelId: string): Promise<CardV2FactGroup[] | null>;
  keys: CardKeyStore;
  cardHtml(): string;
  aerialTemplate?: string;
  /** SMARTSITE_CARD_SHARED_MAP only (property-card-v2/shared-map.ts): the parcel PMTiles archive for the lot lines. */
  parcelTiles?: () => Promise<string | null>;
  /** SMARTSITE_CARD_SHARED_MAP only: GET /card/browse ("find a lot") and its /call. Unset, both answer 404. */
  browse?: boolean;
  /**
   * "Get permit-ready plans" opens this; {medium}, {parcel} and {address} are filled in. Unset: read from
   * SS_PERMIT_PLANS_URL; empty hides the button.
   */
  permitPlansUrl?: string;
};

export function cardPagePayload(
  card: PublicCard,
  opts: { channel: "public" | "envelope"; floodAreas: CardV2FloodArea[]; studyShared: boolean; aerialTemplate?: string; parcelTiles?: string | null; hostPage?: boolean; fullRead?: CardV2FactGroup[] | null; link?: CardV2Link | null; permitPlansUrl?: string | null; shareUrl?: string; startIn3d?: boolean; sampleHouses?: boolean },
): CardV2Payload {
  return {
    v: 2,
    parcel: {
      id: card.parcelId,
      address: card.address,
      city: card.city,
      county: card.county,
      acres: card.acres,
      zoning: (opts.fullRead && fullValue(opts.fullRead, "Zoning")) || card.zoning,
      center: card.center,
      bbox: bboxOf(card.outline, card.center),
      outline: card.outline,
    },
    flood: { zone: card.floodZone, readAt: null, share: null },
    summary: card.summary,
    facts: opts.fullRead ? withFullRead(card.facts, opts.fullRead) : card.facts,
    // A study a share key carries is ready: its panel shows it instead of asking to sign in.
    studies: opts.hostPage ? PAGE_STUDIES.map((s) => (opts.link?.pdf[s.kind] ? { ...s, state: "ready" as const } : s)) : [],
    map: {
      tiles: { aerial: opts.aerialTemplate ?? GROUND_TILE_URL_TEMPLATE, parcels: opts.parcelTiles ?? null, flood: null },
      attribution: MAP_ATTRIBUTION,
      floodAreas: opts.floodAreas,
    },
    account: { signedIn: false, canRun: false, creditsUrl: opts.hostPage ? pageSignInUrl(card.parcelId) : null },
    preview: false,
    shareUrl: opts.shareUrl ?? card.canonicalUrl,
    channel: opts.channel,
    ...(opts.studyShared ? { studyShared: true } : {}),
    ...(opts.hostPage ? { hostPage: true } : {}),
    ...(opts.hostPage && opts.link ? { link: opts.link } : {}),
    ...(opts.hostPage && opts.permitPlansUrl ? { permitPlansUrl: opts.permitPlansUrl } : {}),
    ...(opts.startIn3d ? { startView: "3d" as const } : {}),
    ...(opts.sampleHouses ? { ai: "none" as const } : {}),
  };
}

type Target =
  | { ok: true; parcelId: string; overlay: boolean; keyed: boolean; fullReadOwner?: string }
  | { ok: false; status: number; error: string };

function commonHeaders(res: Response): void {
  res.setHeader("Content-Security-Policy", `frame-ancestors ${cardFrameAncestors()}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex");
}

function refuse(res: Response, status: number, error: string): void {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).type("text/plain").send(error + "\n");
}

/** encodeURIComponent leaves the apostrophe, which the card's URL check refuses (O'CONNOR DR). */
const urlValue = (v: string) => encodeURIComponent(v).replace(/'/g, "%27");

/**
 * The permit-ready plans link for one property, from the SS_PERMIT_PLANS_URL template. medium: "lot_view" on the
 * public lot card, "share_link" on a shared one. With no address, a query param that is only {address} is left out.
 * Null unless the result is an https address.
 */
export function permitPlansLink(
  template: string | undefined,
  values: { medium: "lot_view" | "share_link"; parcel: string; address: string | null },
): string | null {
  let url = (template ?? "").trim();
  if (!values.address) url = url.replace(/([?&])[^?&#=]*=\{address\}(&|(?=#)|$)/g, (_, lead: string, tail: string) => (tail ? lead : ""));
  url = url.replace(/\{(medium|parcel|address)\}/g, (_, name: keyof typeof values) => urlValue(values[name] ?? ""));
  return /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : null;
}

/** What a shared link adds to the parcel page's card: the carried study's PDF and the sign-in button. */
function sharedLink(key: string, parcelId: string, overlay: boolean): CardV2Link {
  return {
    pdf: overlay ? { flood: `${cardKeyUrl(key)}/report/flood.pdf` } : {},
    buildUrl: pageSignInUrl(parcelId),
  };
}

export function registerCardHost(app: Express, deps: CardHostDeps): void {
  const router = express.Router();

  async function target(req: Request): Promise<Target> {
    const { kind, ref } = req.params as { kind: string; ref: string };
    if (kind === "p") {
      return PUBLIC_PARCEL_ID_RE.test(ref)
        ? { ok: true, parcelId: ref, overlay: false, keyed: false }
        : { ok: false, status: 404, error: "card_not_found" };
    }
    const found = await lookupCardKey(deps.keys, ref);
    if (found.state === "revoked") return { ok: false, status: 410, error: "card_link_revoked" };
    if (found.state === "unknown") return { ok: false, status: 404, error: "card_link_not_found" };
    return { ok: true, parcelId: found.row.parcelNodeId, overlay: found.row.includeStudy, keyed: true, ...(found.row.includeFullRead ? { fullReadOwner: found.row.ownerUserId } : {}) };
  }

  router.get("/:kind(p|k)/:ref", async (req, res) => {
    commonHeaders(res);
    const envelope = req.query.frame === "envelope";
    if (envelope) res.removeHeader("Content-Security-Policy");
    res.setHeader("Vary", "Accept");
    try {
      const t = await target(req);
      if (!t.ok) return refuse(res, t.status, t.error);
      const read = await deps.publicCard(t.parcelId);
      if (!read.ok) {
        return read.reason === "not_found" ? refuse(res, 404, "card_not_found") : refuse(res, 503, "card_unavailable");
      }
      // Every output below is built from these two, so no owner, value or sale figure reaches any of them.
      const card = { ...read.card, facts: withoutWithheld(read.card.facts), summary: safeSummary(read.card.summary) };
      // Checked again on every view: a lapsed payment serves the public card.
      const full = t.fullReadOwner ? await deps.fullRead(t.fullReadOwner, t.parcelId).catch(() => null) : null;
      const fullRead = full ? withoutWithheld(full) : null;
      // A keyed card is never cached: a revoked link stops at once. The edge cache ignores Vary: Accept, so an
      // answer chosen by the Accept header is never shared-cached (a cached HTML page would answer a text read).
      // Only the explicit ?format=text URL, which has its own cache key, is public.
      const explicitText = req.query.format === "text";
      const wantsText = explicitText || req.accepts(["text/html", "text/plain"]) === "text/plain";
      const cache = t.keyed ? "private, no-store" : explicitText ? "public, max-age=300" : "private, max-age=300";

      if (wantsText) {
        const study = t.overlay ? await deps.studyHeadline(t.parcelId).catch(() => null) : null;
        res.setHeader("Cache-Control", cache);
        res.setHeader("X-Max-Bytes", String(CARD_TEXT_MAX_BYTES));
        res.type("text/plain; charset=utf-8").send(cardFactsText(card, study, fullRead));
        return;
      }

      const channel = envelope ? "envelope" : "public";
      const floodAreas = await deps.floodAreas(card.center).catch(() => []);
      const ref = (req.params as { kind: string; ref: string });
      // The page's lot bar and sign-in never render inside an envelope. A shared link is the same card as the page.
      const hostPage = !envelope && (t.keyed || req.query.in === "page");
      const link = t.keyed && !envelope ? sharedLink(ref.ref, t.parcelId, t.overlay) : null;
      // The public lot card and a shared link only; never an envelope or a bare card, and no AI host comes through here.
      const permitPlansUrl = hostPage
        ? permitPlansLink(deps.permitPlansUrl ?? process.env.SS_PERMIT_PLANS_URL, { medium: t.keyed ? "share_link" : "lot_view", parcel: t.parcelId, address: card.address })
        : null;
      // SMARTSITE_CARD_SHARED_MAP (v2test only): the shared map's lot-line archive. Off, there is no such dep.
      const parcelTiles = deps.parcelTiles ? await deps.parcelTiles().catch(() => null) : null;
      const payload = cardPagePayload(card, { channel, floodAreas, studyShared: t.overlay, aerialTemplate: deps.aerialTemplate, parcelTiles, hostPage, startIn3d: req.query.view === "3d",
        // Smart Site's own page only: "Place a house" (signed out, it asks to sign in). A share link does not offer it.
        sampleHouses: hostPage && !t.keyed, fullRead, link, permitPlansUrl, ...(link ? { shareUrl: cardKeyUrl(ref.ref) } : {}) });
      // ?bridge=parent (the public lot card only): tool calls go to the framing page's signed-in session.
      const bridgeOrigins = ref.kind === "p" && !envelope ? parentBridge(req.query as Record<string, unknown>) : null;
      const html = hostedCardPage(deps.cardHtml(), { ...payload, ...pageGestures(req.query as Record<string, unknown>) }, `/card/${ref.kind}/${encodeURIComponent(ref.ref)}/call`, { bridgeOrigins });
      if (!html) return refuse(res, 503, "card_not_built");
      res.setHeader("Cache-Control", cache);
      res.type("text/html; charset=utf-8").send(html);
    } catch {
      refuse(res, 503, "card_unavailable");
    }
  });

  // The key is checked on every download, so revoking the link stops the PDF with it.
  router.get("/k/:ref/report/flood.pdf", async (req, res) => {
    commonHeaders(res);
    try {
      const t = await target({ params: { kind: "k", ref: (req.params as { ref: string }).ref } } as unknown as Request);
      if (!t.ok) return refuse(res, t.status, t.error);
      if (!t.overlay) return refuse(res, 404, "report_not_on_this_link");
      const read = await deps.publicCard(t.parcelId);
      if (!read.ok) return refuse(res, read.reason === "not_found" ? 404 : 503, "card_unavailable");
      const bytes = await deps.floodReport(t.parcelId);
      if (!bytes) return refuse(res, 503, "report_unavailable");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", `attachment; filename="${exportFileName(formatsFor("flood")[0]!, t.parcelId)}"`);
      res.type("application/pdf").send(bytes);
    } catch {
      refuse(res, 503, "report_unavailable");
    }
  });

  // The page may run with an opaque origin (sandbox without allow-same-origin), so the answer allows any origin.
  // It carries no cookie or credential; text/plain keeps the request simple (no preflight).
  router.post("/:kind(p|k)/:ref/call", express.text({ type: () => true, limit: "2kb" }), async (req, res) => {
    commonHeaders(res);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    const say = (status: number, message: string) =>
      res.status(status).json({ content: [{ type: "text", text: message }], isError: true });
    let body: { name?: unknown; arguments?: unknown };
    try {
      body = JSON.parse(typeof req.body === "string" ? req.body : JSON.stringify(req.body)) as typeof body;
    } catch {
      return void say(400, "bad_request");
    }
    const name = typeof body?.name === "string" ? body.name : "";
    if (!CARD_PAGE_TOOLS.has(name) && name !== "flood_map") return void say(403, "tool_not_offered_on_this_page");
    try {
      const t = await target(req);
      if (!t.ok) return void say(t.status, t.error);
      if (name === "flood_map" && !t.overlay) return void say(403, "tool_not_offered_on_this_page");
      const args = (body.arguments ?? {}) as { parcelId?: unknown; offset?: unknown };
      if (args.parcelId !== t.parcelId) return void say(403, "parcel_not_on_this_page");
      const offset = Number.isInteger(args.offset) && (args.offset as number) >= 0 ? (args.offset as number) : 0;
      // Only a parcel the public card serves (the served-county gate and the page's own 404 apply).
      const read = await deps.publicCard(t.parcelId);
      if (!read.ok) return void say(read.reason === "not_found" ? 404 : 503, "card_unavailable");
      res.json(name === "flood_map" ? await deps.floodMap(t.parcelId, offset) : await deps.siteModel(t.parcelId, offset, t.overlay));
    } catch {
      say(503, "card_unavailable");
    }
  });

  /* ---------- find a lot (GET /card/browse): the shared-map card only ---------- */

  /** A lot opened from browse: the public lot card exactly as /card/p?in=page serves it, plus the browse block. */
  async function browseLot(parcelId: string, browse: CardV2Browse): Promise<{ ok: true; payload: CardV2Payload } | { ok: false; status: number; error: string }> {
    const read = await deps.publicCard(parcelId);
    if (!read.ok) return read.reason === "not_found" ? { ok: false, status: 404, error: "card_not_found" } : { ok: false, status: 503, error: "card_unavailable" };
    const card = { ...read.card, facts: withoutWithheld(read.card.facts), summary: safeSummary(read.card.summary) };
    const floodAreas = await deps.floodAreas(card.center).catch(() => []);
    const parcelTiles = deps.parcelTiles ? await deps.parcelTiles().catch(() => null) : null;
    const permitPlansUrl = permitPlansLink(deps.permitPlansUrl ?? process.env.SS_PERMIT_PLANS_URL, { medium: "lot_view", parcel: parcelId, address: card.address });
    const payload = cardPagePayload(card, { channel: "public", floodAreas, studyShared: false, aerialTemplate: deps.aerialTemplate, parcelTiles, hostPage: true, sampleHouses: true, permitPlansUrl });
    return { ok: true, payload: { ...payload, browse } };
  }

  router.get("/browse", async (req, res) => {
    commonHeaders(res);
    if (!deps.browse) return refuse(res, 404, "not_found");
    try {
      const q = parseBrowseQuery(req.query as Record<string, unknown>);
      const browse = browseInfo(q, cardFrameAncestors());
      let lot: CardV2Payload | null = null;
      if (q.parcelId) {
        // A lot that cannot be read opens browse at the asked view instead of an error page.
        const got = await browseLot(q.parcelId, browse).catch(() => null);
        lot = got?.ok ? got.payload : null;
      }
      const parcelTiles = lot ? lot.map.tiles.parcels : deps.parcelTiles ? await deps.parcelTiles().catch(() => null) : null;
      const payload = lot ?? browsePayload(browse, { aerial: deps.aerialTemplate ?? GROUND_TILE_URL_TEMPLATE, parcels: parcelTiles }, MAP_ATTRIBUTION);
      const html = hostedCardPage(deps.cardHtml(), { ...payload, ...pageGestures(req.query as Record<string, unknown>) }, "/card/browse/call", { bridgeOrigins: parentBridge(req.query as Record<string, unknown>) });
      if (!html) return refuse(res, 503, "card_not_built");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.type("text/html; charset=utf-8").send(html);
    } catch {
      refuse(res, 503, "card_unavailable");
    }
  });

  // Like /card/p's /call: no cookie or credential, any origin (the page may be sandboxed), text/plain (no preflight).
  router.post("/browse/call", express.text({ type: () => true, limit: "2kb" }), async (req, res) => {
    commonHeaders(res);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    const say = (status: number, message: string) =>
      res.status(status).json({ content: [{ type: "text", text: message }], isError: true });
    if (!deps.browse) return void say(404, "not_found");
    let body: { name?: unknown; arguments?: unknown };
    try {
      body = JSON.parse(typeof req.body === "string" ? req.body : JSON.stringify(req.body)) as typeof body;
    } catch {
      return void say(400, "bad_request");
    }
    const name = typeof body?.name === "string" ? body.name : "";
    if (!BROWSE_TOOLS.has(name)) return void say(403, "tool_not_offered_on_this_page");
    const args = (body.arguments ?? {}) as { parcelId?: unknown; offset?: unknown };
    const parcelId = typeof args.parcelId === "string" ? args.parcelId : "";
    if (!PUBLIC_PARCEL_ID_RE.test(parcelId)) return void say(404, "card_not_found");
    try {
      if (name === "open_lot") {
        // The view the card was opened at is not known here; the card keeps its own and reads only the origins.
        const got = await browseLot(parcelId, browseInfo(parseBrowseQuery({}), cardFrameAncestors()));
        if (!got.ok) return void say(got.status, got.error);
        return void res.json({ structuredContent: got.payload, content: [{ type: "text", text: got.payload.parcel.address ?? parcelId }] });
      }
      const offset = Number.isInteger(args.offset) && (args.offset as number) >= 0 ? (args.offset as number) : 0;
      // Only a parcel the public card serves (the served-county gate and the page's own 404 apply).
      const read = await deps.publicCard(parcelId);
      if (!read.ok) return void say(read.reason === "not_found" ? 404 : 503, "card_unavailable");
      res.json(await deps.siteModel(parcelId, offset, false));
    } catch {
      say(503, "card_unavailable");
    }
  });

  app.use("/card", router);
}

/** The browse page's tools: a lot's public card, and its bare-ground terrain. Never a paid action or a study. */
export const BROWSE_TOOLS: ReadonlySet<string> = new Set(["open_lot", "site_model"]);
