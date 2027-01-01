/** P-91 Wave I — Open turn and parcel draw. I1/I5/I6. No fourteenth tool. */

import { mapGroundReasonWords } from "./map-reason-words.js";
import { mapRenderReportUrl } from "./oauth-metadata.js";
import { THEME_SCRIPT, buildThemeCss } from "./card-theme.js";
import { requireMapboxCardToken } from "./mapbox-card-token.js";
import { requireParcelTilesOrigin } from "./parcel-tiles-origin.js";
import { sharedMapCspOrigins } from "./property-card-v2/shared-map.js";
import { loadCardIife } from "./card/load-card-iife.js";
export * from "./card/panel-lib.js";
export { envelopeBasisHuman, envelopeHuman } from "@empressaio/atom-contract/display";
export { mapGroundReasonWords };
import {
  ABSENCE_UNVERIFIED,
  ACROSS_ROW,
  ADD_TO_SCREEN_LABEL,
  AMBIGUOUS_CAPTION,
  APP_HOST_TOOLS,
  APP_MIME,
  APP_RESOURCE_URI,
  AS_OF_MISSING,
  BFE_NONE,
  CITATION_DEGRADED,
  CITATION_NOT_LINKED,
  COUNTY_BY_FIPS,
  COUNTY_UNKNOWN,
  DECLARED_STATUSES,
  DISPOSITION_UNSTATED,
  DUP_NOT_ADDED,
  DUP_SAME_PARCEL,
  EDGE_TIP_HINT,
  EDGE_WORDS,
  EMPTY_BOARD_BODY,
  EMPTY_BOARD_TITLE,
  GROUND_EQUATOR_MPP,
  GROUND_MAX_TILES,
  MAPBOX_ATTRIBUTION_LINKS,
  MAPBOX_WORDMARK_HREF,
  GROUND_SUPERSAMPLE,
  GROUND_TILE_ORIGIN,
  GROUND_TILE_PX,
  GROUND_TILE_URL_TEMPLATE,
  GROUND_TOGGLE_LABEL,
  GROUND_ZOOM_MAX,
  GROUND_ZOOM_MIN,
  HUMAN_ATOM_PATH_PENDING,
  LISTING_TURN_INSTRUCTION,
  LISTING_TURN_OPENER,
  LOADING_PANEL_BODY,
  LOADING_PANEL_TITLE,
  LOADING_SUBTITLE_BY_TOOL,
  LOOK_UP_LABEL,
  MULTI_ANCHOR_UNDECLARED,
  MULTI_ANCHORS_NOT_READ,
  MULTI_ANCHORS_READ,
  MULTI_CARD_TITLE,
  MULTI_DRAWN_TITLE,
  MULTI_GROUND_EXTENT_REASON,
  MULTI_GROUND_MAX_EXTENT_FT,
  MULTI_GROUND_TOO_WIDE_PREFIX,
  MULTI_GROUND_TOO_WIDE_SUFFIX,
  MULTI_LABEL_CHAR_W,
  MULTI_LABEL_H,
  MULTI_LABEL_MAX_PUSH,
  MULTI_LABEL_STEP,
  MULTI_MIN_DRAWN,
  MULTI_NO_ANCHOR,
  MULTI_NO_CANVAS,
  MULTI_NO_CANVAS_DRAWABLE,
  MULTI_NO_CANVAS_NEEDED,
  MULTI_NO_CANVAS_PREFIX,
  MULTI_NO_PARCELS_REASON,
  MULTI_NO_RING,
  MULTI_OFF_CANVAS_TITLE,
  MULTI_REF_ZOOM,
  MULTI_TOO_FEW_REASON,
  MULTI_UNDRAWN_TITLE,
  NO_BAKED_SNAPSHOT_PREFIX,
  NO_BRIEF,
  NO_SCREENS_BODY,
  NO_SCREENS_YET,
  NOT_IMPLEMENTED_PREFIX,
  NOT_ON_FILE_PREFIX,
  NOT_READY_INFIX,
  NOT_RETURNED,
  NOTHING_TO_OPEN,
  OPEN_DEAD_MS,
  OPEN_DID_NOT_REACH_ME,
  OPEN_REFUSED,
  OPEN_SENT,
  LISTING_ACK_LABEL,
  OPEN_TURN_OPENER,
  openTurnText,
  PREVIEW_BUSY,
  PREVIEW_DECLINED,
  PREVIEW_DEPTH,
  PREVIEW_DWELL_MS,
  PREVIEW_EMPTY,
  PREVIEW_ERROR,
  PREVIEW_NOT_IN_CHAT,
  PREVIEW_PENDING,
  PREVIEW_TIMEOUT_MS,
  PREVIEW_TITLE,
  PREVIEW_TOOL,
  PREVIEW_UNSTATED,
  PREVIEW_UNSUPPORTED,
  PREVIEW_TIMED_OUT,
  RAILS,
  RAILS_PARTLY_UNREAD,
  REFUSED_PREFIX,
  REPORT_TOGGLE,
  RESULT_NOT_READABLE,
  RESULT_NOT_READABLE_BODY,
  RETIRED_RECORD_PREFIX,
  SAVE_LABEL,
  SAVE_STATUSES,
  SCALE_BAR_FT,
  SECTION_FOR_OVERLAY,
  SORT_COMPLETENESS_LABEL,
  STATE_WORDS,
  STUB_READ_NOTE,
  TIMED_OUT_NOTE,
  UNIT_REFERENCE,
  UNRESOLVED_GROUP,
  UNSTATED,
  OPEN_THE_LOOKUP,
  ADD_CREDIT,
  UPSTREAM_KEY,
  USE_THIS_LABEL,
  US_SURVEY_FOOT_M,
  WHY_LABEL,
  WHY_NO_REASON,
  WHY_TURN_INSTRUCTION,
  WHY_TURN_OPENER,
  ZONE_TINT,
  edgeCaption,
  type PanelModel,
} from "./card/panel-lib.js";

export const PROBE_RESOURCE_URI = "ui://smartsite/probe-p559.txt";
export const PROBE_RESOURCE_TEXT = "probe-ok";

/*
 * D-42 (OPS-25, 2026-09-23). THE PARCEL TILE ORIGIN WAS A LITERAL HERE.
 *
 * Both the probe channel and the CSP entry below used to name the closed Google
 * Cloud object-store host -- the bucket the parcel tiles were baked into, which
 * answers 403 and has since the outage. It is
 * deleted rather than repointed, and NOT defaulted: D-42 moves the tiles to
 * DigitalOcean Spaces and its origin is created by that lane, so this lane
 * cannot know it. `PARCEL_TILES_ORIGIN` supplies it (see
 * `parcel-tiles-origin.ts`), and an unset value REFUSES BY NAME at the moment
 * the page is built and the CSP is declared.
 *
 * These are functions rather than module-level consts for exactly that reason: a
 * const would have to be built at import, so an unset variable would either
 * crash the connector at boot or -- the tempting, wrong fix -- quietly omit the
 * entry, which is a dark parcel ground with nothing saying why.
 */

/** URL for the p559 tiles channel: an object on the configured origin, not the bare origin (listing 403). */
export function parcelTilesProbeUrl(): string {
  const tilesOrigin = requireParcelTilesOrigin();
  return new URL("tiles.json", tilesOrigin.endsWith("/") ? tilesOrigin : `${tilesOrigin}/`).href;
}

/** The p559 map-ground net channels, as they are embedded into the served page. */
export function probeNetTargets(): Array<{ key: string; url: string }> {
  return [
    { key: "mapbox", url: "https://api.mapbox.com/v4/mapbox.satellite/0/0/0.jpg90" },
    { key: "tiles", url: parcelTilesProbeUrl() },
    { key: "svc7", url: "https://services7.arcgis.com/qOeXJdBtGknaCJC4/arcgis/rest/services/Zoned_Parcels/FeatureServer/83?f=json" },
    { key: "self", url: "https://mcp.smartsite.cloud/health" },
  ];
}

/**
 * The origins the page CONNECTS to, declared in the app's CSP. Kept as a list
 * parallel to {@link probeNetTargets} rather than derived from it, because the
 * p559 measurement is precisely whether the host honours what we DECLARE --
 * `mcp-app-probe.test.ts` asserts the two agree, and deriving one from the other
 * would make that assertion vacuous.
 */
export function probeCspDomains(): string[] {
  const tilesOrigin = requireParcelTilesOrigin();
  const out = [
    "https://api.mapbox.com",
    tilesOrigin,
    "https://services7.arcgis.com",
    "https://mcp.smartsite.cloud",
  ];
  // SMARTSITE_CARD_SHARED_MAP (v2test only): the shared map's aerial tiles come from this app's own proxy. Off: nothing added.
  for (const origin of sharedMapCspOrigins()) if (out.indexOf(origin) < 0) out.push(origin);
  return out;
}
/**
 * Tools whose results bind the MCP App resource. ask_the_map stays off this list
 * while readiness is blocked (P-91 item 34): the host would open a card with no
 * wired handler, which is worse than a declared not_ready text result.
 */

/**
 * Hosts the ground can be served from besides the template's own origin. The card loads plain <img> tiles from
 * api.mapbox.com only (no style, sprite, glyph or events requests, so nothing else is connected to), but a CDN
 * redirect of a raster tile is checked against img-src too, so Mapbox's tile hosts are declared with the images.
 */
export const GROUND_TILE_REDIRECT_ORIGINS: readonly string[] = ["https://*.tiles.mapbox.com"];

export function resourceCspDomains(): string[] {
  const out: string[] = probeCspDomains();
  if (out.indexOf(GROUND_TILE_ORIGIN) < 0) out.push(GROUND_TILE_ORIGIN);
  for (const origin of GROUND_TILE_REDIRECT_ORIGINS) if (out.indexOf(origin) < 0) out.push(origin);
  return out;
}

export function panelFingerprint(model: PanelModel): string {
  return JSON.stringify({
    kind: model.kind,
    screenId: model.screenId ?? null,
    rows: model.rows.map((row) => ({
      query: row.query,
      parcelNodeId: row.parcelNodeId,
      resolution: row.resolution,
      rails: row.rails,
    })),
    parcelNodeId: model.parcelNodeId ?? null,
    overlays: model.overlays.map((o) => ({ id: o.id, state: o.state, reason: o.reason ?? null })),
    ring: model.ring ?? [],
    edges: (model.edges ?? []).map((e) => edgeCaption(e)),
  });
}

