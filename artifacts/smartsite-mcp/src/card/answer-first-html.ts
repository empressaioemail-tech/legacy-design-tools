/**
 * P-466. Prints `inlineCard` already on the model. Does not compose the
 * answer, the facts, or a figure. Layout follows the v2 handback.
 */
import { httpsHref, pageAnchorHtml } from "./link-html.js";
import {
  type InlineCard,
  type OverlayRow,
  type PanelAnchor,
  type PanelAnchorRead,
  type PanelModel,
  type PanelParcel,
  type RingPt,
  escapeHtml,
  floodOverlayOf,
  groundLayerHtml,
  groundPlan,
  gwrapAspectAttr,
  mapboxAttributionHtml,
  nearestNeighborsListHtml,
  loadingPanelSubtitle,
  saveChooserHtml,
  searchSummaryHtml,
  ringFit,
  ringSvg,
  LOADING_PANEL_TITLE,
  type ProposedBuildingView,
} from "./panel-lib.js";

const ENVELOPE_AREA_UNSTATED = "Modelled from the setback table on record. The area is not stated.";

/* The logo is the app's mark (hauska-map Wordmark.tsx): charcoal tile, white crosshair, orange dot. It is the only gold on the card. */
/** The mark alone (no words): the card header uses it in place of a generic glyph, so every host shows the real logo. */
export const MARK_SVG =
  `<svg class="ss-mark" width="18" height="18" viewBox="0 0 76 76" aria-hidden="true" focusable="false">` +
  `<rect width="76" height="76" rx="18" fill="var(--ss-logo-tile)"></rect>` +
  `<g transform="translate(14 14)" stroke="var(--ss-on-logo-tile)" stroke-width="3.5" stroke-linecap="round" fill="none">` +
  `<circle cx="24" cy="24" r="14"></circle>` +
  `<line x1="24" y1="2" x2="24" y2="10"></line><line x1="24" y1="38" x2="24" y2="46"></line>` +
  `<line x1="2" y1="24" x2="10" y2="24"></line><line x1="38" y1="24" x2="46" y2="24"></line>` +
  `<circle cx="24" cy="24" r="3" fill="var(--ss-logo-dot)" stroke="none"></circle>` +
  `</g></svg>`;

const LOGO =
  `<div class="ss-brand" data-wordmark="1">` +
  MARK_SVG +
  `<span class="ss-smart">SMART</span> <span class="ss-site">SITE</span>` +
  `</div>`;

export function markerHtml(state: string): string {
  const s = state === "not-read" || state === "unread" ? "unread" : state === "absent-verified" || state === "absent" ? "absent" : state;
  return `<span class="ss-marker" data-marker="${escapeHtml(s)}" aria-hidden="true"></span>`;
}

function envelopeOf(overlays: OverlayRow[]): OverlayRow | null {
  for (const o of overlays) {
    if (o.id === "envelope" && o.geom && o.geom.length >= 3) return o;
    if (o.draw === "inset-fill" && o.state === "present" && o.geom && o.geom.length >= 3) return o;
  }
  return null;
}

function envelopeNamed(overlays: OverlayRow[]): OverlayRow | null {
  for (const o of overlays) if (o.id === "envelope") return o;
  return null;
}

