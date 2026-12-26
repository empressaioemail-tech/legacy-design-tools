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
import inter from "./phone-css/fonts/InterVariable-latin.woff2";

import { assembleReport, decodeBase64, type ReportFile } from "./chunks.js";
import {
  STUDY_KINDS, STUDY_NAMES, type CreditNotice, type FactGroup, type PropertyModel, type StudyKind, type StudyState,
  creditNotice, dateLabel, parseFacts, parseProperty, parseStudies, parseStudy, street, toolPayload,
} from "./contract.js";
import { createHost } from "./host.js";
import { ICONS } from "./icons.js";
import { createMap, type StudyLayers } from "./map.js";
import { showPdf, type PdfView } from "./viewer.js";

const POLL_MS = 5000;
const POLL_LIMIT_MS = 6 * 60 * 1000;

/* ---------- styles and font ---------- */
const style = document.createElement("style");
style.textContent = [ssTokens, ssBase, peTokens, peTouch, peMobile, v2Tokens, rail, cardCss, opener, watching, reportsScreen, reader, credits, layout]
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

/* ---------- state ---------- */
let model: PropertyModel | null = null;
let modelKey = "";
let displayMode = "inline";
type Sheet = "layers" | StudyKind | null;
let sheet: Sheet = null;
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
document.body.innerHTML = `<div id="card"><div class="boot" id="boot">Opening the property…</div><div id="ui" hidden>
<div id="stage">
<div id="map" role="application" aria-label="Map"></div>
<div class="boot" id="nomap" hidden>No map location on record for this property.</div>
<div class="ss-brand">${ICONS.brand}<span>SMART SITE</span><span id="preview" hidden>· PREVIEW DATA</span></div>
<div class="pe-map-view-controls pe-map-view-controls--mobile" id="controls">
<button type="button" class="pe-btn ss-mapbtn ss-no-hit" data-variant="bare" data-act="layers" id="btn-layers" aria-label="Layers" aria-pressed="false">${ICONS.layers}</button></div>
<button type="button" class="pe-btn v2-locate-me" data-variant="subtle" data-act="locate" id="btn-locate" aria-label="Center on the lot" title="Center on the lot">${ICONS.locate}</button>
<div class="cs-mapbox" id="attr"></div>
<div class="v2-legend" id="legend" hidden></div>
<div id="sheet"></div>
</div>
<nav class="v2-rail" id="rail" aria-label="Selected parcel"></nav>
<div id="ask"></div>
<div id="below"></div>
<div id="details"></div>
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
});

const host = createHost({
  toolResult: (result) => {
    const next = parseProperty(toolPayload(result).data);
    if (next) load(next);
  },
  theme: (t) => root.setAttribute("data-theme", t),
  displayMode: (mode) => {
    displayMode = mode;
    card.classList.toggle("is-full", mode === "fullscreen");
    $("reader-full").textContent = mode === "fullscreen" ? "Exit full screen" : "Full screen";
    render();
    fitHost();
    requestAnimationFrame(() => view?.relayout());
  },
  insets: (i) => {
    for (const [k, v] of Object.entries(i)) card.style.setProperty("--inset-" + k, v + "px");
  },
});

function fitHost() {
  if (displayMode === "fullscreen") return;
  host.notifyHeight(Math.ceil(card.getBoundingClientRect().height));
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
  model = next;
  sheet = null;
  detailsOpen = askingDetails = false;
  detailFacts = null;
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
  $("preview").hidden = !next.preview;
  for (const kind of STUDY_KINDS) if (next.studies[kind].state === "preparing") startPoll(kind);
  render();
  fitHost();
}

/* ---------- rendering ---------- */
function render() {
  if (!model) return;
  renderRail();
  renderSheet();
  renderAsk();
  renderDetails();
  renderAttr();
  renderLegend();
  maybeLoadStudyMap();
  // Only full screen lays a study panel over the map; in the chat it opens below, so the map keeps its buttons.
  const study = sheet !== null && sheet !== "layers" && displayMode === "fullscreen";
  $("controls").hidden = study;
  $("btn-locate").hidden = study || !mapMoved || model.parcel.center === null;
  // Full screen: the layers sheet takes the bar's place (phone). In the chat it opens below the bar.
  $("rail").hidden = sheet === "layers" && displayMode === "fullscreen";
  $("btn-layers").setAttribute("aria-pressed", String(sheet === "layers"));
  fitHost();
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
<div class="v2-rail-slots" role="group" aria-label="Reports">${slot("siteplan", "Site plan")}${slot("feasibility", "Feasibility")}${slot("flood", "Flood")}<button type="button" class="pe-btn v2-rail-slot" data-variant="bare" data-act="details">${ICONS.details}<span>Details</span></button></div>`;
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
    el.innerHTML = `<span class="v2-legend-t">FLOOD STUDY</span><span class="v2-legend-i"><i class="v2-sw v2-sw--depth"></i><span class="v2-legend-long">Water depth</span><span class="v2-legend-short">Depth</span></span><span class="v2-legend-i"><i class="v2-sw v2-sw--flow"></i>Flow</span>${studyMap.exits.length ? `<span class="v2-legend-i"><i class="v2-sw v2-sw--exit"></i>Exit</span>` : ""}`;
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
      .map((r) => r.state === "ok"
        ? `<div class="row"><dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd></div>`
        : `<div class="row" data-tone="absent"><dt>${esc(r.label)}</dt><dd>${r.state === "not_available_yet" ? "Not available yet" : "Not on record"}</dd></div>`)
      .join("")}</dl></section>`)
    .join("");
}

function studyBody(kind: StudyKind): string {
  const m = model!;
  const s = m.studies[kind];
  const credit = studyCredit[kind];
  let line = "";
  let below = "";
  let spin = "";
  const question = () =>
    `<div class="cr-confirm" role="alertdialog" aria-label="Confirm"><p class="cr-confirm-text">${esc(`Run ${s.label}?${s.priceLabel ? " " + s.priceLabel : ""}`)}</p><div class="cr-btnrow">${btn("run", "Continue", "primary", `data-kind="${kind}"`)}${btn("close", "Not now")}</div></div>`;
  if (s.state === "preparing") {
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
<div class="cs-pad">${credit ? creditBlock(credit) : ""}${below}</div>`;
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
  const title = sheet === "layers" ? "Layers" : STUDY_NAMES[sheet];
  let body = "";
  if (sheet === "layers") {
    const check = (id: keyof typeof layersOn, label: string) =>
      `<label class="cs-check"><input type="checkbox" data-layer="${id}"${layersOn[id] ? " checked" : ""}><span>${label}</span></label>`;
    body = `<div class="cs-layers">${m.tiles.aerial ? check("aerial", "Satellite / aerial") : ""}${check("lot", "GIS Parcel Boundary")}${studyMap ? check("study", "Flood study") : ""}${hasFlood(m) ? check("flood", "FEMA flood zone") : ""}${check("zoning", "Zoning / land use")}</div>`;
  } else {
    body = studyBody(sheet);
    if (sheet === "flood") {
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
  el.innerHTML = `<section class="cs${sheet === "layers" ? " cs-layer" : ""}" data-sheet="${sheet}" aria-label="${esc(title)}"><div class="cs-grab"><span class="ss-grab"></span></div><div class="cs-head"><span>${esc(title)}</span><button type="button" class="pe-btn cs-x" data-variant="bare" data-act="close" aria-label="Close ${esc(title.toLowerCase())}">${ICONS.close}</button></div><div class="cs-body">${body}</div></section>`;
  el.querySelector(".cs-body")!.scrollTop = scrolled;
}

function renderAsk() {
  if (!askingDetails) {
    $("ask").innerHTML = "";
    return;
  }
  const price = model!.detailsPriceLabel;
  $("ask").innerHTML = `<div class="cr-confirm v2-rail-confirm" role="alertdialog" aria-label="Confirm"><p class="cr-confirm-text">${esc(price ? `Read the full property record? ${price}` : "Read the full property record? It may use your Smart Site credit.")}</p><div class="cr-btnrow">${btn("details-yes", "Continue", "primary")}${btn("details-no", "Not now")}</div></div>`;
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
  el.innerHTML = `<div class="cs-details"><div class="v2c v2c-rec v2c-rec--page"><div class="v2c-rec-top"><button type="button" class="pe-btn v2c-back" data-variant="bare" data-act="details-close">${ICONS.back}<span class="v2c-back-t">${esc(street(model!.parcel.address))}</span></button></div>${status}${detailsBusy ? "" : chips + factSections(groups, true)}</div></div>`;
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
    // A null price is the server saying this run would not be charged again, so it replaces the old words.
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

async function runStudy(kind: StudyKind) {
  const owner = modelKey;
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
  } catch {
    // A long run can outlive the host's wait; the status poll says how it ended.
    if (owner !== modelKey) return;
  }
  if (model!.studies[kind].state === "preparing") startPoll(kind);
  render();
}

async function openStudy(kind: StudyKind) {
  sheet = kind;
  askingDetails = false;
  detailsOpen = false;
  if (kind === "flood" && hasFlood(model!)) {
    layersOn.flood = true;
    map.setLayer("flood", true);
  }
  render();
  map.fit();
  if (model!.studies[kind].state === "unknown" && !checked.has(kind)) {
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
      layersOn.study = true;
      layersOn.flood = false;
      map.setLayer("flood", false);
      map.setLayer("study", true);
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
  } catch {
    if (owner !== modelKey) return;
    detailsError = "The full record could not be read just now.";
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
  if (!el || !model) return;
  const kind = el.dataset.kind as StudyKind;
  switch (el.dataset.act) {
    case "layers": sheet = sheet === "layers" ? null : "layers"; askingDetails = false; render(); break;
    case "locate": map.fit(); break;
    case "attr": attrOpen = !attrOpen; renderAttr(); break;
    case "close": closeSheet(); break;
    case "study": if (sheet === kind) closeSheet(); else void openStudy(kind); break;
    case "run": void runStudy(kind); break;
    case "retry": retry.add(kind); render(); break;
    case "view": void openReport(kind); break;
    case "tab": void openInTab(kind, el); break;
    case "credits": host.openLink(el.dataset.url ?? null); break;
    case "details":
      sheet = null;
      if (detailFacts || detailsBusy) detailsOpen = true;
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
  const box = (e.target as Element).closest<HTMLInputElement>("input[data-layer]");
  if (!box) return;
  const id = box.dataset.layer as keyof typeof layersOn;
  layersOn[id] = box.checked;
  if ((id === "flood" || id === "study") && model) renderLegend();
  map.setLayer(id, box.checked);
  if (id === "lot") map.setLayer("parcels", box.checked);
});

window.addEventListener("resize", () => fitHost());
new ResizeObserver(() => fitHost()).observe(card);
// The card never scrolls itself in the chat; the conversation scrolls.
window.addEventListener("scroll", () => { if (displayMode !== "fullscreen" && window.scrollY) window.scrollTo(0, 0); });
void host.ready.then(() => fitHost());