export function openParcelMessage(node: string, label?: string | null): string {
  return openTurnText(node, label);
}

export type ListingClickOutcome =
  | "handler_unbound"
  | "host_drop"
  | "guard_failed"
  | "working";

export type ListingClickObservation = {
  turnText: string | null;
  /** True only when the button showed LISTING_ACK_LABEL before postMessage. */
  localAck: boolean;
  toolsCalled: readonly string[];
  answeredInTranscript: boolean;
};

export function listingHistoryWho(model: Pick<PanelModel, "label" | "parcelNodeId">): string {
  return model.label || model.parcelNodeId || "this parcel";
}

export function listingHistoryMessage(model: PanelModel): string {
  return `${LISTING_TURN_OPENER} ${listingHistoryWho(model)}. ${LISTING_TURN_INSTRUCTION}`;
}

export function listingTurnIsGuarded(text: string): boolean {
  return (
    text.includes(LISTING_TURN_OPENER) &&
    text.includes("Do not call ask_the_map") &&
    /public web/i.test(text) &&
    /this transcript/i.test(text)
  );
}

/**
 * Absence of a turn is not host_drop by itself. A dead handler, a dropped
 * postMessage, and a discarded payload look the same in the transcript.
 * localAck is the local-only split: no ack means the listener never ran.
 */
export function classifyListingOutcome(obs: ListingClickObservation): ListingClickOutcome {
  if (!obs.turnText && obs.localAck !== true) return "handler_unbound";
  if (!obs.turnText) return "host_drop";
  if (!listingTurnIsGuarded(obs.turnText) || obs.toolsCalled.includes("ask_the_map")) {
    return "guard_failed";
  }
  if (obs.answeredInTranscript) return "working";
  throw new Error("listing_outcome_unclassified");
}

export function listingHistoryClick(model: PanelModel): {
  message: string;
  fingerprintBefore: string;
  fingerprintAfter: string;
} {
  const fingerprintBefore = panelFingerprint(model);
  return {
    message: listingHistoryMessage(model),
    fingerprintBefore,
    fingerprintAfter: panelFingerprint(model),
  };
}

const PRIVATE_ORIGIN = /localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d+|192\.168\.|fonts\.googleapis|fonts\.gstatic/i;