function aerialHtml(
  ring: RingPt[],
  anchor: PanelAnchor | null | undefined,
  anchorRead: PanelAnchorRead | null | undefined,
  overlays: OverlayRow[],
  thumb: boolean,
  building: ProposedBuildingView | null = null,
): { html: string; credited: boolean } {
  const drawn = envelopeOf(overlays);
  const geom = drawn?.geom && drawn.geom.length >= 3 ? drawn.geom : null;
  const flood = floodOverlayOf(overlays);
  const svg = ringSvg(ring, [], {
    quiet: true,
    envelope: geom,
    flood,
    paintFlood: !!flood,
    building: building?.ringFt ?? null,
    buildingPlaced: building?.status === "placed",
    buildingParts: building?.attachments,
  });
  /* No outline on the result: nothing is drawn, no empty box, no apology. */
  if (!svg) return { html: "", credited: false };
  const outcome = groundPlan(ring, anchor ?? null, anchorRead ?? null);
  const layer = outcome.plan ? groundLayerHtml(outcome.plan) : "";
  const fit = outcome.plan?.fit ?? ringFit(ring);
  const aspect = gwrapAspectAttr(fit);
  const cls = thumb ? "gwrap af-aerial af-thumb" : "gwrap af-aerial";
  const chip = `<div class="ss-chip">${LOGO}</div>`;
  const gis = `<div class="ss-gis">GIS-approximate</div>`;
  const undrawn = !geom && envelopeNamed(overlays) ? `<div class="ss-mapnote" data-envelope="undrawn">No envelope drawn</div>` : "";
  const env = geom
    ? `<p class="af-credit" data-envelope="modelled">${escapeHtml(drawn?.basisDisplayText || ENVELOPE_AREA_UNSTATED)}</p>`
    : "";
  return {
    html:
      `<div class="${cls}" data-ground="${layer ? "on" : "off"}"${aspect}>${layer}${svg}${chip}${gis}${undrawn}</div>${env}`,
    credited: !!layer,
  };
}

function factsHtml(card: InlineCard): string {
  /* Up to eight rows: the four core facts, lot size, and the positive-only buildable-area and vacant rows. */
  const facts = card.facts.slice(0, 8);
  if (!facts.length) return "";
  const tiles = facts
    .map((f, i) => {
      /* No source on the fact: no detail line, and nothing to open. "Source not on record." is not customer wording. */
      const detail = f.detail && f.detail !== "Source not on record." ? escapeHtml(f.detail) : "";
      const body =
        `<span class="ss-tile-k">${escapeHtml(f.label)}</span>` +
        `<span class="ss-tile-v">${markerHtml(f.state)}<span class="af-v">${escapeHtml(f.value)}</span></span>`;
      if (!detail) return `<div class="ss-tile" data-i="${i}" data-state="${escapeHtml(f.state)}">${body}</div>`;
      return (
        `<button type="button" class="ss-tile" data-act="tile" data-i="${i}" data-state="${escapeHtml(f.state)}" onclick="window.__ss&&window.__ss.tile(this)">` +
        body +
        `<span class="ss-tile-detail" hidden>${detail}</span>` +
        `</button>`
      );
    })
    .join("");
  return `<div class="ss-tiles" data-tiles="${facts.length}">${tiles}</div><div class="ss-source" data-source-open="0" hidden></div>`;
}

/** The stub card's primary button: what the user gets, with no dollar amount on the card. */
export const OPEN_PROPERTY_LABEL = "See zoning, flood & setbacks";

/** Plan fit (Nick 12-12, card board Ev1d1eo6): its own row under the main button. Off unless the MCP service's plan-list
 * switch is on (SS_CARD_PLAN_FIT=1, flipped together with the map app's VITE_SS_PLAN_FIT); the page sets it once at start. */
export const PLAN_FIT_LABEL = "Find a plan that fits this lot";
export const PLAN_FIT_ORIGIN = "https://smartsite.cloud";
let planFitOn = false;
export function setPlanFitButtonEnabled(on: boolean): void {
  planFitOn = on === true;
}
/** Sign in, then the What fits tool on this lot: the same path as the public page's plan button. */
export function planFitHref(parcelNodeId: string): string {
  const back = new URLSearchParams({ parcelNodeId, tool: "fits", intent: "plan-fit" });
  return `${PLAN_FIT_ORIGIN}/?signin=1&returnTo=${encodeURIComponent(`/map?${back.toString()}`)}`;
}
function planFitRowHtml(model?: PanelModel): string {
  if (!planFitOn || !model?.parcelNodeId || model.nearestSubjectParcelNodeId) return "";
  return `<div class="af-acts af-acts-plan">${pageAnchorHtml({ href: planFitHref(model.parcelNodeId), label: PLAN_FIT_LABEL, act: "plan-fit" })}</div>`;
}

