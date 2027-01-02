/** Smart Site property card v2: one card that looks and works like the phone app. Entry point of the inline bundle. */
import ssTokens from "./phone-css/ss-tokens.css";
import ssBase from "./phone-css/ss-base.css";
import peTokens from "./phone-css/pe-tokens.css";
import peTouch from "./phone-css/pe-touch.css";
import peMobile from "./phone-css/pe-mobile.css";
import v2Tokens from "./phone-css/v2-tokens.css";
import rail from "./phone-css/rail.css";
import cardCss from "./phone-css/card.css";
import opener from "./phone-css/opener.css";
import watching from "./phone-css/watching.css";
import reportsScreen from "./phone-css/reports-screen.css";
import reader from "./phone-css/reader.css";
import credits from "./phone-css/credits.css";
import layout from "./card.css";
import listCss from "./list.css";
import inter from "./phone-css/fonts/InterVariable-latin.woff2";

import { createHeightPoster, frameFit } from "./card-height.js";
import { assembleReport, decodeBase64, type ReportFile } from "./chunks.js";
import { escapeStep, exitFullButton } from "./fullscreen.js";
import { houseArgs, housesBody, planOffered, railPlanButton, SAMPLE_HOUSES, storiesOf } from "./houses.js";
import {
  STUDY_KINDS, STUDY_NAMES, type CreditNotice, type FactGroup, type PropertyModel, type StudyKind, type StudyState,
  cardParts, creditNotice, dateLabel, httpsUrl, parseFacts, parseProperty, parseStudies, parseStudy, placeLabel, street, toolPayload, viewOnly,
} from "./contract.js";
import { copyText } from "./copy.js";
import { createFallback } from "./fallback.js";
import { createHost, localHost, tapAgain } from "./host.js";
import { ICONS } from "./icons.js";
import { createList, parseList } from "./list.js";
import { createMap, type PlanDrag, type StudyLayers } from "./map.js";
import { depthRampCss } from "../flood-study-style.js";
import {
  checkState, contextText, faceStreet, frameToLngLat, lngLatToFrame, moveTo, parsePlanView, placedParts, planArg, planState,
  PLAN_FIT_NOT_ALLOWED, type PlanState, type Pt,
} from "./plan.js";
import { showPdf, type PdfView } from "./viewer.js";
import { MORE_CSS, MORE_ICON, createMore, showsLicensed } from "./more.js";
import { layers3dHtml } from "./layers3d.js";
import { createModel3d, modelLegend, type Model3d, type ModelBase, type ModelData, type ModelOver, type ModelProbe } from "./model3d.js";
import { loadSiteModel } from "./site-model-load.js";
import { ALL_LOTS_ICON, lotMessage, openMessageParcel, originAllowed, parseBrowse, postTargets, readyMessage, SHARED_STUDY_ON_BY_DEFAULT, tapOpens, type BrowseInfo, type BrowseMap } from "./browse.js";

const POLL_MS = 5000;
const POLL_LIMIT_MS = 6 * 60 * 1000;

/* ---------- styles and font ---------- */
// PROTOTYPE: the 3D view sits over the map in the same box; its storm bar sits on the ground picture.
const V3D_CSS = `
#v3d { position: absolute; inset: 0 0 108px 0; z-index: 4; background: var(--ss-sunken); }
#card:not(.is-full) #v3d { inset: 0; }
.v3d-canvas { display: block; width: 100%; height: 100%; touch-action: none; cursor: grab; }
.v3d-msg { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 10px; padding: 16px; text-align: center; color: var(--ss-text-2); font-size: var(--ss-fs-14); }
.v3d-bar { position: absolute; left: 12px; right: 12px; bottom: 12px; z-index: 12; display: grid; gap: 6px; justify-items: start; pointer-events: none; }
#card.is-full .v3d-bar { bottom: 120px; }
.v3d-bar > * { pointer-events: auto; }
.v3d-storms { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; border-radius: var(--ss-r-full); background: var(--ss-panel); border: 1px solid var(--ss-line); box-shadow: var(--ss-sh-2); }
#card .pe-btn.v3d-st { height: 30px; padding: 0 10px; border-radius: var(--ss-r-full); border: 0; background: transparent; color: var(--ss-text); font: 600 var(--ss-fs-12)/1 var(--ss-font); }
#card .pe-btn.v3d-st[aria-pressed=true] { background: var(--ss-accent); color: var(--ss-on-accent); }
.v3d-read { padding: 4px 10px; border-radius: var(--ss-r-8); background: var(--ss-panel); border: 1px solid var(--ss-line); font-size: var(--ss-fs-12); line-height: 1.35; max-width: 100%; }
.v3d-key { display: flex; align-items: center; gap: 6px; }
.v3d-key i { display: inline-block; width: 46px; height: 8px; border-radius: 4px; }
.v3d-key { flex-wrap: wrap; }
.m3-sw { display: inline-flex; align-items: center; gap: 4px; }
.m3-sw i { width: 10px !important; height: 10px !important; border-radius: 2px !important; }
.m3-wet { color: #1E6FD9; font-weight: 600; }
.m3-hint { color: var(--ss-text-2); }
#card .pe-btn.m3-x { height: 22px; min-width: 22px; padding: 0 6px; border: 0; background: transparent; color: var(--ss-text-2); font-size: 16px; vertical-align: middle; }
.m3-files { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 0; }
#card .pe-btn.m3-file { height: 36px; padding: 0 14px; border-radius: var(--ss-r-full); border: 1px solid var(--ss-line); background: var(--ss-panel); color: var(--ss-accent); font: 600 var(--ss-fs-13, 13px)/1 var(--ss-font); }
.m3-note { margin: 4px 0 0; color: var(--ss-text-2); font-size: var(--ss-fs-12); }
.sh { display: grid; gap: 14px; padding: 4px 14px 10px; }
.sh-blk p { margin: 8px 0 0; color: var(--ss-text-2); font-size: 13px; line-height: 1.45; }
.sh-field { display: flex; align-items: center; gap: 4px; padding: 2px 2px 2px 12px; border-radius: var(--ss-r-8); background: var(--ss-sunk, rgba(127,127,127,.12)); }
.sh-url { flex: 1; min-width: 0; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sh-manual .sh-url { user-select: all; -webkit-user-select: all; -webkit-touch-callout: default; }
#card .pe-btn.sh-copy { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 40px; min-width: 40px; padding: 0 10px; border: 0; border-radius: var(--ss-r-8); background: transparent; color: var(--ss-accent); font: 600 13px/1 var(--ss-font); }
.sh-btns { display: flex; flex-wrap: wrap; gap: 8px; }
#card .pe-btn.sh-b { height: 40px; padding: 0 16px; border-radius: var(--ss-r-full); border: 1px solid var(--ss-line); background: var(--ss-panel); color: var(--ss-accent); font: 600 14px/1 var(--ss-font); }
#card .pe-btn.sh-b.sh-pri { background: var(--ss-accent); border-color: transparent; color: var(--ss-on-accent, #fff); }
#sheet, #sheet .cs, .sh-blk, .sh-field { min-width: 0; max-width: 100%; box-sizing: border-box; }
.sh-note { margin: 0; overflow-wrap: anywhere; font-size: 13px; color: var(--ss-text-2); }
#card .pe-btn.v3d-z { box-sizing: border-box; display: grid; place-items: center; width: var(--ss-hit); height: var(--ss-hit); border-radius: var(--ss-r-full); background: var(--ss-panel); color: var(--ss-text); border: 1px solid var(--ss-line); box-shadow: var(--ss-sh-2); font: 600 18px/1 var(--ss-font); padding: 0; }
#card { --ss-stage: 440px; }
@media (min-width: 600px) { #card { --ss-stage: 560px; } }
/* A card page in a frame shorter than its content: map and lot bar stay on top, the rest scrolls beneath them. */
html.ss-short #card:not(.is-full) { overflow: clip; }
html.ss-short #card:not(.is-full) #stage { position: sticky; top: 0; z-index: 41; height: min(55vh, var(--ss-stage)); }
html.ss-short #card:not(.is-full) .v2-rail { position: sticky; top: var(--ss-stage-now); z-index: 42; }
/* The map's buttons take a second column rather than run past a short map. */
html.ss-short #card:not(.is-full) .pe-map-view-controls.pe-map-view-controls--mobile { flex-wrap: wrap-reverse; align-content: flex-start; align-items: flex-start; max-height: calc(100% - 24px); }
/* A shared link has no page around it naming the property: the address keeps its own line in the lot bar. */
#card.is-link:not(.is-full) .v2-rail { height: auto; grid-template-rows: auto var(--v2-rail-slot); }
#card.is-link:not(.is-full) .pe-btn.v2-rail-title { flex-direction: column; align-items: flex-start; height: auto; gap: 2px; padding-top: 6px; padding-bottom: 6px; }
#card.is-link:not(.is-full) :is(.v2-rail-addr, .v2-rail-facts) { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; -webkit-line-clamp: none; line-clamp: none; display: block; }
/* The 3D reading box keeps to a few lines on a short map, so the map's buttons stay clear of it. */
html.ss-short #card:not(.is-full) .v3d-read { max-height: 48px; overflow-y: auto; }
html.ss-short #card:not(.is-full) #stage:has(#v3dbar:not([hidden])) .pe-map-view-controls.pe-map-view-controls--mobile { max-height: calc(100% - 130px); }
/* The map's rotate handle is not part of the 3D view. */
#card.is-noai:has(#v3d:not([hidden])) :is(.m-knob, .m-grab) { display: none; }
.ss-house:empty { display: none; }
.ss-house { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px var(--ss-sp-4); border-top: 1px solid var(--ss-line); background: var(--ss-panel); }
#card .ss-house .cs-btn { flex: 1 1 200px; height: 40px; min-height: 40px; gap: 8px; }
.ss-house svg { width: 20px; height: 20px; flex: none; }
#card .pe-btn#btn-house svg { width: 22px; height: 22px; }
.ss-cta:empty { display: none; }
.ss-cta { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px var(--ss-sp-4); border-top: 1px solid var(--ss-line); background: var(--ss-panel); }
#card a.pe-btn.ss-out { display: inline-flex; flex: 1 1 220px; align-items: center; justify-content: center; min-height: 44px; padding: 0 16px; border-radius: var(--ss-r-full); border: 1px solid var(--ss-line); background: var(--ss-panel); color: var(--ss-accent); font: 600 var(--ss-fs-14)/1.2 var(--ss-font); text-align: center; text-decoration: none; box-sizing: border-box; }
#card a.pe-btn.ss-out[data-variant=primary] { background: var(--ss-accent); border-color: transparent; color: var(--ss-on-accent); }
.cs-actions a.pe-btn.ss-out { flex: 1 1 140px; }
.ss-pub:empty { display: none; }
.ss-pub { border-top: 1px solid var(--ss-line); background: var(--ss-panel); padding: 12px 0; }
.ss-pub h1 { margin: 0; padding: 0 var(--ss-sp-4); font-size: var(--ss-fs-20); line-height: var(--ss-lh-20); }
.ss-pub p { margin: 4px 0; padding: 0 var(--ss-sp-4); color: var(--ss-text-2); font-size: var(--ss-fs-14); }
.ss-pub .v2c { padding: 0 var(--ss-sp-4); }
.cs-l3 { padding: 0 var(--ss-sp-4) var(--ss-sp-3); font-size: var(--ss-fs-14); }
.cs-l3 h5 { margin: 8px 0 2px; font-size: var(--ss-fs-12); letter-spacing: .06em; text-transform: uppercase; color: var(--ss-text-2); }
`;
const style = document.createElement("style");
style.textContent = [ssTokens, ssBase, peTokens, peTouch, peMobile, v2Tokens, rail, cardCss, opener, watching, reportsScreen, reader, credits, layout, MORE_CSS, V3D_CSS, listCss]
  .join("\n")
  // The font is added from bytes below; a url() would be a request the sandbox refuses.
  .replace(/@font-face\s*\{[^}]*\}/g, "");