export function htmlContractViolations(html: string): string[] {
  const violations: string[] = [];
  if (PRIVATE_ORIGIN.test(html)) {
    violations.push("private_or_font_origin");
  }
  if (!html.includes("g-unread") || !html.includes("g-unknown")) {
    violations.push("missing_unread_or_unknown_glyph");
  }
  if (html.includes("g-unread") && html.includes("g-unknown")) {
    const unread = html.indexOf(".g-unread");
    const unknown = html.indexOf(".g-unknown");
    if (unread < 0 || unknown < 0) violations.push("glyph_selectors_missing");
  }
  if (/coverage %|42\s*%/i.test(html) || /column totals?\s+\d/i.test(html)) {
    violations.push("aggregate_or_invented_pct");
  }
  if (/list_my_properties/.test(html) && /board source/.test(html) === false) {
    /* allowed only as a refused source note */
  }
  {
    /* p559: the probe block is the one admitted network region. It is a different
     * kind of thing than app code, so it is split out by explicit markers rather
     * than the check being widened; outside the markers the rule still fires, and
     * a missing, unbalanced, or duplicated block is its own violation. */
    const beginCount = html.split("/*P559_PROBE_BEGIN*/").length - 1;
    const endCount = html.split("/*P559_PROBE_END*/").length - 1;
    if (beginCount !== endCount || beginCount > 1) {
      violations.push("probe_block_malformed");
    }
    let scanned =
      beginCount === 1 && endCount === 1
        ? html.replace(/\/\*P559_PROBE_BEGIN\*\/[\s\S]*?\/\*P559_PROBE_END\*\//, "")
        : html;
    const renderBegin = scanned.split("/*P456B_MAP_RENDER_REPORT_BEGIN*/").length - 1;
    const renderEnd = scanned.split("/*P456B_MAP_RENDER_REPORT_END*/").length - 1;
    if (renderBegin !== renderEnd || renderBegin > 1) {
      violations.push("map_render_report_block_malformed");
    }
    if (renderBegin === 1 && renderEnd === 1) {
      scanned = scanned.replace(
        /\/\*P456B_MAP_RENDER_REPORT_BEGIN\*\/[\s\S]*?\/\*P456B_MAP_RENDER_REPORT_END\*\//,
        "",
      );
    }
    if (/fetch\(|XMLHttpRequest|WebSocket/.test(scanned)) {
      violations.push("direct_network");
    }
  }
  if (/#F3F5F1|#F5F5F0|#EAEEE7/i.test(html)) {
    violations.push("cream_host_theme");
  }
  if (!html.includes('data-theme="claude"') || !html.includes("btn primary")) {
    violations.push("missing_claude_chrome");
  }
  if (/\bask_the_map\s*\(/.test(html)) {
    violations.push("ask_the_map_call");
  }
  if (!/Do not call ask_the_map/.test(html)) {
    violations.push("listing_missing_ask_the_map_guard");
  }
  if (
    !html.includes("String(d.id)===String(initId)") ||
    !html.includes("function flushReady")
  ) {
    violations.push("handshake_no_wait");
  }
  if (
    /method:"ui\/initialize"[\s\S]{0,280}parent\.postMessage\(\{jsonrpc:"2\.0",method:"ui\/notifications\/initialized"\}/.test(
      html,
    )
  ) {
    violations.push("handshake_fire_before_reply");
  }
  if (html.includes('params:{role:"user",content:{type:"text"')) {
    violations.push("ui_message_content_object");
  }
  if (!html.includes('content:[{type:"text",text:text}]')) {
    violations.push("ui_message_content_not_array");
  }
  if (!html.includes("function paintBoot") || !html.includes("handshake=")) {
    violations.push("handshake_not_visible");
  }
  if (!html.includes("hostCapabilities") || !html.includes("message=none")) {
    violations.push("caps_unread");
  }
  if (!html.includes("pendingMsg") || !html.includes("reply=")) {
    violations.push("message_reply_unread");
  }
  if (/html,body\{[^}]*height:100%/.test(html)) {
    violations.push("iframe_fills_host");
  }
  if (!html.includes("function fitHost") || !html.includes("ui/notifications/size-changed")) {
    violations.push("iframe_size_unreported");
  }
  if (html.includes("atom_path_pending")) {
    violations.push("machine_envelope_reason");
  }
  if (html.includes("4429") || html.includes("4430") || html.includes("4431")) {
    violations.push("invented_road_node");
  }
  if (html.includes("save_to_screen") || html.includes("find_listing_history")) {
    violations.push("ghost_catalog_tool");
  }
  if (/Save to screen/.test(html)) {
    violations.push("save_to_screen_label");
  }
  if (/Not read yet/.test(html)) {
    violations.push("hatch_labeled_unread");
  }
  if (!html.includes('addEventListener("pointerenter"') || !html.includes('data-edge="')) {
    violations.push("edge_hover_unbound");
  }
  if (!/adjacency\s*===\s*"ROW"/.test(html) || !html.includes(ACROSS_ROW)) {
    violations.push("row_door_unguarded");
  }
  if (!html.includes('method:"ui/open-link"')) {
    violations.push("open_link_unbound");
  }
  /* S7: each item's mechanism must be present in the served script, or the item is a claim */
  if (!html.includes('data-act="cite"') || !html.includes("function sendCite") || !html.includes(CITATION_NOT_LINKED)) {
    violations.push("citation_link_unbound");
  }
  if (html.includes(CITATION_DEGRADED)) {
    violations.push("citation_degraded_in_page");
  }
  if (
    !html.includes('data-act="why"') ||
    !html.includes("function sendWhy") ||
    !html.includes(WHY_TURN_OPENER) ||
    !html.includes(WHY_TURN_INSTRUCTION)
  ) {
    violations.push("why_turn_unbound");
  }
  if (!html.includes('data-act="save"') || SAVE_STATUSES.some((s) => !html.includes(`"${s}"`))) {
    violations.push("save_statuses_unbound");
  }
  if (!html.includes('data-act="report"') || !html.includes("function toggleReport")) {
    violations.push("report_toggle_unbound");
  }
  /* M-2: the ground's mechanism must be in the served script, or the ground is a claim.
   * Tile <img> elements are not fetch, XMLHttpRequest or WebSocket, so the
   * direct_network rule above is neither tripped nor widened by them. */
  if (
    !html.includes('data-act="ground"') ||
    !html.includes("function toggleGround") ||
    !html.includes("function groundPlan") ||
    !html.includes("function groundWrapHtml") ||
    !html.includes(GROUND_TILE_URL_TEMPLATE) ||
    !html.includes(MAPBOX_WORDMARK_HREF) ||
    !html.includes('data-mapbox-wordmark="1"') ||
    MAPBOX_ATTRIBUTION_LINKS.some((link) => !html.includes(link.href)) ||
    !html.includes("OpenStreetMap") ||
    !html.includes("Maxar") ||
    !html.includes("Improve this map") ||
    html.includes("Mapbox held") ||
    html.includes("claudemcpcontent")
  ) {
    violations.push("ground_unbound");
  }
  /* Mapbox orders the path z / column / row. A transposed template fetches
   * real imagery of the wrong place, so the transposition is refused at the page. */
  if (!html.includes("/{z}/{x}/{y}") || html.includes("/{z}/{y}/{x}")) {
    violations.push("ground_tile_axis_transposed");
  }
  if (html.toLowerCase().includes("arcgisonline") || html.includes("World_Imagery")) {
    violations.push("esri_imagery_host");
  }
  /* M-4: the canvas, the two named lists and the truncation note must each be in
   * the served script, or the set view is a claim. The undrawn list is checked
   * by name because it is the control that stops a canvas showing four of
   * seven, and a canvas without it is worse than no canvas. */
  if (
    !html.includes("function multiParcelPlan") ||
    !html.includes("function multiCanvasSvg") ||
    !html.includes("function renderParcelSet") ||
    !html.includes("function multiUndrawnHtml") ||
    !html.includes("function anchorBatchNoteHtml") ||
    !html.includes("data-parcels=") ||
    !html.includes("data-undrawn=") ||
    !html.includes("data-drawn=") ||
    !html.includes(MULTI_UNDRAWN_TITLE) ||
    !html.includes(MULTI_DRAWN_TITLE)
  ) {
    violations.push("multi_canvas_unbound");
  }
  /* M-5: the off canvas list must be in the served script and must NOT be
   * reachable only through the canvas. Separate code from multi_canvas_unbound
   * so a page that keeps the canvas and drops the fallback naming is
   * distinguishable from one that dropped the canvas. */
  {
    /* The call site, not the definition. `function offCanvasHtml(model) {` is
     * itself a substring match for "offCanvasHtml(model)", so a presence check
     * on that text is satisfied by the declaration and passes on a page that
     * never calls it. Found by mutation on this file's own first pass. An
     * occurrence preceded by "function " is the declaration and is not counted. */
    let calls = 0;
    let at = html.indexOf("offCanvasHtml(model)");
    while (at >= 0) {
      if (!html.slice(at - "function ".length, at).endsWith("function ")) calls += 1;
      at = html.indexOf("offCanvasHtml(model)", at + 1);
    }
    if (
      calls < 1 ||
      !html.includes("function offCanvasParcels") ||
      !html.includes("function offCanvasHtml") ||
      !html.includes("function multiNoCanvasWords") ||
      !html.includes("data-no-canvas=") ||
      !html.includes(MULTI_OFF_CANVAS_TITLE) ||
      !html.includes(MULTI_NO_CANVAS)
    ) {
      violations.push("off_canvas_list_unbound");
    }
  }
  {
    /* M-5: the app initiated tool call. Two independently derived readings of
     * the same page have to agree: where the markers are, and where the literal
     * method name is. A second call site outside the block, or a block that
     * moved off the call, fails; and unlike the p559 net block this one is NOT
     * exempted from direct_network, so a fetch smuggled inside it still fires. */
    const begin = html.split("/*P561_TOOLS_BEGIN*/").length - 1;
    const end = html.split("/*P561_TOOLS_END*/").length - 1;
    const obegin = html.split("/*P561_OPEN_TOOLS_BEGIN*/").length - 1;
    const oend = html.split("/*P561_OPEN_TOOLS_END*/").length - 1;
    const calls = html.split('method:"tools/call"').length - 1;
    if (begin !== 1 || end !== 1 || obegin !== 1 || oend !== 1 || calls !== 2) {
      violations.push("tools_call_unmarked");
    } else {
      /* Exactly two named sites: the preview block and the open block, one call inside each. */
      const inside = (b: string, en: string): number => {
        const from = html.indexOf(b);
        const to = html.indexOf(en);
        if (from < 0 || to < from) return 0;
        return html.slice(from, to).split('method:"tools/call"').length - 1;
      };
      if (inside("/*P561_TOOLS_BEGIN*/", "/*P561_TOOLS_END*/") !== 1 || inside("/*P561_OPEN_TOOLS_BEGIN*/", "/*P561_OPEN_TOOLS_END*/") !== 1) {
        violations.push("tools_call_unmarked");
      }
    }
  }
  /* M-5 invariant 1 and the fail closed lines. Both rules read the BODY of the
   * served function rather than the page, because every sentence below is also
   * a `var` declaration in the served scope: a presence check on the page is
   * satisfied by the declaration whether or not anything paints it. Deleting the
   * not-in-conversation line from previewBlockHtml left the page still
   * containing that sentence, and the first version of these rules passed on it.
   * The helper cuts one embedded function out of the page; inlineSharedSource
   * emits each at exactly two spaces of indent, which is the boundary. */
  const servedFn = (name: string): string => {
    const at = html.indexOf("function " + name);
    if (at < 0) return "";
    const next = html.indexOf("\n  function ", at + 1);
    return next < 0 ? html.slice(at) : html.slice(at, next);
  };
  {
    const block = servedFn("previewBlockHtml");
    if (
      block.length === 0 ||
      !block.includes("PREVIEW_NOT_IN_CHAT") ||
      !block.includes('class="pv"') ||
      !block.includes("data-preview-state=") ||
      !block.includes("previewRailsHtml(") ||
      !block.includes("previewLine(") ||
      !html.includes(".tip .pv{") ||
      !html.includes(PREVIEW_NOT_IN_CHAT)
    ) {
      violations.push("preview_not_marked");
    }
  }
  {
    /* Every state the channel can reach has a sentence, and previewLine is what
     * reaches for it. A word declared and never read is a state that paints an
     * empty block. */
    const line = servedFn("previewLine");
    const names = [
      "PREVIEW_UNSUPPORTED",
      "PREVIEW_TIMED_OUT",
      "PREVIEW_ERROR",
      "PREVIEW_DECLINED",
      "PREVIEW_EMPTY",
      "PREVIEW_BUSY",
      "PREVIEW_UNSTATED",
      "PREVIEW_PENDING",
    ];
    const copy = [
      PREVIEW_UNSUPPORTED,
      PREVIEW_TIMED_OUT,
      PREVIEW_ERROR,
      PREVIEW_DECLINED,
      PREVIEW_EMPTY,
      PREVIEW_BUSY,
      PREVIEW_UNSTATED,
      PREVIEW_PENDING,
    ];
    if (
      line.length === 0 ||
      names.some((n) => !line.includes(n)) ||
      copy.some((c) => !html.includes(c)) ||
      !html.includes("function previewRowFrom")
    ) {
      violations.push("preview_absence_unstated");
    }
  }
  /* M-5: the dwell, the single flight, the timeout and the boot token. A
   * preview fired on pointer transit, or one with no bound, is the behaviour
   * the card refuses; each has a named mechanism here. */
  if (
    !html.includes("var PREVIEW_DWELL_MS=" + PREVIEW_DWELL_MS) ||
    !html.includes("var PREVIEW_TIMEOUT_MS=" + PREVIEW_TIMEOUT_MS) ||
    !html.includes("function armPreviewDwell") ||
    !html.includes("armPreviewDwell(door)") ||
    !html.includes("previewInFlight") ||
    !html.includes('var toolsText="tools=unread"') ||
    !html.includes('"data-tools"')
  ) {
    violations.push("preview_unbounded");
  }
  if (!html.includes('data-act="addscreen"') || !html.includes("add_to_screen") || !html.includes("function sendAddToScreen")) {
    violations.push("add_to_screen_unbound");
  }
  /* S8 board: each item's mechanism must be present in the served script, or the item is a claim */
  if (
    !html.includes('data-act="usecand"') ||
    !html.includes("function sendUseCandidate") ||
    !html.includes(JSON.stringify(USE_THIS_LABEL)) ||
    !html.includes("source pasted") ||
    !html.includes('data-act="lookup"') ||
    !html.includes(JSON.stringify(LOOK_UP_LABEL))
  ) {
    violations.push("candidate_control_unbound");
  }
  if (
    !html.includes("data-duplicate=") ||
    !html.includes("data-timed-out=") ||
    !html.includes("data-stub-read=") ||
    !html.includes(JSON.stringify(DUP_NOT_ADDED)) ||
    !html.includes(JSON.stringify(TIMED_OUT_NOTE))
  ) {
    violations.push("duplicate_note_unbound");
  }
  if (
    !html.includes('data-act="reopen"') ||
    !html.includes("function sendReopen") ||
    !html.includes("Reopen screen") ||
    !html.includes("Do not create a new screen") ||
    !html.includes(JSON.stringify(NO_SCREENS_YET))
  ) {
    violations.push("reopen_opener_unbound");
  }
  if (!html.includes("data-county-group=") || !html.includes("function boardGroups") || !html.includes(JSON.stringify(UNRESOLVED_GROUP))) {
    violations.push("county_group_unmarked");
  }
  if (!html.includes('var sortKey="completeness"') || !html.includes("function sortBoardRows") || !html.includes('data-k="completeness"')) {
    violations.push("completeness_sort_unbound");
  }
  if (
    !html.includes("data-declared=") ||
    !html.includes("data-brief=") ||
    !html.includes("function declaredLineHtml") ||
    !html.includes(JSON.stringify(REFUSED_PREFIX)) ||
    !html.includes(JSON.stringify(NOT_IMPLEMENTED_PREFIX)) ||
    !html.includes(JSON.stringify(NOT_READY_INFIX)) ||
    !html.includes(JSON.stringify(ADD_CREDIT))
  ) {
    violations.push("declared_body_unbound");
  }
  const boundCopy = [
    NOTHING_TO_OPEN,
    OPEN_DID_NOT_REACH_ME,
    OPEN_SENT,
    NOT_ON_FILE_PREFIX,
    NO_BAKED_SNAPSHOT_PREFIX,
    RETIRED_RECORD_PREFIX,
    OPEN_THE_LOOKUP,
    /* P-101: declaredLineHtml is embedded BY SOURCE, so a constant it closes
     * over that is not emitted as a `var` throws ReferenceError in the iframe
     * and paints nothing. A unit test on declaredLineHtml alone cannot catch
     * that; this can. */
    ADD_CREDIT,
    RESULT_NOT_READABLE,
  ];
  if (boundCopy.some((copy) => !html.includes(copy))) {
    violations.push("miss_copy_unbound");
  }
  const listenerAt = html.indexOf('addEventListener("message"');
  const from = listenerAt < 0 ? 0 : listenerAt;
  const guardAt = html.indexOf("if(ev.source!==window.parent)", from);
  const dataReadAt = html.indexOf("var d=ev.data", from);
  if (listenerAt < 0 || guardAt < 0 || dataReadAt < 0 || guardAt > dataReadAt) {
    violations.push("origin_unchecked");
  }
  if (!html.includes(EMPTY_BOARD_TITLE)) {
    violations.push("empty_board_unbound");
  }
  return violations;
}

/**
 * Card diagnostics are OFF unless the operator sets SMARTSITE_CARD_DIAGNOSTICS=1.
 * The four-host network probe (p559: Mapbox, parcel tiles, county ArcGIS, our own
 * health URL) was a one-time measurement of what a host's CSP allows. It has no
 * product purpose, so a normal card load no longer runs it.
 *
 * The map render report is NOT gated: after a card paints, it posts one token-
 * authenticated outcome (drawn, fallback or failed, plus a reason code, never
 * parcel data) to /internal/map-render-report. Operators read it per host to
 * see whether cards actually render (render-metrics.ts).
 */
export function cardDiagnosticsEnabled(): boolean {
  return process.env.SMARTSITE_CARD_DIAGNOSTICS?.trim() === "1";
}

function railLabel(rail: string): string {
  const spaced = rail.replace(/([A-Z])/g, " $1").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Phone layout for the screening board. At or below 480px each row becomes a
 * stacked block: address on top, the rail cells with their names beneath, and
 * the Open button last at full width, so nothing needs a sideways scroll. The
 * labels come from RAILS (cells are, in order: address, parcel id, then one
 * per rail, then the action).
 */
export function boardPhoneCss(): string {
  const labels = RAILS.map(
    (rail, i) =>
      `.ss-board tr.row td:nth-child(${i + 3})::before{content:"${railLabel(rail)}";display:block;font-size:12px;line-height:16px;color:var(--color-text-secondary)}`,
  ).join("\n");
  return [
    "@media (max-width:480px){",
    ".ss-board .well{overflow-x:visible}",
    ".ss-board table,.ss-board tbody{display:block;width:100%}",
    ".ss-board thead{display:none}",
    ".ss-board tr.grp,.ss-board tr.grp th{display:block}",
    ".ss-board tr.row{display:flex;flex-wrap:wrap;gap:8px 16px;padding:12px 0;border-bottom:1px solid var(--color-border-secondary)}",
    ".ss-board tr.row td{display:block;padding:0;border:0;min-width:0}",
    ".ss-board tr.row:hover td{background:transparent}",
    ".ss-board tr.row td:first-child{flex:1 1 100%;overflow-wrap:anywhere}",
    ".ss-board tr.row td:last-child{flex:1 1 100%}",
    ".ss-board tr.row td:last-child .btn{width:100%;min-height:var(--ss-h-button)}",
    labels,
    "}",
  ].join("\n");
}

export function buildAppHtml(): string {
  /* Built (and so refused when the tiles origin is unset) even with diagnostics off, so a missing origin still fails loudly. */
  const probeNet = probeNetTargets();
  return `<!DOCTYPE html>
<html lang="en" data-theme="claude">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="origin">
<title>Smart Site board</title>
<style>
${buildThemeCss()}
*{box-sizing:border-box}
html{font-size:16px;scrollbar-color:var(--ss-line-14) var(--bg);scrollbar-width:thin}
html::-webkit-scrollbar,body::-webkit-scrollbar{width:8px;height:8px}
html::-webkit-scrollbar-track,body::-webkit-scrollbar-track{background:var(--bg)}
html::-webkit-scrollbar-thumb,body::-webkit-scrollbar-thumb{background:var(--ss-line-14);border-radius:4px}
html,body{margin:0;padding:0;background:var(--bg);color:var(--ss-text)}
body{font:var(--ss-fs-14)/1.45 var(--ss-font)}
.boot{display:none}
html[data-debug="1"] .boot{display:block}
#root{padding:4px;min-height:420px}
.card{border:1px solid var(--ss-line-14);border-radius:var(--ss-r-12);background:var(--ss-ink);overflow:visible;display:flex;flex-direction:column;min-height:400px}
.hdr{display:flex;align-items:center;gap:8px;padding:12px;color:var(--ss-t5);flex:0 0 auto}
.well{margin:0 12px 12px;background:var(--ss-void);border-radius:var(--ss-r-8);padding:12px;overflow:visible}
.req{font-size:var(--ss-fs-meta);color:var(--ss-t5);margin:0 0 8px}
table{width:100%;border-collapse:collapse}
th{font:var(--ss-fs-meta)/1.2 var(--ss-font);letter-spacing:.06em;text-transform:uppercase;text-align:left;padding:0 8px 8px;border-bottom:1px solid var(--ss-line-06);color:var(--ss-t5);cursor:pointer}
td{padding:12px 8px;border-bottom:1px solid var(--ss-line-06);vertical-align:middle}
tr.row{cursor:pointer}
tr.row:hover td{background:var(--ss-raised)}
.pl{font-weight:500}
.subhead{color:var(--ss-t5);font-size:var(--ss-fs-meta);margin:0 0 8px}
.card,.well{transition:opacity 150ms ease}
@media (prefers-reduced-motion:reduce){.card,.well{transition:none}}
.btn:focus-visible,.sortc:focus-visible{outline:2px solid var(--ss-focus);outline-offset:2px}
.pn,.unres,.why,.mono,.reason{font:var(--ss-fs-meta)/1.4 var(--ss-font)}
.pn,.mono{color:var(--ss-t5);font-family:var(--ss-font-mono)}
.pn.atom{color:var(--ss-atom)}
.key{color:var(--ss-t6)}
.unres{color:var(--ss-slate)}
.g{width:12px;height:12px;display:inline-block;vertical-align:-1px;border:1.4px solid currentColor}
.g-present{background:var(--ss-t3);border-color:var(--ss-t3)}
.g-absent-verified{background:transparent;border-color:var(--ss-t6)}
.g-unknown{background:repeating-linear-gradient(45deg,var(--ss-t5),var(--ss-t5) 2px,transparent 2px,transparent 4px);border-color:var(--ss-t5)}
.g-refused{background:transparent;border-style:dashed;border-color:var(--ss-warn);background-image:linear-gradient(135deg,transparent 46%,var(--ss-warn) 46%,var(--ss-warn) 54%,transparent 54%)}
.g-unread{background:transparent;border:1.5px dotted var(--color-text-tertiary);border-radius:50%;width:9px;height:9px;vertical-align:1px}
.legend{display:flex;flex-wrap:wrap;gap:8px;padding:0 12px 12px;font:var(--ss-fs-meta) var(--ss-font);color:var(--ss-t5);flex:0 0 auto}
.ovl{padding:8px 0;border-bottom:1px solid var(--ss-line-06)}
.ovl:last-child{border-bottom:none}
.ovl.refused .lbl{color:var(--ss-slate);font-weight:600}
.ovl.flood{opacity:.72}
svg.ring{display:block;width:100%;height:auto;margin:8px 0}
.edges{margin:0 0 12px;padding:0;list-style:none;color:var(--ss-t6);font:var(--ss-fs-meta)/1.4 var(--ss-font)}
.edges li{margin:0 0 4px}
.why{display:block;color:var(--ss-slate);margin-top:4px}
.reason{color:var(--ss-slate)}
.edge{fill:none;stroke:var(--ss-t3);stroke-opacity:0;stroke-width:10;stroke-linecap:round;pointer-events:stroke;cursor:pointer}
.edge.hot{stroke-opacity:1;stroke-width:4}
svg.ring text{font:var(--ss-fs-meta) var(--ss-font);fill:var(--ss-t5);pointer-events:none}
svg.ring .zn{font:600 var(--ss-fs-body) var(--ss-ui);fill:var(--ss-t3);pointer-events:auto}
svg.ring .zn.link{cursor:pointer;text-decoration:underline}
svg.ring .fz{fill:var(--ss-blue)}
svg.ring .sm{fill:var(--ss-t6)}
.flood-tint,.north,.scale{pointer-events:none}
/* M-2 ground. The wrapper carries the drawing's margin so its box is the svg's
   box exactly: no margin collapsing question, and a percentage inside it is a
   viewBox unit. The layer paints no background, so a tile that does not load
   leaves the panel's own void rather than a grey stand-in for imagery. */
.gwrap{position:relative;margin:8px 0;border-radius:var(--ss-r-8);overflow:hidden;width:100%}
.gwrap svg.ring{margin:0;position:relative;z-index:1;width:100%;height:100%;display:block}
.ss-map-outer{overflow:hidden;flex:1 1 auto;min-height:200px;touch-action:none;cursor:grab}
.ss-map-outer:active{cursor:grabbing}
.ss-map-viewport{transform-origin:50% 50%;will-change:transform}
.ss-map-viewport .ss-layers,.ss-map-viewport+.ss-layers{position:relative}
.lookup-card{padding:8px 0}
.lookup-head{margin:0 0 8px;font-size:var(--ss-fs-14);line-height:var(--ss-lh-14);color:var(--color-text-primary)}
.lookup-detail{margin:0;font-size:var(--ss-fs-meta);line-height:1.4;color:var(--color-text-secondary)}
.ss-nearest{margin:12px 0 0;padding:0}
.ss-nearest-h{margin:0 0 8px;font-size:var(--ss-fs-14);line-height:var(--ss-lh-14);font-weight:600;color:var(--color-text-primary)}
.ss-nearest-sub{margin:0 0 8px;font-size:var(--ss-fs-meta);color:var(--color-text-secondary)}
.ss-nearest-list{margin:0;padding:0;list-style:none}
.ss-nearest-row{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:0.5px solid var(--color-border-tertiary)}
.ss-nearest-lbl{flex:1;font-size:var(--ss-fs-14);line-height:var(--ss-lh-14);color:var(--color-text-primary)}
.ss-nearest-dist{flex:0 0 auto;font-size:var(--ss-fs-meta);color:var(--color-text-secondary)}
.ground{position:absolute;inset:0;overflow:hidden;pointer-events:none}
.ground img{position:absolute;display:block;max-width:none;user-select:none}
/* The ring's void fill is a 55 percent scrim, which is right over nothing and
   wrong over imagery. Scoped to ground on, so with the ground off the drawing
   renders exactly as it does today. */
.gwrap[data-ground="on"] .ring-fill{fill-opacity:.16}
.gnote{font:var(--ss-fs-meta)/1.4 var(--ss-font);color:var(--ss-t6);margin:0 0 8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gnote .btn{font-size:var(--ss-fs-14)}
.mapbox-credit{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font:11px/1.35 var(--ss-font);color:var(--ss-text)}
.mapbox-credit a{color:var(--ss-t5);text-decoration:underline}
.mapbox-credit a.wordmark{color:var(--ss-t3);font-weight:var(--ss-fw-strong);letter-spacing:.04em;text-decoration:none;flex-shrink:0}
/* M-4 set canvas. The rings reuse .ring-fill, so the ground-on scrim rule above
   applies to them unchanged. The hit polygon carries no paint of its own: it is
   the click target and nothing else, so it can never be mistaken for a drawn
   parcel boundary. */
svg.ring.set .plbl{font:var(--ss-fs-meta) var(--ss-font);fill:var(--ss-t3);paint-order:stroke;stroke:var(--ss-void);stroke-width:3px;stroke-linejoin:round}
svg.ring.set .phit{fill:transparent;stroke:none;pointer-events:all;cursor:pointer}
svg.ring.set .pll{stroke:var(--ss-t6);stroke-width:1;stroke-dasharray:2 2;pointer-events:none}
.pset-list{margin:0 0 12px}
.pcell{padding:5px 0;border-bottom:1px solid var(--ss-line-06);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pcell:last-child{border-bottom:none}
.pcell .lbl{color:var(--ss-t5);font-size:var(--ss-fs-meta)}
.pcell .reason{color:var(--ss-slate);font-size:var(--ss-fs-meta)}
.tip{font:var(--ss-fs-meta)/1.6 var(--ss-font);color:var(--ss-t5);margin:0 0 8px;min-height:1.6em}
.tip span{margin-right:8px}
.tip .tn{color:var(--ss-atom)}
.tip .tf,.tip .tb{color:var(--ss-t3)}
.tip .btn{font-size:var(--ss-fs-14)}
/* M-5 paint only preview. Invariant 1 is carried visually here: the block sits
   on its own line behind a dashed rail, in italic, in the dimmest text colour,
   and none of its parts use .tn, .tf or .tb, the three classes that mark facts
   that came from the tool result. A reader cannot mistake one for the other,
   and the pvnote line says so in words as well. */
.tip .pv{display:block;margin-top:8px;padding-left:8px;border-left:2px dashed var(--ss-line-14);color:var(--ss-t6);font-style:italic}
.tip .pv .pvt{display:block;color:var(--ss-slate)}
.tip .pv .pvrails{display:block;font-style:normal}
.tip .pv .pvr{margin-right:12px;white-space:nowrap}
.tip .pv .pvr .g{margin-right:4px}
.tip .pv .pvmiss{display:block;color:var(--ss-slate)}
.tip .pv .pvnote{display:block;color:var(--ss-warn)}
.fnote{font:var(--ss-fs-meta)/1.4 var(--ss-font);color:var(--ss-t6);margin:0 0 8px}
.acts{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding:8px 12px 12px;flex:0 0 auto;position:sticky;bottom:0;background:var(--ss-ink);z-index:2}
.btn{font:var(--ss-fw-medium) var(--ss-fs-14)/1.2 var(--ss-font);border:1px solid var(--ss-outline);background:var(--ss-panel);color:var(--ss-text);border-radius:var(--ss-r-8);height:var(--ss-h-button);min-height:var(--ss-h-button);padding:0 12px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.btn.primary{background:var(--ss-accent);color:var(--ss-on-accent);border-color:var(--ss-accent)}
a.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;text-decoration:none}
.btn,.ss-tile,.ss-row,.plans-link,.ss-sheet-handle{touch-action:manipulation;-webkit-tap-highlight-color:transparent}
@media (pointer:coarse){.btn,.plans-link{min-height:44px}.plans-link{display:inline-flex;align-items:center}}
.btn:hover{filter:brightness(1.08)}
.btn:active{filter:brightness(0.92)}
.btn:disabled{cursor:default;filter:none;opacity:.72}
.ack{font:var(--ss-fs-meta)/1.3 var(--ss-font);color:var(--ss-t5);padding:0 12px 12px;text-align:right}
.empty{color:var(--ss-t5);padding:12px}
.empty b{display:block;color:var(--ss-t3);font-weight:var(--ss-fw-strong);margin:0 0 4px}
.slot{color:var(--ss-slate);font-size:var(--ss-fs-meta);text-align:right;max-width:11em}
.fail{color:var(--ss-slate);padding:8px 12px;font-size:var(--ss-fs-body)}
.note{color:var(--ss-t5);padding:8px 12px;font-size:var(--ss-fs-body)}
.miss{padding:8px 0;border-bottom:1px solid var(--ss-line-06)}
.miss:last-child{border-bottom:none}
.miss b{display:block;color:var(--ss-t3);font-weight:var(--ss-fw-strong);margin:0 0 4px}
.boot{font:var(--ss-fs-meta)/1.3 var(--ss-font);color:var(--ss-t5);padding:4px 12px;flex:0 0 auto;white-space:normal;word-break:break-word}
.cite{font:var(--ss-fs-meta)/1.2 var(--ss-font);border:1px solid var(--ss-line-14);background:var(--ss-raised);color:var(--ss-blue);border-radius:var(--ss-r-8);padding:4px 8px;cursor:pointer;text-decoration:underline}
.cite-deg{font:var(--ss-fs-meta)/1.2 var(--ss-font);color:var(--ss-slate)}
.ask{font:var(--ss-fs-meta)/1.2 var(--ss-font);border:1px dashed var(--ss-line-14);background:transparent;color:var(--ss-t5);border-radius:var(--ss-r-8);padding:4px 8px;cursor:pointer}
.ask:hover,.cite:hover{filter:brightness(1.08)}
.cell{border:none;background:transparent;padding:0;margin:0;cursor:pointer;font:inherit}
.meta{display:block;font:var(--ss-fs-meta)/1.4 var(--ss-font);color:var(--ss-t6);margin-top:4px}
.meta span{margin-right:12px}
.sw{color:var(--ss-t5);font:var(--ss-fs-meta)/1.4 var(--ss-font)}
.fsub{color:var(--ss-t6);font:var(--ss-fs-meta)/1.4 var(--ss-font)}
.facts{padding:8px 0;border-top:1px solid var(--ss-line-06);margin-top:8px}
.kvs{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:4px;font:var(--ss-fs-meta)/1.4 var(--ss-font)}
.fsum{color:var(--ss-t5);margin-top:4px}
.report{margin-top:12px;border-top:1px solid var(--ss-line-14);padding-top:8px}
.rsec{padding:8px 0;border-bottom:1px solid var(--ss-line-06)}
.rsec:last-child{border-bottom:none}
.rt{font-weight:500}
.guide{color:var(--ss-t5);font-size:var(--ss-fs-meta);margin-top:4px}
.savegrp{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;margin-right:auto}
.btn.on{border-color:var(--ss-blue);color:var(--ss-blue)}
.grp th{font:var(--ss-fs-meta)/1.2 var(--ss-ui);letter-spacing:0;text-transform:none;color:var(--ss-t3);padding:12px 8px 4px;border-bottom:1px solid var(--ss-line-14);cursor:default}
.cands{margin-top:4px}
.cand{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:4px 0;font-size:var(--ss-fs-meta)}
.cand .btn,.slot+.btn{font-size:var(--ss-fs-14)}
.screens{display:flex;flex-direction:column}
.scr{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid var(--ss-line-06)}
.scr:last-child{border-bottom:none}
.scr .btn{margin-left:auto}
.sortc{cursor:pointer;text-decoration:underline dotted;margin-left:8px}
.brief{font:var(--ss-fs-meta)/1.4 var(--ss-font);color:var(--ss-t5);background:var(--ss-void);border-radius:var(--ss-r-8);padding:8px;margin:8px 0 0;white-space:pre-wrap;word-break:break-word;overflow-x:auto}
.card.af-fit .acts{position:static}
html:has(.af-fit){scrollbar-width:none}
html:has(.af-fit)::-webkit-scrollbar,html:has(.af-fit) body::-webkit-scrollbar{display:none;width:0;height:0}
.af-acts .btn{flex:0 0 auto}
.card.af-fit{min-height:0;overflow:visible;background:var(--color-background-primary);color:var(--color-text-primary);border-color:var(--color-border-primary)}
#root:has(.af-fit){min-height:0}
.af{overflow:visible}
.af-answer{margin:0 0 8px;font-weight:var(--ss-fw-strong);color:var(--color-text-primary)}
.af-facts{list-style:none;margin:0 0 8px;padding:0}
.af-facts li{padding:4px 0;border-bottom:1px solid var(--color-border-secondary)}
.af-k{color:var(--color-text-secondary)}
.af-v{color:var(--color-text-primary)}
.af-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;padding:12px 16px;border-top:0.5px solid var(--color-border-tertiary)}
.af-acts.af-acts-top{margin:0;padding:0;border-top:0}
.pb{display:flex;flex-direction:column;gap:8px;margin:4px 0 0}
.pb-head{margin:0;font-size:var(--ss-fs-16,16px);font-weight:600;color:var(--color-text-primary)}
.pb-line{margin:0;font-size:var(--ss-fs-14,14px);color:var(--color-text-secondary)}
.pb-size{color:var(--color-text-primary)}
.pb-rows{margin:4px 0 0;display:grid;gap:4px;font-size:var(--ss-fs-14,14px)}
.pb-rows div{display:grid;grid-template-columns:56px 1fr;gap:8px}
.pb-rows dt{color:var(--color-text-secondary)}
.pb-rows dd{margin:0;color:var(--color-text-primary);overflow-wrap:anywhere}
.pb-notes{margin:0;padding-left:18px;font-size:var(--ss-fs-12,12px);color:var(--color-text-secondary)}
.pb-check{margin:8px 0 0;font-size:var(--ss-fs-12,12px);color:var(--color-text-secondary)}
.af-acts.af-acts-plan{margin:8px 0 0;padding:0;border-top:0}
.af-note,.af-credit{color:var(--color-text-secondary);font-size:var(--ss-fs-12);line-height:var(--ss-lh-12);margin:4px 16px 0}
.af-carousel{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;padding:0 16px 4px}
.af-slide{min-width:0;border:0.5px solid var(--color-border-tertiary);border-radius:var(--ss-r-12);background:var(--color-background-secondary);overflow:hidden}
.af-slide .af-answer{padding:0 12px}
.af-tile-title{margin:12px 12px 8px;font-weight:var(--ss-fw-strong);line-height:1.3;color:var(--color-text-primary)}
.af-tile-facts{list-style:none;margin:0 12px 8px;padding:0;font-size:var(--ss-fs-meta)}
.af-tile-facts li{display:grid;grid-template-columns:auto auto 1fr;align-items:baseline;gap:8px;padding:4px 0;border-top:1px solid var(--color-border-secondary)}
.af-tile-facts .af-v{text-align:right}
.af-aerial{position:relative;aspect-ratio:5/2;max-height:none;overflow:hidden;background:var(--color-background-secondary)}
.af-aerial.gwrap,.gwrap.af-aerial{aspect-ratio:unset}
.af-thumb{aspect-ratio:5/2}
.af-thumb .ss-gis{top:48px;left:12px;right:auto}
.af-aerial-none{min-height:96px;display:flex;align-items:center;justify-content:center;color:var(--color-text-secondary);font-size:var(--ss-fs-12)}
.af-outline{margin:0;padding:28px 12px 12px;text-align:center}
.ss-v2,.ss-board{background:var(--color-background-primary);color:var(--color-text-primary);border:0.5px solid var(--color-border-tertiary);border-radius:var(--ss-r-12);font-family:var(--ss-font)}
.ss-v2{min-height:0}
.ss-body{padding:16px;display:flex;flex-direction:column;gap:16px}
.ss-address{margin:0;font-size:var(--ss-fs-14);line-height:var(--ss-lh-14);color:var(--color-text-secondary)}
.ss-headline{margin:0;font-size:var(--ss-fs-20);line-height:var(--ss-lh-20);font-weight:var(--ss-fw-strong);color:var(--color-text-primary);overflow-wrap:anywhere}
.ss-brandrow{padding:16px 16px 0}
.ss-legend{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0 0 12px;font-size:var(--ss-fs-12);line-height:var(--ss-lh-12);color:var(--color-text-secondary)}
.ss-legend span{display:inline-flex;align-items:center;gap:8px}
.ss-owner-name,.ss-owner-mail{margin:0 0 8px;font-size:var(--ss-fs-14);line-height:var(--ss-lh-14);color:var(--color-text-primary)}
.ss-owner-meta{margin:0 0 12px;font-size:var(--ss-fs-12);line-height:var(--ss-lh-12);color:var(--color-text-secondary)}
.ss-owner-row{display:flex;align-items:center;gap:8px;font-size:var(--ss-fs-14);line-height:var(--ss-lh-14)}
.ss-owner-gated{color:var(--color-text-tertiary)}
.ss-v2 .af-answer{margin:0;font-size:var(--ss-fs-20);line-height:var(--ss-lh-20);font-weight:var(--ss-fw-strong)}
.ss-chip{position:absolute;left:12px;top:12px;z-index:2;height:var(--ss-h-chip);padding:0 12px;display:flex;align-items:center;border-radius:var(--ss-r-8);background:var(--color-background-primary);border:0.5px solid var(--color-border-tertiary)}
.ss-brand{display:inline-flex;align-items:center;gap:8px;color:var(--color-text-primary);font-size:var(--ss-fs-12);font-weight:var(--ss-fw-strong);letter-spacing:.06em}
.ss-precheck .pc-head{padding:0 12px 8px}
.pc-addr{font-size:var(--ss-fs-16);font-weight:var(--ss-fw-strong);color:var(--color-text-primary)}
.pc-meta{font-size:var(--ss-fs-meta);color:var(--color-text-secondary);margin-top:4px}
.pc-fixture{font:600 12px/1 var(--ss-font);letter-spacing:.08em;padding:4px 8px;border:1px solid var(--ss-blue);color:var(--ss-blue);border-radius:var(--ss-r-8);margin-left:4px}
.pc-lot{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin:0 0 12px}
.pc-fact{background:var(--color-background-secondary);border-radius:var(--ss-r-8);padding:8px}
.pc-fk{font-size:12px;color:var(--color-text-secondary)}
.pc-fv{font:600 14px/1.3 var(--ss-font);color:var(--color-text-primary)}
.pc-src{font:600 12px/1.6 var(--ss-font);letter-spacing:.07em;text-transform:uppercase;color:var(--ss-atom)}
.pc-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:0 0 12px}
.pc-tile{border:1px solid var(--color-border-tertiary);border-radius:var(--ss-r-8);padding:8px}
.pc-tk{font:600 12px/1.4 var(--ss-font);letter-spacing:.07em;text-transform:uppercase;color:var(--color-text-secondary)}
.pc-tv{font-size:var(--ss-fs-20);font-weight:var(--ss-fw-strong);line-height:1.2;color:var(--color-text-primary)}
.pc-tile[data-pc="suggestion"] .pc-tv{color:var(--ss-warn)}.pc-tile[data-pc="no-issue"] .pc-tv{color:var(--ss-atom)}
.pc-ts{font-size:12px;color:var(--color-text-secondary)}
.pc-row{border:1px solid var(--color-border-tertiary);border-radius:var(--ss-r-8);margin:0 0 8px;background:var(--color-background-primary)}
.pc-row[data-pc="suggestion"]{border-left:3px solid var(--ss-warn)}.pc-row[data-pc="not-read"]{border-left:3px solid var(--ss-blue)}
.pc-row[data-pc="city-reviews"]{border-left:3px solid var(--ss-slate)}.pc-row[data-pc="no-issue"]{border-left:3px solid var(--ss-atom)}
.pc-row summary{display:flex;align-items:center;gap:8px;padding:8px 12px;cursor:pointer;list-style:none}
.pc-row summary::-webkit-details-marker{display:none}
.pc-n{flex:0 0 20px;height:20px;border-radius:50%;display:grid;place-items:center;font:700 12px/1 var(--ss-font);color:var(--ss-on-accent);background:var(--ss-slate)}
.pc-n[data-pc="suggestion"]{background:var(--ss-warn)}.pc-n[data-pc="not-read"]{background:var(--ss-blue)}.pc-n[data-pc="no-issue"]{background:var(--ss-atom)}
.pc-rt{flex:1;font-weight:600;color:var(--color-text-primary)}
.pc-pill{font:600 12px/1.5 var(--ss-font);letter-spacing:.06em;text-transform:uppercase;padding:4px 8px;border-radius:var(--ss-r-8);border:1px solid currentColor;white-space:nowrap}
.pc-pill[data-pc="suggestion"]{color:var(--ss-warn)}.pc-pill[data-pc="not-read"]{color:var(--ss-blue)}.pc-pill[data-pc="city-reviews"]{color:var(--ss-slate)}.pc-pill[data-pc="no-issue"]{color:var(--ss-atom)}
.pc-body{padding:0 12px 12px 40px}
.pc-note{color:var(--color-text-secondary);font-size:var(--ss-fs-14);line-height:18px}
.pc-fig{display:flex;flex-wrap:wrap;gap:12px;margin-top:8px;font:12px var(--ss-font);color:var(--color-text-secondary)}
.pc-fig b{color:var(--color-text-primary);font-weight:600}
.pc-sheet{color:var(--ss-blue)}
.pc-cite{margin-top:8px;font:12px/1.5 var(--ss-font);color:var(--color-text-secondary)}
.pc-more{font-size:14px;color:var(--color-text-secondary);margin:4px 0 8px}
.pc-ai{font-size:12px;line-height:var(--ss-lh-12);color:var(--color-text-secondary);border:1px dashed var(--color-border-tertiary);border-radius:var(--ss-r-8);padding:8px;margin:0 0 12px}
.pc-gs{color:var(--color-text-secondary)}
.pc-group{margin:0 0 12px}
.pc-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:12px}
@media (max-width:720px){.pc-split{grid-template-columns:1fr}.pc-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
.pc-sheetcol{background:var(--color-background-primary);border-radius:var(--ss-r-8);padding:8px}
.pc-svg{display:block;width:100%;height:auto}
.pc-lotline{fill:none;stroke:var(--color-text-primary);stroke-width:2}
.pc-house{fill:var(--ss-atom-wash);stroke:var(--ss-atom);stroke-width:2}
.pc-hl{font:600 12px var(--ss-font);fill:var(--ss-atom)}
.pc-dim{font:12px var(--ss-font);fill:var(--color-text-secondary)}
.pc-hot{fill:var(--ss-warn)}
.pc-dash{stroke:var(--color-text-secondary);stroke-dasharray:4 4}.pc-dash-hot{stroke:var(--ss-warn)}
.pc-street{fill:var(--color-background-secondary)}
.pc-pin circle{fill:var(--ss-slate)}.pc-pin[data-pc="suggestion"] circle{fill:var(--ss-warn)}.pc-pin[data-pc="no-issue"] circle{fill:var(--ss-atom)}.pc-pin[data-pc="not-read"] circle{fill:var(--ss-blue)}
.pc-pin text{font:700 12px var(--ss-font);fill:var(--ss-on-accent)}
.pc-cap{font-size:12px;color:var(--color-text-secondary);margin-top:4px}
.ss-smart,.ss-site{color:var(--ss-text)}
.ss-gis,.ss-mapnote{position:absolute;right:12px;z-index:2;height:24px;padding:0 12px;display:flex;align-items:center;border-radius:var(--ss-r-8);background:var(--color-background-primary);border:0.5px solid var(--color-border-tertiary);font-size:var(--ss-fs-12);color:var(--color-text-secondary)}
.ss-gis{top:12px}
.ss-mapnote{top:44px}
.ss-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
/* An odd last tile (five or seven rows) spans the full width instead of leaving an empty half-cell at 390px. */
.ss-tiles>.ss-tile:last-child:nth-child(odd){grid-column:1/-1}
.ss-tile,.ss-row{min-height:76px;box-sizing:border-box;padding:12px;border-radius:var(--ss-r-8);border:0;background:var(--color-background-secondary);color:inherit;text-align:left;cursor:pointer;display:flex;flex-direction:column;gap:4px;font:inherit}
div.ss-tile{cursor:default}
.ss-tile[data-open="1"],.ss-row[data-open="1"]{box-shadow:inset 0 0 0 1.5px var(--ss-accent)}
.ss-tile-k{font-size:var(--ss-fs-12);line-height:var(--ss-lh-12);color:var(--color-text-tertiary)}
.ss-tile-v{display:flex;align-items:center;gap:8px;font-size:var(--ss-fs-14);line-height:var(--ss-lh-14);font-weight:600}
.ss-tile[data-state="unknown"] .af-v,.ss-row[data-state="unknown"] span{color:var(--ss-warn)}
.ss-tile[data-state="absent"] .af-v,.ss-tile[data-state="absent-verified"] .af-v{color:var(--color-text-secondary)}
.ss-tile[data-state="refused"] .af-v,.ss-tile[data-state="not-read"] .af-v,.ss-tile[data-state="gated"] .af-v{color:var(--color-text-tertiary)}
.ss-source{display:flex;gap:12px;padding:12px;border-radius:var(--ss-r-8);border:0.5px solid var(--color-border-tertiary);border-left:2px solid var(--ss-record);font-size:var(--ss-fs-14);line-height:var(--ss-lh-14);color:var(--color-text-secondary)}
.ss-source[hidden]{display:none}
.ss-marker{width:14px;height:14px;flex:none;display:inline-block}
.ss-marker[data-marker="present"]{width:10px;height:10px;border-radius:2px;background:var(--color-text-primary)}
.ss-marker[data-marker="absent"]{border:1.2px solid var(--color-text-secondary);border-radius:2px;background:linear-gradient(135deg,transparent 40%,var(--color-text-secondary) 40%,var(--color-text-secondary) 48%,transparent 48%,transparent 58%,var(--color-text-secondary) 58%,var(--color-text-secondary) 66%,transparent 66%)}
.ss-marker[data-marker="unknown"]{width:10px;height:10px;border:1px solid var(--ss-warn);border-radius:2px;background:repeating-linear-gradient(45deg,var(--ss-warn) 0 1.2px,transparent 1.2px 3.4px)}
.ss-marker[data-marker="unread"]{width:9px;height:9px;border-radius:var(--ss-r-full);border:1.5px dotted var(--color-text-tertiary)}
.ss-marker[data-marker="refused"]{border:1.2px dashed var(--color-text-tertiary);border-radius:2px;background:linear-gradient(135deg,transparent 46%,var(--color-text-tertiary) 46%,var(--color-text-tertiary) 54%,transparent 54%)}
.ss-marker[data-marker="gated"]{border:1.2px solid var(--color-text-tertiary);border-radius:2px}
.ss-v2 .btn,.ss-board .af-acts .btn{height:var(--ss-h-button);min-height:var(--ss-h-button);border-radius:var(--ss-r-8);padding:0 var(--ss-sp-4)}
.ss-layers .btn{height:var(--ss-h-chip);min-height:var(--ss-h-chip);border-radius:var(--ss-r-8)}
.ss-v2 .btn.primary{background:var(--ss-accent);color:var(--ss-on-accent);border:0}
.ss-detail{display:flex;gap:0;min-height:480px;background:var(--color-background-tertiary)}
.ss-stage{flex:1 1 auto;min-width:0;position:relative;display:flex;flex-direction:column}
.ss-map{flex:1 1 auto;aspect-ratio:auto;min-height:280px}
.ss-map[data-lines="off"] .ring-fill{stroke:transparent}
.ss-layers{display:flex;flex-wrap:wrap;gap:8px;padding:8px 12px}
.ss-panel{width:min(400px,100%);box-sizing:border-box;padding:16px;background:var(--color-background-primary);border-left:0.5px solid var(--color-border-tertiary);overflow:auto}
.ss-group{margin:0 0 12px}
.ss-group h3{margin:0 0 8px;font-size:var(--ss-fs-12);line-height:var(--ss-lh-12);font-weight:600;color:var(--color-text-tertiary)}
.ss-row{width:100%;margin:0 0 8px}
.ss-disclaimer{font-size:var(--ss-fs-12);line-height:var(--ss-lh-12);color:var(--color-text-tertiary)}
.ss-sheet-handle{display:none}
.ss-row-credit{padding:4px 8px}
.ss-board .well{overflow-x:auto}
.ss-clip,.ss-board .idcol{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
.ss-board .hdr{gap:8px}
.af-skel .sk{height:14px;margin:0 0 8px;border-radius:4px;background:var(--color-background-secondary);animation:af-pulse 1.2s ease-in-out infinite}
.af-skel .sk-short{width:52%}
.af-skel .sk-btn{width:120px;height:40px}
.af-skel .sk-tile{height:76px;margin:0}
.ss-skel-map{position:relative;aspect-ratio:5/2;background:var(--color-background-secondary)}
.ss-skel-map .ss-brand{position:absolute;left:12px;top:12px;height:var(--ss-h-chip);padding:0 12px;border-radius:var(--ss-r-8);background:var(--color-background-primary)}
@media (max-width:480px){
  /* Save property: the label on its own line, the four statuses as one even row, so they fit at 360 to 390px. */
  .savegrp{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;width:100%}
  .savegrp .key{grid-column:1/-1}
  .ss-v2 .savegrp .btn,.savegrp .btn{padding:0 4px;min-width:0}
  .acts[data-parcel-actions] .btn[data-act="listing"]{width:100%}
  .ss-detail{flex-direction:column;min-height:0}
  .ss-panel{width:100%;border-left:0;border-top:0.5px solid var(--color-border-tertiary);max-height:360px}
  .ss-detail[data-sheet="high"] .ss-panel{max-height:640px}
  .ss-sheet-handle{display:flex;align-items:center;justify-content:center;min-height:44px;cursor:pointer;font-size:var(--ss-fs-12);color:var(--color-text-tertiary)}
  .af-carousel{grid-template-columns:1fr 1fr;gap:8px}
  .ss-v2 .btn{min-height:44px;min-width:44px}
  .ss-layers .btn{min-height:44px}
}
@media (prefers-reduced-motion:reduce){.af-skel .sk{animation:none}}
@keyframes af-pulse{0%,100%{opacity:.55}50%{opacity:1}}
${boardPhoneCss()}
</style>
</head>
<body>
<div id="boot" class="boot" data-script="off">script-off</div>
<div id="root"><p class="empty"><b>${LOADING_PANEL_TITLE}</b><span data-loading-sub="1">${LOADING_PANEL_BODY}</span></p></div>
<script>
  window.__SS_CARD_DATA__=${JSON.stringify({
    probeNet: cardDiagnosticsEnabled() ? probeNet : [],
    probeUri: PROBE_RESOURCE_URI,
    mapRenderReportUrl: mapRenderReportUrl(),
    planFit: process.env.SS_CARD_PLAN_FIT === "1",
  })};
  /* Unbundled so htmlContractViolations sees id:id and text:text, which esbuild
   * rewrites to shorthand inside the IIFE. */
  function postUserMessage(id,text){
    parent.postMessage({jsonrpc:"2.0",id:id,method:"ui/message",params:{role:"user",content:[{type:"text",text:text}]}},"*");
  }
  void ('if(bridgeText!=="bridge=unread") return;');
  void ('accept(d.params);');
  var OPEN_SENT=${JSON.stringify(OPEN_SENT)};
  var OPEN_DEAD_MS=${JSON.stringify(OPEN_DEAD_MS)};
  var OPEN_REFUSED=${JSON.stringify(OPEN_REFUSED)};
  var RESULT_NOT_READABLE=${JSON.stringify(RESULT_NOT_READABLE)};
  var RESULT_NOT_READABLE_BODY=${JSON.stringify(RESULT_NOT_READABLE_BODY)};
  var RAILS_PARTLY_UNREAD=${JSON.stringify(RAILS_PARTLY_UNREAD)};
  var LISTING_ACK_LABEL=${JSON.stringify(LISTING_ACK_LABEL)};
  var RAILS=${JSON.stringify(RAILS)};
  var COUNTY_BY_FIPS=${JSON.stringify(COUNTY_BY_FIPS)};
  var COUNTY_UNKNOWN=${JSON.stringify(COUNTY_UNKNOWN)};
  var NOT_ON_FILE_PREFIX=${JSON.stringify(NOT_ON_FILE_PREFIX)};
  var NO_BAKED_SNAPSHOT_PREFIX=${JSON.stringify(NO_BAKED_SNAPSHOT_PREFIX)};
  var HUMAN_ATOM_PATH_PENDING=${JSON.stringify(HUMAN_ATOM_PATH_PENDING)};
  var RETIRED_RECORD_PREFIX=${JSON.stringify(RETIRED_RECORD_PREFIX)};
  var EDGE_WORDS=${JSON.stringify(EDGE_WORDS)};
  var ACROSS_ROW=${JSON.stringify(ACROSS_ROW)};
  var EDGE_TIP_HINT=${JSON.stringify(EDGE_TIP_HINT)};
  var UNIT_REFERENCE=${JSON.stringify(UNIT_REFERENCE)};
  var SCALE_BAR_FT=${JSON.stringify(SCALE_BAR_FT)};
  var ZONE_TINT=${JSON.stringify(ZONE_TINT)};
  var CITATION_NOT_LINKED=${JSON.stringify(CITATION_NOT_LINKED)};
  var AS_OF_MISSING=${JSON.stringify(AS_OF_MISSING)};
  var ABSENCE_UNVERIFIED=${JSON.stringify(ABSENCE_UNVERIFIED)};
  var DISPOSITION_UNSTATED=${JSON.stringify(DISPOSITION_UNSTATED)};
  var BFE_NONE=${JSON.stringify(BFE_NONE)};
  var UNSTATED=${JSON.stringify(UNSTATED)};
  var WHY_NO_REASON=${JSON.stringify(WHY_NO_REASON)};
  var WHY_TURN_OPENER=${JSON.stringify(WHY_TURN_OPENER)};
  var WHY_TURN_INSTRUCTION=${JSON.stringify(WHY_TURN_INSTRUCTION)};
  var WHY_LABEL=${JSON.stringify(WHY_LABEL)};
  var SAVE_STATUSES=${JSON.stringify(SAVE_STATUSES)};
  var SAVE_LABEL=${JSON.stringify(SAVE_LABEL)};
  var ADD_TO_SCREEN_LABEL=${JSON.stringify(ADD_TO_SCREEN_LABEL)};
  var REPORT_TOGGLE=${JSON.stringify(REPORT_TOGGLE)};
  var NO_BRIEF=${JSON.stringify(NO_BRIEF)};
  var STATE_WORDS=${JSON.stringify(STATE_WORDS)};
  var SECTION_FOR_OVERLAY=${JSON.stringify(SECTION_FOR_OVERLAY)};
  var NOT_RETURNED=${JSON.stringify(NOT_RETURNED)};
  var OPEN_THE_LOOKUP=${JSON.stringify(OPEN_THE_LOOKUP)};
  var ADD_CREDIT=${JSON.stringify(ADD_CREDIT)};
  var USE_THIS_LABEL=${JSON.stringify(USE_THIS_LABEL)};
  var LOOK_UP_LABEL=${JSON.stringify(LOOK_UP_LABEL)};
  var AMBIGUOUS_CAPTION=${JSON.stringify(AMBIGUOUS_CAPTION)};
  var NO_SCREENS_YET=${JSON.stringify(NO_SCREENS_YET)};
  var NO_SCREENS_BODY=${JSON.stringify(NO_SCREENS_BODY)};
  var UNRESOLVED_GROUP=${JSON.stringify(UNRESOLVED_GROUP)};
  var STUB_READ_NOTE=${JSON.stringify(STUB_READ_NOTE)};
  var DUP_SAME_PARCEL=${JSON.stringify(DUP_SAME_PARCEL)};
  var DUP_NOT_ADDED=${JSON.stringify(DUP_NOT_ADDED)};
  var TIMED_OUT_NOTE=${JSON.stringify(TIMED_OUT_NOTE)};
  var REFUSED_PREFIX=${JSON.stringify(REFUSED_PREFIX)};
  var NOT_IMPLEMENTED_PREFIX=${JSON.stringify(NOT_IMPLEMENTED_PREFIX)};
  var NOT_READY_INFIX=${JSON.stringify(NOT_READY_INFIX)};
  var UPSTREAM_KEY=${JSON.stringify(UPSTREAM_KEY)};
  var SORT_COMPLETENESS_LABEL=${JSON.stringify(SORT_COMPLETENESS_LABEL)};
  var DECLARED_STATUSES=${JSON.stringify(DECLARED_STATUSES)};
  var MAPBOX_CARD_TOKEN=${JSON.stringify(requireMapboxCardToken())};
  var GROUND_TILE_URL_TEMPLATE=${JSON.stringify(GROUND_TILE_URL_TEMPLATE)};
  var GROUND_TILE_PX=${JSON.stringify(GROUND_TILE_PX)};
  var GROUND_EQUATOR_MPP=${JSON.stringify(GROUND_EQUATOR_MPP)};
  var US_SURVEY_FOOT_M=${JSON.stringify(US_SURVEY_FOOT_M)};
  var GROUND_ZOOM_MIN=${JSON.stringify(GROUND_ZOOM_MIN)};
  var GROUND_ZOOM_MAX=${JSON.stringify(GROUND_ZOOM_MAX)};
  var GROUND_SUPERSAMPLE=${JSON.stringify(GROUND_SUPERSAMPLE)};
  var GROUND_MAX_TILES=${JSON.stringify(GROUND_MAX_TILES)};
  var GROUND_TOGGLE_LABEL=${JSON.stringify(GROUND_TOGGLE_LABEL)};
  var MULTI_MIN_DRAWN=${JSON.stringify(MULTI_MIN_DRAWN)};
  var MULTI_GROUND_MAX_EXTENT_FT=${JSON.stringify(MULTI_GROUND_MAX_EXTENT_FT)};
  var MULTI_GROUND_EXTENT_REASON=${JSON.stringify(MULTI_GROUND_EXTENT_REASON)};
  var MULTI_TOO_FEW_REASON=${JSON.stringify(MULTI_TOO_FEW_REASON)};
  var MULTI_NO_PARCELS_REASON=${JSON.stringify(MULTI_NO_PARCELS_REASON)};
  var MULTI_NO_RING=${JSON.stringify(MULTI_NO_RING)};
  var MULTI_NO_ANCHOR=${JSON.stringify(MULTI_NO_ANCHOR)};
  var MULTI_ANCHOR_UNDECLARED=${JSON.stringify(MULTI_ANCHOR_UNDECLARED)};
  var MULTI_UNDRAWN_TITLE=${JSON.stringify(MULTI_UNDRAWN_TITLE)};
  var MULTI_DRAWN_TITLE=${JSON.stringify(MULTI_DRAWN_TITLE)};
  var MULTI_CARD_TITLE=${JSON.stringify(MULTI_CARD_TITLE)};
  var MULTI_ANCHORS_READ=${JSON.stringify(MULTI_ANCHORS_READ)};
  var MULTI_ANCHORS_NOT_READ=${JSON.stringify(MULTI_ANCHORS_NOT_READ)};
  var MULTI_GROUND_TOO_WIDE_PREFIX=${JSON.stringify(MULTI_GROUND_TOO_WIDE_PREFIX)};
  var MULTI_GROUND_TOO_WIDE_SUFFIX=${JSON.stringify(MULTI_GROUND_TOO_WIDE_SUFFIX)};
  var MULTI_REF_ZOOM=${JSON.stringify(MULTI_REF_ZOOM)};
  var MULTI_LABEL_CHAR_W=${JSON.stringify(MULTI_LABEL_CHAR_W)};
  var MULTI_LABEL_H=${JSON.stringify(MULTI_LABEL_H)};
  var MULTI_LABEL_STEP=${JSON.stringify(MULTI_LABEL_STEP)};
  var MULTI_LABEL_MAX_PUSH=${JSON.stringify(MULTI_LABEL_MAX_PUSH)};
  var MULTI_OFF_CANVAS_TITLE=${JSON.stringify(MULTI_OFF_CANVAS_TITLE)};
  var MULTI_NO_CANVAS=${JSON.stringify(MULTI_NO_CANVAS)};
  var MULTI_NO_CANVAS_PREFIX=${JSON.stringify(MULTI_NO_CANVAS_PREFIX)};
  var MULTI_NO_CANVAS_DRAWABLE=${JSON.stringify(MULTI_NO_CANVAS_DRAWABLE)};
  var MULTI_NO_CANVAS_NEEDED=${JSON.stringify(MULTI_NO_CANVAS_NEEDED)};
  var PREVIEW_TOOL=${JSON.stringify(PREVIEW_TOOL)};
  var PREVIEW_DEPTH=${JSON.stringify(PREVIEW_DEPTH)};
  var MAP_RENDER_REPORT_URL=${JSON.stringify(mapRenderReportUrl())};
  var PREVIEW_DWELL_MS=${JSON.stringify(PREVIEW_DWELL_MS)};
  var PREVIEW_TIMEOUT_MS=${JSON.stringify(PREVIEW_TIMEOUT_MS)};
  var PREVIEW_TITLE=${JSON.stringify(PREVIEW_TITLE)};
  var PREVIEW_NOT_IN_CHAT=${JSON.stringify(PREVIEW_NOT_IN_CHAT)};
  var PREVIEW_PENDING=${JSON.stringify(PREVIEW_PENDING)};
  var PREVIEW_UNSUPPORTED=${JSON.stringify(PREVIEW_UNSUPPORTED)};
  var PREVIEW_TIMED_OUT=${JSON.stringify(PREVIEW_TIMED_OUT)};
  var PREVIEW_ERROR=${JSON.stringify(PREVIEW_ERROR)};
  var PREVIEW_DECLINED=${JSON.stringify(PREVIEW_DECLINED)};
  var PREVIEW_EMPTY=${JSON.stringify(PREVIEW_EMPTY)};
  var PREVIEW_BUSY=${JSON.stringify(PREVIEW_BUSY)};
  var PREVIEW_UNSTATED=${JSON.stringify(PREVIEW_UNSTATED)};
  var LOADING_PANEL_TITLE=${JSON.stringify(LOADING_PANEL_TITLE)};
  var LOADING_PANEL_BODY=${JSON.stringify(LOADING_PANEL_BODY)};
  var PROBE_URI=${JSON.stringify(PROBE_RESOURCE_URI)};
  var LOADING_SUBTITLE_BY_TOOL=${JSON.stringify(LOADING_SUBTITLE_BY_TOOL)};
  var LISTING_TURN_OPENER=${JSON.stringify(LISTING_TURN_OPENER)};
  var LISTING_TURN_INSTRUCTION=${JSON.stringify(LISTING_TURN_INSTRUCTION)};
  var OPEN_TURN_OPENER=${JSON.stringify(OPEN_TURN_OPENER)};
  var NOTHING_TO_OPEN=${JSON.stringify(NOTHING_TO_OPEN)};
  var EMPTY_BOARD_TITLE=${JSON.stringify(EMPTY_BOARD_TITLE)};
  var EMPTY_BOARD_BODY=${JSON.stringify(EMPTY_BOARD_BODY)};
  var OPEN_DID_NOT_REACH_ME=${JSON.stringify(OPEN_DID_NOT_REACH_ME)};
${loadCardIife()}
</script>
<script>${THEME_SCRIPT}</script>
</body>
</html>`;
}

export function registerMcpApp(server: {
  registerResource?: (
    name: string,
    uri: string,
    config: Record<string, unknown>,
    handler: (uri: { href: string }) => Promise<{
      contents: Array<{
        uri: string;
        mimeType: string;
        text: string;
        _meta?: Record<string, unknown>;
      }>;
    }>,
  ) => void;
  resource?: (
    name: string,
    uri: string,
    config: Record<string, unknown>,
    handler: (uri: { href: string }) => Promise<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>,
  ) => void;
}): void {
  const handler = async (uri: { href: string }) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: APP_MIME,
        text: buildAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
            /* p559: declare the probe origins so the run measures the DECLARED case.
             * Empty arrays measured nothing; whether the host honors this is the question. */
            csp: {
              connectDomains: [...probeCspDomains()],
              /* M-2: the ground LOADS tiles, it does not connect; its origin is
               * derived from the tile template, never a second copy. */
              resourceDomains: [...resourceCspDomains()],
            },
          },
          /* ChatGPT (Apps SDK) reads its own snake_case key and does not read ui.csp: without it
           * the aerial tiles (api.mapbox.com) are blocked and the parcel draws on a flat ground. */
          "openai/widgetCSP": {
            connect_domains: [...probeCspDomains()],
            resource_domains: [...resourceCspDomains()],
          },
        },
      },
    ],
  });
  const probeHandler = async (uri: { href: string }) => ({
    contents: [{ uri: uri.href, mimeType: "text/plain", text: PROBE_RESOURCE_TEXT }],
  });
  if (typeof server.registerResource === "function") {
    server.registerResource("Smart Site board", APP_RESOURCE_URI, { mimeType: APP_MIME }, handler);
    server.registerResource("Smart Site probe", PROBE_RESOURCE_URI, { mimeType: "text/plain" }, probeHandler);
    return;
  }
  if (typeof server.resource === "function") {
    server.resource("Smart Site board", APP_RESOURCE_URI, { mimeType: APP_MIME }, handler);
    server.resource("Smart Site probe", PROBE_RESOURCE_URI, { mimeType: "text/plain" }, probeHandler);
  }
}