/** The buttons row, and what follows it (a missing-link note and the Save / listing history row). */
function actionButtonParts(card: InlineCard, single: boolean, model?: PanelModel): { row: string; rest: string } {
  if (!single) return { row: "", rest: "" };
  /* A stub read has nothing more to expand: its primary action is Open (the full read). */
  const expand =
    model?.stubRead && model.parcelNodeId
      ? `<button type="button" class="btn primary" data-act="open" data-node="${escapeHtml(model.parcelNodeId)}" onclick="window.__ss&&window.__ss.open(this)">${escapeHtml(OPEN_PROPERTY_LABEL)}</button>`
      : `<button type="button" class="btn primary" data-act="expand" onclick="window.__ss&&window.__ss.expand(this)">Expand map</button>`;
  const shareHref = httpsHref(card.shareUrl);
  const share = shareHref
    ? pageAnchorHtml({ href: shareHref, label: "Share", act: "share" })
    : `<button type="button" class="btn" data-act="share" disabled data-state="absent">Share</button>`;
  const note = !card.shareUrl ? `<p class="af-note" data-state="absent">Card page link is not on this result.</p>` : "";
  /* Save and Find listing history: the old single-parcel panel is the only place these lived. Same markup, same handlers, same chat turn. */
  const own = model && model.parcelNodeId && !model.nearestSubjectParcelNodeId ? parcelActionsHtml() : "";
  return { row: `<div class="af-acts">${expand}${share}</div>${planFitRowHtml(model)}`, rest: `${note}${own}` };
}

/** The existing Save chooser and Find listing history button, unchanged markup (saveChooserHtml, data-act="listing"). */
export function parcelActionsHtml(): string {
  return `<div class="acts" data-parcel-actions="1">${saveChooserHtml()}<button type="button" class="btn" data-act="listing" onclick="window.__ss&&window.__ss.listing(this)">Find listing history</button></div>`;
}

/** Own-plan board (Nick 12-13): the outline read from the person's plan file. Confirm first, then the outputs. No price on the card. */
export const PLAN_FIT_NOT_ALLOWED = "Fits is not the same as allowed. Check with the city or county before you build.";
const FORMAT_WORD = { dxf: "DXF", pdf: "PDF", ifc: "IFC", listing: "plan listing", dimensions: "dimensions" } as const;
export function planBlockHtml(b: ProposedBuildingView): string {
  const size = `${b.sizeText ? escapeHtml(b.sizeText) : `${Math.round(b.widthFt)} × ${Math.round(b.depthFt)} ft`} · ${Math.round(b.areaSqFt).toLocaleString("en-US")} sq ft footprint`;
  const src =
    b.format === "dimensions"
      ? "From your dimensions"
      : `From <b>${escapeHtml(b.fileName)}</b> (${FORMAT_WORD[b.format]})${b.from ? `, ${escapeHtml(b.from)}` : ""}`;
  const parts = (b.attachments ?? []).map((a) => `<p class="pb-line">${escapeHtml(a.label)}</p>`).join("");
  const fit = b.fitWords ? `<p class="pb-line">${escapeHtml(b.fitWords)}</p>` : "";
  const notes = b.notes.length ? `<ul class="pb-notes">${b.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>` : "";
  const job = b.room?.job ?? "";
  const planAttrs = ` data-node="${escapeHtml(b.parcelNodeId)}" data-file="${escapeHtml(b.fileName)}"${job ? ` data-job="${escapeHtml(job)}"` : ""} onclick="window.__ss&&window.__ss.plan(this)"`;
  /* Job rooms board: which job and how the room reaches you, as rows on this card (never a card of its own). */
  const roomRows = b.room
    ? `<dl class="pb-rows">` +
      (b.room.job ? `<div><dt>Job</dt><dd>${escapeHtml(b.room.job)}${b.room.room && b.room.room !== b.room.job ? ` · ${escapeHtml(b.room.room)}` : ""}</dd></div>` : "") +
      `<div><dt>Room</dt><dd>${b.room.access === "shared" ? "Shared with you" : "Your room"}. You are ${b.room.role === "owner" ? "the owner" : `an ${escapeHtml(b.room.role)}`}.</dd></div>` +
      (b.room.savedAs ? `<div><dt>Saved as</dt><dd>${escapeHtml(b.room.savedAs)}</dd></div>` : "") +
      `</dl>`
    : "";
  const notJob = b.room?.job && b.status === "to_confirm" ? `<button type="button" class="btn" data-act="other-room"${planAttrs}>Not this job</button>` : "";

  const acts =
    b.kept === false
      ? `<p class="pb-line">Not kept: the lot has no Smart Site room.</p>`
      : b.status === "to_confirm"
      ? `<div class="af-acts af-acts-top"><button type="button" class="btn primary" data-act="place-plan"${planAttrs}>Place it on the lot</button><button type="button" class="btn" data-act="redo-plan"${planAttrs}>Not this outline</button>${notJob}</div>`
      : `<div class="af-acts af-acts-top"><button type="button" class="btn primary" data-act="siteplan-pdf"${planAttrs}>Site plan PDF</button><button type="button" class="btn" data-act="siteplan-dxf"${planAttrs}>Site plan DXF</button><button type="button" class="btn" data-act="flood-with-house"${planAttrs}>Flood with ${escapeHtml(b.label.toLowerCase().startsWith("your") ? b.label.toLowerCase() : "your " + b.label.toLowerCase())}</button><button type="button" class="btn" data-act="move-plan"${planAttrs}>Move or turn it</button></div>`;
  const head = b.status === "to_confirm" ? "Is this your building?" : `${escapeHtml(b.label)} is on the lot`;
  return (
    `<section class="pb" data-plan-block="${b.status}">` +
    `<p class="pb-head">${head}</p>` +
    `<p class="pb-line">${src}</p>` +
    `<p class="pb-line pb-size">${size}</p>` +
    parts +
    fit +
    roomRows +
    notes +
    acts +
    `<p class="pb-check">${escapeHtml(PLAN_FIT_NOT_ALLOWED)}</p>` +
    `</section>`
  );
}