document.head.appendChild(style);
try {
  const font = new FontFace("Inter", decodeBase64(inter).buffer as ArrayBuffer, { weight: "100 900" });
  document.fonts.add(font);
  void font.load().catch(() => undefined);
} catch {
  /* the token stack falls back to the system face */
}

const root = document.documentElement;
root.setAttribute("data-pe-phone-e", "1");
root.setAttribute("data-pe-phone-layout", "v2");
root.setAttribute("data-pe-mobile", "1");
root.setAttribute("data-theme", window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark");

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const btn = (act: string, label: string, variant = "secondary", extra = "") =>
  `<button type="button" class="pe-btn cs-btn" data-variant="${variant}" data-act="${act}" ${extra}>${label}</button>`;

const PLAN_ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-7 9 7v9H3z"/><path d="M9 20v-6h6v6"/></svg>`;
const SHARE_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>`;
/* ---------- state ---------- */
let model: PropertyModel | null = null;
let modelKey = "";
let displayMode = "inline";
type Sheet = "layers" | "share" | "account" | "plan" | "houses" | StudyKind | null;
let sheet: Sheet = null;
/** place_my_plan: the plan on the lot, where it is now. */
let plan: PlanState | null = null;
let planIdea = 0;
let planNote: string | null = null;
let planSaving = false;
let planCredit: CreditNotice | null = null;
let contextTimer: number | undefined;
/** The host has no AI (hostContext.ai or payload ai "none"): the card offers the sample houses itself. */
let hostNoAi = false;
/** The sample house being placed, and why the last one could not be. */
let houseBusy: number | null = null;
let houseNote: string | null = null;
let detailsOpen = false;
let askingDetails = false;
let detailFacts: FactGroup[] | null = null;
let detailsBusy = false;
let detailsError: string | null = null;
let detailsCredit: CreditNotice | null = null;
let attrOpen = false;
let mapMoved = false;
const layersOn = { aerial: true, lot: true, flood: false, zoning: false, study: false };
/** The paid flood study's map layers (flood_map), drawn like the phone once Flood is ready. */
let studyMap: StudyLayers | null = null;
let studyMapAsked = false;
const studyCredit: Partial<Record<StudyKind, CreditNotice>> = {};
const studyNote: Partial<Record<StudyKind, string>> = {};
const retry = new Set<StudyKind>();
const checking = new Set<StudyKind>();
const checked = new Set<StudyKind>();
const polls = new Map<StudyKind, { deadline: number; timer: number }>();
const reports = new Map<string, ReportFile>();

/* ---------- shell ---------- */
document.body.innerHTML = `<div id="card"><div class="boot" id="boot">Opening the property…</div><div id="list" hidden></div><div id="ui" hidden>
<div id="back" hidden><button type="button" class="ssl-btn" data-act="back">Back to list</button></div>
<div id="stage">
<div id="map" role="application" aria-label="Map"></div>
<div class="boot" id="nomap" hidden>No map location on record for this property.</div>
<div class="ss-brand">${ICONS.brand}<span>SMART SITE</span><span id="preview" hidden>· PREVIEW DATA</span></div>
<div class="pe-map-view-controls pe-map-view-controls--mobile" id="controls">
<button type="button" class="pe-btn ss-mapbtn ss-no-hit" data-variant="bare" data-act="layers" id="btn-layers" aria-label="Layers" aria-pressed="false">${ICONS.layers}</button><button type="button" class="pe-btn ss-mapbtn" data-variant="bare" data-act="share" id="btn-share" aria-label="Share" aria-pressed="false" hidden>${SHARE_ICON}</button><button type="button" class="pe-btn btn-2d" data-variant="bare" data-act="view3d" id="btn-3d" aria-pressed="false">3D</button><button type="button" class="pe-btn v3d-z" data-variant="bare" data-act="houses" id="btn-house" aria-label="Place a house" title="Place a house" hidden>${PLAN_ICON}</button><button type="button" class="pe-btn v3d-z" data-variant="bare" data-act="expand" id="btn-expand" aria-label="Full screen"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button><button type="button" class="pe-btn v3d-z" data-variant="bare" data-act="v3d-n" id="v3d-n" aria-label="North up, from above" hidden><svg id="v3d-n-i" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 3l4 9h-8z" fill="#E53935"/><path d="M12 21l-4-9h8z" fill="currentColor" opacity=".35"/><text x="12" y="10.5" font-size="0" /></svg></button><button type="button" class="pe-btn v3d-z" data-variant="bare" data-act="v3d-in" id="v3d-in" aria-label="Closer" hidden>+</button><button type="button" class="pe-btn v3d-z" data-variant="bare" data-act="v3d-out" id="v3d-out" aria-label="Farther" hidden>−</button><button type="button" class="pe-btn v2-locate-me" data-variant="subtle" data-act="locate" id="btn-locate" aria-label="Center on the lot" title="Center on the lot">${ICONS.locate}</button></div>
<div class="cs-mapbox" id="attr"></div>
<div class="v2-legend" id="legend" hidden></div>
<div id="v3d" hidden></div>
<div class="v3d-bar" id="v3dbar" hidden></div>
<div id="sheet"></div>
</div>
<nav class="v2-rail" id="rail" aria-label="Selected parcel"></nav>
<div class="ss-house" id="housebar"></div>
<div class="ss-pub" id="pub"></div>
<div id="morerow"></div>
<div id="ask"></div>
<div id="below"></div>
<div id="morebelow"></div>
<div id="details"></div>
<div class="ss-cta" id="cta"></div>
<div class="v2-reader" role="dialog" aria-label="Report" id="reader" hidden>
<header class="v2-reader-bar"><button type="button" class="pe-btn v2-reader-btn" data-variant="bare" data-act="reader-close" aria-label="Close the report">${ICONS.back}</button>
<h1 class="v2-reader-title" id="reader-title"></h1><button type="button" class="pe-btn v2-reader-act" data-variant="bare" data-act="reader-full" id="reader-full">Full screen</button><button type="button" class="pe-btn v2-reader-act" data-variant="bare" data-act="download" id="reader-download" hidden>Download</button></header>
<div class="v2-reader-well" id="well"></div>
<div class="v2-reader-foot" id="reader-foot" hidden><span id="reader-count"></span>
<span class="v2-zoom"><button type="button" class="pe-btn" data-variant="bare" data-act="zoom-out" aria-label="Zoom out">−</button><span id="reader-zoom">100%</span><button type="button" class="pe-btn" data-variant="bare" data-act="zoom-in" aria-label="Zoom in">+</button></span>
<button type="button" class="pe-btn v2-reader-act" data-variant="bare" data-act="reader-tab" id="reader-tab">Open in new tab</button></div>
</div></div></div>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const card = $("card");

// Armed before anything else is built: a map or draw that throws in a host (Grok, 12-27) must still end in the link.
const fallback = createFallback((html) => {
  $("ui").hidden = true;
  $("boot").hidden = false;
  $("boot").innerHTML = html;
});

/** Set once the card is built. A result that comes sooner (ChatGPT hands toolOutput over as the host is made) waits for it. */
let booted = false;
let early: { result: unknown } | null = null;
function takeResult(result: unknown) {
  const data = toolPayload(result).data;
  const next = parseProperty(data);
  // Find a lot (the shared-map card on /card/browse only; __SS_BROWSE__ is false in the classic build).
  if (__SS_BROWSE__) {
    const b = parseBrowse(data);
    if (b && browse) {
      browse.setUp(b, data!, next);
      if (!next) {
        try {
          browse.show({ center: b.center, zoom: b.zoom });
          fallback.drawn();
        } catch (err) {
          console.error("smart site card: draw failed", err);
          fallback.failed(result);
        }
        return;
      }
    }
  }
  const rows = next ? null : parseList(data);
  if (rows) {
    try {
      // A repeat of the list on screen (or behind an opened property) changes nothing.
      if (list.set(rows)) showList();
      fallback.drawn();
    } catch (err) {
      console.error("smart site card: draw failed", err);
      fallback.failed(result);
    }
    return;
  }
  if (!next) return fallback.undrawable(result);
  $("back").hidden = true;
  $("list").hidden = true;
  try {
    load(next);
    fallback.drawn();
  } catch (err) {
    console.error("smart site card: draw failed", err);
    fallback.failed(result);
  }
}

const host = createHost({
  toolResult: (result) => {
    if (booted) return takeResult(result);
    early = { result };
    fallback.input(result); // its parcel, for the link if the map never builds
  },
  toolInput: (args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (!model && (a.queries || a.parcelNodeIds || a.screenId || a.filters)) $("boot").textContent = "Opening your properties…";
    fallback.input(args);
  },
  theme: (t) => root.setAttribute("data-theme", t),
  noAi: () => {
    if (hostNoAi) return;
    hostNoAi = true;
    if (model) render();
  },
  displayMode: (mode) => {
    displayMode = mode;
    card.classList.toggle("is-full", mode === "fullscreen");
    $("reader-full").textContent = mode === "fullscreen" ? "Exit full screen" : "Full screen";
    try {
      render();
      if (__SS_BROWSE__ && browse?.info && !model) browse.renderSheet();
      fitHost();
      requestAnimationFrame(() => view?.relayout());
    } catch {
      /* not drawn yet, or the draw failed: the fallback says so */
    }
  },
  insets: (i) => {
    for (const [k, v] of Object.entries(i)) card.style.setProperty("--inset-" + k, v + "px");
  },
});

const map = createMap($("map"), {
  fullscreen: () => displayMode === "fullscreen",
  covered: () => {
    if (displayMode !== "fullscreen") return 0; // in the chat, panels open below the map
    const open = sheet && sheet !== "layers" ? document.querySelector<HTMLElement>("#sheet .cs") : null;
    return open ? Math.max(0, $("map").clientHeight - open.offsetTop) : 0;
  },
  // "Center on the lot" only shows once the map has been moved off the lot.
  onMoved: (moved) => {
    mapMoved = moved;
    if (model) $("btn-locate").hidden = !moved || model.parcel.center === null || (sheet !== null && sheet !== "layers" && displayMode === "fullscreen");
  },
  onPlanDrag: (d) => dragPlan(d),
  onPlanDrop: () => tellAi(),
  onPlanKey: (key, big) => {
    if (!plan) return;
    const step = big ? 5 : 1;
    if (key === "r" || key === "R") setPlan(moveTo(plan, { turnDeg: plan.spot.turnDeg + (big ? -15 : 15) }));
    else setPlan(moveTo(plan, {
      eastFt: plan.spot.eastFt + (key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0),
      northFt: plan.spot.northFt + (key === "ArrowDown" ? -step : key === "ArrowUp" ? step : 0),
    }));
    tellAi();
  },
});

/* ---------- the plan on the lot ---------- */
/** The plan, the buildable area and the buildings as [lng, lat], for the flat map and the 3D view. */
function planShapes() {
  if (!plan) return null;
  const at = plan.view.anchor;
  const ll = (r: Pt[]) => frameToLngLat(at, r) as [number, number][];
  const back = Math.max(...plan.parts.flatMap((p) => p.ringFt.map((q) => q[1])));
  const a = (plan.spot.turnDeg * Math.PI) / 180;
  const [centre, handle] = ll([[plan.spot.eastFt, plan.spot.northFt], [plan.spot.eastFt - Math.sin(a) * back, plan.spot.northFt + Math.cos(a) * back]]);
  return {
    area: ll(plan.view.site.area),
    buildings: plan.view.site.buildings.map((b) => ll(b.ringFt)),
    parts: placedParts(plan).map((p) => ll(p.ringFt)),
    stories: storiesOf(plan.plan.label),
    centre: centre!,
    handle: handle!,
    fits: checkState(plan).fits,
    marks: (plan.view.candidates ?? [])
      .map((c, i) => ({ c, n: i + 1 }))
      .filter(({ c }) => c.eastFt !== plan!.spot.eastFt || c.northFt !== plan!.spot.northFt)
      .map(({ c, n }) => ({ at: ll([[c.eastFt, c.northFt]])[0]!, n })),
  };
}
function drawPlanShapes() {
  const shapes = planShapes();
  map.setPlan(shapes);
  view3d?.setPlan(shapes);
}
function setPlan(next: PlanState) {
  if (next === plan) return;
  plan = next;
  planNote = null;
  planCredit = null;
  drawPlanShapes();
  if (sheet === "plan") renderSheet();
  fitHost();
}
function dragPlan(d: PlanDrag) {
  if (!plan) return;
  const at = plan.view.anchor;
  if (d.kind === "move") {
    const [from, to] = lngLatToFrame(at, [d.from, d.to]);
    // The unrounded position is kept while dragging, so small moves add up.
    drag ??= { east: plan.spot.eastFt, north: plan.spot.northFt };
    drag.east += to![0] - from![0];
    drag.north += to![1] - from![1];
    setPlan(moveTo(plan, { eastFt: drag.east, northFt: drag.north }));
  } else {
    const [to] = lngLatToFrame(at, [d.to]);
    // The handle sits at the back of the plan, which points north at no turn.
    const turn = (Math.atan2(to![1] - plan.spot.northFt, to![0] - plan.spot.eastFt) * 180) / Math.PI - 90;
    setPlan(moveTo(plan, { turnDeg: Math.round(turn) }));
  }
}
let drag: { east: number; north: number } | null = null;
/** On release: the AI is told where the plan ended up. */
function tellAi() {
  drag = null;
  window.clearTimeout(contextTimer);
  contextTimer = window.setTimeout(() => {
    if (plan) void host.updateModelContext(contextText(plan, checkState(plan)));
  }, 300);
}
async function keepPlan() {
  if (!plan || planSaving) return;
  const owner = modelKey;
  const sent = plan.spot;
  planSaving = true;
  planNote = null;
  planCredit = null;
  renderSheet();
  try {
    const { data, isError } = await call("keep_plan", { plan: planArg(plan) });
    if (owner !== modelKey) return;
    planCredit = creditNotice(data, model!.account.creditsUrl);
    const ok = data?.kept === true && !isError;
    if (ok && plan.spot === sent) plan = { ...plan, kept: true };
    planNote = ok ? null : typeof data?.message === "string" ? data.message : "That could not be saved just now.";
  } catch (err) {
    if (owner !== modelKey) return;
    planNote = tapAgain(err) ?? (hostNoAi ? "That could not be saved just now." : "That could not be saved from here. Ask your AI to save this property with the plan.");
  }
  planSaving = false;
  renderSheet();
  tellAi();
  fitHost();
}
function planBody(): string {
  if (!plan) {
    const ideas = model!.plan?.ideas ?? [];
    return `<div class="cs-pad pl"><p class="pl-fit" data-fits="false">None of these could be drawn.</p>${ideas.map((i) => `<p class="pl-sub">${esc(i.label)}: ${esc(i.reason)}</p>`).join("")}</div>`;
  }
  const p = plan.plan;
  const c = checkState(plan);
  const ideas = plan.view.ideas;
  const parts = plan.parts.filter((x) => x.name !== "building").map((x) => `<li>${esc(x.label)}</li>`).join("");
  const ftIn = (ft: number) => `${Math.floor(Math.round(ft * 12) / 12)}'-${Math.round(ft * 12) % 12}"`;
  const list = ideas
    ? `<ul class="pl-ideas">${ideas.map((i, n) => `<li><button type="button" class="pe-btn pl-idea" data-variant="bare" data-act="plan-idea" data-i="${n}" aria-pressed="${n === planIdea}" ${i.plan ? "" : "disabled"}><b>${esc(i.label)}</b><span>${esc(i.size)}</span><span data-fits="${i.fits}">${esc(i.fits ? "Fits" : i.reason)}</span></button></li>`).join("")}</ul>`
    : "";
  const ranked = plan.view.candidates ?? [];
  const spots = ranked.length > 1
    ? `<ul class="pl-ideas" aria-label="Spots">${ranked.map((s, n) => `<li><button type="button" class="pe-btn pl-idea" data-variant="bare" data-act="plan-spot" data-i="${n}" aria-pressed="${s.eastFt === plan!.spot.eastFt && s.northFt === plan!.spot.northFt && s.turnDeg === plan!.spot.turnDeg}"><b>Spot ${n + 1}</b><span>${esc(s.reason)}</span></button></li>`).join("")}</ul>`
    : "";
  const street = faceStreet(plan) !== null;
  const keep = plan.kept
    ? `<p class="pl-sub" role="status">${ICONS.check} Kept on this property.</p>`
    : planCredit
      ? creditBlock(planCredit)
      : `<p class="pl-sub">Save this property to keep the plan here.</p><div class="cs-actions">${btn("plan-keep", planSaving ? "Saving…" : "Save this property", "primary", planSaving ? "disabled" : "")}</div>`;
  return `<div class="cs-pad pl">
<p class="pl-size"><b>${esc(p.label)}</b> ${esc(`${ftIn(p.widthFt)} × ${ftIn(p.depthFt)}`)}</p>${parts ? `<ul class="pl-parts">${parts}</ul>` : ""}
<p class="pl-fit" role="status" data-fits="${c.fits}">${esc(c.line)}</p>
${spots}<p class="pl-sub">${esc(c.checked)}</p>
<p class="pl-sub pl-allowed">${esc(PLAN_FIT_NOT_ALLOWED)}</p>
<div class="cs-actions" role="group" aria-label="Turn the plan">${btn("plan-left", "Turn left", "secondary")}${btn("plan-right", "Turn right", "secondary")}${street ? btn("plan-street", "Face the street", "secondary") : ""}${plan.moved ? btn("plan-reset", "Put it back", "secondary") : ""}</div>
<p class="pl-sub">${show3d ? "Switch to the map to drag it." : "Drag the plan on the map to move it."}${street ? "" : " No street front is on record for this lot."}</p>
${keep}${planNote ? `<p class="pl-sub" role="alert">${esc(planNote)}</p>` : ""}${canPlaceHouse(model!) ? `<div class="cs-actions">${btn("houses", "Choose another house")}</div>` : ""}${list}</div>`;
}
/* ---------- sample houses ---------- */
/**
 * The lot bar's Plan button (place a building): a lot on the map, in an AI chat, the signed-in web card, or Smart Site's
 * own public card page (signed out, picking one asks to sign in). Never a share link or an envelope. The pick calls
 * place_my_plan through the host, as the AI would (Nick 01-01: a capability nobody sees is never used).
 */
function canPlaceHouse(m: PropertyModel): boolean {
  return planOffered(m);
}
/** The big "Place a house" button under the map: only a host with no AI, where nobody can ask for a plan in words. */
function houseBarShown(m: PropertyModel): boolean {
  return hostNoAi && planOffered(m);
}
function renderHouseEntry() {
  const m = model!;
  const can = houseBarShown(m);
  const full = displayMode === "fullscreen";
  card.classList.toggle("is-noai", hostNoAi);
  $("btn-house").hidden = !can || full === false;
  $("housebar").innerHTML = can && !full && sheet !== "houses" && sheet !== "plan" ? btn("houses", `${PLAN_ICON}<span>Place a house</span>`, "primary") : "";
}
function openHouses() {
  sheet = "houses";
  houseNote = null;
  more.closePanel();
  askingDetails = false;
  detailsOpen = false;
  render();
  map.fit();
}
async function placeHouse(i: number) {
  const house = SAMPLE_HOUSES[i];
  if (!house || houseBusy !== null) return;
  // The public page places nothing: the same way out as a study's "Sign in to run".
  if (model!.hostPage) return host.openLink(model!.account.creditsUrl, true);
  const owner = modelKey;
  houseBusy = i;
  houseNote = null;
  renderSheet();
  let note: string | null = "That could not be placed just now. Try again.";
  try {
    const { data } = toolPayload(await host.callTool("place_my_plan", houseArgs(model!.parcel.id, house)));
    if (owner !== modelKey) return;
    const view = parsePlanView(data?.plan);
    const next = view ? planState(view) : null;
    if (view && next) {
      model!.plan = view;
      planIdea = 0;
      note = null;
      setPlan(next);
      // Another sheet may have been opened while the house was on its way.
      if (sheet === "houses") sheet = "plan";
    } else {
      const why = data?.reasonDisplayText ?? data?.message;
      if (typeof why === "string" && why) note = why;
    }
  } catch (err) {
    if (owner !== modelKey) return;
    note = tapAgain(err) ?? note;
  }
  houseBusy = null;
  houseNote = note;
  render();
  if (!note) {
    map.fit();
    tellAi();
  }
}

/* ---------- the multi-property list ---------- */
const list = createList({
  el: $("list"),
  call: (name, args) => host.callTool(name, args),
  sendMessage: (text) => host.sendMessage(text),
  openLink: (url) => host.openLink(url),
  brand: ICONS.brand,
  fit: () => fitHost(),
  show: (next) => {
    $("list").hidden = true;
    $("boot").hidden = true;
    $("ui").hidden = false;
    $("back").hidden = false;
    modelKey = "";
    load(next);
  },
});
function showList() {
  closeReport();
  for (const p of polls.values()) clearTimeout(p.timer);
  polls.clear();
  model = null;
  modelKey = "";
  $("boot").hidden = true;
  $("ui").hidden = true;
  $("back").hidden = true;
  $("list").hidden = false;
  list.render();
}

// load() uses state declared further down, so a held result is drawn once the whole module has run.
queueMicrotask(() => {
  booted = true;
  if (!early) return;
  const { result } = early;
  early = null;
  takeResult(result);
});

/** A hosted card page inside another page's frame. */
const framedPage = !!localHost() && window.parent !== window;
/**
 * The content height to report. On a framed card page it also picks the layout: a frame shorter than the content keeps
 * the map on top at a smaller height with the lot bar under it, and the rest scrolls beneath (SHORT_CSS).
 */
function contentHeight(): number {
  const cardHeight = card.getBoundingClientRect().height;
  const stage = $("stage");
  if (!framedPage || !stage) return Math.ceil(cardHeight);
  const fit = frameFit({ cardHeight, stageHeight: stage.offsetHeight, stageNormal: parseFloat(getComputedStyle(card).getPropertyValue("--ss-stage")) || stage.offsetHeight, frameHeight: window.innerHeight });
  root.classList.toggle("ss-short", fit.short);
  // Read after the toggle: the lot bar sticks right under the map as it is now.
  if (fit.short) card.style.setProperty("--ss-stage-now", `${stage.offsetHeight}px`);
  return fit.natural;
}
const postHeight = createHeightPoster({
  framed: framedPage,
  height: () => (displayMode === "fullscreen" ? null : contentHeight()),
  post: (message) => window.parent.postMessage(message, "*"),
  frame: (run) => requestAnimationFrame(run),
});

function fitHost() {
  if (displayMode === "fullscreen") {
    root.classList.remove("ss-short");
    return;
  }
  host.notifyHeight(contentHeight());
  postHeight();
}

/* ---------- PROTOTYPE: More, and the lot in 3D ---------- */
const more = createMore({
  esc,
  call,
  signedIn: () => showsLicensed(model),
  render: () => render(),
  openRecord: () => { sheet = null; if (detailFacts || detailsBusy) detailsOpen = true; else askingDetails = true; },
  closeOthers: () => { if (sheet !== null) sheet = null; detailsOpen = false; askingDetails = false; },
  closeIcon: ICONS.close,
  headExtra: () => exitFullButton(displayMode),
});
function renderMore() {
  const across = $("morerow").querySelector(".mrow-bar")?.scrollLeft ?? 0;
  $("morerow").innerHTML = more.rowHtml();
  const bar = $("morerow").querySelector(".mrow-bar");
  if (bar) bar.scrollLeft = across;
  const el = $("morebelow");
  const scrolled = el.querySelector(".cs")?.scrollTop ?? 0;
  el.innerHTML = more.panelHtml();
  const panel = el.querySelector(".cs");
  if (panel) panel.scrollTop = scrolled;
}

let view3d: Model3d | null = null;
let site3d: ModelData | null = null;
/** The property whose model is being loaded. */
let site3dBusy: string | null = null;
let site3dError: string | null = null;
let site3dNote: string | null = null;
let site3dRetry = false;
let show3d = false;
let probe: ModelProbe | null = null;
const STORM_LABEL = (y: number) => `${y}-yr`;
async function load3d() {
  if (site3d || site3dBusy === modelKey) return;
  const owner = modelKey;
  site3dBusy = owner;
  site3dError = null;
  site3dNote = null;
  site3dRetry = false;
  render();
  const out = await loadSiteModel(async (offset) => (await call("site_model", { offset })).data, {
    // closing the 3D view or opening another property stops the asking
    alive: () => owner === modelKey && show3d,
    onPreparing: (message) => {
      site3dNote = message;
      render();
    },
  });
  if (site3dBusy !== owner) return;
  site3dBusy = null;
  if (owner !== modelKey || !out) return;
  if (out.ok) site3d = out.model as ModelData;
  else {
    site3dError = out.message;
    site3dRetry = out.retry;
  }
  render();
}
/** A host that asked for 3D gets it as the property opens; Map is still one tap away. A lot with no point has no 3D. */
function open3d() {
  if (show3d || !model || model.parcel.center === null) return;
  show3d = true;
  void load3d();
  render();
}
const fmtFt = (x: number) => `${x.toFixed(1)} ft`;
function render3d() {
  const box = $("v3d");
  box.hidden = !show3d;
  $("btn-3d").textContent = show3d ? "Map" : "3D";
  $("btn-3d").setAttribute("aria-pressed", String(show3d));
  $("btn-3d").setAttribute("aria-label", show3d ? "Back to the map" : "See the terrain model in 3D");
  $("v3d-in").hidden = $("v3d-out").hidden = $("v3d-n").hidden = !(show3d && view3d);
  const bar = $("v3dbar");
  if (!show3d) { bar.hidden = true; $("attr").hidden = false; return; }
  $("attr").hidden = true;
  $("legend").hidden = true;
  $("btn-locate").hidden = true;
  if (!view3d && site3d) {
    const dark = root.dataset.theme === "dark" || (!root.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    view3d = createModel3d(box, site3d, { dark, onChange: () => { const n = document.getElementById("v3d-n-i"); if (n && view3d) n.style.transform = `rotate(${(-view3d.heading * 180) / Math.PI}deg)`; }, onProbe: (p) => { probe = p; render3d(); } });
  }
  if (view3d && plan) view3d.setPlan(planShapes());
  if (!view3d) {
    const again = site3dError && site3dRetry ? `<button type="button" class="pe-btn" data-act="v3d-retry">Try again</button>` : "";
    box.innerHTML = `<div class="v3d-msg" role="status"><span>${esc(site3dError ?? site3dNote ?? "Opening the terrain model…")}</span>${again}</div>`;
    bar.hidden = true;
    return;
  }
  box.querySelector(".v3d-msg")?.remove();
  const v = view3d;
  const f = v.facts;
  const key = modelLegend(v.base, site3d!);
  const lines: string[] = [];
  if (probe) {
    const d = probe.vsFloorFt;
    const vs = d === null ? "" : ` · ${Math.abs(d) < 0.05 ? "at the suggested floor" : `${fmtFt(Math.abs(d))} ${d > 0 ? "above" : "below"} the suggested floor`}`;
    const where = probe.around ? "Off the lot: ground" : "Here: ground";
    const sl = probe.slopePct === null ? "" : ` · slope ${Math.round(probe.slopePct)}%`;
    lines.push(`<b>${where} ${probe.elevFt.toFixed(1)} ft</b>${sl}${vs}${v.over.water && v.hasWater ? ` · ${probe.wet ? `<span class="m3-wet">under water in the ${STORM_LABEL(v.storms[v.storm].years)} storm</span>` : `dry in the ${STORM_LABEL(v.storms[v.storm].years)} storm`}` : ""} <button type="button" class="pe-btn m3-x" data-variant="bare" data-act="v3d-unprobe" aria-label="Clear">×</button>`);
  } else {
    const bits = [f.lowFt !== null && f.highFt !== null ? `<b>Ground ${f.lowFt}–${f.highFt} ft</b>` : "<b>Terrain model</b>"];
    if (f.meanSlopePct !== null) bits.push(`average slope ${f.meanSlopePct}%`);
    if (f.floorFt !== null) bits.push(`suggested floor ${f.floorFt} ft`);
    if (v.hasContext && v.over.context && f.catchmentAcres !== null) bits.push(`${f.catchmentAcres} acres drain onto the lot`);
    bits.push(`<span class="m3-hint">tap the ground to read it</span>`);
    lines.push(bits.join(" · "));
  }
  if (!v.hasWater && !viewOnly(model!.channel)) {
    lines.push(`<span class="m3-hint">Water, flow paths and the suggested floor come with the flood study.</span>`);
  } else if (v.over.water) {
    const s = v.storms[v.storm];
    lines.push(`<b>${STORM_LABEL(s.years)} storm · ${s.inches} in of rain.</b> Water stands on ${Math.round(s.pondedSqFt).toLocaleString("en-US")} sq ft of the lot, up to ${s.deepestFt.toFixed(1)} ft deep.`);
  }
  if (key.html) lines.push(`<span class="v3d-key"><b>${esc(key.title)}</b>${key.html}</span>`);
  const storms = v.over.water && v.hasWater ? `<div class="v3d-storms" role="group" aria-label="Storm">${v.storms.map((x, i) => `<button type="button" class="pe-btn v3d-st" data-variant="bare" data-act="v3d-storm" data-i="${i}" aria-pressed="${i === v.storm}">${STORM_LABEL(x.years)}</button>`).join("")}</div>` : "";
  bar.innerHTML = `${storms}<div class="v3d-read">${lines.join("<br>")}</div>`;
  bar.hidden = false;
  v.setPad(bar.offsetHeight + 12);
}
function handle3d(el: HTMLElement): boolean {
  switch (el.dataset.act) {
    case "view3d":
      show3d = !show3d;
      if (show3d) void load3d();
      if (sheet === "layers") sheet = null;
      render();
      return true;
    case "v3d-retry": void load3d(); return true;
    case "v3d-storm": view3d?.setStorm(Number(el.dataset.i)); if (probe) probe = null, view3d?.clearProbe(); render3d(); return true;
    case "v3d-unprobe": probe = null; view3d?.clearProbe(); render3d(); return true;
    case "v3d-n": view3d?.north(); return true;
    case "v3d-file": void takeFile(el.dataset.f ?? "glb"); return true;
    case "expand": void host.requestDisplayMode(displayMode === "fullscreen" ? "inline" : "fullscreen"); return true;
    case "v3d-in": view3d?.zoom(0.8); return true;
    case "v3d-out": view3d?.zoom(1.25); return true;
  }
  return false;
}
const FILE_TYPES: Record<string, string> = { glb: "model/gltf-binary", "dxf-surface": "application/dxf", "dxf-contour": "application/dxf", ifc: "application/x-step" };
async function takeFile(format: string) {
  const { data } = await call("terrain_file", { format });
  if (data?.base64 && data?.fileName) {
    const b64 = data.base64 as string;
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    host.download(u, data.fileName as string, () => b64, typeof data.mime === "string" ? data.mime : FILE_TYPES[format] ?? "model/gltf-binary");
  } else if (typeof data?.url === "string") {
    host.openLink(data.url);
  } else if (typeof data?.message === "string") {
    const bar = document.querySelector(".m3-note");
    if (bar) bar.textContent = data.message;
  }
}

/* ---------- load ---------- */
function load(next: PropertyModel) {
  const key = JSON.stringify(next);
  if (key === modelKey) return; // hosts repeat the same result (notification and toolOutput)
  modelKey = key;
  for (const p of polls.values()) clearTimeout(p.timer);
  polls.clear();
  reports.clear();
  for (const k of STUDY_KINDS) {
    delete studyCredit[k];
    delete studyNote[k];
  }
  retry.clear();
  checked.clear();
  more.reset();
  view3d?.destroy();
  view3d = null;
  site3d = null;
  site3dError = null;
  show3d = false;
  probe = null;
  model = next;
  sheet = null;
  detailsOpen = askingDetails = false;
  detailFacts = null;
  planIdea = next.plan?.ideas?.findIndex((i) => i.plan !== null) ?? 0;
  plan = next.plan ? planState(next.plan, next.plan.ideas?.[planIdea]) : null;
  if (next.noAi) hostNoAi = true;
  houseBusy = null;
  houseNote = null;
  planNote = null;
  planCredit = null;
  planSaving = false;
  drag = null;
  window.clearTimeout(contextTimer);
  // A plan result opens with its panel out, below the map.
  if (next.plan) sheet = "plan";
  $("boot").hidden = true;
  $("ui").hidden = false;
  const { center, bbox, outline } = next.parcel;
  $("nomap").hidden = center !== null;
  $("map").hidden = $("btn-locate").hidden = center === null;
  // FEMA flood areas show from the start when any are mapped around the lot.
  layersOn.flood = next.floodAreas.length > 0;
  layersOn.study = false;
  studyMap = null;
  studyMapAsked = false;
  map.setStudy(null);
  if (center && bbox) map.setData({ center, bbox, outline, tiles: next.tiles, floodAreas: next.floodAreas });
  map.setLayer("flood", layersOn.flood);
  map.setPlan(planShapes());
  $("preview").hidden = !next.preview;
  for (const kind of STUDY_KINDS) if (next.studies[kind].state === "preparing") startPoll(kind);
  render();
  if (next.startIn3d) open3d(); // only an explicit ?view=3d payload; every host opens on the 2D map
  if (__SS_BROWSE__ && browse?.info) browse.lotOpened(next);
  fitHost();
}

/* ---------- rendering ---------- */
function render() {
  if (!model) return;
  // Full screen lays panels over the map, one at a time: a sheet takes the More panel's place (the row stays).
  if (displayMode === "fullscreen" && sheet !== null) more.closePanel();
  renderRail();
  renderHouseEntry();
  renderSheet();
  renderAsk();
  renderDetails();
  renderAttr();
  renderLegend();
  renderMore();
  render3d();
  maybeLoadStudyMap();
  // Only full screen lays a study panel over the map; in the chat it opens below, so the map keeps its buttons.
  // The plan's panel leaves the map's controls up: the map is what is being worked on.
  const study = sheet !== null && sheet !== "layers" && sheet !== "share" && sheet !== "plan" && sheet !== "houses" && displayMode === "fullscreen";
  $("controls").hidden = study;
  $("btn-locate").hidden = study || show3d || !mapMoved || model.parcel.center === null;
  // Full screen: the layers sheet takes the bar's place (phone). In the chat it opens below the bar.
  $("rail").hidden = sheet === "layers" && displayMode === "fullscreen";
  $("btn-layers").setAttribute("aria-pressed", String(sheet === "layers"));
  // A hosted card page (public, or inside a Naevus envelope): public facts and the viewer only. No studies, sign-in or
  // record; inside an envelope no share either (Naevus's terms). Smart Site's own parcel page is the exception: the lot
  // bar shows and a study asks to sign in.
  const env = model.channel === "envelope";
  const parts = cardParts(model);
  card.classList.toggle("is-link", model.link !== null);
  if (!parts.lotBar) $("rail").hidden = true;
  if (!parts.moreRow) $("morerow").hidden = true;
  renderPublic();
  renderCta();
  $("btn-share").hidden = env || !(model.shareUrl || canShareFiles(model));
  $("btn-share").setAttribute("aria-pressed", String(sheet === "share"));
  fitHost();
}


function renderPublic() {
  const m = model!;
  const el = $("pub");
  if (!cardParts(m).factsList || displayMode === "fullscreen") { el.innerHTML = ""; return; }
  el.innerHTML = `<h1>${esc(street(m.parcel.address))}</h1>${m.summary ? `<p>${esc(m.summary)}</p>` : ""}${m.studyShared ? "<p>A flood study is included: open 3D to see the water.</p>" : ""}<div class="v2c">${factSections(m.facts, false)}<p class="v2c-caveat">Derived from public records. Not a boundary survey and not for the legal record.</p></div>`;
}

/** A link out of a shared card: a real link, so it opens a new tab; a framing page is asked to open it instead. */
function outLink(url: string, label: string, variant: "primary" | "secondary" = "primary"): string {
  return `<a class="pe-btn ss-out" data-variant="${variant}" data-act="out" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;
}

function renderCta() {
  const { link, permitPlansUrl } = model!;
  // On a shared link the sign-in button leads; on the lot card the plans button is the only one here.
  $("cta").innerHTML = displayMode === "fullscreen" ? "" : (link ? outLink(link.buildUrl, "See what you can build here") : "") + (permitPlansUrl ? outLink(permitPlansUrl, "Get permit-ready plans", link ? "secondary" : "primary") : "");
}

function renderRail() {
  const m = model!;
  const facts = m.summary || [m.parcel.zoning, m.parcel.acres === null ? null : `${m.parcel.acres.toFixed(2)} acres`].filter(Boolean).join(" · ");
  const badge = (k: StudyKind) => {
    const s = m.studies[k].state;
    const kind = s === "preparing" ? "run" : s === "ready" ? "done" : s === "failed" ? "fail" : "";
    return kind ? `<span class="v2-rail-badge v2-rail-badge--${kind}" aria-hidden="true">${kind === "fail" ? "!" : ""}</span>` : "";
  };
  const slot = (k: StudyKind, label: string) =>
    `<button type="button" class="pe-btn v2-rail-slot" data-variant="bare" data-act="study" data-kind="${k}" data-state="${m.studies[k].state}"><span class="v2-rail-ico">${ICONS[k]}${badge(k)}</span><span>${label}</span></button>`;
  $("rail").innerHTML = `<div class="v2-rail-line"><button type="button" class="pe-btn v2-rail-title" data-variant="bare" data-act="details" aria-label="${esc(street(m.parcel.address))}. Details"><span class="v2-rail-addr">${esc(street(m.parcel.address))}</span><span class="v2-rail-facts">${esc(facts)}</span></button></div>
<div class="v2-rail-slots" role="group" aria-label="Reports">${railPlanButton(m.plan !== null, planOffered(m), sheet, PLAN_ICON)}${slot("siteplan", "Site plan")}${slot("feasibility", "Feasibility")}${slot("flood", "Flood")}<button type="button" class="pe-btn v2-rail-slot" data-variant="bare" data-act="more" aria-pressed="${more.open || sheet === "account"}">${MORE_ICON}<span>More</span></button></div>`;
}

function hasFlood(m: PropertyModel): boolean {
  return m.tiles.flood !== null || m.floodAreas.length > 0;
}

const LEGEND: Record<string, [string, string]> = { floodway: ["Floodway", "Floodway"], high: ["1% annual chance", "1%"], moderate: ["0.2% annual chance", "0.2%"] };
function renderLegend() {
  const m = model!;
  if (studyMap && layersOn.study) {
    const el = $("legend");
    el.hidden = sheet !== null && displayMode === "fullscreen";
    // The web app's legend (flood-map-legend.tsx), cut to what the card draws: water, flow paths, the study area's edge.
    const item = (sw: string, long: string, short: string, cls = "") => `<span class="v2-legend-i${cls}">${sw}<span class="v2-legend-long">${long}</span><span class="v2-legend-short">${short}</span></span>`;
    const water = studyMap.gradient
      ? item(`<i class="v2-sw v2-sw--depth" style="background:${depthRampCss()}"></i>`, "Water depth", "Depth")
      : studyMap.ponding.length ? item(`<i class="v2-sw v2-sw--pond"></i>`, "Modeled ponding", "Ponding") : "";
    const flows = studyMap.flowPaths.length || studyMap.flowLines.length ? item(`<i class="v2-sw v2-sw--flow"></i>`, "Flow path", "Flow") : "";
    const area = studyMap.catchment.length ? item(`<i class="v2-sw v2-sw--edge"></i>`, "Study area", "Area", " v2-legend-i--wide") : "";
    const exits = studyMap.exits.length ? item(`<i class="v2-sw v2-sw--exit"></i>`, "Exit", "Exit") : "";
    el.innerHTML = `<span class="v2-legend-t">FLOOD STUDY</span>${water}${flows}${area}${exits}`;
    return;
  }
  const kinds = ["floodway", "high", "moderate"].filter((k) => m.floodAreas.some((a) => a.kind === k));
  const el = $("legend");
  el.hidden = !layersOn.flood || kinds.length === 0 || (sheet !== null && displayMode === "fullscreen");
  el.innerHTML = `<span class="v2-legend-t">FEMA</span>${kinds.map((k) => `<span class="v2-legend-i"><i class="v2-sw v2-sw--${k}"></i><span class="v2-legend-long">${LEGEND[k]![0]}</span><span class="v2-legend-short">${LEGEND[k]![1]}</span></span>`).join("")}`;
}

function renderAttr() {
  const text = model!.attribution;
  const el = $("attr");
  el.hidden = (sheet !== null && displayMode === "fullscreen") || !model!.tiles.aerial || model!.parcel.center === null;
  el.innerHTML = `<button type="button" class="pe-btn" data-variant="bare" data-act="attr" aria-expanded="${attrOpen}">Mapbox${ICONS.info}</button>${attrOpen ? `<span class="cs-attr">${esc(text || "© Mapbox © OpenStreetMap")}</span>` : ""}`;
}

function creditBlock(n: CreditNotice): string {
  return `<div class="cr-confirm" role="alert"><p class="cr-confirm-text">${esc(n.message)}</p>${n.url ? `<div class="cr-btnrow">${btn("credits", esc(n.button), "primary", `data-url="${esc(n.url)}"`)}</div>` : ""}</div>`;
}

function factSections(groups: FactGroup[], ids: boolean): string {
  return groups
    .map((g, i) => `<section class="v2c-sec"${ids ? ` id="sec-${i}"` : ""}><h4>${esc(g.group)}</h4><dl>${g.rows
      .map((r) => r.label === "Drainage" && r.state !== "ok" && model?.studies.flood.state === "ready"
        ? `<div class="row"><dt>${esc(r.label)}</dt><dd>Covered by the Flood and Drainage study</dd></div>`
        : r.state === "ok"
        ? `<div class="row"><dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd></div>`
        : `<div class="row" data-tone="absent"><dt>${esc(r.label)}</dt><dd>${r.state === "not_available_yet" ? "Not available yet" : "Not on record"}</dd></div>`)
      .join("")}</dl></section>`)
    .join("");
}

/** The parcel page's signed-out answer to a study or More tap: one line and the sign-in button, nothing run or read. */
function signInBlock(message: string, button = "Sign in to run"): string {
  const url = model!.account.creditsUrl;
  if (model!.link && url) return `<div class="cr-confirm" role="alert"><p class="cr-confirm-text">${esc(message)}</p><div class="cr-btnrow">${outLink(url, button)}</div></div>`;
  return creditBlock({ message, button, url: model!.account.creditsUrl });
}

/** The question before a run: what you get, and that it uses credits. Never an amount (Nick 12-12). */
const RUN_WHAT: Record<StudyKind, string> = { siteplan: "site plan", feasibility: "feasibility study", flood: "flood study" };
function runQuestion(s: { kind: StudyKind; usesCredits: boolean }): string {
  return `Run the ${RUN_WHAT[s.kind]}?${s.usesCredits ? " It uses your credits." : ""}`;
}

function studyBody(kind: StudyKind): string {
  const m = model!;
  const s = m.studies[kind];
  const pdf = m.link?.pdf[kind];
  if (m.hostPage && !pdf) return `<div class="cs-pad">${signInBlock(`${s.label} runs in your Smart Site account.`)}</div>`;
  const credit = studyCredit[kind];
  let line = "";
  let below = "";
  let spin = "";
  const question = () =>
    `<div class="cr-confirm" role="alertdialog" aria-label="Confirm"><p class="cr-confirm-text">${esc(runQuestion(s))}</p><div class="cr-btnrow">${btn("run", "Continue", "primary", `data-kind="${kind}"`)}${btn("close", "Not now")}</div></div>`;
  if (pdf) {
    // The study a shared link carries: its water is on the map and in 3D, and the report downloads from the link.
    line = `<span class="ssw-line ssr-state--done">Ready</span>`;
    below = `<div class="cs-actions">${outLink(pdf, "Download PDF")}${m.parcel.center ? btn("view3d", show3d ? "Back to the map" : "See the water in 3D") : ""}</div>`;
  } else if (s.state === "preparing") {
    line = `<span class="ssw-line ssr-state--running" role="status">Preparing…</span>`;
    spin = `<span class="ssr-spin" aria-hidden="true"></span>`;
  } else if (s.state === "ready") {
    const when = dateLabel(s.readyAt);
    line = `<span class="ssw-line ssr-state--done">Ready${when ? " · " + esc(when) : ""}</span>`;
    below = `<div class="cs-actions">${btn("view", "View report", "primary", `data-kind="${kind}"`)}${btn("tab", "Open in new tab", "secondary", `data-kind="${kind}"`)}</div>`;
  } else if (s.state === "failed" && !retry.has(kind)) {
    line = `<span class="ssw-line ssr-state--failed" role="status">${esc(studyNote[kind] ?? "The report did not finish.")}</span>`;
    below = `<div class="cs-actions">${btn("retry", "Try again", "primary", `data-kind="${kind}"`)}</div>`;
  } else if (checking.has(kind)) {
    line = `<span class="ssw-line ssw-tone-dim" role="status">Checking…</span>`;
    spin = `<span class="ssr-spin" aria-hidden="true"></span>`;
  } else {
    line = `<span class="ssw-line ssw-tone-dim">Not run yet</span>`;
    below = credit ? "" : question();
  }
  return `<div class="ssw-root cs-reports"><ul class="ssw-list"><li class="ssr-row"><div class="cs-row"><span class="ssr-ico" aria-hidden="true">${ICONS[kind]}</span><span><span class="ssw-addr">${esc(street(m.parcel.address))}</span><span class="ssw-line ssw-tone-ink">${esc(s.label)}</span>${line}</span>${spin}</div></li></ul></div>
<div class="cs-pad">${studyTapNote[kind] ? `<p class="pl-sub" role="alert">${esc(studyTapNote[kind]!)}</p>` : ""}${credit ? creditBlock(credit) : ""}${below}</div>`;
}

let shareNote: string | null = null;
/** The copy icon shows a check and "Copied" for 2 s after the link is copied. */
let copied = false;
let copiedTimer: number | undefined;
/** Nothing could copy: the field shows the whole link, selectable, for a press and hold. */
let copyFailed = false;
/** Two kinds of share: the free card, a link for anyone; and, in an AI chat, the files, which the AI saves and shares through Naevus. */
function canShareFiles(m: PropertyModel): boolean {
  return m.channel === "chat" && m.account.signedIn;
}
function shareHtml(m: PropertyModel): string {
  const parts: string[] = [];
  if (m.shareUrl) {
    parts.push(`<div class="sh-field${copyFailed ? " sh-manual" : ""}" title="${esc(m.shareUrl)}"><span class="sh-url">${esc(copyFailed ? m.shareUrl : m.shareUrl.replace(/^https:\/\//, ""))}</span><button type="button" class="pe-btn sh-copy" data-variant="bare" data-act="share-copy" aria-label="Copy link">${copied ? `${ICONS.check}<span role="status">Copied</span>` : ICONS.copy}</button></div>`);
  }
  if (canShareFiles(m)) {
    parts.push(`<div class="sh-blk"><div class="sh-btns"><button type="button" class="pe-btn sh-b sh-pri" data-variant="bare" data-act="share-naevus">Make a data room</button></div><p>Your AI puts this property's card and PDF reports in a Naevus room you can share. Needs the Naevus connector.</p></div>`);
  }
  if (shareNote) parts.push(`<p class="sh-note" role="status">${esc(shareNote)}</p>`);
  return `<div class="sh">${parts.join("")}</div>`;
}

function renderSheet() {
  const below = sheet !== null && displayMode !== "fullscreen";
  const el = below ? $("below") : $("sheet");
  (below ? $("sheet") : $("below")).innerHTML = "";
  if (!sheet) {
    el.innerHTML = "";
    return;
  }
  const m = model!;
  const scrolled = el.querySelector(".cs-body")?.scrollTop ?? 0;
  const title = sheet === "layers" ? "Layers" : sheet === "share" ? "Share" : sheet === "account" ? "More" : sheet === "plan" ? "Plan" : sheet === "houses" ? "Place a house" : STUDY_NAMES[sheet];
  let body = "";
  if (sheet === "plan") {
    body = planBody();
  } else if (sheet === "houses") {
    body = housesBody(houseBusy, houseNote, m.hostPage ? signInBlock("Houses are placed in your Smart Site account.", "Sign in to place a house") : "", m.channel === "chat" && !hostNoAi);
  } else if (sheet === "share") {
    body = shareHtml(m);
  } else if (sheet === "account") {
    body = `<div class="cs-pad">${signInBlock("Studies run in your Smart Site account.")}</div>`;
  } else if (sheet === "layers") {
    const check = (id: keyof typeof layersOn, label: string) =>
      `<label class="cs-check"><input type="checkbox" data-layer="${id}"${layersOn[id] ? " checked" : ""}><span>${label}</span></label>`;
    body = show3d && view3d ? layers3dHtml(view3d, { files: !viewOnly(model!.channel) }) : `<div class="cs-layers">${m.tiles.aerial ? check("aerial", "Satellite / aerial") : ""}${check("lot", "GIS Parcel Boundary")}${studyMap ? check("study", "Flood study") : ""}${hasFlood(m) ? check("flood", "FEMA flood zone") : ""}${check("zoning", "Zoning / land use")}</div>`;
  } else {
    body = studyBody(sheet);
    if (m.hostPage) {
      /* the parcel page lists the facts under the card */
    } else if (sheet === "flood") {
      const f = m.flood;
      const rows: FactGroup["rows"] = [
        { label: "Zone", value: f.zone ? `FEMA zone ${f.zone}` : null, state: f.zone ? "ok" : "not_on_record" },
        { label: "Read at", value: f.readAt === "point" ? "A point on the parcel" : f.readAt === "area" ? "The parcel area" : null, state: f.readAt ? "ok" : "not_on_record" },
        { label: "Share of lot", value: null, state: "not_available_yet" },
      ];
      body += `<div class="v2c">${factSections([{ group: "Flood", rows }], false)}<p class="v2c-caveat">A flood zone is a map classification, not an inspection of this lot.</p></div>`;
    } else {
      const want = sheet === "siteplan" ? /zoning|setback/i : /zoning|setback|parcel/i;
      const groups = m.facts.filter((g) => want.test(g.group));
      if (groups.length) body += `<div class="v2c">${factSections(groups, false)}</div>`;
    }
  }
  el.innerHTML = `<section class="cs${sheet === "layers" || sheet === "share" ? " cs-layer" : ""}" data-sheet="${sheet}" aria-label="${esc(title)}"><div class="cs-grab"><span class="ss-grab"></span></div><div class="cs-head"><span>${esc(title)}</span>${exitFullButton(displayMode)}<button type="button" class="pe-btn cs-x" data-variant="bare" data-act="close" aria-label="Close ${esc(title.toLowerCase())}">${ICONS.close}</button></div><div class="cs-body">${body}</div></section>`;
  el.querySelector(".cs-body")!.scrollTop = scrolled;
}

function renderAsk() {
  if (!askingDetails) {
    $("ask").innerHTML = "";
    return;
  }
  $("ask").innerHTML = `<div class="cr-confirm v2-rail-confirm" role="alertdialog" aria-label="Confirm"><p class="cr-confirm-text">Read the property details? It may use your credits.</p><div class="cr-btnrow">${btn("details-yes", "Continue", "primary")}${btn("details-no", "Not now")}</div></div>`;
}

function renderDetails() {
  const el = $("details");
  if (!detailsOpen) {
    el.innerHTML = "";
    return;
  }
  const groups = detailFacts ?? model!.facts;
  const status = detailsBusy
    ? `<p class="v2-reader-msg" role="status">Reading the property record…</p>`
    : detailsCredit
      ? creditBlock(detailsCredit)
      : detailsError
        ? `<div class="cr-confirm" role="alert"><p class="cr-confirm-text">${esc(detailsError)}</p><div class="cr-btnrow">${btn("details-yes", "Try again", "primary")}</div></div>`
        : "";
  const chips = !detailsBusy && groups.length > 1
    ? `<nav class="v2c-sectionchips" aria-label="Sections">${groups.map((g, i) => `<button type="button" class="pe-btn v2c-chipbtn" data-variant="bare" data-act="section" data-i="${i}" aria-pressed="${i === 0}">${esc(g.group)}</button>`).join("")}</nav>`
    : "";
  el.innerHTML = `<div class="cs-details"><div class="v2c v2c-rec v2c-rec--page"><div class="v2c-rec-top"><button type="button" class="pe-btn v2c-back" data-variant="bare" data-act="details-close">${ICONS.back}<span class="v2c-back-t">${esc(street(model!.parcel.address))}</span></button>${exitFullButton(displayMode)}</div>${status}${detailsBusy ? "" : chips + factSections(groups, true)}</div></div>`;
}

/* ---------- studies ---------- */
// The server's tool schemas are strict: each call sends exactly its own arguments.
const args = (extra: Record<string, unknown> = {}) => ({ parcelId: model!.parcel.id, ...extra });
async function call(name: string, extra: Record<string, unknown> = {}) {
  return toolPayload(await host.callTool(name, args(extra)));
}

/** Takes the studies a reply carries. While `kind` is being made, a reply that does not know yet keeps it preparing. */
function merge(data: Record<string, unknown> | null, making?: StudyKind): boolean {
  const list = parseStudies(data?.studies);
  for (const s of list) {
    if (s.kind === making && (s.state === "not_started" || s.state === "unknown")) continue;
    // The server's latest word on whether a run would use credits replaces the old one.
    model!.studies[s.kind] = s;
  }
  return list.length > 0;
}

function startPoll(kind: StudyKind, deadline = Date.now() + POLL_LIMIT_MS) {
  if (polls.has(kind)) return;
  const owner = modelKey;
  const tick = async () => {
    try {
      const { data } = await call("study_status");
      if (owner !== modelKey) return;
      merge(data, kind);
    } catch {
      if (owner !== modelKey) return;
    }
    const s = model!.studies[kind];
    if (s.state === "preparing" && Date.now() >= deadline) s.state = "failed";
    if (s.state === "preparing") polls.set(kind, { deadline, timer: window.setTimeout(tick, POLL_MS) });
    else polls.delete(kind);
    render();
  };
  polls.set(kind, { deadline, timer: window.setTimeout(tick, POLL_MS) });
}

/** Smart Site's page asked for another tap (tapAgain): shown under the study until the next run. */
const studyTapNote: Partial<Record<StudyKind, string>> = {};
async function runStudy(kind: StudyKind) {
  const owner = modelKey;
  delete studyTapNote[kind];
  const s = model!.studies[kind];
  const before = s.state;
  s.state = "preparing";
  retry.delete(kind);
  delete studyCredit[kind];
  delete studyNote[kind];
  reports.delete(kind);
  if (kind === "flood") {
    // A new run makes a new drawing: fetch it again when it is ready.
    studyMap = null;
    studyMapAsked = false;
    layersOn.study = false;
    map.setStudy(null);
  }
  render();
  try {
    const { data, isError } = await call("run_study", { kind });
    if (owner !== modelKey) return;
    // run_study answers with the one study (study_status with all three).
    const one = parseStudy(data);
    const credit = creditNotice(data, model!.account.creditsUrl);
    if (credit) {
      studyCredit[kind] = credit;
      model!.studies[kind] = one ?? { ...model!.studies[kind], state: before === "failed" ? "not_started" : before };
    } else if (one && one.kind === kind) {
      model!.studies[kind] = one;
      if (one.state === "failed" && typeof data?.message === "string") studyNote[kind] = data.message;
    } else if (!merge(data, kind) && isError) {
      model!.studies[kind].state = "failed";
    }
  } catch (err) {
    // A long run can outlive the host's wait; the status poll says how it ended.
    if (owner !== modelKey) return;
    // Smart Site's page did not take the call (no tap activation): nothing started; its words show under the study.
    const again = tapAgain(err);
    if (again) {
      model!.studies[kind].state = before === "failed" ? "not_started" : before;
      studyTapNote[kind] = again;
    }
  }
  if (model!.studies[kind].state === "preparing") startPoll(kind);
  render();
}

async function openStudy(kind: StudyKind) {
  sheet = kind;
  more.closePanel();
  askingDetails = false;
  detailsOpen = false;
  if (kind === "flood" && hasFlood(model!)) {
    layersOn.flood = true;
    map.setLayer("flood", true);
  }
  render();
  map.fit();
  // The parcel page's card calls nothing but site_model (the card host refuses the rest).
  if (!model!.hostPage && model!.studies[kind].state === "unknown" && !checked.has(kind)) {
    checked.add(kind);
    checking.add(kind);
    render();
    try {
      merge((await call("study_status")).data);
    } catch {
      /* stays unknown: the question is shown */
    }
    checking.delete(kind);
    if ((model!.studies[kind].state as StudyState) === "preparing") startPoll(kind);
    render();
  }
}

/* ---------- flood study map ---------- */
/** Once the flood study is ready, fetch its layers in chunks and draw them (study on, FEMA off, as on the phone). */
function maybeLoadStudyMap() {
  if (!model || studyMapAsked || studyMap || model.studies.flood.state !== "ready") return;
  studyMapAsked = true;
  const owner = modelKey;
  void (async () => {
    let text = "";
    let offset = 0;
    try {
      for (let i = 0; i < 40; i++) {
        const { data } = await call("flood_map", { offset });
        if (owner !== modelKey) return;
        if (data?.state !== "ready" || typeof data.chunk !== "string") return;
        text += data.chunk;
        if (typeof data.next !== "number") break;
        offset = data.next;
      }
      const layers = JSON.parse(text) as StudyLayers;
      if (owner !== modelKey) return;
      studyMap = layers;
      map.setStudy(layers);
      // Classic: the study turns on (FEMA off), as on the phone. Shared map: it waits for Layers > Flood study.
      if (!__SS_BROWSE__ || SHARED_STUDY_ON_BY_DEFAULT) {
        layersOn.study = true;
        layersOn.flood = false;
        map.setLayer("flood", false);
      }
      map.setLayer("study", layersOn.study);
      render();
    } catch {
      /* no study drawing; the report still opens */
    }
  })();
}

/* ---------- details ---------- */
async function readDetails() {
  const owner = modelKey;
  askingDetails = false;
  detailsOpen = true;
  detailsBusy = true;
  detailsError = null;
  detailsCredit = null;
  render();
  try {
    const { data, isError } = await call("property_details");
    if (owner !== modelKey) return;
    detailsCredit = creditNotice(data, model!.account.creditsUrl);
    if (!detailsCredit) {
      const facts = parseFacts(data?.facts);
      if (facts.length && !isError) detailFacts = facts;
      else detailsError = typeof data?.message === "string" ? data.message : "The full record could not be read just now.";
    }
  } catch (err) {
    if (owner !== modelKey) return;
    detailsError = tapAgain(err) ?? "The full record could not be read just now.";
  }
  detailsBusy = false;
  render();
}

/* ---------- report viewer ---------- */
let view: PdfView | null = null;
let readerKind: StudyKind | null = null;
let readerRun = 0;
let askedFullscreen = false;

function readerMessage(text: string, actions = "") {
  $("well").innerHTML = `<div class="v2-reader-msg" role="status"><p>${esc(text)}</p>${actions}</div>`;
}

async function fetchReport(kind: StudyKind, progress?: (got: number, total: number) => void) {
  const cached = reports.get(kind);
  if (cached) return { ok: true as const, file: cached };
  const owner = modelKey;
  const out = await assembleReport(async (offset) => (await call("get_report", { kind, offset })).data, progress);
  if (out.ok && owner === modelKey) reports.set(kind, out.file);
  return out;
}

async function openReport(kind: StudyKind) {
  const run = ++readerRun;
  readerKind = kind;
  view?.close();
  view = null;
  $("reader").hidden = false;
  $("reader-title").textContent = model!.studies[kind].label;
  $("reader-download").hidden = true;
  $("reader-foot").hidden = true;
  $("reader-zoom").textContent = "100%";
  readerMessage("Opening the report…");
  fitHost();
  let file: ReportFile;
  try {
    const out = await fetchReport(kind, (got, total) => {
      if (run === readerRun) readerMessage(`Opening the report… ${Math.floor((got / total) * 100)}%`);
    });
    if (run !== readerRun) return;
    if (!out.ok) {
      const credit = creditNotice(out.data, model!.account.creditsUrl);
      if (credit) {
        $("well").innerHTML = `<div class="cs-pad">${creditBlock(credit)}</div>`;
        return;
      }
      if (out.data?.state === "preparing") {
        model!.studies[kind].state = "preparing";
        startPoll(kind);
        render();
        readerMessage("The report is still being prepared.");
      } else readerMessage(typeof out.data?.message === "string" ? out.data.message : "The report could not be opened just now.");
      return;
    }
    file = out.file;
  } catch {
    if (run === readerRun) readerMessage("The report could not be opened just now.", `<div class="cs-actions">${btn("view", "Try again", "primary", `data-kind="${kind}"`)}</div>`);
    return;
  }
  $("reader-download").hidden = false;
  $("reader-foot").hidden = false;
  $("reader-tab").hidden = !file.url;
  try {
    const next = await showPdf(file.bytes, $("well"));
    if (run !== readerRun) return next.close();
    view = next;
    $("reader-count").textContent = next.pages === 1 ? "1 page" : `${next.pages} pages`;
  } catch {
    if (run !== readerRun) return;
    $("reader-count").textContent = "";
    readerMessage(
      "The report cannot be shown inside this chat.",
      file.url ? `<div class="cs-actions">${btn("reader-tab", "Open in new tab", "primary")}</div>` : "",
    );
  }
}

function closeReport() {
  readerRun++;
  view?.close();
  view = null;
  $("reader").hidden = true;
  fitHost();
  if (askedFullscreen) {
    askedFullscreen = false;
    void host.requestDisplayMode("inline");
  }
}

async function openInTab(kind: StudyKind, button: HTMLButtonElement) {
  button.disabled = true;
  button.textContent = "Getting the link…";
  try {
    // The signed link comes with the first chunk; the rest of the file is not needed to open a tab.
    const url = reports.get(kind)?.url ?? (await call("get_report", { kind, offset: 0 })).data?.url;
    if (typeof url === "string" && url) {
      host.openLink(url);
      button.textContent = "Open in new tab";
      button.disabled = false;
    } else button.textContent = "No link. Use View report";
  } catch {
    button.textContent = "No link. Use View report";
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/* ---------- actions ---------- */
function closeSheet() {
  const wasStudy = sheet !== null && sheet !== "layers";
  sheet = null;
  render();
  if (wasStudy) map.fit();
}

document.addEventListener("click", (e) => {
  const el = (e.target as Element).closest<HTMLButtonElement>("[data-act]");
  // The fallback's link works before any property: through the host when there is one, else as a plain link.
  if (el?.dataset.act === "open-public") {
    if (host.canOpenLinks()) {
      e.preventDefault();
      host.openLink(el.getAttribute("href"));
    }
    return;
  }
  if (el?.dataset.act === "back") return showList();
  if (el && list.handle(el)) return;
  if (__SS_BROWSE__ && el && !model && browse?.info && browse.click(el)) return;
  if (!el || !model) return;
  if (el.dataset.act === "out") {
    // Framed, the page around the card opens the link; on its own the link opens its new tab itself.
    if (window.parent !== window) {
      e.preventDefault();
      host.openLink(el.getAttribute("href"), true);
    }
    return;
  }
  const kind = el.dataset.kind as StudyKind;
  if (el.dataset.act === "more" && model.hostPage) {
    // The More row holds account reads; on the parcel page the slot goes straight to sign-in.
    if (sheet === "account") closeSheet();
    else { sheet = "account"; detailsOpen = false; render(); }
    return;
  }
  if (el.dataset.act?.startsWith("more") && more.handle(el.dataset.act, el)) return;
  if (handle3d(el)) return;
  switch (el.dataset.act) {
    case "layers": sheet = sheet === "layers" ? null : "layers"; askingDetails = false; render(); break;
    case "share": sheet = sheet === "share" ? null : "share"; shareNote = null; copied = false; copyFailed = false; askingDetails = false; render(); break;
    case "share-copy": {
      void copyText(model.shareUrl ?? "").then((ok) => {
        copied = ok;
        copyFailed = !ok;
        shareNote = ok ? null : "Press and hold the link to copy it.";
        window.clearTimeout(copiedTimer);
        if (ok) copiedTimer = window.setTimeout(() => { copied = false; render(); }, 2000);
        render();
        const link = ok ? null : document.querySelector(".sh-url");
        if (link) window.getSelection()?.selectAllChildren(link);
      });
      break;
    }
    case "share-naevus": {
      const label = placeLabel(model.parcel);
      const text = `Make a data room in my Naevus room for ${label}: the live Smart Site card link and the PDF reports of the studies already run, with no data or model files. Then help me share the ones I pick.`;
      void host.sendMessage(text).then((ok) => { shareNote = ok ? "Your AI is making the room." : `Ask your AI: "${text}"`; render(); });
      break;
    }
    case "plan":
      if (sheet === "plan") closeSheet();
      else { sheet = "plan"; more.closePanel(); askingDetails = false; detailsOpen = false; render(); map.fit(); }
      break;
    case "plan-left":
    case "plan-right":
      if (plan) { setPlan(moveTo(plan, { turnDeg: plan.spot.turnDeg + (el.dataset.act === "plan-left" ? 15 : -15) })); tellAi(); }
      break;
    case "plan-street":
      if (plan) { setPlan(faceStreet(plan) ?? plan); tellAi(); }
      break;
    case "plan-reset":
      if (plan) { setPlan({ ...plan, spot: { ...plan.start }, moved: false, kept: plan.view.kept }); tellAi(); }
      break;
    case "plan-keep": void keepPlan(); break;
    case "houses":
      if (sheet === "houses") closeSheet();
      else openHouses();
      break;
    case "house-pick": void placeHouse(Number(el.dataset.i)); break;
    case "plan-spot": {
      const at = plan?.view.candidates?.[Number(el.dataset.i)];
      if (plan && at) { setPlan(moveTo(plan, at)); tellAi(); }
      break;
    }
    case "plan-idea": {
      const view = model.plan;
      const n = Number(el.dataset.i);
      const next = view ? planState(view, view.ideas?.[n]) : null;
      if (next) { planIdea = n; setPlan(next); tellAi(); }
      break;
    }
    case "locate": map.fit(); break;
    case "attr": attrOpen = !attrOpen; renderAttr(); break;
    case "close": closeSheet(); break;
    case "study": if (sheet === kind) closeSheet(); else void openStudy(kind); break;
    case "run": void runStudy(kind); break;
    case "retry": retry.add(kind); render(); break;
    case "view": void openReport(kind); break;
    case "tab": void openInTab(kind, el); break;
    case "credits": host.openLink(el.dataset.url ?? null, model.hostPage); break;
    case "details":
      sheet = null;
      // On the parcel page the details are the free facts the card already has: no full-read question.
      if (model.hostPage || detailFacts || detailsBusy) detailsOpen = true;
      else askingDetails = true;
      render();
      map.fit();
      break;
    case "details-no": askingDetails = false; render(); break;
    case "details-yes": void readDetails(); break;
    case "details-close": detailsOpen = false; render(); break;
    case "section": {
      const page = el.closest(".cs-details")!;
      for (const chip of page.querySelectorAll("[data-act=section]")) chip.setAttribute("aria-pressed", String(chip === el));
      const target = page.querySelector<HTMLElement>("#sec-" + el.dataset.i)!;
      page.scrollTop += target.getBoundingClientRect().top - page.getBoundingClientRect().top - 8;
      break;
    }
    case "reader-close": closeReport(); break;
    case "reader-full":
      askedFullscreen = false;
      void host.requestDisplayMode(displayMode === "fullscreen" ? "inline" : "fullscreen");
      break;
    case "zoom-in":
    case "zoom-out":
      if (view) $("reader-zoom").textContent = Math.round(view.zoomBy(el.dataset.act === "zoom-in" ? 1.25 : 0.8) * 100) + "%";
      break;
    case "reader-tab": host.openLink(readerKind ? (reports.get(readerKind)?.url ?? null) : null); break;
    case "download": {
      const file = readerKind ? reports.get(readerKind) : null;
      if (file) host.download(file.bytes, file.fileName, () => toBase64(file.bytes));
      break;
    }
  }
});
document.addEventListener("change", (e) => {
  const t = e.target as HTMLInputElement;
  if (view3d && t.dataset.base3d) { view3d.setBase(t.dataset.base3d as ModelBase); render3d(); return; }
  if (view3d && t.dataset.over3d) { view3d.setOver(t.dataset.over3d as keyof ModelOver, t.checked); render3d(); return; }
  const box = (e.target as Element).closest<HTMLInputElement>("input[data-layer]");
  if (!box) return;
  const id = box.dataset.layer as keyof typeof layersOn;
  layersOn[id] = box.checked;
  if ((id === "flood" || id === "study") && model) renderLegend();
  map.setLayer(id, box.checked);
  if (id === "lot") map.setLayer("parcels", box.checked);
  // The study draws alone, as when it first comes on: turning it on turns FEMA off (FEMA's fill under the study's
  // picture muddied both). FEMA can be turned back on after.
  if (id === "study" && box.checked && layersOn.flood) {
    layersOn.flood = false;
    map.setLayer("flood", false);
    const fema = document.querySelector<HTMLInputElement>('input[data-layer="flood"]');
    if (fema) fema.checked = false;
    if (model) renderLegend();
  }
});

// Esc, in full screen: first closes what is open on top, then leaves full screen (the map button's own host request).
document.addEventListener("keydown", (e) => {
  if (__SS_BROWSE__ && e.key === "Escape" && !e.defaultPrevented && !model && browse?.info) return browse.escape(e);
  if (e.key !== "Escape" || e.defaultPrevented || !model) return;
  // The house picker closes on Esc in the chat column too.
  if (sheet === "houses" && displayMode !== "fullscreen") {
    e.preventDefault();
    closeSheet();
    return;
  }
  const step = escapeStep({ displayMode, reader: !$("reader").hidden, details: detailsOpen, asking: askingDetails, sheet: sheet !== null, menu: more.open });
  if (!step) return;
  e.preventDefault();
  if (step === "reader") closeReport();
  else if (step === "sheet") closeSheet();
  else if (step === "exit") void host.requestDisplayMode("inline");
  else {
    if (step === "details") detailsOpen = false;
    else if (step === "asking") askingDetails = false;
    else more.close();
    render();
  }
});

/* ---------- find a lot (browse): the shared-map card on /card/browse only ---------- */
// Nothing below runs in the classic build: every caller is behind __SS_BROWSE__, which the build sets false there.
// The whole of it sits in one expression the classic build folds to null, so none of it is in that page.
const browse = __SS_BROWSE__
  ? (() => {
      let browseInfo: BrowseInfo | null = null;
      let browseTiles: PropertyModel["tiles"] = { aerial: null, parcels: null, flood: null };
      let browseAttr = "";
      let browseSheet = false;
      /** The latest lot asked for; an older answer, or one that lands after "All lots", is dropped. */
      let browseRun = 0;
      /** The lot on its way, so a second tap on it does not ask again. */
      let browsePending: string | null = null;
      const browseMap = () => map as unknown as BrowseMap;

      // The parent's smartsite:open is listened for from start-up, not from the first payload (which waits for the
      // signed-in handshake): a lot named sooner is kept (the latest one) and opened once the map is set up. The parent
      // is told smartsite:ready once this listener is on, and may wait for it before it sends smartsite:open.
      const startInfo = parseBrowse((window as unknown as { __ssCardHost?: { initialResult?: { structuredContent?: unknown } } }).__ssCardHost?.initialResult?.structuredContent);
      let mapReady = false;
      let queuedOpen: string | null = null;
      if (startInfo && window.parent !== window) {
        window.addEventListener("message", (e) => {
          if (e.source !== window.parent || !originAllowed(e.origin, (browseInfo ?? startInfo).origins)) return;
          const id = openMessageParcel(e.data);
          if (!id) return;
          if (mapReady) void openLot(id);
          else queuedOpen = id;
        });
        const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
        for (const target of postTargets(startInfo.origins, ancestors?.length ? ancestors[0] : null)) {
          try {
            window.parent.postMessage(readyMessage(), target);
          } catch {
            /* not a valid target here */
          }
        }
      }

      /** First browse payload: the "All lots" button and the parent's smartsite:open. Later ones only refresh the facts. */
      function browseSetUp(info: BrowseInfo, data: Record<string, unknown>, lot: PropertyModel | null) {
        const mapBlock = (data.map ?? {}) as { tiles?: Record<string, unknown>; attribution?: unknown };
        browseTiles = lot ? lot.tiles : { aerial: httpsUrl(mapBlock.tiles?.aerial), parcels: httpsUrl(mapBlock.tiles?.parcels), flood: null };
        browseAttr = lot ? lot.attribution : typeof mapBlock.attribution === "string" ? mapBlock.attribution : "";
        const first = browseInfo === null;
        browseInfo = info;
        if (!first) return;
        const back = document.createElement("button");
        back.type = "button";
        back.className = "pe-btn v3d-z";
        back.dataset.variant = "bare";
        back.id = "btn-browse";
        back.setAttribute("aria-label", "All lots");
        back.title = "All lots";
        back.innerHTML = ALL_LOTS_ICON;
        back.hidden = true;
        back.addEventListener("click", (e) => {
          e.stopPropagation();
          showBrowse(null);
        });
        $("controls").insertBefore(back, $("btn-locate"));
        // The map is drawn by the caller right after this (showBrowse, or the ?p= lot); then a queued smartsite:open
        // (the page's address search, sent before the card was set up) opens.
        window.setTimeout(() => {
          mapReady = true;
          const id = queuedOpen;
          queuedOpen = null;
          if (id) void openLot(id);
        }, 0);
      }

      /** No lot open: the map, the hint, Layers and Full screen. `view` null keeps the map where it is. */
      function showBrowse(view: { center: [number, number]; zoom: number } | null) {
        browseRun++;
        browsePending = null;
        closeReport();
        for (const p of polls.values()) clearTimeout(p.timer);
        polls.clear();
        view3d?.destroy();
        view3d = null;
        site3d = null;
        site3dBusy = null;
        show3d = false;
        probe = null;
        model = null;
        modelKey = "";
        sheet = null;
        plan = null;
        detailsOpen = askingDetails = false;
        more.reset();
        browseSheet = false;
        card.classList.remove("is-link");
        $("boot").hidden = true;
        $("list").hidden = true;
        $("back").hidden = true;
        $("ui").hidden = false;
        $("nomap").hidden = true;
        $("map").hidden = false;
        for (const id of ["rail", "housebar", "pub", "morerow", "ask", "below", "morebelow", "details", "cta", "sheet", "v3dbar"]) $(id).innerHTML = "";
        $("rail").hidden = true;
        $("legend").hidden = true;
        $("v3d").hidden = true;
        $("v3dbar").hidden = true;
        $("controls").hidden = false;
        $("preview").hidden = true;
        // Share, 3D, Place a house and Locate need a lot.
        for (const id of ["btn-share", "btn-3d", "btn-house", "btn-locate", "v3d-n", "v3d-in", "v3d-out", "btn-browse"]) $(id).hidden = true;
        $("btn-layers").setAttribute("aria-pressed", "false");
        renderBrowseAttr();
        browseMap().browse({ tiles: browseTiles, view, onPick: (id) => void openLot(id) });
        fitHost();
      }

      /** A tapped lot, or one the parent named: its public card, in this same card and map (with a lot open, it switches). */
      async function openLot(parcelId: string) {
        if (!browseInfo || !tapOpens(parcelId, model?.parcel.id ?? null, browsePending)) return;
        const run = ++browseRun;
        browsePending = parcelId;
        if (!model) browseMap().browseSay("Opening the lot…");
        try {
          const { data } = toolPayload(await host.callTool("open_lot", { parcelId }));
          if (run !== browseRun) return;
          const next = parseProperty(data);
          if (!next) {
            if (!model) browseMap().browseSay("That lot could not be opened.");
            return;
          }
          $("back").hidden = true;
          load(next);
          fallback.drawn();
        } catch {
          if (run === browseRun && !model) browseMap().browseSay("That lot could not be opened just now.");
        } finally {
          if (run === browseRun) browsePending = null;
        }
      }

      /** A lot is open (tapped, named by the parent, or ?p=): its buttons back, "All lots" on, and the parent told. */
      function browseLotOpened(m: PropertyModel) {
        browseSheet = false;
        $("btn-3d").hidden = false;
        $("btn-browse").hidden = false;
        if (window.parent === window || !browseInfo) return;
        const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
        const address = m.parcel.address && m.parcel.address !== m.parcel.id ? m.parcel.address : null;
        for (const target of postTargets(browseInfo.origins, ancestors?.length ? ancestors[0] : null)) {
          try {
            window.parent.postMessage(lotMessage(m.parcel.id, address), target);
          } catch {
            /* not a valid target here */
          }
        }
      }

      function browseClick(el: HTMLElement): boolean {
        switch (el.dataset.act) {
          case "layers": browseSheet = !browseSheet; renderBrowseSheet(); return true;
          case "close": browseSheet = false; renderBrowseSheet(); return true;
          case "expand": void host.requestDisplayMode(displayMode === "fullscreen" ? "inline" : "fullscreen"); return true;
          case "attr": attrOpen = !attrOpen; renderBrowseAttr(); return true;
        }
        return false;
      }

      function browseEscape(e: KeyboardEvent) {
        if (displayMode !== "fullscreen" && !browseSheet) return;
        e.preventDefault();
        if (browseSheet) {
          browseSheet = false;
          renderBrowseSheet();
        } else void host.requestDisplayMode("inline");
      }

      /** Browse's Layers: the ground and the lot lines (no lot, so no FEMA areas or study). */
      function renderBrowseSheet() {
        const full = displayMode === "fullscreen";
        const el = full ? $("sheet") : $("below");
        (full ? $("below") : $("sheet")).innerHTML = "";
        $("btn-layers").setAttribute("aria-pressed", String(browseSheet));
        if (!browseSheet) {
          el.innerHTML = "";
          fitHost();
          return;
        }
        const check = (id: keyof typeof layersOn, label: string) =>
          `<label class="cs-check"><input type="checkbox" data-layer="${id}"${layersOn[id] ? " checked" : ""}><span>${label}</span></label>`;
        el.innerHTML = `<section class="cs cs-layer" data-sheet="layers" aria-label="Layers"><div class="cs-grab"><span class="ss-grab"></span></div><div class="cs-head"><span>Layers</span>${exitFullButton(displayMode)}<button type="button" class="pe-btn cs-x" data-variant="bare" data-act="close" aria-label="Close layers">${ICONS.close}</button></div><div class="cs-body"><div class="cs-layers">${browseTiles.aerial ? check("aerial", "Satellite / aerial") : ""}${check("lot", "GIS Parcel Boundary")}${check("zoning", "Zoning / land use")}</div></div></section>`;
        fitHost();
      }

      function renderBrowseAttr() {
        const el = $("attr");
        el.hidden = !browseTiles.aerial;
        el.innerHTML = `<button type="button" class="pe-btn" data-variant="bare" data-act="attr" aria-expanded="${attrOpen}">Mapbox${ICONS.info}</button>${attrOpen ? `<span class="cs-attr">${esc(browseAttr || "© Mapbox © OpenStreetMap")}</span>` : ""}`;
      }

      return {
        get info(): BrowseInfo | null {
          return browseInfo;
        },
        setUp: browseSetUp,
        show: showBrowse,
        lotOpened: browseLotOpened,
        click: browseClick,
        escape: browseEscape,
        renderSheet: renderBrowseSheet,
      };
    })()
  : null;

window.addEventListener("resize", () => fitHost());
window.addEventListener("load", () => fitHost());
new ResizeObserver(() => fitHost()).observe(card);
// The card never scrolls itself in the chat; the conversation scrolls.
// A hosted page is its own document and scrolls like one.
window.addEventListener("scroll", () => { if (!localHost() && displayMode !== "fullscreen" && window.scrollY) window.scrollTo(0, 0); });
void host.ready.then(() => fitHost());