export function answerFirstSingleHtml(model: PanelModel): string {
  const card = model.inlineCard;
  if (!card) return "";
  /* A public owner is never shown as a buildable lot: no envelope is drawn for it. */
  const publicOwner = !!card.suppressBuildable || card.facts.some((f) => f.label === "Publicly owned");
  const overlays = publicOwner ? model.overlays.filter((o) => o.id !== "envelope" && o.draw !== "inset-fill") : model.overlays;
  const aerial = aerialHtml(model.ring ?? [], model.anchor, model.anchorRead, overlays, false, model.proposedBuilding ?? null);
  /* When the one parcel drawn is a neighbour of a named subject, the subject stays the headline. */
  const subject = model.nearestSubjectParcelNodeId;
  const neighbourOnly = !!subject && !!model.parcelNodeId && subject !== model.parcelNodeId;
  /* One headline: the address (or "Parcel <id>"), printed once. The facts below carry the rest in labelled rows. */
  const headline = neighbourOnly
    ? `<h2 class="ss-headline" data-subject="1" data-answer="1">Parcels near ${escapeHtml(subject)}</h2>`
    : card.title
      ? `<h2 class="ss-headline" data-answer="1">${escapeHtml(card.title)}</h2>`
      : "";
  const brand = aerial.html ? "" : `<div class="ss-brandrow">${LOGO}</div>`;
  const nearest =
    model.nearestNeighbors && model.nearestNeighbors.length > 0
      ? nearestNeighborsListHtml(model.nearestSubjectParcelNodeId ?? model.parcelNodeId ?? null, model.nearestNeighbors)
      : "";
  /* Actions sit right under the headline, above the facts: a host that gives the card a small fixed height (Grok clipped at the Flood tile) still shows Open. */
  const acts = actionButtonParts(card, true, model);
  const topActs = acts.row.replace("class=\"af-acts\"", "class=\"af-acts af-acts-top\"");
  return (
    `<div class="af" data-inline="1" data-layout="single">` +
    aerial.html +
    brand +
    `<div class="ss-body">` +
    headline +
    (model.proposedBuilding ? planBlockHtml(model.proposedBuilding) : topActs) +
    searchSummaryHtml(model.search) +
    factsHtml(publicOwner ? { ...card, facts: card.facts.filter((f) => f.label !== "Setbacks" && f.label !== "Buildable area" && f.label !== "Vacant") } : card) +
    nearest +
    `</div>` +
    acts.rest +
    `</div>`
  );
}

export function answerFirstCarouselHtml(model: PanelModel): string {
  const card = model.inlineCard;
  if (!card) return "";
  let anyCredit = false;
  const slides = card.items
    .map((item) => {
      const parcel = parcelById(model, item.parcelNodeId);
      const aerial = parcel
        ? aerialHtml(parcel.ring, parcel.anchor, parcel.anchorRead, [], true)
        : { html: "", credited: false };
      if (aerial.credited) anyCredit = true;
      const actionHref = httpsHref(item.actionUrl);
      const open = actionHref
        ? pageAnchorHtml({ href: actionHref, label: "Open", act: "open", cls: "btn primary", node: item.parcelNodeId })
        : item.actionUrl
          ? `<button type="button" class="btn primary" data-act="open" data-url="${escapeHtml(item.actionUrl)}"${item.parcelNodeId ? ` data-node="${escapeHtml(item.parcelNodeId)}"` : ""} onclick="window.__ss&&window.__ss.open(this)">Open</button>`
          : item.parcelNodeId
          ? `<button type="button" class="btn primary" data-act="open" data-node="${escapeHtml(item.parcelNodeId)}" onclick="window.__ss&&window.__ss.open(this)">Open</button>`
          : `<button type="button" class="btn" data-act="open" disabled data-state="absent">Open</button>`;
      return (
        `<article class="af-slide" data-inline-item="1">` +
        aerial.html +
        (item.title && item.facts && item.facts.length
          ? `<p class="af-tile-title">${escapeHtml(item.title)}</p>` +
            `<ul class="af-tile-facts">${item.facts.map((f) => `<li>${markerHtml(f.state)}<span class="af-k">${escapeHtml(f.label)}</span><span class="af-v">${escapeHtml(f.value)}</span></li>`).join("")}</ul>`
          : `<p class="af-answer">${escapeHtml(item.answer)}</p>`) +
        `<div class="af-acts">${open}</div>` +
        `</article>`
      );
    })
    .join("");
  const more =
    card.moreCount > 0
      ? `<p class="af-note" data-more="${card.moreCount}">${card.moreCount} more on the card page.</p>`
      : "";
  const credit = anyCredit
    ? `<div class="ss-row-credit" data-mapbox-row="1">${mapboxAttributionHtml()}</div>`
    : "";
  return (
    `<div class="af" data-inline="1" data-layout="carousel" data-items="${card.items.length}">` +
    searchSummaryHtml(model.search) +
    `<p class="af-answer" data-answer="1">${escapeHtml(card.answer)}</p>` +
    `<div class="af-carousel">${slides}</div>` +
    credit +
    more +
    (model.nearestNeighbors && model.nearestNeighbors.length > 0
      ? nearestNeighborsListHtml(model.nearestSubjectParcelNodeId ?? null, model.nearestNeighbors)
      : "") +
    `</div>`
  );
}

function parcelById(model: PanelModel, id: string): PanelParcel | null {
  if (!id || !model.parcels) return null;
  return model.parcels.find((p) => p.parcelNodeId === id) ?? null;
}

export function loadingSkeletonHtml(toolName?: string | null): string {
  return (
    `<div class="af-skel" data-loading="1" aria-busy="true">` +
    `<span class="ss-clip">${LOADING_PANEL_TITLE}</span>` +
    `<p class="af-loading-sub" data-loading-sub="1">${escapeHtml(loadingPanelSubtitle(toolName))}</p>` +
    `<div class="ss-skel-map">${LOGO}</div>` +
    `<div class="ss-body">` +
    `<div class="sk sk-short"></div>` +
    `<div class="sk"></div>` +
    `<div class="sk sk-short"></div>` +
    `<div class="ss-tiles">` +
    `<div class="sk sk-tile"></div><div class="sk sk-tile"></div>` +
    `<div class="sk sk-tile"></div><div class="sk sk-tile"></div>` +
    `</div></div>` +
    `<div class="af-acts"><div class="sk sk-btn"></div><div class="sk sk-btn"></div></div>` +
    `</div>`
  );
}
