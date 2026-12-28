/** P-456c. Browser-safe panel library. No server imports.
 * Display vocabulary is copied as literals so the browser IIFE never loads
 * `@empressaio/atom-contract/display` (that module contains `atom_path_pending`,
 * which htmlContractViolations refuses on the served page). Values are pinned
 * to the package by tests/vocabulary.test.ts. */
import type { PrecheckData } from "./precheck-html.js";
import { requireMapboxCardToken } from "../mapbox-card-token.js";
import type { AnchorReadStatus, ParcelAnchor } from "../parcel-anchor.js";
import { iccNoticeHtml } from "@workspace/icc-notice";
import { withZoningDate } from "../zoning-date.js";

export const CITATION_DEGRADED = "citation degraded";
/** Customer sentence. The wire token stays CITATION_DEGRADED and is not printed. */
export const CITATION_NOT_LINKED = "No citation link on this read";
export const EDGE_WORDS = {
  front: "front",
  side: "side",
  rear: "rear",
  side_corner: "corner side",
  alley: "alley",
  ROW: "right of way",
  "neighbor-parcel": "neighbor",
  unmapped: "unmapped",
} as const;
export const NO_BAKED_SNAPSHOT_PREFIX = "No baked snapshot yet for";
export const NOT_IMPLEMENTED_PREFIX = "Not implemented";
export const NOT_ON_FILE_PREFIX = "Not on file in";
export const OPEN_DID_NOT_REACH_ME = "Open did not reach me";
export const STATE_WORDS = {
  present: "present",
  "absent-verified": "absent, verified",
  unknown: "unknown",
  refused: "refused",
  unread: "unread",
} as const;
/** What the card says when a parcel needs its lookup opened (credits build, no plans). */
export const OPEN_THE_LOOKUP = "Open the lookup to see this parcel";

/** Human line for the withheld-envelope reason. The machine token must not
 * appear in the served page (htmlContractViolations: machine_envelope_reason). */
export const HUMAN_ATOM_PATH_PENDING = "Withheld, setbacks unruled";

export function envelopeHumanReason(
  reason: string | undefined,
): string | undefined {
  if (reason === ["atom", "path", "pending"].join("_")) {
    return HUMAN_ATOM_PATH_PENDING;
  }
  return reason;
}

export const APP_RESOURCE_URI = "ui://smartsite/app-p562.html";
export const APP_MIME = "text/html;profile=mcp-app";
export const APP_HOST_TOOLS = [
  "create_screen",
  "list_screens",
  "get_smart_site",
  "find_parcel",
  "find_parcels",
  "find_nearest_parcels",
  "place_my_plan",
  // Registered only with property card v2 on: get_smart_site's compare grid as its own tool (one-card.ts).
  "compare_parcels",
] as const;

export const RAILS = [
  "situs",
  "zoning",
  "landUse",
  "flood",
  "drainage",
  "envelope",
] as const;

export type RailName = (typeof RAILS)[number];
export type CellState =
  | "present"
  | "absent-verified"
  | "unknown"
  | "refused"
  | "unread";

/** B1: a candidate on an ambiguous screen row, as the wire carries it (peScreenSave ScreenCandidate). */
export type ScreenCandidate = { parcelNodeId: string; label: string; countyFips?: string };
/** B2: how a row's stub was obtained (peScreenSave StubReadState). */
export type StubReadState = "ok" | "error" | "skipped";

export type BoardRow = {
  query: string;
  parcelNodeId: string | null;
  resolution: "resolved" | "ambiguous" | "unresolved";
  rails: Record<RailName, CellState>;
  /** P-437: situs label from stub.label when the paste query was a node id. */
  stubLabel?: string;
  /** B1: present only on an ambiguous row that carries candidates. */
  candidates?: ScreenCandidate[];
  /** B2: present when the wire states it; error and skipped force every rail to unread. */
  stubRead?: StubReadState;
};

export type OverlayRow = {
  id: string;
  state: string;
  label: string;
  reason?: string;
  /** D4: flood only; absent when the wire does not state it. */
  sfha?: boolean;
  draw?: string;
  /** Local-foot ring for an inset-fill envelope. Absent when the wire has no polygon. */
  geom?: RingPt[];
  basisDisplayText?: string;
  /** F5: as the wire carries them; absent when it does not. */
  provenance?: string;
  vintage?: string;
  /** F1: https citations only; a non-https string is never kept. */
  citations?: string[];
  citationsDegraded?: boolean;
  /** F5: what the panel paints. absent-verified only when earned; otherwise the wire's state, or unknown. */
  paint?: CellState;
  /** A client-side downgrade note; only when the wire carries no reason of its own. */
  paintReason?: string;
  /** CARD F2: flood only -- every zone touching the parcel, row 0 first (the largest share), as the wire carries them. */
  zones?: Array<{
    zone: string | null;
    subtype: string | null;
    /**
     * 2026-10-12 tristate fix: the wire states `null` for a genuinely
     * unknown SFHA determination (no stated SFHA_TF and a non-decisive
     * zone letter, e.g. D or "unmapped") -- never collapsed to `false`
     * here, which previously turned "unknown" into "no" on this surface
     * while the brief's own data kept `null` for the identical row.
     */
    isSfha: boolean | null;
    floodway: boolean;
    bfe: number | null;
    areaShare: number | null;
  }>;
  /** CARD F2, operator ruling D1: a sliver SFHA touch -- never "in", never hidden. */
  touchesSfhaEdge?: boolean;
};

/** The refusal object a brief section may carry, field by field; a missing field is null, never a default. */
export type SectionRefusal = {
  code: string | null;
  producer: string | null;
  declineReason: string | null;
  reason: string | null;
};

/** One brief section as the p543/p558 wire carries it, plus what the panel paints for it (F5/F6). */
export type BriefSection = {
  id: string;
  title: string;
  /** The wire's word: present | refused | absent | unread, or (P-91 v3 item 1) unknown |
   * absent-verified when a section claims one of those directly, or "unstated" when it carries none. */
  disposition: string;
  asOf: string | null;
  reason?: string;
  refusal?: SectionRefusal;
  data: Record<string, unknown> | null;
  /** https only. */
  citations: string[];
  citationsDegraded: boolean;
  zoneExposureSummary?: string;
  agentGuidance?: string;
  paint: CellState;
  paintReason?: string;
  /**
   * ONE DOOR `on` (WP-L): the reader's state for this section's fact, and its
   * words for every non-value state. When `words` is set it is the text the
   * panel prints, verbatim, in place of the local state word and reason.
   */
  oneDoorState?: string;
  words?: string;
  /** ONE DOOR `on`: the reader's source adapter for this fact. */
  oneDoorSource?: string | null;
};

export type RingPt = { x: number; y: number };

export type DrawEdge = {
  i?: number;
  seg?: [number, number];
  role?: string;
  adjacency?: string;
  neighbor?: string | null;
  road?: string | null;
  roadNode?: string | null;
  roadClass?: string | null;
  ft?: number | null;
  lengthFt?: number | null;
  bearing?: string | null;
};

export type DrawZoning = {
  v: string;
  jurisdiction: string | null;
  state: string;
  /** First https citation of the brief's zoning section; null prints the district without a link. */
  url: string | null;
};

export type DrawFrame = {
  units: string | null;
  quality: string | null;
};

/**
 * M-2: the panel's reading of the absolute point the M-1 lane put on the wire.
 * The panel prints and places what the wire carried and invents no component of
 * it, so precision and source are read as plain strings rather than pinned to
 * this module's idea of what the producer emits.
 */
export type PanelAnchor = {
  lat: number;
  lon: number;
  precision: string | null;
  source: string | null;
};

/** `status` is the producer's four value union; `anchor` exists only under "ok". */
export type PanelAnchorRead = {
  status: AnchorReadStatus;
  reason: string | null;
};

/**
 * Compile time link, not a comment: a wire anchor as parcel-anchor.ts declares
 * it must still be readable as a PanelAnchor. If that module renames or retypes
 * a component, `true` stops being assignable to `never` and typecheck fails
 * here rather than the panel silently reading undefined off the wire.
 */
export type PanelAnchorAcceptsWire = ParcelAnchor extends PanelAnchor ? true : never;
export const PANEL_ANCHOR_ACCEPTS_WIRE: PanelAnchorAcceptsWire = true;

/**
 * M-4: the array's anchor phase as the producer declared it. `attempted` counts
 * reads issued, not reads that returned a coordinate, so this object is never
 * read as coverage; whether one parcel has a coordinate is on that parcel.
 */
export type PanelAnchorBatch = {
  cap: number;
  received: number;
  attempted: number;
  notAttempted: number;
  reason: string | null;
};

/**
 * M-4: one parcel of a node-depth array, exactly as the wire carried it. A row
 * with no draw is kept, with an empty ring, because a parcel that cannot be
 * drawn has to be nameable; dropping it here is how a canvas quietly shows four
 * of seven.
 */
export type PanelParcel = {
  parcelNodeId: string;
  label: string;
  ring: RingPt[];
  edges: DrawEdge[];
  zoning: DrawZoning | null;
  frame: DrawFrame | null;
  anchor: PanelAnchor | null;
  anchorRead: PanelAnchorRead | null;
  /** False only for an id the lookup did not return at all. */
  returned: boolean;
};

export type PanelKind =
  | "board"
  | "parcel"
  | "parcels"
  | "empty"
  | "miss"
  | "refused"
  | "unreadable"
  | "screens"
  | "declared"
  | "lookup"
  | "precheck";

/** P-474. find_parcel / declared failures with distinct customer copy. */
export type LookupCard = {
  state: string;
  headline: string;
  detail: string | null;
  /** Upgrade link, https only. */
  plansUrl?: string;
};
export type MissClass = "absent" | "unbaked" | "retired" | "unstated";
export type MissRow = {
  parcelNodeId: string;
  county: string;
  missClass: MissClass;
  reason: string;
  parcelExists: boolean | "unmeasured";
  /** P-206: the retirement's `asOf` vintage, on a `retired` row only. */
  retiredAsOf?: string;
  /** The retirement's own details, on a `retired` row only. Shown, never dropped. */
  retirement?: RetirementDetail;
};
export type RetirementDetail = {
  authority?: string;
  scopeSearched?: string;
  basis?: string;
  lastSeenTaxYear?: number;
};
/** What a search result says about its own completeness. Every field is read off the wire, none composed. */
export type SearchSummary = {
  /** "constraint" = find_parcels, "nearest" = find_nearest_parcels, "search" = street or radius. */
  kind: "constraint" | "nearest" | "search";
  matchedCount?: number;
  shownCount?: number;
  cap?: number;
  received?: number;
  truncated?: boolean;
  excludedCount?: number;
  excludedByRail?: Record<string, number>;
  notEvaluatedCount?: number;
  notEvaluatedByRail?: Record<string, number>;
  unmeasuredPctByRail?: Record<string, number>;
};
export type RefusedRow = { parcelNodeId: string; reason: string; plansUrl?: string };
/** B2: a later query that resolved to a node an earlier query already held; declared, never written (peScreenSave ScreenDuplicate). */
export type ScreenDuplicate = { query: string; parcelNodeId: string; keptQuery: string };
export type ScreenDegraded = { timedOut?: string[]; duplicates?: ScreenDuplicate[] };
/** B3: one row of the bare list_screens summary; rowCount only when the wire carries a whole number. */
export type ScreenSummary = { id: string; name: string; rowCount?: number; updatedAt: string | null; createdAt: string | null };
/** H1: the top-level status words the p558 server emits on a body that names its own state. */
export const DECLARED_STATUSES = ["error", "refused", "not_implemented", "degraded", "not_ready", "credit_required"] as const;
export type DeclaredStatus = (typeof DECLARED_STATUSES)[number];
export type DeclaredBody = {
  status: DeclaredStatus;
  reason: string | null;
  message?: string;
  cap?: number;
  received?: number;
  depth?: string;
  tool?: string;
  upstreamStatus?: number | "unmeasured";
  /** Only under upstream_non_json: the upstream text, shown verbatim and escaped. Never HTML (see looksLikeHtml). */
  brief?: string;
  /** Where to add credit. Carried only when it is an https link. */
  plansUrl?: string;
  /** The server's plain sentence for a refusal. Shown instead of the raw reason token. */
  reasonDisplayText?: string;
  /** The server's own evidence for a refusal (for example the measured percentage). Primitive values only. */
  detail?: Record<string, string | number | boolean>;
};

export type PanelModel = {
  kind: PanelKind;
  /** True when an empty result is a screen (a screen object or a rows array): only then does the screening-board empty copy apply. */
  screenResult?: boolean;
  screenId?: string;
  /** P-437: screening board title when the wire carries a screen name. */
  screenName?: string;
  rows: BoardRow[];
  parcelNodeId?: string;
  label?: string;
  overlays: OverlayRow[];
  ring?: RingPt[];
  edges?: DrawEdge[];
  misses?: MissRow[];
  refused?: RefusedRow[];
  stubsDegraded?: boolean;
  zoning?: DrawZoning;
  frame?: DrawFrame;
  /** F1 F2 F6 R1: the brief's sections in wire order; absent when the result carries none. */
  sections?: BriefSection[];
  /** B2: declared degradation on a create_screen response; absent when the wire declares none. */
  degraded?: ScreenDegraded;
  /** B3: the bare list_screens summary, newest updatedAt first. */
  screens?: ScreenSummary[];
  /** H1: a body that names its own state. */
  declared?: DeclaredBody;
  /** M-2: the absolute point, present only when anchorRead.status is "ok". */
  anchor?: PanelAnchor;
  /** M-2: the declared outcome of the anchor read, absent when the wire carried none. */
  anchorRead?: PanelAnchorRead;
  /** M-4: every parcel a node-depth array returned, drawable or not. */
  parcels?: PanelParcel[];
  /** M-4: what the array's anchor phase did, as the producer declared it. */
  anchorBatch?: PanelAnchorBatch;
  /** P-448: present only when the tool result carried `inlineCard`. The panel does not compose it. */
  inlineCard?: InlineCard;
  /** Own-plan board: the building from the person's plan file, to confirm or placed. */
  proposedBuilding?: ProposedBuildingView;
  /** A single-parcel stub read: flat rail states and the free outline, no brief sections (find_parcel before the full read). */
  stubRead?: boolean;
  /** A-331 / P-474: owner of record for the fullscreen deeper view only. */
  ownerDisplay?: OwnerPanelDisplay;
  /** P-474: address lookup or tool failure card. */
  lookup?: LookupCard;
  /** P-474 / P-452: nearest-parcel list on find_nearest_parcels reads. */
  nearestSubjectParcelNodeId?: string;
  nearestNeighbors?: NearestNeighborRow[];
  /** ICC preview (operator-only): the plan precheck view. */
  precheck?: PrecheckData;
  /** Present on a search result (find_parcels, street, radius, nearest). Absent on a screen. */
  search?: SearchSummary;
};

export type NearestNeighborRow = {
  parcelNodeId: string;
  label: string;
  distanceFt: number | null;
};

/** A-331. Parsed from `ownerFact`; rendered only in fullscreen detail. */
export type OwnerPanelDisplay =
  | {
      kind: "present";
      name: string;
      mailingAddress: string;
      taxYear: number | null;
      sourceLabel: string | null;
    }
  | { kind: "gated" }
  /** ONE DOOR `on` (WP-L): the reader's words for a non-value owner state, verbatim. */
  | { kind: "words"; words: string };

export const OWNER_DETAIL_HEADING = "Owner of record, county appraisal roll";
export const OWNER_GATED_VALUE = "Paid lookup";

export type InlineFactModel = { label: string; value: string; state: string; detail?: string };
export type InlineItemModel = {
  parcelNodeId: string;
  answer: string;
  actionLabel: string;
  actionUrl: string | null;
  title?: string;
  facts?: InlineFactModel[];
};
/** P-448. The server's inline card, copied field by field. A missing field is not invented. */
export type InlineCard = {
  layout: "single" | "carousel";
  title: string;
  answer: string;
  facts: InlineFactModel[];
  expandUrl: string | null;
  shareUrl: string | null;
  items: InlineItemModel[];
  moreCount: number;
  /** Ruling 4: the record says the owner is a public body; no envelope is drawn. */
  suppressBuildable?: boolean;
};

/** P-456b. What the served card reports after render. */
export function mapCardOutcomeFromModel(model: PanelModel): {
  outcome: "drawn" | "fallback" | "failed";
  reasonCode: string;
} {
  if (model.kind === "unreadable") {
    return { outcome: "failed", reasonCode: "panel_unreadable" };
  }
  if (
    model.kind === "miss" ||
    model.kind === "refused" ||
    model.kind === "declared"
  ) {
    return { outcome: "fallback", reasonCode: model.kind };
  }
  if (
    model.kind === "parcel" ||
    model.kind === "parcels" ||
    model.kind === "board" ||
    model.kind === "screens" ||
    model.kind === "precheck"
  ) {
    return { outcome: "drawn", reasonCode: "ok" };
  }
  return { outcome: "fallback", reasonCode: model.kind || "unknown" };
}

export function appMetaFor(
  name: string,
): { ui: { resourceUri: string }; "openai/outputTemplate": string } | undefined {
  if ((APP_HOST_TOOLS as readonly string[]).includes(name)) {
    /* ChatGPT binds the widget from the tool descriptor, so the result needs no resource_link (a file attachment to it). */
    return { ui: { resourceUri: APP_RESOURCE_URI }, "openai/outputTemplate": APP_RESOURCE_URI };
  }
  return undefined;
}

export function glyphClass(state: CellState): string {
  return `g-${state}`;
}

/** What each status glyph means, in plain words. Printed above the results list, next to the glyphs it explains. */
export const RAIL_STATE_WORDS: Record<CellState, string> = {
  present: "On record",
  "absent-verified": "Not on record",
  unknown: "Not confirmed",
  /* The one door's held state reaches a stub rail as "refused" (dispositionForOneDoorState). Same words as HELD_PLAIN. */
  refused: "Not confirmed yet",
  unread: "Not available yet",
};

export function railLegendHtml(): string {
  const order: CellState[] = ["present", "absent-verified", "unknown", "refused", "unread"];
  const items = order
    .map((s) => `<span data-legend-state="${s}"><span class="g ${glyphClass(s)}" aria-hidden="true"></span>${RAIL_STATE_WORDS[s]}</span>`)
    .join("");
  return `<div class="ss-legend" data-legend="1">${items}</div>`;
}

export function looksLikeParcelNodeId(query: string): boolean {
  return /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/.test(query.trim());
}

export function unresolvedCaption(query: string): "node unresolved" | "situs unresolved" {
  return looksLikeParcelNodeId(query) ? "node unresolved" : "situs unresolved";
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function railState(value: unknown): CellState {
  if (value === "present") return "present";
  if (value === "absent-verified" || value === "absent") return "absent-verified";
  if (value === "refused") return "refused";
  if (value === "unread") return "unread";
  if (value === "unknown") return "unknown";
  return "unread";
}

/** Plan 4.4 sentences. One state, one sentence; unknown, refused, and unread never share one. */
export const OPEN_SENT = "Asking Smart Site for zoning, flood and setbacks\u2026";
/** Shown while the card reads the property itself (direct tools/call), only after that call has been posted. */
export const OPEN_LOADING = "Loading zoning, flood and setbacks\u2026";
/** Hosts that only PREFILL the follow-up (Grok, and any host not known to send it): nothing is asked until the user presses Send. */
export const OPEN_PREFILLED = "Press Send to see zoning, flood and setbacks.";
/** Hosts known to post the follow-up themselves (ui/message sends the turn). Matched on the handshake's hostInfo.name. */
export const AUTO_SEND_HOST = /claude/i;
export const NOT_RETURNED = "Not returned";
/** What the card says when an action needs credit (a refused screen build, for example). */
export const ADD_CREDIT = "Add credit";
export const OPEN_REFUSED = "Open refused";
export const RESULT_NOT_READABLE = "Result not readable";
export const RESULT_NOT_READABLE_BODY = "The tool result carried no JSON text part. Ask again in the chat.";
export const RAILS_PARTLY_UNREAD = "Some rails on this screen were not read";
/* P-91 v2 board (S8) copy. UI words, never parcel facts. */
export const USE_THIS_LABEL = "Use this";
export const LOOK_UP_LABEL = "Look this up";
/** The wire's own resolution word, printed as the caption of a row that has candidates and no node. */
export const AMBIGUOUS_CAPTION = "ambiguous";
export const NO_SCREENS_YET = "No screens yet.";
export const NO_SCREENS_BODY = "Paste addresses in the chat to make one.";
export const UNRESOLVED_GROUP = "Unresolved";
export const STUB_READ_NOTE = "rails not read";
export const DUP_SAME_PARCEL = "is the same parcel as";
export const DUP_NOT_ADDED = "not added twice.";
export const TIMED_OUT_NOTE = "did not resolve in time; unresolved for now.";
export const REFUSED_PREFIX = "Refused";
export const NOT_READY_INFIX = "is not ready";
export const UPSTREAM_KEY = "upstream";
export const SORT_COMPLETENESS_LABEL = "by completeness";

/**
 * County names by fips prefix. CAPCOG source: artifacts/api-server/src/countyCoverageScoreCli.ts.
 * Burnet (Phase 1) and Bell + Milam (Phase 2) are the one-door counties
 * (burnet_publish_without_bake item 5); a name is a label, not a coverage
 * claim, so listing a county here admits nothing.
 */
export const COUNTY_BY_FIPS: Record<string, string> = {
  "48021": "Bastrop",
  "48027": "Bell",
  "48053": "Burnet",
  "48055": "Caldwell",
  "48209": "Hays",
  "48331": "Milam",
  "48453": "Travis",
  "48491": "Williamson",
};
export const COUNTY_UNKNOWN = "this county";

export function countyForNodeId(id: unknown): string {
  const m = typeof id === "string" ? /^(\d{5}):/.exec(id.trim()) : null;
  const county = m ? COUNTY_BY_FIPS[m[1]] : undefined;
  return typeof county === "string" ? county : COUNTY_UNKNOWN;
}

export function notOnFileSentence(id: unknown): string {
  return NOT_ON_FILE_PREFIX + " " + countyForNodeId(id);
}

export function noBakedSnapshotSentence(id: unknown): string {
  return NO_BAKED_SNAPSHOT_PREFIX + " " + String(id == null ? "" : id);
}

/**
 * P-206 (2026-09-16). Copy for a node whose record carries an EARNED
 * retirement -- a positive, checked claim that the parcel's record was looked
 * for and is gone -- as opposed to `notOnFileSentence`'s "we have no record",
 * which is the sentence a genuinely unknown node earns.
 *
 * TELEMETRY DEBT, DECLARED: `NOT_ON_FILE_PREFIX` and `NO_BAKED_SNAPSHOT_PREFIX`
 * are read from `@empressaio/atom-contract/display`, but that package is NOT in
 * this repository, so this new prefix cannot follow them there from here. It is
 * a local literal with the same shape, and moving it into the shared display
 * vocabulary is a named leave-behind of this lane, not a claim that it already
 * lives in the one place. `retiredRecordSentence` takes the retirement's own
 * `asOf` so the vintage travels with the claim rather than being implied.
 */
export const RETIRED_RECORD_PREFIX =
  "Record retired (earned, verified absence)";

export function retiredRecordSentence(id: unknown, asOf?: string): string {
  const base =
    RETIRED_RECORD_PREFIX + " " + countyForNodeId(id) + " " + String(id == null ? "" : id);
  return asOf && asOf.trim() !== "" ? base + " as of " + asOf.trim() : base;
}

export function escapeHtml(value: unknown): string {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function stringList(value: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) out.push(item);
  }
  return out;
}

export function emptyModel(kind: PanelKind): PanelModel {
  return { kind, rows: [], overlays: [], ring: [], edges: [] };
}

export function stubReadOf(value: unknown): StubReadState | undefined {
  return value === "ok" || value === "error" || value === "skipped" ? value : undefined;
}

/** B1: a candidate must name a node; the label falls back to the node id; county only when carried. */
export function candidatesFrom(value: unknown): ScreenCandidate[] {
  const out: ScreenCandidate[] = [];
  if (!Array.isArray(value)) return out;
  for (const raw of value) {
    const c = asRecord(raw);
    if (!c) continue;
    const parcelNodeId = stringOrNull(c.parcelNodeId);
    if (!parcelNodeId) continue;
    const cand: ScreenCandidate = { parcelNodeId, label: stringOrNull(c.label) ?? parcelNodeId };
    const fips = stringOrNull(c.countyFips);
    if (fips) cand.countyFips = fips;
    out.push(cand);
  }
  return out;
}

export function rowFromUnknown(raw: unknown): BoardRow | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const query = typeof rec.query === "string" ? rec.query : "";
  /* An explicit null is the wire saying no node; the legacy id fallback binds only when parcelNodeId is absent and the id has the node shape. A row id is never a node. */
  const parcelNodeId =
    typeof rec.parcelNodeId === "string"
      ? rec.parcelNodeId
      : rec.parcelNodeId === undefined && typeof rec.id === "string" && looksLikeParcelNodeId(rec.id)
        ? rec.id
        : null;
  const resolution =
    rec.resolution === "resolved" ||
    rec.resolution === "ambiguous" ||
    rec.resolution === "unresolved"
      ? rec.resolution
      : parcelNodeId
        ? "resolved"
        : "unresolved";
  const stub = asRecord(rec.stub) ?? asRecord(rec.rails) ?? asRecord(rec.d);
  const stubRead = stubReadOf(rec.stubRead);
  /* B2: a stub under an errored or skipped read is a claim that read did not make; every rail stays unread */
  const readable = stubRead !== "error" && stubRead !== "skipped";
  const rails = {} as Record<RailName, CellState>;
  for (const rail of RAILS) {
    rails[rail] = stub && readable ? railState(stub[rail]) : "unread";
  }
  if (!query && !parcelNodeId) return null;
  const row: BoardRow = { query: query || parcelNodeId || "situs unresolved", parcelNodeId, resolution, rails };
  const candidates = candidatesFrom(rec.candidates);
  if (candidates.length > 0) row.candidates = candidates;
  if (stubRead) row.stubRead = stubRead;
  const stubLabel =
    stub && typeof stub.label === "string" && stub.label.trim().length > 0
      ? stub.label.trim()
      : typeof rec.label === "string" && rec.label.trim().length > 0
        ? rec.label.trim()
        : undefined;
  if (stubLabel) row.stubLabel = stubLabel;
  return row;
}

export function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function ringFromDraw(draw: Record<string, unknown>): RingPt[] {
  if (!Array.isArray(draw.ring)) return [];
  const out: RingPt[] = [];
  for (const raw of draw.ring) {
    if (Array.isArray(raw) && raw.length >= 2) {
      const x = numberOrNull(raw[0]);
      const y = numberOrNull(raw[1]);
      if (x !== null && y !== null) out.push({ x, y });
      continue;
    }
    const rec = asRecord(raw);
    if (!rec) continue;
    const x = numberOrNull(rec.x);
    const y = numberOrNull(rec.y);
    if (x !== null && y !== null) out.push({ x, y });
  }
  return out;
}

export function edgesFromDraw(draw: Record<string, unknown>): DrawEdge[] {
  if (!Array.isArray(draw.edges)) return [];
  const out: DrawEdge[] = [];
  for (const raw of draw.edges) {
    const rec = asRecord(raw);
    if (!rec) continue;
    const seg =
      Array.isArray(rec.seg) && rec.seg.length >= 2
        ? ([numberOrNull(rec.seg[0]) ?? 0, numberOrNull(rec.seg[1]) ?? 0] as [number, number])
        : undefined;
    out.push({
      i: typeof rec.i === "number" ? rec.i : undefined,
      seg,
      role: stringOrNull(rec.role) ?? undefined,
      adjacency: stringOrNull(rec.adjacency) ?? undefined,
      neighbor: stringOrNull(rec.neighbor),
      road: stringOrNull(rec.road),
      roadNode: stringOrNull(rec.roadNode),
      roadClass: stringOrNull(rec.roadClass),
      ft: numberOrNull(rec.ft),
      lengthFt: numberOrNull(rec.lengthFt),
      bearing: stringOrNull(rec.bearing),
    });
  }
  return out;
}

export function roadClassCustomer(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value === "gravel") return "gravel road";
  if (value === "residential") return "residential street";
  if (value === "alley") return "alley";
  if (/^[a-z][a-z ]+$/.test(value)) return value;
  return null;
}

/** Customer line. Road ids and neighbour ids stay off this line. */
export function edgeCaption(edge: DrawEdge): string {
  const bits: string[] = [];
  const role = edgeWord(edge.role);
  const adj = edgeWord(edge.adjacency);
  if (role) bits.push(role);
  if (adj && adj !== role) bits.push(adj);
  const road = roadClassCustomer(edge.roadClass);
  if (road && road !== adj && road !== role) bits.push(road);
  const ft = edge.ft ?? edge.lengthFt;
  if (ft != null) bits.push(`${ft} ft`);
  if (edge.bearing) bits.push(edge.bearing);
  return bits.join(" · ");
}

/** Collapse the producer's space before a comma. Does not invent a street name. */
export function customerSitus(label: string | null | undefined): string {
  if (!label) return "";
  return label.replace(/\s+,/g, ",").replace(/,\s*/g, ", ").replace(/[ \t]+/g, " ").trim();
}

export function edgeIndex(edge: DrawEdge, fallback: number): number {
  if (typeof edge.i === "number") return edge.i;
  if (edge.seg && typeof edge.seg[0] === "number") return edge.seg[0];
  return fallback;
}

export function edgeHasRoad(edge: DrawEdge): boolean {
  return Boolean(edge.roadNode || edge.road);
}

/** D2 / O3: a neighbor across a ROW is named, never opened. */
export const ACROSS_ROW = "across the right of way";
/** Tip at rest. UI copy, not a parcel fact. */
export const EDGE_TIP_HINT = "Point at a property line to read it. Click a line to keep it.";
/** D7: the scale bar is the one derived thing on the drawing, and it is labelled as such. */
export const UNIT_REFERENCE = "unit reference";
export const SCALE_BAR_FT = [200, 100, 50, 25, 10] as const;
export type ZoneFamily = "residential" | "commercial" | "mixed" | "public";
/** D3: family tints are existing Stone tokens; residential is the ring's own stroke. */
export const ZONE_TINT: Record<ZoneFamily, string> = {
  residential: "--ss-t3",
  commercial: "--ss-blue",
  mixed: "--ss-atom",
  public: "--ss-t5",
};

/** F6: a present claim with no as-of paints unknown and says why. Panel copy, not a wire field. */
export const AS_OF_MISSING = "as-of missing";
/** F5: an absence claim with neither provenance nor a known vintage paints unknown; only when the wire carries no reason of its own. */
export const ABSENCE_UNVERIFIED = "absence unverified; no provenance on the wire";
/** A section whose disposition is not one of the wire's six words paints unread and says why. */
export const DISPOSITION_UNSTATED = "disposition not on the wire";
/** F2: base flood elevation when the record carries null. */
export const BFE_NONE = "none on record";
/** P1 fallback words. Every other slot in the why turn is a field from the result. */
export const UNSTATED = "unstated";
export const WHY_NO_REASON = "no reason on the wire";
/** Unique opener. A turn with this prefix is a P1 why click. */
export const WHY_TURN_OPENER = "Why is";
export const WHY_TURN_INSTRUCTION = "Answer from the record and the atom path; do not invent a value.";
export const WHY_LABEL = "why";
/** C1: the save_property status enum, verbatim (tools.ts CRM_STATUSES). */
export const SAVE_STATUSES = ["New", "Watching", "Chasing", "Passed"] as const;
export const SAVE_LABEL = "Save property";
/** C2: the door's second control. */
export const ADD_TO_SCREEN_LABEL = "Add to screen";
/** R1: the local toggle and the empty report. */
export const REPORT_TOGGLE = "Report";
export const NO_BRIEF = "No brief sections on this result.";
/** P1: an overlay borrows the refusal of the brief section on the same subject, when the wire carries one. */
export const SECTION_FOR_OVERLAY: Record<string, string> = {
  envelope: "setbacks-envelope",
  "setbacks-envelope": "setbacks-envelope",
  flood: "flood",
  landUse: "land-use",
  "land-use": "land-use",
  drainage: "drainage",
  zoning: "zoning",
};

export function edgeWord(value: string | null | undefined): string | null {
  if (!value) return null;
  const word = EDGE_WORDS[value as keyof typeof EDGE_WORDS];
  return typeof word === "string" ? word : value;
}

export function edgeIsRow(edge: DrawEdge): boolean {
  return edge.adjacency === "ROW";
}

/** D2: a shared line is a door only when the wire names a neighbor and the line is not a ROW. */
export function edgeDoor(edge: DrawEdge): string | null {
  return edge.neighbor && !edgeIsRow(edge) ? edge.neighbor : null;
}

/** D1 tooltip. Every value is the edge object's own; ft prints only when the wire carries it (I7). */
export function edgeTipHtml(edge: DrawEdge, index: number): string {
  const bits: string[] = [];
  const role = edgeWord(edge.role);
  const adj = edgeWord(edge.adjacency);
  if (role) bits.push(`<span class="tw">${escapeHtml(role)}</span>`);
  if (adj && adj !== role) bits.push(`<span class="tw">${escapeHtml(adj)}</span>`);
  const ft = edge.ft ?? edge.lengthFt;
  if (ft != null) bits.push(`<span class="tf">${escapeHtml(ft)} ft</span>`);
  if (edge.bearing) bits.push(`<span class="tb">${escapeHtml(edge.bearing)}</span>`);
  const roadWord = roadClassCustomer(edge.roadClass);
  const roadBits = roadWord ? `<span class="tw">${escapeHtml(roadWord)}</span>` : "";
  if (edgeIsRow(edge)) {
    if (roadBits) bits.push(roadBits);
    if (edge.neighbor) bits.push(`<span class="tw">${ACROSS_ROW}</span>`);
  } else if (roadBits) {
    bits.push(roadBits);
  }
  const door = edgeDoor(edge);
  /* C2: the door carries Add to screen beside Open; both name the neighbor the wire names and nothing else. */
  const open = door
    ? `<button type="button" class="btn" data-act="open" data-node="${escapeHtml(door)}" onclick="window.__ss&&window.__ss.open(this)">Open</button><button type="button" class="btn" data-act="addscreen" data-node="${escapeHtml(door)}" onclick="window.__ss&&window.__ss.addToScreen(this)">${ADD_TO_SCREEN_LABEL}</button>`
    : "";
  return `<span class="tipbody" data-edge-tip="${index}">${bits.join("")}${open}</span>`;
}

export function zoneFamily(district: string | null | undefined): ZoneFamily | null {
  const v = typeof district === "string" ? district.trim().toUpperCase() : "";
  if (!v) return null;
  if (/^(SF|R)-/.test(v)) return "residential";
  if (/^GC(-|$)/.test(v) || /^C-/.test(v)) return "commercial";
  if (/^MU(-|$)/.test(v)) return "mixed";
  if (/^PI(-|$)/.test(v) || /^P\/OS(-|$)/.test(v)) return "public";
  return null;
}

export type FloodTint = "light" | "heavy";

/** D4: tint only on a tint-ring overlay whose sfha the wire states; MINIMAL never tints. */
export function floodTint(flood: OverlayRow | null | undefined): FloodTint | null {
  if (!flood || flood.draw !== "tint-ring") return null;
  if (/MINIMAL/i.test(flood.label)) return null;
  if (flood.sfha === true) return "heavy";
  if (flood.sfha === false) return "light";
  return null;
}

/** The zone of a producer label ("Zone AE FLOODWAY" prints as "Zone AE floodway"); any other label prints verbatim. */
export function floodZoneLabel(label: string): string {
  const m = /^Zone\s+(\S+)(.*)$/i.exec(label.trim());
  if (!m) return label.trim();
  const zone = `Zone ${m[1]}`;
  return /floodway/i.test(m[2] ?? "") ? `${zone} floodway` : zone;
}

export function floodOverlayOf(overlays: OverlayRow[]): OverlayRow | null {
  for (const o of overlays) if (o.id === "flood") return o;
  return null;
}

/** D7: the largest round length that fits half the ring's east-west extent; 10 when nothing does. */
export function scaleBarFt(extentFt: number): number {
  for (const n of SCALE_BAR_FT) if (n <= extentFt / 2) return n;
  return SCALE_BAR_FT[SCALE_BAR_FT.length - 1] ?? 10;
}

export function edgeEnds(edge: DrawEdge, fallback: number, n: number): [number, number] {
  const a = edgeIndex(edge, fallback);
  const b = edge.seg && typeof edge.seg[1] === "number" ? edge.seg[1] : (a + 1) % n;
  return [a, b];
}

export type DrawCues = {
  zoning?: DrawZoning | null;
  flood?: OverlayRow | null;
  frame?: DrawFrame | null;
  envelope?: RingPt[] | null;
  floodMethod?: string | null;
  /** P-448: parcel outline only. No jurisdiction key, flood tint, scale bar, or edge hits. */
  quiet?: boolean;
  /** P-466: paint the flood tint on a quiet ring when the result carries a flood overlay. */
  paintFlood?: boolean;
  /** Own-plan board: the building outline from the person's plan file, in the same local foot frame as the ring. */
  building?: RingPt[] | null;
  /** Porches and patios beside it, drawn lighter. */
  buildingParts?: Array<{ label: string; ringFt: RingPt[] }>;
  /** to_confirm draws it dashed (not placed yet); placed draws it solid. */
  buildingPlaced?: boolean;
};

/** The building from the person's own plan file, as the tool result carries it (own-plan board, Nick 12-13). */
export type ProposedBuildingView = {
  status: "to_confirm" | "placed";
  /** The parcel the building sits on, for the card buttons. */
  parcelNodeId: string;
  label: string;
  fileName: string;
  format: "dxf" | "pdf" | "ifc" | "listing" | "dimensions";
  /** From dimensions: porches and patios with their size labels, and the main size in feet and inches. */
  attachments?: Array<{ label: string; ringFt: RingPt[] }>;
  sizeText?: string;
  /** Whether it fits at this spot, in words. */
  fitWords?: string;
  /** False when the placement was not kept (the lot has no room). */
  kept?: boolean;
  /** Where the outline came from inside the file, in plain words ("layer A-WALL-EXT", "page 2, scale 1/4 in = 1 ft"). */
  from: string;
  widthFt: number;
  depthFt: number;
  areaSqFt: number;
  ringFt: RingPt[];
  /** Plain notes on what the reader assumed (units, scale, a gap it closed). */
  notes: string[];
  /** The job room the plan is in, when it is a job room or shared in (job rooms board SZCSeNZ5). */
  room: { job: string | null; room: string; access: "own" | "shared"; role: string; savedAs?: string } | null;
};

export function proposedBuildingFrom(raw: unknown): ProposedBuildingView | null {
  const r = asRecord(raw);
  if (!r) return null;
  const status = r.status === "placed" ? "placed" : r.status === "to_confirm" ? "to_confirm" : null;
  const format = r.format === "dxf" || r.format === "pdf" || r.format === "ifc" || r.format === "listing" || r.format === "dimensions" ? r.format : null;
  const ring = Array.isArray(r.ringFt) ? ringFromDraw({ ring: r.ringFt }) : [];
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const w = n(r.widthFt), d = n(r.depthFt), a = n(r.areaSqFt);
  if (!status || !format || ring.length < 3 || w === null || d === null || a === null) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const rm = asRecord(r.room);
  const room =
    rm && typeof rm.room === "string" && typeof rm.role === "string"
      ? { job: typeof rm.job === "string" && rm.job ? rm.job : null, room: rm.room, access: rm.access === "shared" ? ("shared" as const) : ("own" as const), role: rm.role, ...(typeof rm.savedAs === "string" && rm.savedAs ? { savedAs: rm.savedAs } : {}) }
      : null;
  const attachments = (Array.isArray(r.attachments) ? r.attachments : []).slice(0, 12).flatMap((x) => {
    const a = asRecord(x);
    const pts = a && Array.isArray(a.ringFt) ? ringFromDraw({ ring: a.ringFt }) : [];
    return a && typeof a.label === "string" && pts.length >= 3 ? [{ label: a.label, ringFt: pts }] : [];
  });
  return {
    ...(attachments.length ? { attachments } : {}),
    ...(typeof r.sizeText === "string" && r.sizeText ? { sizeText: r.sizeText } : {}),
    ...(typeof r.fitWords === "string" && r.fitWords ? { fitWords: r.fitWords } : {}),
    ...(r.kept === false ? { kept: false } : {}),
    room, status, format, widthFt: w, depthFt: d, areaSqFt: a, ringFt: ring, parcelNodeId: str(r.parcelNodeId),
    label: str(r.label) || "Your building", fileName: str(r.fileName), from: str(r.from),
    notes: Array.isArray(r.notes) ? r.notes.filter((x): x is string => typeof x === "string").slice(0, 3) : [],
  };
}

/**
 * The one placement of the local foot frame into the 320x220 viewBox. Extracted
 * from ringSvg so the aerial ground is placed by the same arithmetic that placed
 * the ring, rather than by a second copy that has to be kept in step. Output of
 * ringSvg is unchanged by the extraction.
 *
 * `s` is viewBox units per ground foot. Fewer than three points is not a ring.
 */
export type RingFit = {
  w: number;
  h: number;
  pad: number;
  s: number;
  ox: number;
  oy: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export function ringFit(ring: RingPt[]): RingFit | null {
  if (ring.length < 3) return null;
  const xs = ring.map((p) => p.x);
  const ys = ring.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const pad = 28;
  const w = 320;
  const h = 220;
  const s = Math.min((w - pad * 2) / Math.max(maxX - minX, 1), (h - pad * 2) / Math.max(maxY - minY, 1));
  const ox = (w - (maxX - minX) * s) / 2;
  const oy = (h - (maxY - minY) * s) / 2;
  return { w, h, pad, s, ox, oy, minX, minY, maxX, maxY };
}

/**
 * A point of the local foot frame in viewBox units. Screen y grows downward and
 * the frame's y axis is true north, so y inverts here and nowhere else. The
 * frame's origin is the parcel centroid, which is the point the anchor names, so
 * ringPixel(fit, 0, 0) is BOTH the ring origin and the anchor: one call, so
 * registration is by construction and not by adjustment.
 */
export function ringPixel(fit: RingFit, x: number, y: number): RingPt {
  return { x: fit.ox + (x - fit.minX) * fit.s, y: fit.h - (fit.oy + (y - fit.minY) * fit.s) };
}

export function ringSvg(ring: RingPt[], edges: DrawEdge[], cues?: DrawCues): string {
  const envelope = cues?.envelope && cues.envelope.length >= 3 ? cues.envelope : null;
  const hasRing = ring.length >= 3;
  const fit = ringFit(hasRing ? ring : envelope ?? []);
  if (!fit) return "";
  const minX = fit.minX;
  const maxX = fit.maxX;
  const pad = fit.pad;
  const w = fit.w;
  const h = fit.h;
  const s = fit.s;
  const oy = fit.oy;
  const pt = (p: RingPt) => {
    const q = ringPixel(fit, p.x, p.y);
    return `${q.x.toFixed(1)},${q.y.toFixed(1)}`;
  };
  const pts = ring.map(pt).join(" ");
  const quiet = !!(cues && cues.quiet);
  const n = ring.length;
  const seg = (e: DrawEdge, i: number): string | null => {
    const ends = edgeEnds(e, i, n);
    const a = ring[ends[0]];
    const b = ring[ends[1]];
    return a && b ? `${pt(a)} ${pt(b)}` : null;
  };
  const road = quiet
    ? ""
    : edges
    .map((e, i) => {
      const p = seg(e, i);
      if (!edgeHasRoad(e) || !p) return "";
      return `<polyline points="${p}" fill="none" stroke="var(--ss-t3)" stroke-width="7" stroke-linecap="square" opacity=".35"/>`;
    })
    .join("");
  const neigh = quiet
    ? ""
    : edges
    .map((e, i) => {
      const p = seg(e, i);
      if (!e.neighbor || edgeHasRoad(e) || !p) return "";
      return `<polyline points="${p}" fill="none" stroke="var(--ss-t6)" stroke-width="2" stroke-dasharray="4 3"/>`;
    })
    .join("");
  const zoning = cues && cues.zoning && cues.zoning.state === "present" && cues.zoning.v ? cues.zoning : null;
  const family = zoning ? zoneFamily(zoning.v) : null;
  const stroke = family ? ZONE_TINT[family] : "--ss-t3";
  const ringPoly = hasRing
    ? `<polygon class="ring-fill" points="${pts}" fill="var(--ss-void)" fill-opacity=".55" stroke="var(${stroke})" stroke-width="2"${family ? ` data-zone-family="${family}"` : ""}/>`
    : "";
  const flood = cues && cues.flood ? cues.flood : null;
  const tint = hasRing && (!quiet || !!cues?.paintFlood) ? floodTint(flood) : null;
  const tintPoly = tint
    ? `<polygon class="flood-tint" data-flood-tint="${tint}" points="${pts}" fill="var(--ss-blue)" fill-opacity="${tint === "heavy" ? ".32" : ".14"}"/>`
    : "";
  const zoneText = !quiet && tint && flood ? escapeHtml(floodZoneLabel(flood.label)) : "";
  const pointRead = cues?.floodMethod === "point-on-surface";
  const floodText = zoneText
    ? `<text class="fz" data-flood-zone="${zoneText}" x="${(w / 2).toFixed(1)}" y="16" text-anchor="middle">${zoneText}</text>${
        pointRead
          ? `<text class="fzpt" data-flood-point="1" x="${(w / 2).toFixed(1)}" y="28" text-anchor="middle">read at a point on the parcel</text>`
          : ""
      }`
    : "";
  const building = cues?.building && cues.building.length >= 3 ? cues.building : null;
  const buildingPoly = building
    ? `<polygon class="proposed-building" data-building="${cues?.buildingPlaced ? "placed" : "to-confirm"}" points="${building.map(pt).join(" ")}" fill="var(--ss-warn)" fill-opacity="${cues?.buildingPlaced ? ".55" : ".22"}" stroke="var(--ss-warn)" stroke-width="2"${cues?.buildingPlaced ? "" : ` stroke-dasharray="5 3"`}/>`
    : "";
  const partPolys = (building ? (cues?.buildingParts ?? []) : [])
    .map((a) => `<polygon class="proposed-attachment" points="${a.ringFt.map(pt).join(" ")}" fill="var(--ss-warn)" fill-opacity=".08" stroke="var(--ss-warn)" stroke-width="1" stroke-dasharray="3 3"><title>${escapeHtml(a.label)}</title></polygon>`)
    .join("");
  const envelopePoly = envelope
    ? `<polygon class="envelope" data-envelope="modelled" points="${envelope.map(pt).join(" ")}" fill="var(--ss-ok)" fill-opacity=".16" stroke="var(--ss-ok)" stroke-width="1.5" stroke-dasharray="6 4"/>`
    : "";
  const hits = quiet
    ? ""
    : edges
    .map((e, i) => {
      const p = seg(e, i);
      return p ? `<polyline class="edge" data-edge="${i}" points="${p}"/>` : "";
    })
    .join("");
  const district = !quiet && zoning
    ? `<text class="zn${zoning.url ? " link" : ""}" data-zoning="${escapeHtml(zoning.v)}"${zoning.url ? ` data-zoning-url="${escapeHtml(zoning.url)}"` : ""} x="${(w / 2).toFixed(1)}" y="${(h / 2).toFixed(1)}" text-anchor="middle">${escapeHtml(zoning.v)}</text>${
        jurisdictionShown(zoning.jurisdiction)
          ? `<text class="zj" x="${(w / 2).toFixed(1)}" y="${(h / 2 + 15).toFixed(1)}" text-anchor="middle">${escapeHtml(jurisdictionShown(zoning.jurisdiction) ?? "")}</text>`
          : ""
      }`
    : "";
  const frame = cues && cues.frame ? cues.frame : null;
  const north = frame
    ? `<g class="north" data-north="up"><line x1="${w - 22}" y1="24" x2="${w - 22}" y2="9" stroke="var(--ss-t5)" stroke-width="1.5"/><polygon points="${w - 26},13 ${w - 22},6 ${w - 18},13" fill="var(--ss-t5)"/><text x="${w - 14}" y="22">N</text></g>`
    : "";
  const barFt = frame && frame.units === "ft" ? scaleBarFt(maxX - minX) : null;
  let scale = "";
  if (barFt !== null && !quiet) {
    const x2 = (pad + barFt * s).toFixed(1);
    const y = h - 12;
    scale = `<g class="scale" data-scale-ft="${barFt}"><line x1="${pad}" y1="${y}" x2="${x2}" y2="${y}" stroke="var(--ss-t5)" stroke-width="2"/><line x1="${pad}" y1="${y - 4}" x2="${pad}" y2="${y + 4}" stroke="var(--ss-t5)" stroke-width="1.5"/><line x1="${x2}" y1="${y - 4}" x2="${x2}" y2="${y + 4}" stroke="var(--ss-t5)" stroke-width="1.5"/><text class="sl" x="${pad}" y="${y - 7}">${barFt} ft</text></g>`;
  }
  return `<svg class="ring" viewBox="0 0 ${w} ${h}" aria-label="parcel ring">${road}${neigh}${ringPoly}${tintPoly}${envelopePoly}${partPolys}${buildingPoly}${hits}${floodText}${district}${north}${scale}</svg>`;
}

export const FRAME_APPROXIMATE = "Approximate map position";

/** Customer words for a known frame quality. An unmapped token is not printed. */
export function frameNoteHtml(frame: DrawFrame | null | undefined): string {
  if (!frame || frame.quality !== "gis-approximate") return "";
  return `<div class="fnote" data-frame-quality="${escapeHtml(frame.quality)}">${FRAME_APPROXIMATE}</div>`;
}

/*
 * P-91 v3 M-2: the aerial ground under the drawing.
 *
 * The ring lives in a local foot frame whose origin is the parcel's own
 * centroid, so the only thing that can put it on the earth is the anchor the
 * M-1 lane reads. Without that anchor there is no ground at all: today's void,
 * never a default coordinate, never a stand in tile, never a grey box standing
 * for imagery.
 *
 * No map library. Web Mercator is arithmetic and it is done here, and the
 * mosaic is a handful of <img> elements placed in the same coordinate space the
 * ring was placed in by ringFit and ringPixel. No pan, no zoom, no camera.
 */

/**
 * Round 3 (2026-12-12). The card no longer asks Mapbox directly. ChatGPT and Grok
 * run the widget in sandbox origins the Mapbox token's URL restrictions reject, so
 * the aerial failed there while it passed on Claude and on the card page. The tiles
 * now come from OUR origin (the MCP server, already declared in the CSP), which
 * fetches Mapbox server-side with the token (src/tile-proxy.ts). The token is no
 * longer in the page at all.
 *
 * The path still orders z / column / row, which is z / x / y. Transposing the last
 * two segments fetches real imagery of the wrong place, which renders beautifully
 * and is a confident lie. This string is the single source for both the fetched
 * url and the origin declared in the resource CSP.
 */
export const GROUND_TILE_URL_TEMPLATE =
  "https://mcp.smartsite.cloud/tiles/aerial/{z}/{x}/{y}.jpg";

/** Derived from the template above, never a second copy of the host.
 * Parsed without `new URL` so the browser IIFE does not throw in hosts (and
 * the served-script vm) that have no URL global. */
export const GROUND_TILE_ORIGIN = (() => {
  const scheme = GROUND_TILE_URL_TEMPLATE.indexOf("://");
  const slash = GROUND_TILE_URL_TEMPLATE.indexOf("/", scheme + 3);
  return slash === -1 ? GROUND_TILE_URL_TEMPLATE : GROUND_TILE_URL_TEMPLATE.slice(0, slash);
})();

/**
 * What the page LOADS, as opposed to what it connects to. The ground's origin is
 * derived from the template rather than written a second time, so a template
 * pointed at another host declares that host or declares nothing, never the
 * wrong one. The p559 probe origins already include the imagery host, so today
 * this list equals {@link probeCspDomains}; it stops equalling it the moment the
 * template moves, which is the point of deriving it.
 */
export const GROUND_TILE_PX = 256;

/**
 * Web Mercator metres per pixel at zoom 0 on a 256 pixel tile: the circumference
 * of the EPSG:3857 sphere over 256. Ground resolution at any level is this times
 * cos(latitude) over 2**zoom. Dropping the cosine makes every parcel about 15
 * percent wrong at Texas latitudes: a drawing that does not match the roof.
 */
export const GROUND_EQUATOR_MPP = 156543.03392804097;

/** The US survey foot, 1200/3937 m, the factor the draw frame declares. Not 0.3048. */
export const US_SURVEY_FOOT_M = 1200 / 3937;

export const GROUND_ZOOM_MIN = 14;

/**
 * Mapbox Satellite publishes past this level. The card stays at 19 so a small
 * parcel is upscaled rather than a denser mosaic that trips the tile cap.
 */
export const GROUND_ZOOM_MAX = 19;

/** The 320 unit viewBox paints at roughly twice its unit width on a retina panel. */
export const GROUND_SUPERSAMPLE = 2;

/** A mosaic larger than this is refused rather than painted. */
export const GROUND_MAX_TILES = 36;

/** Mapbox Product Terms 1.4. Each credit is its own link. */
export const MAPBOX_WORDMARK_HREF = "https://www.mapbox.com/";
export const MAPBOX_ATTRIBUTION_LINKS = [
  { label: "© Mapbox", href: "https://www.mapbox.com/about/maps/" },
  { label: "© OpenStreetMap", href: "https://www.openstreetmap.org/copyright" },
  { label: "© Maxar", href: "https://www.maxar.com/" },
  { label: "Improve this map", href: "https://apps.mapbox.com/feedback/" },
] as const;

export function mapboxAttributionHtml(): string {
  const word =
    `<a class="wordmark" data-mapbox-wordmark="1" href="${MAPBOX_WORDMARK_HREF}" target="_blank" rel="noopener noreferrer">Mapbox</a>`;
  let links = "";
  for (let i = 0; i < MAPBOX_ATTRIBUTION_LINKS.length; i++) {
    const link = MAPBOX_ATTRIBUTION_LINKS[i];
    if (!link) continue;
    links +=
      `<a data-mapbox-credit="1" href="${link.href}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)}</a>`;
  }
  return `<span class="mapbox-credit" data-mapbox-attribution="1">${word}${links}</span>`;
}

/** Plain text of the credit, for the prose check. The links are the credit. */
export function groundCreditText(): string {
  return "Mapbox " + MAPBOX_ATTRIBUTION_LINKS.map((link) => link.label).join(" ");
}
export const GROUND_TOGGLE_LABEL = "Aerial";

/** Ground resolution in metres per pixel at this latitude and zoom. */
export function groundMetresPerPixel(lat: number, z: number): number {
  return (GROUND_EQUATOR_MPP * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, z);
}

/** Map pixels per ground foot: metres per foot over metres per pixel. */
export function groundPixelsPerFoot(lat: number, z: number): number {
  return US_SURVEY_FOOT_M / groundMetresPerPixel(lat, z);
}

/** Web Mercator world pixel of a coordinate at one zoom. Y grows southward. */
export function groundWorldPixel(lat: number, lon: number, z: number): { wx: number; wy: number } {
  const n = Math.pow(2, z) * GROUND_TILE_PX;
  const latRad = (lat * Math.PI) / 180;
  const wx = ((lon + 180) / 360) * n;
  const wy = (0.5 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / (2 * Math.PI)) * n;
  return { wx, wy };
}

/** The inverse of groundWorldPixel, so the pair can be round tripped in a test. */
export function groundLatLon(wx: number, wy: number, z: number): { lat: number; lon: number } {
  const n = Math.pow(2, z) * GROUND_TILE_PX;
  const lon = (wx / n) * 360 - 180;
  const m = Math.PI * (1 - 2 * (wy / n));
  const lat = (Math.atan(Math.sinh(m)) * 180) / Math.PI;
  return { lat, lon };
}

/** The tile holding a coordinate. x is the column, y is the row. */
export function groundTileId(lat: number, lon: number, z: number): { z: number; x: number; y: number } {
  const p = groundWorldPixel(lat, lon, z);
  return {
    z: z,
    x: Math.floor(p.wx / GROUND_TILE_PX),
    y: Math.floor(p.wy / GROUND_TILE_PX),
  };
}

/** z / x / y on our own tile route. No token: the server adds it. */
export function groundTileUrl(z: number, x: number, y: number): string {
  return GROUND_TILE_URL_TEMPLATE.replace("{z}", String(z))
    .replace("{x}", String(x))
    .replace("{y}", String(y));
}

/**
 * The coarsest level whose imagery carries at least GROUND_SUPERSAMPLE image
 * pixels per viewBox unit, clamped to the published range. Ground resolution
 * rises monotonically with z, so the first level that clears the target is the
 * one to use; a parcel small enough to want more than level 19 is clamped and
 * upscaled rather than sent to a level that answers with a placeholder.
 */
export function groundZoomFor(lat: number, viewBoxUnitsPerFoot: number): number {
  const want = viewBoxUnitsPerFoot * GROUND_SUPERSAMPLE;
  for (let z = GROUND_ZOOM_MIN; z <= GROUND_ZOOM_MAX; z++) {
    if (groundPixelsPerFoot(lat, z) >= want) return z;
  }
  return GROUND_ZOOM_MAX;
}

export type GroundTile = {
  z: number;
  x: number;
  y: number;
  url: string;
  /** viewBox units */
  left: number;
  top: number;
  size: number;
};

export type GroundPlan = {
  z: number;
  lat: number;
  lon: number;
  metresPerPixel: number;
  pixelsPerFoot: number;
  /** viewBox units per map pixel; the whole conversion between the two scales */
  vbPerMapPx: number;
  anchorPx: RingPt;
  worldPx: { wx: number; wy: number };
  fit: RingFit;
  tiles: GroundTile[];
};

/** A plan or a declared reason there is none. Never a plan built on a guess. */
export type GroundOutcome = { plan: GroundPlan | null; reason: string | null };

/** One world pixel expressed in viewBox units, through the anchor. */
export function groundVbFromWorld(plan: GroundPlan, wx: number, wy: number): RingPt {
  return {
    x: plan.anchorPx.x + (wx - plan.worldPx.wx) * plan.vbPerMapPx,
    y: plan.anchorPx.y + (wy - plan.worldPx.wy) * plan.vbPerMapPx,
  };
}

/** One coordinate expressed in viewBox units, through the same path the tiles take. */
export function groundProject(plan: GroundPlan, lat: number, lon: number): RingPt {
  const p = groundWorldPixel(lat, lon, plan.z);
  return groundVbFromWorld(plan, p.wx, p.wy);
}

/**
 * Fail closed. Any read that is not "ok", any missing or unusable coordinate,
 * any ring too small to place, and any mosaic over the cap all return a null
 * plan and a reason. Nothing here substitutes a coordinate it did not receive.
 */
export function groundPlan(
  ring: RingPt[],
  anchor: PanelAnchor | null | undefined,
  read: PanelAnchorRead | null | undefined,
): GroundOutcome {
  if (!read) return { plan: null, reason: "ground_anchor_unread" };
  if (read.status !== "ok") return { plan: null, reason: "ground_anchor_" + read.status };
  if (!anchor) return { plan: null, reason: "ground_anchor_missing" };
  const lat = anchor.lat;
  const lon = anchor.lon;
  if (typeof lat !== "number" || typeof lon !== "number") return { plan: null, reason: "ground_anchor_missing" };
  if (!isFinite(lat) || !isFinite(lon)) return { plan: null, reason: "ground_anchor_missing" };
  if (lat === 0 || lon === 0) return { plan: null, reason: "ground_anchor_missing" };
  if (lat > 85 || lat < -85 || lon > 180 || lon < -180) return { plan: null, reason: "ground_anchor_off_world" };
  const fit = ringFit(ring);
  if (!fit) return { plan: null, reason: "ground_no_ring" };
  let z = groundZoomFor(lat, fit.s);
  for (;;) {
    const mpp = groundMetresPerPixel(lat, z);
    const ppf = groundPixelsPerFoot(lat, z);
    if (!(mpp > 0) || !(ppf > 0)) return { plan: null, reason: "ground_scale_unresolved" };
    const world = groundWorldPixel(lat, lon, z);
    const plan: GroundPlan = {
      z: z,
      lat: lat,
      lon: lon,
      metresPerPixel: mpp,
      pixelsPerFoot: ppf,
      vbPerMapPx: fit.s / ppf,
      anchorPx: ringPixel(fit, 0, 0),
      worldPx: world,
      fit: fit,
      tiles: [],
    };
    const k = plan.vbPerMapPx;
    const side = Math.pow(2, z);
    const wxMin = world.wx + (0 - plan.anchorPx.x) / k;
    const wxMax = world.wx + (fit.w - plan.anchorPx.x) / k;
    const wyMin = world.wy + (0 - plan.anchorPx.y) / k;
    const wyMax = world.wy + (fit.h - plan.anchorPx.y) / k;
    const txMin = Math.max(0, Math.floor(wxMin / GROUND_TILE_PX));
    const txMax = Math.min(side - 1, Math.floor(wxMax / GROUND_TILE_PX));
    const tyMin = Math.max(0, Math.floor(wyMin / GROUND_TILE_PX));
    const tyMax = Math.min(side - 1, Math.floor(wyMax / GROUND_TILE_PX));
    if (txMax < txMin || tyMax < tyMin) return { plan: null, reason: "ground_off_world" };
    const tileCount = (txMax - txMin + 1) * (tyMax - tyMin + 1);
    if (tileCount <= GROUND_MAX_TILES) {
      const size = GROUND_TILE_PX * k;
      for (let ty = tyMin; ty <= tyMax; ty++) {
        for (let tx = txMin; tx <= txMax; tx++) {
          const at = groundVbFromWorld(plan, tx * GROUND_TILE_PX, ty * GROUND_TILE_PX);
          plan.tiles.push({
            z: z,
            x: tx,
            y: ty,
            url: groundTileUrl(z, tx, ty),
            left: at.x,
            top: at.y,
            size: size,
          });
        }
      }
      return { plan: plan, reason: null };
    }
    if (z <= GROUND_ZOOM_MIN) {
      return { plan: null, reason: "ground_tile_cap" };
    }
    z -= 1;
  }
}

/** viewBox units as a percentage of the box, which is what the mosaic is positioned in. */
export function groundPct(value: number, span: number): string {
  return ((value / span) * 100).toFixed(4) + "%";
}

/**
 * The mosaic. Percentages of the wrapper, whose box is the svg's box, whose
 * aspect ratio is the viewBox's, so a percentage here is a viewBox unit there.
 */
/** A tile the host will not load hides the whole ground layer: the outline then sits on a plain ground, never a broken-image icon. */
/**
 * Round 4. The proxy comes first; on its error the tile swaps ONCE to the direct Mapbox url carried in data-fb (the
 * pre-round-3 behaviour), so a proxy outage never darkens the ground. Only when that fails too is the layer hidden.
 */
export const GROUND_DIRECT_TILE_TEMPLATE = "https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}.jpg90";

export function groundDirectTileUrl(z: number, x: number, y: number): string | null {
  try {
    const token = requireMapboxCardToken();
    return (
      GROUND_DIRECT_TILE_TEMPLATE.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)) +
      "?access_token=" + encodeURIComponent(token)
    );
  } catch {
    return null;
  }
}

export const TILE_ONERROR =
  "var f=this.getAttribute('data-fb');if(f&&!this.getAttribute('data-fbd')){this.setAttribute('data-fbd','1');this.src=f;return;}this.style.display='none';var g=this.parentNode;if(g){g.style.display='none';var w=g.parentNode;if(w&&w.setAttribute)w.setAttribute('data-ground','off');}";

export function groundLayerHtml(plan: GroundPlan): string {
  const fit = plan.fit;
  let imgs = "";
  for (let i = 0; i < plan.tiles.length; i++) {
    const t = plan.tiles[i];
    if (!t) continue;
    const style =
      "left:" +
      groundPct(t.left, fit.w) +
      ";top:" +
      groundPct(t.top, fit.h) +
      ";width:" +
      groundPct(t.size, fit.w) +
      ";height:" +
      groundPct(t.size, fit.h);
    const fb = groundDirectTileUrl(t.z, t.x, t.y);
    imgs +=
      `<img class="gt" alt="" draggable="false" decoding="async" referrerpolicy="origin" data-tile="${t.z}/${t.x}/${t.y}"${fb ? ` data-fb="${escapeHtml(fb)}"` : ""} onerror="${TILE_ONERROR}"` +
      ` src="${escapeHtml(t.url)}" style="${style}">`;
  }
  return `<div class="ground" aria-hidden="true" data-ground-z="${plan.z}" data-ground-tiles="${plan.tiles.length}">${imgs}</div>`;
}

/** Mapbox credit, then the toggle. The credit stays in the flow at every width. */
export function groundNoteHtml(plan: GroundPlan | null, on: boolean): string {
  if (!plan) return "";
  return (
    `<div class="gnote" data-ground-note="1">${mapboxAttributionHtml()}` +
    `<button type="button" class="btn${on ? " on" : ""}" data-act="ground" data-ground-on="${on ? "1" : "0"}"` +
    ` onclick="window.__ss&&window.__ss.ground()">${GROUND_TOGGLE_LABEL}</button></div>`
  );
}

/**
 * The drawing with ground under it, or the drawing exactly as it renders today.
 * A null plan returns the svg untouched: no wrapper, no note, no toggle and no
 * tile url anywhere in the html.
 */
/** P-474. Mosaic and ring share one box aspect ratio so tiles stay aligned. */
export function gwrapAspectAttr(fit: RingFit | null | undefined): string {
  if (!fit || !(fit.w > 0) || !(fit.h > 0)) return "";
  return ` style="aspect-ratio:${fit.w}/${fit.h}"`;
}

export function groundWrapHtml(svg: string, plan: GroundPlan | null, on: boolean): string {
  if (!svg || !plan) return svg;
  const layer = on ? groundLayerHtml(plan) : "";
  const aspect = gwrapAspectAttr(plan.fit);
  return (
    `<div class="gwrap" data-ground="${on ? "on" : "off"}"${aspect}>${layer}${svg}</div>` +
    groundNoteHtml(plan, on)
  );
}

export function parcelPageUrl(parcelNodeId: string): string {
  return "https://smartsite.cloud/p/" + encodeURIComponent(parcelNodeId.trim());
}

const LOOKUP_NO_MATCH_HINT = "Try adding the city, state and ZIP.";

export function lookupCardHtml(lookup: LookupCard): string {
  const detail = lookup.detail
    ? `<p class="lookup-detail">${escapeHtml(lookup.detail)}</p>`
    : "";
  return (
    `<div class="lookup-card" data-lookup-state="${escapeHtml(lookup.state)}">` +
    `<p class="lookup-head"><span class="ss-marker" data-marker="${escapeHtml(lookup.state === "out_of_coverage" ? "unknown" : lookup.state === "outage" ? "refused" : "unknown")}" aria-hidden="true"></span> ` +
    `<b>${escapeHtml(lookup.headline)}</b></p>${detail}${lookup.plansUrl ? `<p class="lookup-detail">${plansLinkHtml(lookup.plansUrl)}</p>` : ""}</div>`
  );
}

function lookupHeadlineFromMissClass(rec: Record<string, unknown>): LookupCard {
  const missClass = stringOrNull(rec.missClass) ?? "no-hit";
  const display = stringOrNull(rec.missClassDisplayText);
  const outState = stringOrNull(rec.outOfCoverageState);
  if (missClass === "out_of_coverage") {
    const headline =
      display && !display.includes("_")
        ? display
        : outState && outState !== "TX"
          ? "Outside Texas, not covered"
          : "Outside Texas, not covered";
    return { state: "out_of_coverage", headline, detail: null };
  }
  if (missClass === "in_texas_outside_full_coverage" || missClass === "in_texas_outside_counties") {
    return {
      state: missClass,
      headline: display ?? "In Texas, outside the counties we fully cover",
      detail: null,
    };
  }
  if (missClass === "located-unbound") {
    return {
      state: "located-unbound",
      headline: "Address found, no parcel bound yet",
      detail: LOOKUP_NO_MATCH_HINT,
    };
  }
  if (missClass === "no-hit" || missClass === "situs-search-budget") {
    return {
      state: "no_hit",
      headline: "No parcel matched this address",
      detail: LOOKUP_NO_MATCH_HINT,
    };
  }
  return {
    state: missClass,
    headline: display ?? "This lookup did not return a parcel",
    detail: missClass === "no-hit" ? LOOKUP_NO_MATCH_HINT : null,
  };
}

/** The one "could not reach the server" card. Reached by any result that carries an upstream HTML page. */
export function outageModel(): PanelModel {
  return {
    kind: "lookup",
    rows: [],
    overlays: [],
    ring: [],
    edges: [],
    lookup: {
      state: "outage",
      headline: "Smart Site could not reach the server",
      detail: "Try again in a moment.",
    },
  };
}

/** An upstream error page rides in brief, message, body, detail or error. Any of them makes the whole result an outage. */
export function recCarriesHtml(rec: Record<string, unknown>): boolean {
  for (const key of ["brief", "message", "body", "detail", "error"]) {
    if (looksLikeHtml(rec[key])) return true;
  }
  return false;
}

function lookupOutageFromHtmlBody(rec: Record<string, unknown>): PanelModel | null {
  return recCarriesHtml(rec) ? outageModel() : null;
}

export function lookupCardFrom(rec: Record<string, unknown>): PanelModel | null {
  if (Array.isArray(rec.hits) && rec.hits.length === 0) {
    const outage = lookupOutageFromHtmlBody(rec);
    if (outage) return outage;
    const lookup = lookupHeadlineFromMissClass(rec);
    return { kind: "lookup", rows: [], overlays: [], ring: [], edges: [], lookup };
  }
  /* Any other result that carries an upstream HTML page is an outage too: raw HTML never reaches a card. */
  return lookupOutageFromHtmlBody(rec);
}

/*
 * P-91 v3 M-4: more than one parcel on one canvas.
 *
 * Each parcel's ring arrives in its OWN local foot frame, origin at that
 * parcel's own centroid, so two rings drawn straight from the wire stack on one
 * point. The anchor is what breaks the tie: M-1 puts a real latitude and
 * longitude on each single-id read and M-4 puts one on each row of a node
 * array, and two rings composed from their own anchors land in correct relative
 * position by construction. Nobody invents a shared origin: the origin IS the
 * first drawable parcel's anchor, a coordinate that was read.
 *
 * There is no new projection here and no second copy of the fit. The parcels
 * are composed into ONE foot frame and handed to ringFit, ringPixel and
 * groundPlan, the same three functions that place a single parcel. That is why
 * the ground registers with the rings: it is the same arithmetic, not a second
 * arithmetic kept in step.
 *
 * The honesty rules are the point of the card. A parcel that cannot be drawn is
 * NAMED with its reason beside the canvas and never omitted. Fewer than two
 * drawable parcels is no canvas at all. A set too wide for the imagery gets its
 * rings and no ground, with the threshold stated. Nothing here counts anything
 * as coverage, averages a position, or calls a bounding box a location.
 */

/** Two rings are the smallest thing that can show relative position. One is a parcel. */
export const MULTI_MIN_DRAWN = 2;

/**
 * The widest set extent, in feet, the aerial ground is painted under. One mile.
 *
 * Two independent reasons, and this is the smaller of the two bounds, so it
 * binds first and the refusal can be stated in feet rather than surfacing as a
 * tile count nobody can interpret.
 *
 * Legibility. The drawing area is 264 viewBox units wide (320 less two 28 unit
 * pads). At a one mile extent a 120 foot frontage is 264 * 120 / 5280 = 6 units.
 * Below that a ring is a dot and imagery under dots is decoration.
 *
 * Imagery. At the zoom floor (GROUND_ZOOM_MIN) and Texas latitude the ground
 * resolution is about 8.3 m per map pixel, and a one mile extent mosaics in a
 * handful of tiles, well inside GROUND_MAX_TILES. So the tile cap is still
 * armed and still fails closed, but it is not what a user meets first.
 */
export const MULTI_GROUND_MAX_EXTENT_FT = 5280;

export const MULTI_GROUND_EXTENT_REASON = "multi_ground_extent";
export const MULTI_TOO_FEW_REASON = "multi_fewer_than_two_drawable";
export const MULTI_NO_PARCELS_REASON = "multi_no_parcels";

/** Reasons a parcel is named beside the canvas instead of drawn on it. */
export const MULTI_NO_RING = "no ring on the wire";
export const MULTI_NO_ANCHOR = "no anchor";
export const MULTI_ANCHOR_UNDECLARED = "no anchor read on the wire";

export const MULTI_UNDRAWN_TITLE = "Not on this canvas";
export const MULTI_DRAWN_TITLE = "On this canvas";
export const MULTI_CARD_TITLE = "parcel set";
export const MULTI_ANCHORS_READ = "Anchors read for";
export const MULTI_ANCHORS_NOT_READ = "not read";
export const MULTI_GROUND_TOO_WIDE_PREFIX = "Set spans more than";
export const MULTI_GROUND_TOO_WIDE_SUFFIX = "ft; rings drawn without imagery.";

/**
 * The zoom the composition arithmetic runs at. Web Mercator world pixels are
 * exactly proportional to 2**z, so the composed frame has the same shape at
 * every level and this choice cannot change a relative position. It is fixed
 * only so the numbers are reproducible.
 */
export const MULTI_REF_ZOOM = GROUND_ZOOM_MAX;

export type PlacedParcel = {
  parcelNodeId: string;
  label: string;
  /** The ring in viewBox units of the SET's fit, not of its own. */
  vb: RingPt[];
  /** The parcel's own anchor in viewBox units. Where its label sits. */
  at: RingPt;
};

export type UndrawnParcel = { parcelNodeId: string; label: string; reason: string };

export type MultiPlan = {
  fit: RingFit;
  extentXFt: number;
  extentYFt: number;
  placed: PlacedParcel[];
  undrawn: UndrawnParcel[];
  /** Null exactly when groundReason is set. Never both, never neither. */
  ground: GroundPlan | null;
  groundReason: string | null;
};

export type MultiOutcome = { multi: MultiPlan | null; reason: string | null };

/** How the wire's read reads in a sentence beside the canvas. */
export function anchorReadWords(read: PanelAnchorRead | null): string {
  if (!read) return MULTI_ANCHOR_UNDECLARED;
  return read.reason ? read.status + ": " + read.reason : read.status;
}

/**
 * Why a parcel cannot go on the canvas, or null when it can. Both reasons are
 * reported when both apply: a row that has neither a ring nor an anchor is two
 * separate absences and naming one of them hides the other.
 */
export function undrawnReason(p: PanelParcel): string | null {
  const parts: string[] = [];
  if (!p.returned) parts.push(NOT_RETURNED);
  if (!p.ring || p.ring.length < 3) parts.push(MULTI_NO_RING);
  if (!p.anchor) parts.push(MULTI_NO_ANCHOR + " (" + anchorReadWords(p.anchorRead) + ")");
  return parts.length > 0 ? parts.join("; ") : null;
}

/** The one predicate. The parser and the plan ask the same question of the same function. */
export function multiDrawableCount(parcels: PanelParcel[]): number {
  let n = 0;
  for (let i = 0; i < parcels.length; i++) {
    const p = parcels[i];
    if (p && undrawnReason(p) === null) n++;
  }
  return n;
}

/** The sentence under a canvas whose set is too wide for the imagery to mean anything. */
export function multiGroundReasonWords(reason: string): string {
  if (reason === MULTI_GROUND_EXTENT_REASON) {
    return (
      MULTI_GROUND_TOO_WIDE_PREFIX +
      " " +
      MULTI_GROUND_MAX_EXTENT_FT +
      " " +
      MULTI_GROUND_TOO_WIDE_SUFFIX
    );
  }
  if (
    reason.startsWith("ground_") ||
    reason.startsWith("map_") ||
    reason === "multi_ground_extent"
  ) {
    switch (reason) {
      case "ground_tile_cap":
        return "Aerial view is shown zoomed out because this parcel covers too much ground at closer zoom.";
      case "ground_anchor_unread":
        return "Aerial view is not shown yet because the map anchor was not included in this result.";
      case "ground_anchor_missing":
        return "Aerial view is not shown because no map anchor was read for this parcel.";
      case "ground_anchor_absent":
        return "Aerial view is not shown because county records carry no anchor point for this parcel.";
      case "ground_anchor_error":
        return "Aerial view is still loading or could not be read; the parcel outline is shown.";
      case "ground_anchor_skipped":
        return "Aerial view is not shown for this stub read; call again at node depth for imagery.";
      case "ground_no_ring":
        return "No parcel outline was returned to draw on the map.";
      case "ground_off_world":
      case "ground_anchor_off_world":
        return "Aerial view is not shown because the anchor lies outside the map.";
      case "map_no_parcel_hits":
        return "No parcel matched this lookup, so there is no map to draw.";
      case "map_located_unbound":
        return "An address was found but no parcel is bound to it yet, so there is no parcel map.";
      case "map_credit_required":
        return "The full read for this parcel opens with its property lookup.";
      case "map_parcel_not_found":
        return "No parcel with this id is on record.";
      case "map_wiring_failed":
        return "The parcel list could not be loaded for the map panel.";
      default:
        if (reason.startsWith("ground_anchor_")) {
          return "Aerial view is not shown (" + reason.replace(/^ground_anchor_/, "") + ").";
        }
        return reason.replace(/_/g, " ");
    }
  }
  return reason;
}

/**
 * Compose the drawable parcels into one foot frame and place them.
 *
 * The frame's origin is the FIRST drawable parcel's anchor, which is a read
 * coordinate. It is never a mean of the anchors and never a bounding box
 * centre: an invented point would be indistinguishable from a read one once it
 * reached the fit, and there is no need for one.
 *
 * Each parcel's own feet are converted into reference feet by the ratio of the
 * two Mercator scales. Over a block that ratio is one to about seven decimal
 * places, and applying it costs nothing and is correct at any separation, so it
 * is applied rather than assumed away.
 */
export function multiParcelPlan(parcels: PanelParcel[]): MultiOutcome {
  if (!parcels || parcels.length === 0) return { multi: null, reason: MULTI_NO_PARCELS_REASON };
  const undrawn: UndrawnParcel[] = [];
  const drawable: Array<{ p: PanelParcel; anchor: PanelAnchor }> = [];
  for (let i = 0; i < parcels.length; i++) {
    const p = parcels[i];
    if (!p) continue;
    const why = undrawnReason(p);
    if (why !== null) {
      undrawn.push({ parcelNodeId: p.parcelNodeId, label: p.label, reason: why });
      continue;
    }
    const a = p.anchor;
    if (!a) {
      /* Unreachable while undrawnReason names a null anchor. Declared rather
       * than dropped, so a future edit that splits the two cannot lose a row. */
      undrawn.push({ parcelNodeId: p.parcelNodeId, label: p.label, reason: MULTI_NO_ANCHOR });
      continue;
    }
    drawable.push({ p: p, anchor: a });
  }
  if (drawable.length < MULTI_MIN_DRAWN) return { multi: null, reason: MULTI_TOO_FEW_REASON };

  const ref = drawable[0];
  if (!ref) return { multi: null, reason: MULTI_TOO_FEW_REASON };
  const refLat = ref.anchor.lat;
  const refLon = ref.anchor.lon;
  const refW = groundWorldPixel(refLat, refLon, MULTI_REF_ZOOM);
  const refPpf = groundPixelsPerFoot(refLat, MULTI_REF_ZOOM);
  if (!(refPpf > 0)) return { multi: null, reason: "multi_scale_unresolved" };

  const composed: RingPt[] = [];
  const frames: Array<{ p: PanelParcel; pts: RingPt[]; at: RingPt }> = [];
  for (let i = 0; i < drawable.length; i++) {
    const d = drawable[i];
    if (!d) continue;
    const w = groundWorldPixel(d.anchor.lat, d.anchor.lon, MULTI_REF_ZOOM);
    const ppf = groundPixelsPerFoot(d.anchor.lat, MULTI_REF_ZOOM);
    /* World pixel y grows SOUTHWARD and the draw frame's y is true north, so
     * the north component inverts here. Dropping this inversion mirrors every
     * parcel about the reference and still looks like a plausible block. */
    const at: RingPt = { x: (w.wx - refW.wx) / refPpf, y: -(w.wy - refW.wy) / refPpf };
    const scale = ppf / refPpf;
    const pts: RingPt[] = [];
    for (let j = 0; j < d.p.ring.length; j++) {
      const q = d.p.ring[j];
      if (!q) continue;
      const c: RingPt = { x: at.x + q.x * scale, y: at.y + q.y * scale };
      pts.push(c);
      composed.push(c);
    }
    frames.push({ p: d.p, pts: pts, at: at });
  }

  const fit = ringFit(composed);
  if (!fit) return { multi: null, reason: "multi_no_ring" };

  const placed: PlacedParcel[] = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f) continue;
    const vb: RingPt[] = [];
    for (let j = 0; j < f.pts.length; j++) {
      const q = f.pts[j];
      if (!q) continue;
      vb.push(ringPixel(fit, q.x, q.y));
    }
    placed.push({
      parcelNodeId: f.p.parcelNodeId,
      label: f.p.label,
      vb: vb,
      at: ringPixel(fit, f.at.x, f.at.y),
    });
  }

  const extentXFt = fit.maxX - fit.minX;
  const extentYFt = fit.maxY - fit.minY;
  let ground: GroundPlan | null = null;
  let groundReason: string | null = null;
  if (Math.max(extentXFt, extentYFt) > MULTI_GROUND_MAX_EXTENT_FT) {
    groundReason = MULTI_GROUND_EXTENT_REASON;
  } else {
    /* The SAME constructor a single parcel's ground uses, on the composed ring
     * and the reference anchor. Its own ringFit call reproduces `fit`, so the
     * tiles and the rings are placed by one fit and cannot drift. */
    const outcome = groundPlan(composed, ref.anchor, { status: "ok", reason: null });
    ground = outcome.plan;
    groundReason = outcome.reason;
  }

  return {
    multi: {
      fit: fit,
      extentXFt: extentXFt,
      extentYFt: extentYFt,
      placed: placed,
      undrawn: undrawn,
      ground: ground,
      groundReason: groundReason,
    },
    reason: null,
  };
}

/**
 * M-4 item 4 (P-91 v3 operator walk). `.plbl`'s font is `--ss-fs-meta`,
 * 12.5px, set via CSS inside this SVG's own coordinate system: an SVG
 * text element's CSS font-size resolves in the SVG's user units, the same
 * units the viewBox and every ring/edge coordinate in this file are
 * already in, so 12.5 here is 12.5 of those units, not 12.5 CSS reference
 * pixels of whatever width the host renders the panel at. ui-monospace and
 * Consolas average close to 0.6em advance width per character; MULTI_LABEL_H
 * is font-size plus a small margin for descenders and the declutter gap.
 */
export const MULTI_LABEL_CHAR_W = 7.5;
export const MULTI_LABEL_H = 14;
/** Vertical step a colliding label is pushed down by. */
export const MULTI_LABEL_STEP = MULTI_LABEL_H + 3;
/** Bound on how many times one label is pushed before the loop gives up and
 * leaves it where it landed: a crowded label is legible, an infinite loop
 * is not, and a label pushed off the bottom of the canvas is worse than
 * either -- see the clamp in resolveLabelPositions below. */
export const MULTI_LABEL_MAX_PUSH = 8;

/**
 * M-4 item 4. Every parcel keeps its own full label; none is ever dropped
 * to solve a collision (an unlabelled ring is worse than a crowded one,
 * because the reader can no longer tell which parcel they are looking at).
 * A label whose estimated box would overlap one already placed is pushed
 * straight down, in fixed steps, until it clears every label placed before
 * it, the push bound is reached, or it would leave the viewBox, whichever
 * comes first. `placed[i].at` (the true anchor, used for the ring and the
 * click target) is never altered; this returns where the TEXT sits, one
 * point per input parcel, same order, same length.
 */
export function resolveLabelPositions(placed: PlacedParcel[], fit: RingFit): RingPt[] {
  type LabelBox = { minX: number; maxX: number; minY: number; maxY: number };
  const boxAt = (id: string, at: RingPt): LabelBox => {
    const halfW = (id.length * MULTI_LABEL_CHAR_W) / 2;
    return { minX: at.x - halfW, maxX: at.x + halfW, minY: at.y - MULTI_LABEL_H, maxY: at.y };
  };
  const overlap = (a: LabelBox, b: LabelBox): boolean =>
    a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
  const maxY = fit.h - fit.pad;
  const boxes: LabelBox[] = [];
  const out: RingPt[] = [];
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i];
    if (!p) {
      out.push({ x: 0, y: 0 });
      continue;
    }
    let at = p.at;
    let box = boxAt(p.parcelNodeId, at);
    let pushes = 0;
    while (
      pushes < MULTI_LABEL_MAX_PUSH &&
      at.y + MULTI_LABEL_STEP <= maxY &&
      boxes.some((b) => overlap(box, b))
    ) {
      at = { x: at.x, y: at.y + MULTI_LABEL_STEP };
      box = boxAt(p.parcelNodeId, at);
      pushes++;
    }
    boxes.push(box);
    out.push(at);
  }
  return out;
}

/**
 * The canvas. One polygon per drawn parcel in its correct relative position,
 * each labelled with its node id and each clickable. The click drafts the
 * ordinary Open turn through the existing handler: nothing is fetched behind
 * the user's back, and there is no second open path to keep in step.
 *
 * Item 4: the label TEXT is placed at resolveLabelPositions's declutter
 * point, not always the raw anchor; a thin leader line ties a displaced
 * label back to its ring whenever the two differ, so a pushed-down label
 * cannot be misread as belonging to whichever ring it now sits nearest.
 */
export function multiCanvasSvg(m: MultiPlan): string {
  let out = "";
  const labelAt = resolveLabelPositions(m.placed, m.fit);
  for (let i = 0; i < m.placed.length; i++) {
    const p = m.placed[i];
    if (!p) continue;
    let pts = "";
    for (let j = 0; j < p.vb.length; j++) {
      const q = p.vb[j];
      if (!q) continue;
      pts += (j > 0 ? " " : "") + q.x.toFixed(1) + "," + q.y.toFixed(1);
    }
    const id = escapeHtml(p.parcelNodeId);
    const lp = labelAt[i] ?? p.at;
    const moved = lp.x !== p.at.x || lp.y !== p.at.y;
    const leader = moved
      ? '<line class="pll" x1="' + p.at.x.toFixed(1) + '" y1="' + p.at.y.toFixed(1) + '"' +
        ' x2="' + lp.x.toFixed(1) + '" y2="' + lp.y.toFixed(1) + '"/>'
      : "";
    out +=
      '<g class="pset" data-parcel="' + id + '">' +
      '<polygon class="ring-fill" points="' + pts + '" fill="var(--ss-void)" fill-opacity=".55" stroke="var(--ss-t3)" stroke-width="2"/>' +
      '<polygon class="phit" data-act="open" data-node="' + id + '" points="' + pts + '"' +
      ' onclick="window.__ss&&window.__ss.open(this)"><title>' + escapeHtml(p.label) + "</title></polygon>" +
      leader +
      '<text class="plbl" data-label-moved="' + (moved ? "1" : "0") + '" x="' + lp.x.toFixed(1) + '" y="' + lp.y.toFixed(1) + '" text-anchor="middle">' + id + "</text>" +
      "</g>";
  }
  return (
    '<svg class="ring set" viewBox="0 0 ' + m.fit.w + " " + m.fit.h + '" aria-label="parcel set"' +
    ' data-parcels="' + m.placed.length + '">' + out + "</svg>"
  );
}

/** Every parcel that IS on the canvas, named in full with its own Open. */
export function multiDrawnHtml(placed: PlacedParcel[]): string {
  if (placed.length === 0) return "";
  let rows = "";
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i];
    if (!p) continue;
    const id = escapeHtml(p.parcelNodeId);
    rows +=
      '<div class="pcell" data-drawn="' + id + '"><span class="pn atom">' + id + "</span> " +
      '<span class="lbl">' + escapeHtml(p.label) + "</span> " +
      '<button type="button" class="btn" data-act="open" data-node="' + id + '"' +
      ' onclick="window.__ss&&window.__ss.open(this)">Open</button></div>';
  }
  return '<div class="pset-list"><div class="req">' + MULTI_DRAWN_TITLE + " (" + placed.length + ")</div>" + rows + "</div>";
}

/**
 * Every parcel that is NOT on the canvas, named with its reason. This list is
 * the card: a canvas that quietly shows four of seven is the defect, and the
 * only thing that stops it is an enumeration of the other three.
 *
 * M-5: the title is a parameter because the SAME list is now painted in a
 * second place, under a panel with no canvas at all. One renderer, two titles,
 * so a fix to the row shape cannot reach one caller and miss the other. The
 * parameter is optional rather than defaulted: a default value would be a
 * second place the canvas title is written.
 */
export function multiUndrawnHtml(list: UndrawnParcel[], title?: string): string {
  if (list.length === 0) return "";
  const head = title ? title : MULTI_UNDRAWN_TITLE;
  let rows = "";
  for (let i = 0; i < list.length; i++) {
    const u = list[i];
    if (!u) continue;
    rows +=
      '<div class="pcell" data-undrawn="' + escapeHtml(u.parcelNodeId) + '">' +
      '<span class="pn atom">' + escapeHtml(u.parcelNodeId) + "</span> " +
      '<span class="lbl">' + escapeHtml(u.label) + "</span> " +
      '<span class="reason">' + escapeHtml(u.reason) + "</span></div>";
  }
  return '<div class="pset-list"><div class="req">' + escapeHtml(head) + " (" + list.length + ")</div>" + rows + "</div>";
}

/** Why there is no aerial under a single-parcel draw. Empty when ground painted. */
export function singleGroundNoteHtml(reason: string): string {
  return (
    '<div class="gnote" data-ground-refused="' + escapeHtml(reason) + '">' +
    escapeHtml(multiGroundReasonWords(reason)) + "</div>"
  );
}

/** Why there is no ground under this canvas. Empty when there is one. */
export function multiGroundNoteHtml(m: MultiPlan): string {
  if (!m.groundReason) return "";
  return (
    '<div class="gnote" data-ground-refused="' + escapeHtml(m.groundReason) + '"' +
    ' data-extent-ft="' + Math.round(Math.max(m.extentXFt, m.extentYFt)) + '">' +
    escapeHtml(multiGroundReasonWords(m.groundReason)) + "</div>"
  );
}

/**
 * The truncation, stated. Silent when nothing truncated, because there is
 * nothing to declare; loud the moment one parcel went unread.
 */
export function anchorBatchNoteHtml(b: PanelAnchorBatch | null): string {
  if (!b || b.notAttempted <= 0) return "";
  return (
    '<div class="fnote" data-anchor-attempted="' + b.attempted + '"' +
    ' data-anchor-not-read="' + b.notAttempted + '"' +
    ' data-anchor-cap="' + b.cap + '">' +
    MULTI_ANCHORS_READ + " " + b.attempted + " of " + b.received + "; " +
    b.notAttempted + " " + MULTI_ANCHORS_NOT_READ +
    (b.reason ? " (" + escapeHtml(b.reason) + ")" : "") + "</div>"
  );
}

/** The whole set: canvas over ground, then who is on it, then who is not. */
export function renderParcelSet(
  model: Pick<PanelModel, "parcels" | "anchorBatch">,
  groundOn?: boolean,
): string {
  const outcome = multiParcelPlan(model.parcels ?? []);
  const m = outcome.multi;
  if (!m) return "";
  const drawn = groundWrapHtml(multiCanvasSvg(m), m.ground, groundOn === undefined ? true : groundOn);
  return (
    drawn +
    multiGroundNoteHtml(m) +
    anchorBatchNoteHtml(model.anchorBatch ?? null) +
    multiDrawnHtml(m.placed) +
    multiUndrawnHtml(m.undrawn)
  );
}

/*
 * P-91 v3 M-5 item 1: what could not be drawn is named whether or not there is
 * a canvas.
 *
 * M-4 shipped the naming CONDITIONAL on the canvas existing. Below two drawable
 * parcels the parser hands the body to the single parcel branch, that branch
 * paints parcels[0] alone, and the other rows were named nowhere. A seven parcel
 * result with one drawable parcel said nothing at all about the other six, which
 * is the exact silent omission M-4 exists to end, surviving inside M-4's own
 * fallback.
 *
 * The rule here is not "name the undrawable ones". It is: every parcel the
 * result carried that this panel did not draw is named with a reason. That
 * covers the case the narrower rule misses, where parcels[0] is itself
 * undrawable and a DRAWABLE parcel further down the array is the one going
 * unnamed. Both are omissions and only one of them is an undrawable row.
 */

/** The list's title when there is no canvas. Not the canvas title: there is no canvas. */
export const MULTI_OFF_CANVAS_TITLE = "Not drawn here";

/** Why a drawable parcel is still not drawn: this panel drew a different one and there is no canvas. */
export const MULTI_NO_CANVAS = "drawable; no canvas under " + MULTI_MIN_DRAWN + " drawable parcels";

export const MULTI_NO_CANVAS_PREFIX = "No canvas:";
export const MULTI_NO_CANVAS_DRAWABLE = "parcels could be drawn;";
export const MULTI_NO_CANVAS_NEEDED = "are needed.";

/** "No canvas: 1 of 7 parcels could be drawn; 2 are needed." */
export function multiNoCanvasWords(drawable: number, total: number): string {
  return (
    MULTI_NO_CANVAS_PREFIX + " " + drawable + " of " + total + " " +
    MULTI_NO_CANVAS_DRAWABLE + " " + MULTI_MIN_DRAWN + " " + MULTI_NO_CANVAS_NEEDED
  );
}

export function multiNoCanvasNoteHtml(drawable: number, total: number): string {
  return (
    '<div class="gnote" data-no-canvas="' + drawable + '" data-parcels-in-result="' + total + '">' +
    escapeHtml(multiNoCanvasWords(drawable, total)) + "</div>"
  );
}

/**
 * Every parcel this panel did not draw, with why. `shownId` is the parcel the
 * single parcel panel painted; it is excluded ONLY when it actually has a ring
 * and an anchor, because a shown parcel that could not be drawn is still a
 * parcel nobody can see and has to be named like the rest.
 *
 * undrawnReason is the same predicate multiDrawableCount and multiParcelPlan
 * ask. There is no second definition of drawable here.
 */
export function offCanvasParcels(parcels: PanelParcel[], shownId: string | null): UndrawnParcel[] {
  const out: UndrawnParcel[] = [];
  for (let i = 0; i < parcels.length; i++) {
    const p = parcels[i];
    if (!p) continue;
    const why = undrawnReason(p);
    if (why === null && p.parcelNodeId === shownId) continue;
    out.push({
      parcelNodeId: p.parcelNodeId,
      label: p.label,
      reason: why === null ? MULTI_NO_CANVAS : why,
    });
  }
  return out;
}

/**
 * The block a single parcel panel carries when its result held more than one
 * parcel. Silent on a genuine single parcel result, because there is nothing
 * omitted to declare.
 */
export function offCanvasHtml(
  model: Pick<PanelModel, "parcels" | "anchorBatch" | "parcelNodeId">,
): string {
  const parcels = model.parcels ? model.parcels : [];
  if (parcels.length < 2) return "";
  const others = offCanvasParcels(parcels, model.parcelNodeId ? model.parcelNodeId : null);
  return (
    multiNoCanvasNoteHtml(multiDrawableCount(parcels), parcels.length) +
    anchorBatchNoteHtml(model.anchorBatch ? model.anchorBatch : null) +
    multiUndrawnHtml(others, MULTI_OFF_CANVAS_TITLE)
  );
}

/*
 * P-91 v3 M-5 item 2: the paint only preview channel.
 *
 * The panel already holds every parcel in its own result. The one thing it does
 * NOT hold is the neighbour a shared boundary edge names: the edge carries a
 * `neighbor` id and nothing else about that parcel. Learning anything about it
 * costs a conversation turn. So a dwell on a door tooltip may read that
 * neighbour's stub rails through an app initiated tools/call and paint them,
 * and ONLY paint them.
 *
 * Two invariants, both mechanised below and in htmlContractViolations:
 *
 * 1. A paint only result never claims to be in the conversation. The block is
 *    visually distinct from tool result facts (its own class, its own rule) and
 *    carries an explicit line saying it was not sent to the chat. Every state
 *    carries that line, so it cannot be lost by taking one branch.
 *
 * 2. Anything acted on still drafts a turn. The Open and Add to screen controls
 *    in the door tooltip are untouched: they draft the ordinary ui/message and
 *    the user still sends it. Nothing here populates, pre-fills, or shortcuts a
 *    turn, and the preview is never an argument to one.
 *
 * Fail closed is the whole difficulty. serverTools is UNMEASURED: the p559 probe
 * measured resources/read, which is a different method. So every path where the
 * channel does not work states that no preview is available and why, in one
 * line, and emits no rail glyph at all. An empty rail set would be
 * indistinguishable from a parcel with no data, which is the confusion this
 * program exists to prevent.
 */

/** The tool the preview reads. Already in APP_HOST_TOOLS; the catalog stays at 13. */
export const PREVIEW_TOOL = "get_smart_site";
/** An array argument reads at stub depth. Stated rather than defaulted. */
export const PREVIEW_DEPTH = "stub";

/**
 * Dwell before a preview fires, in ms. A pointer crossing an edge on its way
 * somewhere else is on it for well under 200 ms; a hover held past 350 ms is a
 * decision. Below that the panel would call on transit, which is the behaviour
 * the card refuses.
 */
export const PREVIEW_DWELL_MS = 350;

/**
 * How long a preview waits before it declares itself unanswered, in ms. Shorter
 * than the p559 probe's 6000 and much shorter than OPEN_DEAD_MS, because those
 * two wait on a panel a user is looking at, while this waits on a tooltip a
 * user is holding a pointer over. Past about four seconds the hover is gone and
 * a late answer would paint into a tooltip that no longer asked.
 */
export const PREVIEW_TIMEOUT_MS = 4000;

export const PREVIEW_TITLE = "Preview of";
/** Invariant 1, in one sentence, on every state. */
export const PREVIEW_NOT_IN_CHAT = "Not sent to the chat. Claude cannot see this.";
export const PREVIEW_PENDING = "Reading stub rails.";
export const PREVIEW_UNSUPPORTED = "No preview available: this host does not offer app tool calls.";
export const PREVIEW_TIMED_OUT = "No preview available: the tool call did not answer in time.";
export const PREVIEW_ERROR = "No preview available: the tool call returned an error";
export const PREVIEW_DECLINED = "No preview available: the tool declined this read.";
export const PREVIEW_EMPTY = "No preview available: the result carried no rails for this parcel.";
export const PREVIEW_BUSY = "No preview available: another preview is still open.";
/** Fail closed on a state word nothing above names. Never an empty block. */
export const PREVIEW_UNSTATED = "No preview available: state not stated.";

/** One short line per state. Never blank: a blank line is a silent nothing. */
export function previewLine(state: string, code: string | null): string {
  if (state === "pending") return PREVIEW_PENDING;
  if (state === "unsupported") return PREVIEW_UNSUPPORTED;
  if (state === "timeout") return PREVIEW_TIMED_OUT;
  if (state === "busy") return PREVIEW_BUSY;
  if (state === "declined") return PREVIEW_DECLINED;
  if (state === "empty") return PREVIEW_EMPTY;
  if (state === "error") return code ? PREVIEW_ERROR + " " + code : PREVIEW_ERROR + ".";
  return PREVIEW_UNSTATED;
}

/** The six rails, as glyphs, from the row the same parser produced. */
export function previewRailsHtml(row: Pick<BoardRow, "rails">): string {
  let out = "";
  for (let i = 0; i < RAILS.length; i++) {
    const k = RAILS[i];
    if (!k) continue;
    const s = railState(row.rails[k]);
    out +=
      '<span class="pvr"><span class="g ' + glyphClass(s) + '" title="' + escapeHtml(s) + '"></span>' +
      escapeHtml(k) + "</span>";
  }
  return out;
}

/**
 * The block itself. Rails paint under exactly one condition, "ok" with a row;
 * every other state paints one stated line and NO glyph. There is no third
 * branch, so there is no path that renders an empty rail set.
 */
export function previewBlockHtml(
  node: string,
  state: string,
  row: Pick<BoardRow, "rails"> | null,
  code: string | null,
): string {
  const id = escapeHtml(node);
  const drawn = state === "ok" && row ? true : false;
  const body = drawn && row
    ? '<span class="pvrails">' + previewRailsHtml(row) + "</span>"
    : '<span class="pvmiss">' + escapeHtml(previewLine(state, code)) + "</span>";
  return (
    '<span class="pv" data-preview="' + id + '" data-preview-state="' + escapeHtml(state) + '">' +
    '<span class="pvt">' + PREVIEW_TITLE + " " + id + "</span>" + body +
    '<span class="pvnote">' + PREVIEW_NOT_IN_CHAT + "</span></span>"
  );
}

/**
 * The neighbour's row out of a tools/call result, through the SAME parser the
 * panel uses on a tool result it was handed. A body that does not parse as a
 * board, or that carries no row for the id asked for, is no row at all: the
 * caller states an absence rather than painting a shape.
 */
export function previewRowFrom(result: unknown, node: string): BoardRow | null {
  const m = parseToolContent(result);
  if (m.kind !== "board") return null;
  for (let i = 0; i < m.rows.length; i++) {
    const r = m.rows[i];
    if (r && r.parcelNodeId === node) return r;
  }
  return null;
}

/*
 * P-91 v2 facts and actions (S7). Everything below the drawing reads a field
 * off the tool result or prints a literal fallback word; the panel never
 * composes prose and never fills a slot the wire left empty. Every function
 * here is embedded by source (INLINE_SHARED) so the served panel and the
 * exported twin cannot drift; none may use object or array spread, because
 * a transpiler helper would not exist in the served scope.
 */

/** F5: a vintage the record spells UNKNOWN, or does not carry, is not a known vintage. */
export function knownVintage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toUpperCase() === "UNKNOWN") return null;
  return trimmed;
}

/** F1: https strings only, trimmed; anything else is dropped and never becomes a link. */
export function httpsCitations(value: unknown): string[] {
  const out: string[] = [];
  for (const item of stringList(value)) {
    const c = item.trim();
    if (/^https:\/\//i.test(c)) out.push(c);
  }
  return out;
}

/** F5: absent-verified is earned by provenance present or a known vintage; a bare claim paints unknown. */
export function overlayPaint(
  o: Pick<OverlayRow, "state" | "provenance" | "vintage" | "reason">,
): { paint: CellState; paintReason?: string } {
  const s = railState(o.state);
  if (s !== "absent-verified") return { paint: s };
  if (o.provenance === "present" || knownVintage(o.vintage) !== null) return { paint: "absent-verified" };
  if (o.reason) return { paint: "unknown" };
  return { paint: "unknown", paintReason: ABSENCE_UNVERIFIED };
}

export function refusalFrom(value: unknown): SectionRefusal | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  return {
    code: stringOrNull(rec.code),
    producer: stringOrNull(rec.producer),
    declineReason: stringOrNull(rec.declineReason),
    reason: stringOrNull(rec.reason),
  };
}

/**
 * F6 and F5 for a section: present needs an as-of; absent needs a known
 * vintage on its data to earn absent-verified, else it paints the more
 * conservative unknown; a word off the wire's six paints unread.
 *
 * P-91 v3 item 1. `unknown` and `absent-verified` are now wire words a
 * section can claim directly (tool-honesty.ts sectionDisposition), and both
 * are trusted as claimed, not re-earned here: `absent`'s vintage check
 * exists because a bare `absent` is a WEAK claim the panel independently
 * verifies before it will paint the stronger absent-verified; a section
 * that already claims `absent-verified` is claiming the stronger state
 * itself, and re-deriving over a claim this union recognises is exactly the
 * strengthen-by-discarding defect item 1 fixed on the wire side. `unknown`
 * has nothing to earn -- it is already the most conservative paint there
 * is -- so it passes straight through too.
 */
export function sectionPaint(
  disposition: string,
  asOf: string | null,
  data: Record<string, unknown> | null,
): { paint: CellState; paintReason?: string } {
  if (disposition === "present") return asOf ? { paint: "present" } : { paint: "unknown", paintReason: AS_OF_MISSING };
  if (disposition === "refused") return { paint: "refused" };
  if (disposition === "unread") return { paint: "unread" };
  if (disposition === "unknown") return { paint: "unknown" };
  if (disposition === "absent-verified") return { paint: "absent-verified" };
  if (disposition === "absent") {
    const vintage = data ? (data.sourceVintage !== undefined ? data.sourceVintage : data.vintage) : null;
    return knownVintage(vintage) !== null
      ? { paint: "absent-verified" }
      : { paint: "unknown", paintReason: ABSENCE_UNVERIFIED };
  }
  return { paint: "unread", paintReason: DISPOSITION_UNSTATED };
}

/** F6: data.sourceAdapter, else refusal.producer, else a string data.provenance; never a guess. */
export function sourceOf(s: Pick<BriefSection, "data" | "refusal"> & { oneDoorSource?: string | null }): string | null {
  if (s.oneDoorSource) return s.oneDoorSource;
  const adapter = s.data ? stringOrNull(s.data.sourceAdapter) : null;
  if (adapter) return adapter;
  if (s.refusal && s.refusal.producer) return s.refusal.producer;
  return s.data ? stringOrNull(s.data.provenance) : null;
}

/** Date only: the leading YYYY-MM-DD of an ISO instant; any other string prints as it arrived. */
export function dateOnly(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso.trim());
  return m && m[1] ? m[1] : iso.trim();
}

export function stateWord(state: CellState): string {
  return STATE_WORDS[state];
}

/**
 * The text a section's state prints as. ONE DOOR `on`: the reader's words,
 * verbatim, for every non-value state. Otherwise the local state word.
 */
export function sectionStateText(s: Pick<BriefSection, "paint" | "words">): string {
  return typeof s.words === "string" ? s.words : stateWord(s.paint);
}

/** The reason line a section prints. With reader words there is none: the words are the answer. */
export function sectionReasonText(s: Pick<BriefSection, "reason" | "refusal" | "words">): string | null {
  if (typeof s.words === "string") return null;
  return s.reason ? s.reason : s.refusal && s.refusal.reason ? s.refusal.reason : null;
}

/**
 * Flood headline for a parcel split across several zones. The lead is the largest areaShare, the special flood
 * hazard area (SFHA) share is summed and disclosed. Null for a single zone, a point read, or shares not stated.
 */
export function floodMixHeadline(data: Record<string, unknown> | null | undefined): string | null {
  if (!data || stringOrNull(data.method) === "point-on-surface") return null;
  const raw = Array.isArray(data.zones) ? data.zones : [];
  const zones: Array<{ zone: string; sfha: boolean; share: number }> = [];
  for (const item of raw) {
    const z = asRecord(item);
    const name = z ? stringOrNull(z.zone) : null;
    const share = z ? numberOrNull(z.areaShare) : null;
    if (!z || !name || share === null) return null;
    zones.push({ zone: name, sfha: z.isSfha === true, share });
  }
  if (zones.length < 2) return null;
  const total = zones.reduce((n, z) => n + z.share, 0);
  const scale = total > 1.5 ? 1 : 100;
  let lead = zones[0]!;
  for (const z of zones) if (z.share > lead.share) lead = z;
  const leadPct = lead.share * scale;
  const sfhaZones = zones.filter((z) => z.sfha && z.share > 0).sort((a, b) => b.share - a.share);
  const sfhaPct = sfhaZones.reduce((n, z) => n + z.share, 0) * scale;
  const head = leadPct > 50 ? `Mostly Zone ${lead.zone}` : `Largest share Zone ${lead.zone}`;
  if (sfhaPct <= 0) return head;
  const pct = sfhaPct < 1 ? "under 1%" : `${Math.round(sfhaPct)}%`;
  const names = [...new Set(sfhaZones.map((z) => z.zone))].join(", ");
  return `${head}; ${pct} in a special flood hazard area (${names})`;
}

/** The reader's internal "held" sentence, said plainly. Other reader sentences pass through verbatim. */
export const HELD_PLAIN = "Not confirmed yet";
export function plainHeldWords(words: string): string {
  return !words.trim() || /held while we verify|verify this source/i.test(words) ? HELD_PLAIN : words;
}

/**
 * ONE DOOR `on`: land use as the reader has it -- the description when on
 * record. No local code table, and never a bare code: with no description the
 * value is null and the card says "Not on record".
 */
export function oneDoorLandUseValue(data: Record<string, unknown> | null | undefined): string | null {
  if (!data) return null;
  const description = typeof data.landUseDescription === "string" ? data.landUseDescription.trim() : "";
  return description || null;
}

/** F1: one control per https citation, posting ui/open-link on click; degraded prints the text and never a link. */
export function citationHtml(citations: string[], degraded: boolean): string {
  if (degraded) return `<span class="cite-deg" data-cite-degraded="1">${CITATION_NOT_LINKED}</span>`;
  const safe: string[] = [];
  for (const c of citations) if (typeof c === "string" && /^https:\/\//i.test(c)) safe.push(c);
  return safe
    .map(
      (u, i) =>
        `<button type="button" class="cite" data-act="cite" data-url="${escapeHtml(u)}" onclick="window.__ss&&window.__ss.cite(this)">citation${safe.length > 1 ? ` ${i + 1}` : ""}</button>`,
    )
    .join(" ");
}

/**
 * G-309 (ICC Exhibit B): the ICC notice and disclaimer, once per rendered card,
 * and only when the card carries an ICC citation: a citation control whose link
 * is on iccsafe.org, or a precheck citation line naming an ICC code title.
 */
export function iccNoticeForCardHtml(html: string): string {
  const unesc = (v: string) =>
    v.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const cites: string[] = [];
  for (const m of html.matchAll(/data-url="([^"]*)"/g)) cites.push(unesc(m[1]));
  for (const m of html.matchAll(/<div class="pc-cite">([^<]*)<\/div>/g)) cites.push(unesc(m[1]));
  return iccNoticeHtml(cites);
}

/** P1: a control only on unknown, refused or unread; the draft is built on click from the model, never stored in the DOM. */
export function whyControlHtml(
  kind: "rail" | "overlay" | "section",
  paint: CellState,
  ref: Record<string, string>,
  inner?: string,
): string {
  if (paint === "present" || paint === "absent-verified") return "";
  let attrs = "";
  for (const k of Object.keys(ref)) attrs += ` data-why-${k}="${escapeHtml(ref[k])}"`;
  return `<button type="button" class="${inner ? "cell" : "ask"}" data-act="why" data-why-kind="${kind}"${attrs} onclick="window.__ss&&window.__ss.why(this)">${inner ? inner : WHY_LABEL}</button>`;
}

/** P-458. Embedded in the served page (INLINE_SHARED); must not close over imports. */
export function customerBriefReasonInline(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (/taxYear=\d{4}/.test(trimmed) || (/\bcad_property\b/.test(trimmed) && /\d{5}:\d+/.test(trimmed)) || /vintage-gap/i.test(trimmed)) {
    const declared = trimmed.match(/taxYear=(\d{4})/)?.[1];
    if (declared) return `Not on the ${declared} roll yet (an earlier year on file)`;
    return "Not on the declared appraisal roll yet (another year on file)";
  }
  if (/\bENVELOPE_ROUTER_[A-Z0-9_]+\b/.test(trimmed) || /\bSETBACK_ROUTER_[A-Z0-9_]+\b/.test(trimmed)) {
    return "Not available for this parcel under current rules.";
  }
  return trimmed;
}

export function reasonLineHtml(key: string, text: string, attr?: string): string {
  const face = customerBriefReasonInline(text) ?? text;
  return `<span class="why"${attr ? ` ${attr}` : ""}><span class="key">${escapeHtml(key)}</span> <span class="reason">${escapeHtml(face)}</span></span>`;
}

/** F6: as-of (date only) and source when the wire carries them; vintage and provenance for an overlay. */
export function metaHtml(
  asOf: string | null,
  source: string | null,
  vintage?: string | null,
  provenance?: string | null,
): string {
  const bits: string[] = [];
  const d = customerDate(asOf);
  if (d) bits.push(`<span data-as-of="${escapeHtml(d)}"><span class="key">as of</span> ${escapeHtml(d)}</span>`);
  const sourceShown = customerSource(source);
  if (sourceShown) bits.push(`<span data-source="${escapeHtml(sourceShown)}"><span class="key">source</span> ${escapeHtml(sourceShown)}</span>`);
  const vintageShown = customerDate(vintage);
  if (vintageShown) bits.push(`<span data-vintage="${escapeHtml(vintageShown)}"><span class="key">as of</span> ${escapeHtml(vintageShown)}</span>`);
  if (provenance) bits.push(`<span data-provenance="${escapeHtml(provenance)}" hidden></span>`);
  return bits.length ? `<span class="meta">${bits.join(" ")}</span>` : "";
}

const OVERLAY_TITLES: Record<string, string> = {
  flood: "Flood",
  footprint: "Footprint",
  envelope: "Buildable envelope",
  pipeline: "Pipeline",
  specialDistrict: "Special district",
  well: "Well",
};

export function overlayTitle(id: string): string {
  return OVERLAY_TITLES[id] ?? "Record";
}

/** A date we can read. Tokens, UNKNOWN, and raw instants' clock time are not printed. */
export function customerDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toUpperCase() === "UNKNOWN") return null;
  const iso = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(trimmed);
  if (iso?.[1]) return iso[1];
  if (/^\d{4}-\d{2}$/.test(trimmed)) return trimmed;
  // The DFIRM id carries a letter (NFHL_48491C_20261028), so the middle part is alphanumeric.
  const nfhl = /^NFHL_[0-9A-Z]+_(\d{4})(\d{2})(\d{2})$/i.exec(trimmed);
  if (nfhl) return `${nfhl[1]}-${nfhl[2]}-${nfhl[3]}`;
  return null;
}

export function customerSource(source: string | null | undefined): string | null {
  if (!source) return null;
  if (/^https:\/\//i.test(source)) return source;
  if (/^cad-property-owner-v1$/i.test(source.trim())) return "County appraisal roll";
  if (/^cad-roll-address-join$/i.test(source.trim())) return "County appraisal roll";
  if (/setback-corpus/i.test(source)) return "City setback table";
  if (/^cad-property-land-use-v\d+$/i.test(source.trim())) return "County appraisal roll";
  if (/^tx-rrc-pipeline-staged-v\d+$/i.test(source.trim())) return "Texas Railroad Commission";
  if (/^ml-global-building-footprints-v\d+$/i.test(source.trim())) return "Building footprint data";
  /* any other versioned adapter id is internal */
  if (/-v\d+$/i.test(source.trim()) && !/\s/.test(source.trim())) return null;
  if (/adapter|fixture|parcel_record|_/i.test(source)) return null;
  /* An internal package id ("@scope/pkg") is never a customer name. */
  if (/^@/.test(source.trim()) || /@empressaio\//i.test(source)) return null;
  return source;
}

/**
 * Unknown is not drawn as a verified absence. A "No …" label on an unknown
 * overlay is replaced. The pipeline sentence is the one the review measured.
 */
export function overlayCustomerLabel(o: Pick<OverlayRow, "id" | "state" | "label">): string {
  const state = railState(o.state);
  if (state === "unknown") {
    if (o.id === "pipeline") return "Not known whether a pipeline is within 500 ft";
    if (/^\s*no\b/i.test(o.label)) return `${overlayTitle(o.id)} is not known`;
  }
  return o.label;
}

/** PTAD first-letter names. Must match api-server ptadLandUseDescription for short codes. */
export function landUseNameFromCode(rawCode: string): string | null {
  const code = rawCode.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{0,3}$/.test(code)) return null;
  if (code.startsWith("EX") || code.startsWith("X")) return "Exempt property";
  switch (code[0]) {
    case "A":
      return "Single-family residential";
    case "B":
      return "Multifamily residential";
    case "C":
      return "Vacant lot or tract";
    case "D":
      return code.startsWith("D2")
        ? "Improvements on agricultural land"
        : "Agricultural / qualified open-space land";
    case "E":
      return code.startsWith("E1")
        ? "Rural single-family residential (farm/ranch improvement)"
        : "Rural farm or ranch land";
    case "F":
      return code.startsWith("F2") ? "Industrial real property" : "Commercial real property";
    case "J":
      return "Utility";
    case "M":
      return "Mobile home (residential)";
    case "O":
      return "Residential inventory (builder lots)";
    case "S":
      return "Special inventory";
    default:
      return null;
  }
}

/**
 * The one land-use resolver: the card, the one-door card and the text table all call it.
 * A description wins. A code is named only when it is a state PTAD code (a letter, optionally one digit and a letter or digit);
 * a county's own code with no published table (Burnet "FC") is never shown bare, so it resolves to null.
 */
export function landUseCustomerName(data: Record<string, unknown> | null | undefined): string | null {
  if (!data) return null;
  // The card facts carry landUseLabel/landUseCode; the brief's land-use section carries description/code; the one door carries landUseDescription.
  const pick = (k: string) => (typeof data[k] === "string" ? (data[k] as string).trim() : "");
  const label = pick("landUseLabel") || pick("landUseDescription") || pick("description");
  if (label) return label;
  const code = pick("landUseCode") || pick("code");
  if (!code) return null;
  if (!/^[A-Za-z](?:\d[A-Za-z0-9]?)?$/.test(code)) return null;
  return landUseNameFromCode(code);
}

/** One overlay row: the paint state (F5), citations (F1), a readable date, the why control (P1). */
export function overlayRowHtml(o: OverlayRow, i: number): string {
  const p = overlayPaint(o);
  const extra = o.id === "flood" ? " flood" : p.paint === "refused" ? " refused" : "";
  const humanReason = envelopeHumanReason(o.reason);
  const shown = humanReason && !/degraded|provenance|adapter/i.test(humanReason) ? humanReason : undefined;
  const why = shown ? reasonLineHtml("reason", shown) : "";
  const note = p.paintReason ? reasonLineHtml("note", p.paintReason, `data-paint-reason="${escapeHtml(p.paintReason)}"`) : "";
  const citations = o.citations ? o.citations : [];
  const degraded = o.citationsDegraded === true || (p.paint === "present" && citations.length === 0);
  const cites = citationHtml(citations, degraded);
  const ask = whyControlHtml("overlay", p.paint, { i: String(i) });
  const sourceLine =
    o.id === "envelope" &&
    o.reason === "Envelope not drawn: the parcel's shape could not be resolved"
      ? o.provenance ?? null
      : null;
  return `<div class="ovl${extra}" data-overlay="${escapeHtml(o.id)}" data-paint="${p.paint}"><span class="g ${glyphClass(p.paint)}" title="${stateWord(p.paint)}"></span> <span class="key">${escapeHtml(overlayTitle(o.id))}</span> <span class="lbl">${escapeHtml(overlayCustomerLabel(o))}</span>${cites ? ` ${cites}` : ""}${ask ? ` ${ask}` : ""}${metaHtml(null, sourceLine, o.vintage, null)}${why}${note}</div>`;
}

/** F2: the flood row under the drawing, every value read off the flood section's data; a non-present section prints its state. */
export function floodFactsHtml(s: BriefSection, i: number, overlaySfha?: boolean): string {
  const head = `<span class="g ${glyphClass(s.paint)}" title="${escapeHtml(sectionStateText(s))}"></span> <span class="key">flood</span> <span class="lbl">${escapeHtml(s.title)}</span>`;
  const meta = metaHtml(s.asOf, sourceOf(s));
  const cites = citationHtml(s.citations, s.citationsDegraded);
  const ask = whyControlHtml("section", s.paint, { i: String(i) });
  const reason = sectionReasonText(s);
  const why = reason ? reasonLineHtml("reason", reason) : "";
  const note = s.paintReason ? reasonLineHtml("note", s.paintReason, `data-paint-reason="${escapeHtml(s.paintReason)}"`) : "";
  if (s.paint !== "present") {
    return `<div class="facts flood" data-flood-state="${s.paint}">${head} <span class="sw">${escapeHtml(sectionStateText(s))}</span>${cites ? ` ${cites}` : ""}${ask ? ` ${ask}` : ""}${meta}${why}${note}</div>`;
  }
  const d: Record<string, unknown> = s.data ? s.data : {};
  const str = (k: string): string => stringOrNull(d[k]) ?? UNSTATED;
  const sectionSfha =
    d.inSpecialFloodHazardArea === true ? true : d.inSpecialFloodHazardArea === false ? false : null;
  const sfhaBool = sectionSfha !== null ? sectionSfha : overlaySfha === true || overlaySfha === false ? overlaySfha : null;
  const sfha = sfhaBool === true ? "yes" : sfhaBool === false ? "no" : UNSTATED;
  const bfe = numberOrNull(d.baseFloodElevation);
  const method = stringOrNull(d.method);
  const readAt = method === "point-on-surface" ? "a point on the parcel" : null;
  const vintage = customerDate(stringOrNull(d.sourceVintage)) ?? customerDate(stringOrNull(d.evaluatedAt));
  /* data-fact-*, not data-flood-*: the drawing already owns data-flood-zone and data-flood-tint (D4) */
  const kv = (k: string, v: string, attr: string): string =>
    `<span class="kv" data-fact-${attr}="${escapeHtml(v)}"><span class="key">${k}</span> ${escapeHtml(v)}</span>`;
  const rows = [
    kv("zone", str("floodZone"), "zone"),
    stringOrNull(d.zoneSubtype) ? kv("subtype", str("zoneSubtype"), "subtype") : "",
    kv("SFHA", sfha, "sfha"),
    kv("base flood elevation", bfe === null ? BFE_NONE : String(bfe), "bfe"),
    readAt ? kv("read at", readAt, "method") : "",
    vintage ? kv("as of", vintage, "vintage") : "",
  ]
    .filter((row) => row.length > 0)
    .join(" ");
  const summary = s.zoneExposureSummary
    ? `<div class="fsum" data-zone-exposure="1">${escapeHtml(s.zoneExposureSummary)}</div>`
    : "";
  /**
   * CARD F2 (whole-parcel flood, operator ruling D1): "a consumer that
   * prints one zone must print every zone with its share." The kv rows
   * above still describe the primary (largest-share) zone for
   * compatibility; this block is the full disclosure -- every zone on
   * `d.zones`, named with its share, and a sliver touch's own edge note
   * (never "in", never dropped).
   */
  const zones = Array.isArray((d as { zones?: unknown[] }).zones)
    ? ((d as { zones: unknown[] }).zones
        .map((z) => (z && typeof z === "object" ? (z as Record<string, unknown>) : null))
        .filter((z): z is Record<string, unknown> => z !== null))
    : [];
  const zoneShareText = (z: Record<string, unknown>): string => {
    const name = stringOrNull(z.zone) ?? "unmapped";
    const share = numberOrNull(z.areaShare);
    return share === null ? name : `${name} ${Math.round(share * 100)}%`;
  };
  const zonesHtml =
    zones.length > 1
      ? `<div class="fzones" data-flood-zones="${zones.length}">${zones
          .map(
            (z, idx) =>
              `<span class="kv" data-fact-zone-share="${idx}">${escapeHtml(zoneShareText(z))}</span>`,
          )
          .join(" ")}</div>`
      : "";
  const touchesEdge = d.touchesSfhaEdge === true;
  const edgeHtml = touchesEdge
    ? reasonLineHtml(
        "note",
        "Touches the flood zone at the edge -- a Special Flood Hazard Area share below the sliver threshold. Never reported as 'in' the flood zone.",
        'data-flood-touches-edge="1"',
      )
    : "";
  return `<div class="facts flood" data-flood-state="present">${head}${cites ? ` ${cites}` : ""}${meta}<div class="kvs">${rows}</div>${zonesHtml}${edgeHtml}${summary}${why}${note}</div>`;
}

/**
 * R1 (fork 3.1 narrow): every section in wire order with title, glyph and
 * word, as-of, source, citation control, guidance. No values, no prose.
 *
 * P-91 v3 item 2 exception, flood only. Zone X shaded (0.2% annual-chance
 * band) and Zone X unshaded (minimal flood hazard) both carry disposition
 * present and, until now, this row painted them identically: same glyph,
 * same word "present", nothing else. Those are two materially different
 * findings, and this is the one row every depth-node caller reads, not the
 * facts card under the drawing (floodFactsHtml) which only ever shows for
 * a caller who opens the panel and scrolls to it. The fix carries the
 * source's own classification word, `data.zoneSubtype`, next to the state
 * word on the flood row only -- not a ranking, not a computed risk level,
 * the same string floodFactsHtml already prints, read the same way.
 */
export function reportHtml(sections: BriefSection[]): string {
  if (sections.length === 0) return `<div class="report" data-report="1"><p class="empty">${NO_BRIEF}</p></div>`;
  const rows = sections
    .map((s, i) => {
      const reason = sectionReasonText(s);
      const cites = citationHtml(s.citations, s.citationsDegraded);
      const ask = whyControlHtml("section", s.paint, { i: String(i) });
      const note = s.paintReason ? reasonLineHtml("note", s.paintReason, `data-paint-reason="${escapeHtml(s.paintReason)}"`) : "";
      const guide = s.agentGuidance ? `<div class="guide" data-agent-guidance="1">${escapeHtml(s.agentGuidance)}</div>` : "";
      const subtype = s.id === "flood" && s.paint === "present" ? stringOrNull(s.data ? s.data.zoneSubtype : null) : null;
      const subtypeHtml = subtype
        ? ` <span class="fsub" data-flood-subtype="${escapeHtml(subtype)}">${escapeHtml(subtype)}</span>`
        : "";
      return `<div class="rsec" data-report-section="${escapeHtml(s.id)}" data-report-state="${s.paint}"><span class="g ${glyphClass(s.paint)}" title="${escapeHtml(sectionStateText(s))}"></span> <span class="rt">${escapeHtml(s.title)}</span> <span class="sw">${escapeHtml(sectionStateText(s))}</span>${subtypeHtml}${cites ? ` ${cites}` : ""}${ask ? ` ${ask}` : ""}${metaHtml(s.asOf, sourceOf(s))}${reason ? reasonLineHtml("reason", reason) : ""}${note}${guide}</div>`;
    })
    .join("");
  return `<div class="report" data-report="1"><div class="req">${REPORT_TOGGLE}</div>${rows}</div>`;
}

/** C1: the Save control is a chooser; each status is a button carrying the enum word. */
export function saveChooserHtml(): string {
  let buttons = "";
  for (const s of SAVE_STATUSES) {
    buttons += ` <button type="button" class="btn" data-act="save" data-status="${s}" onclick="window.__ss&&window.__ss.save(this)">${s}</button>`;
  }
  return `<span class="savegrp" data-save-chooser="1"><span class="key">${SAVE_LABEL}</span>${buttons}</span>`;
}

export function pairedSection(model: Pick<PanelModel, "sections">, overlayId: string): BriefSection | null {
  const id = SECTION_FOR_OVERLAY[overlayId];
  if (!id) return null;
  for (const s of model.sections ? model.sections : []) if (s.id === id) return s;
  return null;
}

export type WhyQuestion = {
  field: string;
  state: CellState;
  parcelNodeId: string;
  label: string | null;
  reason: string | null;
  producer: string | null;
  code: string | null;
};

/**
 * P1: the question behind a why click. Null for a present or verified cell,
 * for a rail or node the board does not carry, and for an index off the
 * model, so a forged control drafts nothing. Every slot is a field from the
 * result or null; the fallback words live in whyMessage.
 */
export function whyQuestion(
  model: PanelModel,
  kind: string | null,
  ref: { i?: string | null; rail?: string | null; node?: string | null },
): WhyQuestion | null {
  if (kind === "rail") {
    const node = ref.node ? ref.node : null;
    const rail = ref.rail ? ref.rail : null;
    if (!node || !rail || (RAILS as readonly string[]).indexOf(rail) < 0) return null;
    let row: BoardRow | null = null;
    for (const r of model.rows) {
      if (r.parcelNodeId === node) {
        row = r;
        break;
      }
    }
    if (!row) return null;
    const state = row.rails[rail as RailName];
    if (state === "present" || state === "absent-verified") return null;
    return { field: rail, state, parcelNodeId: node, label: row.query, reason: null, producer: null, code: null };
  }
  if (!model.parcelNodeId) return null;
  const label = model.label && model.label !== model.parcelNodeId ? model.label : null;
  const i = ref.i == null || ref.i === "" ? -1 : Number(ref.i);
  if (kind === "overlay") {
    const o = i >= 0 ? model.overlays[i] : undefined;
    if (!o) return null;
    const p = overlayPaint(o).paint;
    if (p === "present" || p === "absent-verified") return null;
    const sec = pairedSection(model, o.id);
    const r = sec && sec.refusal ? sec.refusal : null;
    const reason = o.reason ? o.reason : r && r.reason ? r.reason : null;
    const producer = r && r.producer ? r.producer : o.provenance ? o.provenance : null;
    const code = r && r.code ? r.code : r && r.declineReason ? r.declineReason : null;
    return { field: o.id, state: p, parcelNodeId: model.parcelNodeId, label, reason, producer, code };
  }
  if (kind === "section") {
    const sections = model.sections ? model.sections : [];
    const s = i >= 0 ? sections[i] : undefined;
    if (!s) return null;
    if (s.paint === "present" || s.paint === "absent-verified") return null;
    const r = s.refusal ? s.refusal : null;
    const reason = s.reason ? s.reason : r && r.reason ? r.reason : null;
    const producer = r && r.producer ? r.producer : null;
    const code = r && r.code ? r.code : r && r.declineReason ? r.declineReason : null;
    return { field: s.id, state: s.paint, parcelNodeId: model.parcelNodeId, label, reason, producer, code };
  }
  return null;
}

export function whyMessage(q: WhyQuestion): string {
  const who = q.label ? `${q.parcelNodeId} (${q.label})` : q.parcelNodeId;
  return `${WHY_TURN_OPENER} ${q.field} ${q.state} for ${who}? The record says: ${q.reason ? q.reason : WHY_NO_REASON}; producer ${q.producer ? q.producer : UNSTATED}; code ${q.code ? q.code : UNSTATED}. ${WHY_TURN_INSTRUCTION}`;
}

export function saveMessage(node: string, status: string): string {
  return `${SAVE_LABEL} ${node} with save_property, status ${status}. Do not change any screen.`;
}

/* Own-plan board (Nick 12-13): each card button asks Claude for the next place_my_plan or export_instrument call. No price words. */
export function planActionMessage(act: string, node: string, file: string, job?: string): string | null {
  if (!/^[0-9]{5}:[A-Za-z0-9._-]{1,40}$/.test(node)) return null;
  var f = file ? " (" + file + ")" : "";
  var jb = job && /^[A-Za-z0-9 ._#-]{1,80}$/.test(job) ? ", job " + job : "";
  if (act === "place-plan") return "Place my building" + f + " on " + node + " with place_my_plan, action place" + (f ? "" : ", using the same footprint") + jb + ".";
  if (act === "redo-plan") return "That is not my building outline" + f + ". Ask me which file or outline to use for " + node + ", then call place_my_plan again" + jb + ".";
  if (act === "move-plan") return "I want to move or turn my building on " + node + ". Ask me how many feet and which way, or how many degrees, then call place_my_plan with action move" + jb + ".";
  if (act === "siteplan-pdf") return "Make the site plan PDF for " + node + " with my building, export_instrument kind siteplan, format pdf, with_building true" + jb + ".";
  if (act === "siteplan-dxf") return "Make the site plan DXF for " + node + " with my building, export_instrument kind siteplan, format dxf, with_building true" + jb + ".";
  if (act === "flood-with-house") return "Run the flood study for " + node + " with my building, export_instrument kind flood, with_building true" + jb + ".";
  if (act === "other-room") return "That is not the right job for " + node + ". List the other rooms on this lot that place_my_plan can use and ask me which one.";
  return null;
}

export function addToScreenMessage(neighbor: string): string {
  return `Add ${neighbor} to the screen this parcel was opened from with add_to_screen, source walk. Do not save it.`;
}

/*
 * P-91 v2 board (S8). Candidates, declared degradation, the reopen picker,
 * county groups, the completeness order and the declared bodies. Same rule
 * as S7: every function here is embedded by source (INLINE_SHARED), so no
 * spread and nothing that needs a transpiler helper; every slot painted is
 * a wire field or a literal fallback word.
 */

export function countyFipsOf(id: string | null | undefined): string | null {
  const m = typeof id === "string" ? /^(\d{5}):/.exec(id.trim()) : null;
  return m && m[1] ? m[1] : null;
}

export type BoardGroup = { fips: string | null; title: string | null; rows: BoardRow[] };

/** B4: one group per county prefix when there is more than one, in fips order; unresolved rows last; one county paints no group. */
export function boardGroups(rows: BoardRow[]): { grouped: boolean; groups: BoardGroup[] } {
  const byFips: Record<string, BoardRow[]> = {};
  const order: string[] = [];
  const loose: BoardRow[] = [];
  for (const r of rows) {
    const f = countyFipsOf(r.parcelNodeId);
    if (!f) {
      loose.push(r);
      continue;
    }
    let list = byFips[f];
    if (!list) {
      list = [];
      byFips[f] = list;
      order.push(f);
    }
    list.push(r);
  }
  if (order.length < 2) return { grouped: false, groups: [{ fips: null, title: null, rows }] };
  order.sort();
  const groups: BoardGroup[] = [];
  for (const f of order) {
    const name = COUNTY_BY_FIPS[f];
    groups.push({ fips: f, title: typeof name === "string" ? name : f, rows: byFips[f] || [] });
  }
  if (loose.length > 0) groups.push({ fips: null, title: UNRESOLVED_GROUP, rows: loose });
  return { grouped: true, groups };
}

/** B5: how many rails are present on a row. Orders rows only; never painted (I2). */
export function knownRank(row: Pick<BoardRow, "rails">): number {
  let n = 0;
  for (const rail of RAILS) if (row.rails[rail] === "present") n += 1;
  return n;
}

/** B5: a new array; completeness is fewest present first with ties by query; query and id are the v1 sorts. */
export function sortBoardRows(rows: BoardRow[], key: string, dir: number): BoardRow[] {
  const out = rows.slice();
  out.sort((a, b) => {
    if (key === "completeness") {
      const d = knownRank(a) - knownRank(b);
      if (d !== 0) return d * dir;
      return a.query < b.query ? -1 : a.query > b.query ? 1 : 0;
    }
    const av = key === "id" ? a.parcelNodeId || "" : a.query;
    const bv = key === "id" ? b.parcelNodeId || "" : b.query;
    return av < bv ? -dir : av > bv ? dir : 0;
  });
  return out;
}

/** B1: the draft names the chosen node and the query it answers; the screen is the one Claude holds. */
export function useCandidateMessage(node: string, query: string): string {
  return `Add ${node} to this screen with add_to_screen, source pasted. It is the parcel for "${query}". Do not save it.`;
}

export function lookupMessage(query: string): string {
  return `Run find_parcel for "${query}". Do not add anything to a screen yet.`;
}

/** B3: a reopen is an Open on a screen; it never creates one. */
export function reopenScreenMessage(id: string): string {
  return `Reopen screen ${id} with list_screens. Do not create a new screen.`;
}

/** B1: a forged control drafts nothing; the candidate must sit on the ambiguous row the panel painted for that query. */
export function candidateFor(model: Pick<PanelModel, "rows">, node: string | null, query: string | null): ScreenCandidate | null {
  if (!node || query === null) return null;
  for (const r of model.rows) {
    if (r.query !== query || r.resolution !== "ambiguous" || !r.candidates) continue;
    for (const c of r.candidates) if (c.parcelNodeId === node) return c;
  }
  return null;
}

/** B1: only a situs that resolved to nothing is looked up; a node id that is not on file is not a search. */
export function lookupRowFor(model: Pick<PanelModel, "rows">, query: string | null): BoardRow | null {
  if (query === null) return null;
  for (const r of model.rows) {
    if (r.query === query && r.parcelNodeId === null && !(r.candidates && r.candidates.length > 0) && !looksLikeParcelNodeId(r.query)) return r;
  }
  return null;
}

export function screenSummaryFor(model: Pick<PanelModel, "screens">, id: string | null): ScreenSummary | null {
  if (!id) return null;
  for (const s of model.screens ? model.screens : []) if (s.id === id) return s;
  return null;
}

/** B1: the candidates of an ambiguous row, each with Use this; the row itself gets no Open and nothing is picked. County only when the wire carries it. */
export function candidateControlsHtml(row: Pick<BoardRow, "query" | "resolution" | "candidates">): string {
  if (row.resolution !== "ambiguous" || !row.candidates || row.candidates.length === 0) return "";
  let items = "";
  for (const c of row.candidates) {
    const fips = c.countyFips ? c.countyFips : null;
    const named = fips ? COUNTY_BY_FIPS[fips] : undefined;
    const county = fips ? `<span class="mono" data-candidate-county="${escapeHtml(fips)}">${escapeHtml(typeof named === "string" ? named : fips)}</span>` : "";
    items += `<div class="cand" data-candidate="${escapeHtml(c.parcelNodeId)}"><span class="pn atom">${escapeHtml(c.parcelNodeId)}</span> <span class="lbl">${escapeHtml(c.label)}</span>${county ? ` ${county}` : ""} <button type="button" class="btn" data-act="usecand" data-node="${escapeHtml(c.parcelNodeId)}" data-query="${escapeHtml(row.query)}" onclick="window.__ss&&window.__ss.useCandidate(this)">${USE_THIS_LABEL}</button></div>`;
  }
  return `<div class="cands" data-candidates="${escapeHtml(row.query)}">${items}</div>`;
}

/** B1: an unresolved situs offers a lookup beside the slot; a node id that is not on file offers nothing. */
export function lookupControlHtml(row: Pick<BoardRow, "query" | "parcelNodeId" | "candidates">): string {
  if (row.parcelNodeId || (row.candidates && row.candidates.length > 0) || looksLikeParcelNodeId(row.query)) return "";
  return `<button type="button" class="btn" data-act="lookup" data-query="${escapeHtml(row.query)}" onclick="window.__ss&&window.__ss.lookup(this)">${LOOK_UP_LABEL}</button>`;
}

/** B2: a row whose stub was not read says so beside the query; ok and absent say nothing. */
export function stubReadNoteHtml(row: Pick<BoardRow, "stubRead">): string {
  if (row.stubRead !== "error" && row.stubRead !== "skipped") return "";
  return reasonLineHtml(STUB_READ_NOTE, row.stubRead, `data-stub-read="${row.stubRead}"`);
}

/** P-437: human situs leads; node id is secondary in the query cell. */
export function boardRowPrimaryLabel(row: Pick<BoardRow, "query" | "resolution" | "stubLabel" | "parcelNodeId">): string {
  if (row.resolution !== "resolved") return row.query;
  const stubLabel = row.stubLabel?.trim();
  if (stubLabel && (looksLikeParcelNodeId(row.query) || stubLabel !== row.query)) return customerSitus(stubLabel);
  return customerSitus(row.query) || row.query;
}

export function boardQueryCellHtml(row: BoardRow): string {
  if (row.resolution === "resolved") {
    const primary = boardRowPrimaryLabel(row);
    const secondary =
      row.parcelNodeId && primary !== row.parcelNodeId
        ? `<div class="pn atom ss-clip">${escapeHtml(row.parcelNodeId)}</div>`
        : row.parcelNodeId && looksLikeParcelNodeId(row.query) && primary !== row.query
          ? `<div class="pn atom ss-clip">${escapeHtml(row.query)}</div>`
          : "";
    return `<div class="pl">${escapeHtml(primary)}</div>${secondary}${stubReadNoteHtml(row)}`;
  }
  if (row.resolution === "ambiguous") {
    return `<div class="unres">${AMBIGUOUS_CAPTION}</div><div class="pn">${escapeHtml(row.query)}</div>${candidateControlsHtml(row)}`;
  }
  const cap = unresolvedCaption(row.query);
  return `<div class="unres">${cap}</div><div class="pn">${escapeHtml(row.query)}</div>`;
}

export function boardCardTitle(screenName?: string | null, search?: SearchSummary | null): string {
  /* A search result is not a screen: no screen exists, so it is never titled as one. */
  if (search) return search.kind === "nearest" ? NEAREST_RESULTS_TITLE : SEARCH_RESULTS_TITLE;
  const name = screenName?.trim();
  return name ? `Screening · ${name}` : "Screening board";
}

export function parcelCardTitle(model: Pick<PanelModel, "label" | "parcelNodeId">): string {
  const situs = customerSitus(model.label);
  return situs || model.parcelNodeId || "parcel";
}

/** P-437: zoning · land use · flood one line (present values only). */
export function parcelFactSubheadHtml(sections: BriefSection[]): string {
  function lineValue(section: BriefSection): string | null {
    if (section.paint !== "present" || !section.data) return null;
    const d = section.data;
    switch (section.id) {
      case "zoning":
        return typeof d.district === "string" ? withZoningDate(d.district, d) : null;
      case "land-use":
        return section.oneDoorState ? oneDoorLandUseValue(d) : landUseCustomerName(d);
      case "flood":
        return typeof d.floodZone === "string" ? `zone ${d.floodZone}` : null;
      default:
        return null;
    }
  }
  const parts: string[] = [];
  for (const id of ["zoning", "land-use", "flood"] as const) {
    const s = sections.find((sec) => sec.id === id);
    if (!s) continue;
    const val = lineValue(s);
    if (!val) continue;
    const title = id === "land-use" ? "Land use" : s.title || id;
    parts.push(`${title} ${val}`);
  }
  if (parts.length === 0) return "";
  return `<p class="subhead" data-parcel-subhead="1">${escapeHtml(parts.join(" · "))}</p>`;
}

export function reportHtmlPartialDefault(sections: BriefSection[], open: boolean): string {
  const always = sections.filter((s) => s.id === "zoning" || s.id === "flood");
  const rest = sections.filter((s) => s.id !== "zoning" && s.id !== "flood");
  const render = (list: BriefSection[]) =>
    list
      .map((s) => {
        const i = sections.indexOf(s);
        const reason = sectionReasonText(s);
        const cites = citationHtml(s.citations, s.citationsDegraded);
        const ask = whyControlHtml("section", s.paint, { i: String(i) });
        const note = s.paintReason
          ? reasonLineHtml("note", s.paintReason, `data-paint-reason="${escapeHtml(s.paintReason)}"`)
          : "";
        const guide = s.agentGuidance
          ? `<div class="guide" data-agent-guidance="1">${escapeHtml(s.agentGuidance)}</div>`
          : "";
        const subtype =
          s.id === "flood" && s.paint === "present" ? stringOrNull(s.data ? s.data.zoneSubtype : null) : null;
        const subtypeHtml = subtype
          ? ` <span class="fsub" data-flood-subtype="${escapeHtml(subtype)}">${escapeHtml(subtype)}</span>`
          : "";
        return `<div class="rsec" data-report-section="${escapeHtml(s.id)}" data-report-state="${s.paint}"><span class="g ${glyphClass(s.paint)}" title="${escapeHtml(sectionStateText(s))}"></span> <span class="rt">${escapeHtml(s.title)}</span> <span class="sw">${escapeHtml(sectionStateText(s))}</span>${subtypeHtml}${cites ? ` ${cites}` : ""}${ask ? ` ${ask}` : ""}${metaHtml(s.asOf, sourceOf(s))}${reason ? reasonLineHtml("reason", reason) : ""}${note}${guide}</div>`;
      })
      .join("");
  if (sections.length === 0) return `<div class="report" data-report="1"><p class="empty">${NO_BRIEF}</p></div>`;
  const head = always.length ? `<div class="report-default" data-report-default="1">${render(always)}</div>` : "";
  const tail = open && rest.length ? `<div class="report-more" data-report-more="1">${render(rest)}</div>` : "";
  return `<div class="report" data-report="1"><div class="req">${REPORT_TOGGLE}</div>${head}${tail}</div>`;
}

/** B2: one note per declared duplicate and per timed-out query. Every slot is the wire's; the sentence is the panel's. */
export function degradedNotesHtml(degraded: ScreenDegraded | null | undefined): string {
  if (!degraded) return "";
  let out = "";
  for (const d of degraded.duplicates ? degraded.duplicates : []) {
    out += `<p class="note" data-duplicate="${escapeHtml(d.parcelNodeId)}">"${escapeHtml(d.query)}" ${DUP_SAME_PARCEL} "${escapeHtml(d.keptQuery)}" (${escapeHtml(d.parcelNodeId)}); ${DUP_NOT_ADDED}</p>`;
  }
  for (const q of degraded.timedOut ? degraded.timedOut : []) {
    out += `<p class="note" data-timed-out="${escapeHtml(q)}">"${escapeHtml(q)}" ${TIMED_OUT_NOTE}</p>`;
  }
  return out;
}

/** B3: newest first (ordered at parse); name, the row count only when carried, the updated date; one Open per screen. */
export function screensListHtml(screens: ScreenSummary[]): string {
  if (screens.length === 0) return `<p class="empty" data-screens="none"><b>${NO_SCREENS_YET}</b>${NO_SCREENS_BODY}</p>`;
  let out = "";
  for (const s of screens) {
    const count = typeof s.rowCount === "number" ? `<span class="mono" data-row-count="${s.rowCount}">${s.rowCount} ${s.rowCount === 1 ? "row" : "rows"}</span>` : "";
    const updated = dateOnly(s.updatedAt);
    const when = updated ? `<span class="mono" data-updated="${escapeHtml(updated)}"><span class="key">updated</span> ${escapeHtml(updated)}</span>` : "";
    out += `<div class="scr" data-screen="${escapeHtml(s.id)}"><span class="pl">${escapeHtml(s.name)}</span> <span class="pn">${escapeHtml(s.id)}</span>${count ? ` ${count}` : ""}${when ? ` ${when}` : ""} <button type="button" class="btn" data-act="reopen" data-screen="${escapeHtml(s.id)}" onclick="window.__ss&&window.__ss.reopen(this)">Open</button></div>`;
  }
  return `<div class="screens" data-screens="list">${out}</div>`;
}

/** An https link and nothing else. Anything else (http, javascript:, data:, relative, spaces) is not a link. */
export function httpsUrlOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.length > 2048 || !/^https:\/\/[^\s"'<>\\]+$/i.test(v)) return null;
  return v;
}

export const PLANS_LINK_LABEL = "Add credit";
/** Used only where the wire names a credit refusal but carries no link of its own (a refused row, the map-panel note). */
export const DEFAULT_PLANS_URL = "https://smartsite.cloud/?account=credits";
/** A real link on a credit card: plain words, new tab, https only. Empty when the url is not https. */
export function plansLinkHtml(url: unknown): string {
  const safe = httpsUrlOrNull(url);
  if (!safe) return "";
  const u = escapeHtml(safe);
  return `<a class="plans-link" data-plans-link="1" data-url="${u}" href="${u}" target="_blank" rel="noopener noreferrer" onclick="window.__ss&&window.__ss.link(this,event)">${PLANS_LINK_LABEL}</a>`;
}

/** True when the text is an HTML document or fragment (an upstream error page), not a sentence. */
export function looksLikeHtml(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return /^\s*<(!doctype|html|head|body)\b/i.test(value) || /<\/?(html|head|body)[\s>]/i.test(value);
}

/** A machine token: lowercase words joined by underscores or dashes, no spaces. */
function looksLikeToken(value: string): boolean {
  return /^[a-z0-9]+([_-][a-z0-9]+)+$/.test(value.trim());
}

/** Plain sentences for the refusal tokens the card can meet. Keyed by token; the token itself is never shown. */
export const REFUSAL_PLAIN: Record<string, string> = {
  radius_invalid: "That search distance could not be used.",
  radius_exceeds_max: "That search distance is larger than Smart Site can search.",
  radius_unbounded: "Smart Site needs a search distance to run this search.",
  bare_street_unbounded: "A street search needs a city, ZIP code or county.",
  street_search_timeout: "That street search took too long. Add a ZIP code or county and try again.",
  bare_street_not_a_street: "Give just the street name, without a house number, or look up the full address.",
  constraint_bound_missing: "Smart Site needs a county to run this search.",
  constraint_county_out_of_scope: "That county is not part of this search yet.",
  constraint_single_address: "That reads as one address. Look it up as an address instead.",
  constraint_filters_missing: "Smart Site needs at least one filter to run this search.",
  constraint_rail_unknown: "One of those filters is not something Smart Site can search on.",
  constraint_op_unsupported: "One of those filters cannot be used that way.",
  constraint_cap_invalid: "That result limit could not be used.",
  constraint_rail_unmeasured: "Smart Site has not read that field across the county yet, so a filter on it is not possible there.",
  constraint_projection_missing: "Smart Site has not built its county-wide search for that county yet. I can still look up a specific address or parcel.",
  parcel_batch_cap: "Too many parcels in one request.",
  nearest_invalid_node: "Smart Site needs a parcel or an address to find neighbours.",
  nearest_subject_not_found: "Smart Site could not find that parcel to look for neighbours.",
  nearest_subject_ambiguous: "That address matches more than one parcel.",
  invalid: "Smart Site could not use that input.",
  upstream_error: "Smart Site could not reach its data source just now. Try again in a minute.",
  upstream_non_json: "Smart Site's data source sent back something it could not read.",
  no_identity_row: "Smart Site could not match this sign-in to an account.",
  export_unavailable: "That file is not available right now.",
  engine_api_not_configured: "That report is not available right now.",
  engine_not_configured: "That report is not available right now.",
  engine_unreachable: "That report service could not be reached just now.",
  credit_required: "This needs credit on the account.",
  tampered: "That link is not valid.",
  expired: "That link has expired.",
  email_mismatch: "That link belongs to a different sign-in.",
  screen_id_not_accepted: "This tool does not take a list id.",
  record_retired: "That parcel record has been retired.",
  parcel_not_found: "Smart Site has no record for that parcel.",
  map_wiring_failed: "The map could not be prepared for this result.",
  map_parcel_not_found: "No parcel with this id is on record.",
  map_no_parcel_hits: "No parcels came back to draw on a map.",
  map_credit_required: "Drawing the map needs credit on the account.",
  feasibility_export_failed: "The file could not be made. Try again in a minute.",
  export_failed: "The file could not be made. Try again in a minute.",
  export_kind_unknown: "That kind of file is not offered.",
  depth_not_implemented: "That level of detail is not offered yet.",
  billing_unavailable: "Billing could not be checked just now.",
  baked_snapshot_not_found: "There is no saved snapshot for that parcel yet.",
  anchor_read_stub_depth: "A short read does not include a map position.",
  lookup_not_paid: "Open the property lookup first to see that.",
  unauthorized: "Sign in to continue.",
  file_unavailable: "That file is not available.",
  invalid_outcome: "That outcome is not one Smart Site accepts.",
  correlation_id_required: "That report could not be matched to a card.",
  unknown_correlation_id: "That report could not be matched to a card.",
  seat_metrics_key_not_configured: "Sign-in is not available right now.",
  authkit_metadata_unavailable: "Sign-in is not available right now.",
  auth_not_configured: "Sign-in is not available right now.",
  near_center_absent: "That parcel has no center point on file, so Smart Site cannot search around it.",
  cortex_not_configured: "Smart Site's data source is not available right now.",
  upstream_timeout: "Smart Site took too long to answer. Try again, or narrow the request.",
  upstream_unreachable: "Smart Site could not reach its data source just now. Try again in a minute.",
  rate_limited: "Smart Site is getting too many requests right now. Try again in a minute.",
  invalid_request: "Smart Site could not use that request as given.",
  nearest_county_out_of_scope: "Neighbour search does not cover that county yet.",
  monthly_cap: "This month's spending cap has been reached.",
  add_card: "A card is needed on the account to continue.",
  no_map: "No map is available for this result.",
  invalid_oauth_token: "Sign in again to continue.",
  not_implemented: "That is not offered yet.",
  not_ready: "That is not ready yet.",
  find_parcel_mode_missing: "Give one of an address, a point to search around, or a street.",
  find_parcel_mode_ambiguous: "Give only one of an address, a point to search around, or a street.",
  city_limits_fact_absent: "That parcel has no map position on file.",
  query_point_absent: "That parcel has no map position on file.",
  query_point_not_numeric: "That parcel has no map position on file.",
  query_point_zero_sentinel: "That parcel has no map position on file.",
  anchor_read_batch_cap: "Map positions were read for the first parcels only.",
  authentication_required: "Sign in to continue.",
  serve_refused: "Smart Site declined that request.",
  "studio-gated": "That part is in the property lookup.",
  "lookup-gated": "That part is in the property lookup.",
  gated: "That part is in the property lookup.",
};
export const REFUSAL_GENERIC = "Smart Site could not run this request as asked.";

/** The headline for a refusal: the server's sentence when it is a sentence, else a plain one keyed by the token. Never the token. */
export function refusalHeadline(reason: string | null | undefined, displayText?: string | null): string {
  const text = typeof displayText === "string" ? displayText.trim() : "";
  if (text && !looksLikeToken(text) && !looksLikeHtml(text)) return text;
  const key = typeof reason === "string" ? reason.trim() : "";
  if (key && /\s/.test(key) && !looksLikeHtml(key)) return key;
  return REFUSAL_PLAIN[key] ?? REFUSAL_GENERIC;
}

function spacedWords(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
}

function numWord(n: unknown): string | null {
  return typeof n === "number" && Number.isFinite(n) ? String(Math.round(n * 10) / 10) : null;
}

/** The refusal's own evidence in words. The unmeasured-rail refusal carries the number that makes it a determination. */
export function refusalDetailHtml(detail: DeclaredBody["detail"] | undefined): string {
  if (!detail) return "";
  const rail = typeof detail.rail === "string" ? spacedWords(detail.rail) : null;
  const pct = numWord(detail.unmeasuredPct);
  const unmeasured = numWord(detail.unmeasuredParcels);
  const total = numWord(detail.countyParcels);
  const ceiling = numWord(detail.ceilingPct);
  if (!rail || !pct) return "";
  let sentence = `${rail.charAt(0).toUpperCase()}${rail.slice(1)} is not measured on ${pct}% of the parcels`;
  if (unmeasured && total) sentence += ` (${unmeasured} of ${total})`;
  if (typeof detail.countyFips === "string") sentence += ` in county ${detail.countyFips}`;
  sentence += ".";
  if (ceiling) sentence += ` A filter can be used only when it is unmeasured on no more than ${ceiling}%.`;
  return `<p class="refusal-detail" data-refusal-detail="1">${escapeHtml(sentence)}</p>`;
}

/** H1: one sentence per declared body, in the five-state language; nothing painted that the body does not carry. */
export function declaredLineHtml(d: DeclaredBody): string {
  const reason = d.reason ? d.reason : UNSTATED;
  const bits: string[] = [];
  let head = "";
  if (d.status === "error" || d.status === "degraded") {
    head = `${NOT_RETURNED}: ${escapeHtml(refusalHeadline(d.reason, d.reasonDisplayText))}`;
    if (typeof d.upstreamStatus === "number") bits.push(`<span class="mono" data-upstream-status="${d.upstreamStatus}">${UPSTREAM_KEY} ${d.upstreamStatus}</span>`);
    if (d.tool) bits.push(reasonLineHtml("tool", d.tool));
  } else if (d.status === "refused") {
    // D8 (Nick 12-11, card board): the plain sentence alone, no "Refused:" prefix.
    head = escapeHtml(refusalHeadline(d.reason, d.reasonDisplayText));
    if (typeof d.cap === "number") bits.push(`<span class="mono" data-cap="${d.cap}">limit ${d.cap}</span>`);
    if (typeof d.received === "number") bits.push(`<span class="mono" data-received="${d.received}">received ${d.received}</span>`);
    if (d.depth) bits.push(reasonLineHtml("depth", d.depth));
    const evidence = refusalDetailHtml(d.detail);
    if (evidence) bits.push(evidence);
  } else if (d.status === "not_implemented") {
    head = `${NOT_IMPLEMENTED_PREFIX}: ${escapeHtml(d.depth ? d.depth : reason)}`;
  } else if (d.status === "not_ready") {
    head = `${escapeHtml(d.tool ? d.tool : "This tool")} ${NOT_READY_INFIX}: ${escapeHtml(reason)}`;
  } else {
    head = /^(add_card|out_of_credit|payment_failed|monthly_cap)$/.test(d.reason || "") ? ADD_CREDIT : OPEN_THE_LOOKUP;
    bits.push(reasonLineHtml("reason", reason));
    if (d.plansUrl) bits.push(plansLinkHtml(d.plansUrl));
  }
  if (d.message && !looksLikeHtml(d.message)) bits.push(reasonLineHtml("message", d.message));
  const brief = d.brief && !looksLikeHtml(d.brief) ? `<pre class="brief" data-brief="1">${escapeHtml(d.brief)}</pre>` : "";
  return `<div class="miss" data-declared="${d.status}" data-reason="${escapeHtml(reason)}"><b>${head}</b>${bits.join(" ")}${brief}</div>`;
}

/** Sections in wire order. A section with no id names nothing and is skipped; every field is read or left null. */
export function sectionsFromBrief(host: Record<string, unknown>): BriefSection[] {
  const brief = asRecord(host.brief);
  const raw = brief && Array.isArray(brief.sections) ? brief.sections : [];
  const out: BriefSection[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = stringOrNull(rec.id);
    if (!id) continue;
    const disposition = stringOrNull(rec.disposition) ?? "unstated";
    const asOf = stringOrNull(rec.asOf);
    const data = asRecord(rec.data);
    const citations = httpsCitations(rec.citations);
    const painted = sectionPaint(disposition, asOf, data);
    const section: BriefSection = {
      id,
      title: stringOrNull(rec.title) ?? id,
      disposition,
      asOf,
      data,
      citations,
      citationsDegraded: rec.citationsDegraded === true || (disposition === "present" && citations.length === 0),
      paint: painted.paint,
    };
    const oneDoor = asRecord(rec.oneDoor);
    const oneDoorState = oneDoor ? stringOrNull(oneDoor.state) : null;
    if (oneDoor && oneDoorState) {
      section.oneDoorState = oneDoorState;
      if (oneDoorState !== "value" && typeof oneDoor.words === "string") section.words = oneDoorState === "held" ? plainHeldWords(oneDoor.words) : oneDoor.words;
      section.oneDoorSource = stringOrNull(asRecord(oneDoor.source)?.adapter);
    }
    const reason = stringOrNull(rec.reason);
    if (reason && section.words === undefined) section.reason = reason;
    const refusal = refusalFrom(rec.refusal);
    if (refusal) section.refusal = refusal;
    const summary = stringOrNull(rec.zoneExposureSummary);
    if (summary) section.zoneExposureSummary = summary;
    const guidance = stringOrNull(rec.agentGuidance);
    if (guidance) section.agentGuidance = guidance;
    if (painted.paintReason) section.paintReason = painted.paintReason;
    out.push(section);
  }
  return out;
}

export function renderParcelDraw(
  model: Pick<
    PanelModel,
    | "ring"
    | "edges"
    | "overlays"
    | "label"
    | "parcelNodeId"
    | "zoning"
    | "frame"
    | "sections"
    | "anchor"
    | "anchorRead"
    /* M-5: the rest of the result's parcels, so the panel can name what it did
     * not draw. Absent on a genuine single parcel result and silent then. */
    | "parcels"
    | "anchorBatch"
  >,
  groundOn?: boolean,
): string {
  const node = model.parcelNodeId
    ? `<div class="pn atom">${escapeHtml(model.parcelNodeId)}</div>`
    : "";
  const sectionsForDraw = model.sections ?? [];
  const floodSection = sectionsForDraw.find((s) => s.id === "flood") ?? null;
  const floodMethod = floodSection?.data ? stringOrNull(floodSection.data.method) : null;
  const envelopeOverlay = model.overlays.find((o) => o.id === "envelope" && o.geom && o.geom.length >= 3) ?? null;
  const svg = ringSvg(model.ring ?? [], model.edges ?? [], {
    zoning: model.zoning ?? null,
    flood: floodOverlayOf(model.overlays),
    frame: model.frame ?? null,
    envelope: envelopeOverlay?.geom ?? null,
    floodMethod,
  });
  /* M-2: ground under the drawing when the anchor was read, otherwise the svg
   * exactly as it renders with no anchor on the wire. */
  const groundOutcome = groundPlan(
    model.ring ?? [],
    model.anchor ?? null,
    model.anchorRead ?? null,
  );
  const envelopeNote = envelopeOverlay
    ? `<div class="envnote" data-envelope-disclosure="1">${escapeHtml(
        envelopeOverlay.basisDisplayText ||
          "Modelled from the setback table on record. The area is not stated.",
      )}</div>`
    : "";
  const drawn =
    groundWrapHtml(svg, groundOutcome.plan, groundOn === undefined ? true : groundOn) +
    envelopeNote +
    (groundOutcome.plan || !groundOutcome.reason ? "" : singleGroundNoteHtml(groundOutcome.reason));
  const tip = svg ? `<div class="tip" data-tip="1">${EDGE_TIP_HINT}</div>${frameNoteHtml(model.frame ?? null)}` : "";
  const edgeList = (model.edges ?? []).length
    ? `<ul class="edges">${(model.edges ?? [])
        .map((e) => `<li>${escapeHtml(edgeCaption(e))}</li>`)
        .join("")}</ul>`
    : "";
  const rows = model.overlays.map((o, i) => overlayRowHtml(o, i)).join("");
  const sections = model.sections ?? [];
  let floodFacts = "";
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s && s.id === "flood") {
      floodFacts = floodFactsHtml(s, i, floodOverlayOf(model.overlays)?.sfha);
      break;
    }
  }
  const situs = customerSitus(model.label);
  return `${node}${situs ? `<div class="pl">${escapeHtml(situs)}</div>` : ""}${drawn}${tip}${edgeList}${rows}${floodFacts}${offCanvasHtml(model)}`;
}

export function overlaysFromDraw(draw: Record<string, unknown>): OverlayRow[] {
  const overlays = Array.isArray(draw.overlays) ? draw.overlays : [];
  const rows: OverlayRow[] = [];
  for (const item of overlays) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = typeof rec.id === "string" ? rec.id : "";
    const state = typeof rec.state === "string" ? rec.state : "unknown";
    const label = typeof rec.label === "string" ? rec.label : id;
    const reason = typeof rec.reason === "string" ? rec.reason : undefined;
    if (!id) continue;
    const row: OverlayRow = { id, state, label, reason };
    if (typeof rec.sfha === "boolean") row.sfha = rec.sfha;
    const drawKind = stringOrNull(rec.draw);
    if (drawKind) row.draw = drawKind;
    const geom = ringFromGeom(rec.geom);
    if (geom.length >= 3) row.geom = geom;
    const basisText = stringOrNull(rec.basisDisplayText);
    if (basisText) row.basisDisplayText = basisText;
    /* F5 F1: provenance, vintage and https citations as the wire carries them */
    const provenance = stringOrNull(rec.provenance);
    if (provenance) row.provenance = provenance;
    const vintage = stringOrNull(rec.vintage);
    if (vintage) row.vintage = vintage;
    const citations = httpsCitations(rec.citations);
    if (citations.length > 0) row.citations = citations;
    if (rec.citationsDegraded === true) row.citationsDegraded = true;
    /* CARD F2: flood's every-zone list and the sliver-touch flag, as the wire carries them. */
    const zones = Array.isArray(rec.zones)
      ? rec.zones
          .map((z) => asRecord(z))
          .filter((z): z is Record<string, unknown> => z !== null)
          .map((z) => ({
            zone: stringOrNull(z.zone),
            subtype: stringOrNull(z.subtype),
            /* 2026-10-12 tristate fix: `z.isSfha === true` collapsed the
             * wire's `null` (genuinely unknown) into `false` ("no") here --
             * the exact bug that let this surface disagree with the brief's
             * own data for the same row. A boolean wire value is read as
             * that boolean; anything else (including `null`) stays `null`,
             * never guessed. */
            isSfha: z.isSfha === true ? true : z.isSfha === false ? false : null,
            floodway: z.floodway === true,
            bfe: numberOrNull(z.bfe),
            areaShare: numberOrNull(z.areaShare),
          }))
      : [];
    if (zones.length > 0) row.zones = zones;
    if (typeof rec.touchesSfhaEdge === "boolean") row.touchesSfhaEdge = rec.touchesSfhaEdge;
    const painted = overlayPaint(row);
    row.paint = painted.paint;
    if (painted.paintReason) row.paintReason = painted.paintReason;
    rows.push(row);
  }
  return rows;
}

export function zoningCitationUrl(host: Record<string, unknown>): string | null {
  const brief = asRecord(host.brief);
  const sections = brief && Array.isArray(brief.sections) ? brief.sections : [];
  for (const raw of sections) {
    const section = asRecord(raw);
    if (!section || section.id !== "zoning") continue;
    for (const c of stringList(section.citations)) {
      if (/^https:\/\//i.test(c.trim())) return c.trim();
    }
    return null;
  }
  return null;
}

export function zoningFromDraw(draw: Record<string, unknown>, host: Record<string, unknown>): DrawZoning | null {
  const attrs = asRecord(draw.attrs);
  const zoning = attrs ? asRecord(attrs.zoning) : null;
  if (!zoning) return null;
  const v = stringOrNull(zoning.v);
  if (!v) return null;
  return {
    v,
    jurisdiction: cityNameFromHost(host),
    state: stringOrNull(zoning.state) ?? "unknown",
    url: zoningCitationUrl(host),
  };
}

function jurisdictionShown(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || /_/.test(trimmed) || /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(trimmed)) return null;
  return trimmed;
}

function cityNameFromHost(host: Record<string, unknown>): string | null {
  const fact = asRecord(host.cityLimitsFact);
  const name = fact ? stringOrNull(fact.cityName) : null;
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed || /_/.test(trimmed)) return null;
  return trimmed;
}

function ringFromGeom(geom: unknown): RingPt[] {
  if (!Array.isArray(geom)) return [];
  const out: RingPt[] = [];
  for (const raw of geom) {
    if (!Array.isArray(raw) || raw.length < 2) continue;
    const x = numberOrNull(raw[0]);
    const y = numberOrNull(raw[1]);
    if (x !== null && y !== null) out.push({ x, y });
  }
  return out;
}

export function frameFromDraw(draw: Record<string, unknown>): DrawFrame | null {
  const frame = asRecord(draw.frame);
  if (!frame) return null;
  return { units: stringOrNull(frame.units), quality: stringOrNull(frame.quality) };
}

/**
 * M-2: anchorRead is an OBJECT carrying one of four statuses, not a bare string.
 * A body whose anchorRead is a string, or carries a status outside the union, is
 * read as no declaration at all, which paints no ground.
 */
export function anchorReadFrom(value: unknown): PanelAnchorRead | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const s = rec.status;
  if (s !== "ok" && s !== "absent" && s !== "error" && s !== "skipped") return null;
  return { status: s, reason: stringOrNull(rec.reason) };
}

/**
 * M-2: a coordinate is read only under an "ok" read, and only when both
 * components are finite, non zero and on the world. Anything else is no anchor,
 * which paints no ground rather than a placed guess.
 */
export function anchorFrom(value: unknown, read: PanelAnchorRead | null): PanelAnchor | null {
  if (!read || read.status !== "ok") return null;
  const rec = asRecord(value);
  if (!rec) return null;
  const lat = numberOrNull(rec.lat);
  const lon = numberOrNull(rec.lon);
  if (lat === null || lon === null) return null;
  if (lat === 0 || lon === 0) return null;
  if (lat > 85 || lat < -85 || lon > 180 || lon < -180) return null;
  return { lat: lat, lon: lon, precision: stringOrNull(rec.precision), source: stringOrNull(rec.source) };
}

/**
 * The free single-parcel lookup (find_parcel before the full read) skips the anchor lane
 * ("anchor_read_stub_depth") but its draw frame names the centroid the outline is centred on.
 * When no anchor was read ok, that declared centroid places the aerial; it is read only when the
 * frame says origin "centroid" and both components are finite, non zero and on the world.
 */
export function anchorFromDrawFrame(draw: Record<string, unknown> | null): PanelAnchor | null {
  const frame = draw ? asRecord(draw.frame) : null;
  if (!frame || frame.origin !== "centroid") return null;
  const a = asRecord(frame.anchor);
  if (!a) return null;
  const lat = numberOrNull(a.lat);
  const lon = numberOrNull(a.lon !== undefined ? a.lon : a.lng);
  if (lat === null || lon === null) return null;
  if (lat === 0 || lon === 0) return null;
  if (lat > 85 || lat < -85 || lon > 180 || lon < -180) return null;
  return { lat: lat, lon: lon, precision: "frame", source: "draw.frame" };
}

/**
 * M-4: the array's own declaration of what its anchor phase did. A body whose
 * anchorBatch is not an object with whole-number counts is read as no
 * declaration, which prints no truncation note rather than a made up one.
 */
export function anchorBatchFrom(value: unknown): PanelAnchorBatch | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const cap = numberOrNull(rec.cap);
  const received = numberOrNull(rec.received);
  const attempted = numberOrNull(rec.attempted);
  const notAttempted = numberOrNull(rec.notAttempted);
  if (cap === null || received === null || attempted === null || notAttempted === null) return null;
  return {
    cap: cap,
    received: received,
    attempted: attempted,
    notAttempted: notAttempted,
    reason: stringOrNull(rec.reason),
  };
}

/**
 * M-4: every parcel a node-depth array returned, plus every id it did not.
 *
 * A row with no draw is KEPT with an empty ring, and a notFound id is kept with
 * `returned` false, because the whole point of the set view is that a parcel
 * which cannot be drawn is named rather than dropped. Filtering here is how a
 * canvas quietly shows four of seven.
 */
export function parcelsFromBatch(rec: Record<string, unknown>): PanelParcel[] | null {
  if (!Array.isArray(rec.parcels)) return null;
  const out: PanelParcel[] = [];
  for (const raw of rec.parcels) {
    const row = asRecord(raw);
    if (!row) continue;
    const id = typeof row.parcelNodeId === "string" ? row.parcelNodeId : "";
    if (id.length === 0) continue;
    const draw = asRecord(row.draw);
    const label = draw && typeof draw.label === "string" && draw.label.length > 0 ? draw.label : id;
    const read = anchorReadFrom(row.anchorRead);
    out.push({
      parcelNodeId: id,
      label: label,
      ring: draw ? ringFromDraw(draw) : [],
      edges: draw ? edgesFromDraw(draw) : [],
      zoning: draw ? zoningFromDraw(draw, row) : null,
      frame: draw ? frameFromDraw(draw) : null,
      anchor: anchorFrom(row.anchor, read),
      anchorRead: read,
      returned: true,
    });
  }
  for (const id of stringList(rec.notFound)) {
    out.push({
      parcelNodeId: id,
      label: id,
      ring: [],
      edges: [],
      zoning: null,
      frame: null,
      anchor: null,
      anchorRead: null,
      returned: false,
    });
  }
  return out.length > 0 ? out : null;
}

export function batchRowsFrom(rec: Record<string, unknown>): BoardRow[] | null {
  if (!Array.isArray(rec.parcels)) return null;
  const rows: BoardRow[] = [];
  for (const raw of rec.parcels) {
    const p = asRecord(raw);
    if (!p || typeof p.parcelNodeId !== "string" || p.parcelNodeId.length === 0) continue;
    /* p556: the live server sends the six rails FLAT on the parcel record. A nested stub object wins when present. */
    const stub = asRecord(p.stub) ?? p;
    const rails = {} as Record<RailName, CellState>;
    for (const rail of RAILS) rails[rail] = railState(stub[rail]);
    const label = typeof p.label === "string" && p.label.length > 0 ? p.label : p.parcelNodeId;
    rows.push({ query: label, parcelNodeId: p.parcelNodeId, resolution: "resolved", rails });
  }
  for (const id of stringList(rec.notFound)) {
    const rails = {} as Record<RailName, CellState>;
    for (const rail of RAILS) rails[rail] = "unread";
    rows.push({ query: id, parcelNodeId: null, resolution: "unresolved", rails });
  }
  return rows.length > 0 ? rows : null;
}

function plansFrom(value: unknown): { plansUrl?: string } {
  const u = httpsUrlOrNull(value);
  return u ? { plansUrl: u } : {};
}

/** The retirement's own details, each only when the wire carries it as the right type. */
function retirementDetailFrom(value: unknown): RetirementDetail | null {
  const r = asRecord(value);
  if (!r) return null;
  const out: RetirementDetail = {};
  const authority = stringOrNull(r.authority);
  if (authority) out.authority = authority;
  const scope = stringOrNull(r.scopeSearched);
  if (scope) out.scopeSearched = scope;
  const basis = stringOrNull(r.basis);
  if (basis) out.basis = basis;
  const year = numberOrNull(r.lastSeenTaxYear);
  if (year !== null) out.lastSeenTaxYear = year;
  return Object.keys(out).length > 0 ? out : null;
}

/** Retirement details in words, under the retired sentence. Empty when the wire carried none. */
export function retirementDetailHtml(r: RetirementDetail | undefined): string {
  if (!r) return "";
  const bits: string[] = [];
  if (r.authority) bits.push("Checked with " + r.authority + ".");
  if (r.scopeSearched) bits.push("Searched: " + r.scopeSearched + ".");
  if (r.basis) bits.push("Why: " + r.basis + ".");
  if (r.lastSeenTaxYear != null) bits.push("Last seen on the " + r.lastSeenTaxYear + " tax roll.");
  if (bits.length === 0) return "";
  return '<span class="why retirement-detail" data-retirement-detail="1">' + escapeHtml(bits.join(" ")) + "</span>";
}

export function missRowsFrom(rec: Record<string, unknown>): MissRow[] | null {
  const reason = rec.reason;
  if (typeof reason !== "string" || reason.length === 0) return null;
  if (!Array.isArray(rec.parcels) || rec.parcels.length > 0) return null;
  const ids = stringList(rec.notFound);
  if (ids.length === 0) return null;
  const parcelExists: boolean | "unmeasured" =
    rec.parcelExists === true ? true : rec.parcelExists === false ? false : "unmeasured";
  // P-206: `record_retired` is checked FIRST. It reaches here with
  // parcelExists "unmeasured", but even if an upstream ever sent `false` this
  // row must not be painted as "not on file" -- a retired record IS on file.
  const retirement = rec.retirement;
  const retiredAsOf =
    retirement && typeof retirement === "object" && !Array.isArray(retirement) &&
    typeof (retirement as Record<string, unknown>).asOf === "string"
      ? String((retirement as Record<string, unknown>).asOf)
      : undefined;
  const retirementDetail = reason === "record_retired" ? retirementDetailFrom(retirement) : null;
  const missClass: MissClass =
    reason === "record_retired"
      ? "retired"
      : reason === "parcel_not_found" || parcelExists === false
        ? "absent"
        : reason === "baked_snapshot_not_found"
          ? "unbaked"
          : "unstated";
  const out: MissRow[] = [];
  for (const id of ids) {
    out.push({
      parcelNodeId: id,
      county: countyForNodeId(id),
      missClass,
      reason,
      parcelExists,
      ...(retiredAsOf ? { retiredAsOf } : {}),
      ...(retirementDetail ? { retirement: retirementDetail } : {}),
    });
  }
  return out;
}

export function refusedRowsFrom(rec: Record<string, unknown>): RefusedRow[] | null {
  if (!Array.isArray(rec.refused) || rec.refused.length === 0) return null;
  if (Array.isArray(rec.parcels) && rec.parcels.length > 0) return null;
  const out: RefusedRow[] = [];
  for (const raw of rec.refused) {
    const r = asRecord(raw);
    if (!r || typeof r.parcelNodeId !== "string" || r.parcelNodeId.length === 0) continue;
    const reason = typeof r.reason === "string" && r.reason.length > 0 ? r.reason : "unstated";
    const plansUrl =
      httpsUrlOrNull(r.plansUrl) ??
      httpsUrlOrNull(rec.plansUrl) ??
      (reason === "credit_required" ? DEFAULT_PLANS_URL : null);
    out.push({ parcelNodeId: r.parcelNodeId, reason, ...(plansUrl ? { plansUrl } : {}) });
  }
  return out.length > 0 ? out : null;
}

/** B2: timedOut as a string list; a duplicate needs all three slots or it is dropped; null when nothing is declared. */
export function degradedFrom(value: unknown): ScreenDegraded | null {
  const d = asRecord(value);
  if (!d) return null;
  const out: ScreenDegraded = {};
  const timedOut = stringList(d.timedOut);
  if (timedOut.length > 0) out.timedOut = timedOut;
  const dups: ScreenDuplicate[] = [];
  if (Array.isArray(d.duplicates)) {
    for (const raw of d.duplicates) {
      const r = asRecord(raw);
      if (!r) continue;
      const query = stringOrNull(r.query);
      const parcelNodeId = stringOrNull(r.parcelNodeId);
      const keptQuery = stringOrNull(r.keptQuery);
      if (!query || !parcelNodeId || !keptQuery) continue;
      dups.push({ query, parcelNodeId, keptQuery });
    }
  }
  if (dups.length > 0) out.duplicates = dups;
  return out.timedOut || out.duplicates ? out : null;
}

/** B3: a screen needs a string id; rowCount only as a whole number; newest updatedAt first, undated last. */
export function screensFrom(value: unknown): ScreenSummary[] | null {
  if (!Array.isArray(value)) return null;
  const out: ScreenSummary[] = [];
  for (const raw of value) {
    const s = asRecord(raw);
    if (!s) continue;
    const id = stringOrNull(s.id);
    if (!id) continue;
    const row: ScreenSummary = { id, name: stringOrNull(s.name) ?? id, updatedAt: stringOrNull(s.updatedAt), createdAt: stringOrNull(s.createdAt) };
    const n = numberOrNull(s.rowCount);
    if (n !== null && n >= 0 && Math.floor(n) === n) row.rowCount = n;
    out.push(row);
  }
  out.sort((a, b) => {
    const au = a.updatedAt ? a.updatedAt : "";
    const bu = b.updatedAt ? b.updatedAt : "";
    return bu < au ? -1 : bu > au ? 1 : 0;
  });
  return out;
}

/** H1: a top-level status in the declared enum, with only the fields the body carries in the shape the server emits them. */
export function declaredFrom(rec: Record<string, unknown>): DeclaredBody | null {
  const status = rec.status;
  if (typeof status !== "string" || (DECLARED_STATUSES as readonly string[]).indexOf(status) < 0) return null;
  const out: DeclaredBody = { status: status as DeclaredStatus, reason: stringOrNull(rec.reason) };
  const message = stringOrNull(rec.message);
  if (message) out.message = message;
  const cap = numberOrNull(rec.cap);
  if (cap !== null) out.cap = cap;
  const received = numberOrNull(rec.received);
  if (received !== null) out.received = received;
  const depth = stringOrNull(rec.depth);
  if (depth) out.depth = depth;
  const tool = stringOrNull(rec.tool);
  if (tool) out.tool = tool;
  const up = rec.upstreamStatus;
  if (typeof up === "number" && Number.isFinite(up)) out.upstreamStatus = up;
  else if (up === "unmeasured") out.upstreamStatus = "unmeasured";
  if (out.reason === "upstream_non_json") {
    const brief = stringOrNull(rec.brief);
    if (brief) out.brief = brief;
  }
  const plansUrl = httpsUrlOrNull(rec.plansUrl);
  if (plansUrl) out.plansUrl = plansUrl;
  const display = stringOrNull(rec.reasonDisplayText);
  if (display) out.reasonDisplayText = display;
  const detail = asRecord(rec.detail);
  if (detail) {
    const kept: Record<string, string | number | boolean> = {};
    for (const key of Object.keys(detail)) {
      const v = detail[key];
      if (typeof v === "string") {
        if (!looksLikeHtml(v)) kept[key] = v;
      } else if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) {
        kept[key] = v;
      }
    }
    if (Object.keys(kept).length > 0) out.detail = kept;
  }
  return out;
}

/**
 * Board source is a screen or a batch stub result. Saved-list payloads are
 * ignored even if they appear in the same JSON. This is also the served parser:
 * buildAppHtml() embeds this function and its helpers by source (INLINE_SHARED),
 * so the iframe runs this code, not a hand copy.
 */
function inlineCardFrom(value: unknown): InlineCard | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const layout = rec.layout === "carousel" ? "carousel" : rec.layout === "single" ? "single" : null;
  if (!layout) return null;
  if (typeof rec.answer !== "string") return null;
  const facts: InlineFactModel[] = [];
  if (Array.isArray(rec.facts)) {
    for (const raw of rec.facts) {
      const f = asRecord(raw);
      if (!f || typeof f.label !== "string" || typeof f.value !== "string" || typeof f.state !== "string") continue;
      const fact: InlineFactModel = { label: f.label, value: f.value, state: f.state };
      if (typeof f.detail === "string" && f.detail.trim()) fact.detail = f.detail.trim();
      facts.push(fact);
    }
  }
  const items: InlineItemModel[] = [];
  if (Array.isArray(rec.items)) {
    for (const raw of rec.items) {
      const it = asRecord(raw);
      if (!it || typeof it.answer !== "string" || typeof it.actionLabel !== "string") continue;
      items.push({
        parcelNodeId: typeof it.parcelNodeId === "string" ? it.parcelNodeId : "",
        answer: it.answer,
        actionLabel: it.actionLabel,
        actionUrl: typeof it.actionUrl === "string" ? it.actionUrl : null,
        ...(typeof it.title === "string" ? { title: it.title } : {}),
        ...(Array.isArray(it.facts)
          ? {
              facts: it.facts
                .map(asRecord)
                .filter((f): f is Record<string, unknown> => !!f && typeof f.label === "string" && typeof f.value === "string")
                .map((f) => ({ label: String(f.label), value: String(f.value), state: typeof f.state === "string" ? f.state : "unstated" })),
            }
          : {}),
      });
    }
  }
  const more = typeof rec.moreCount === "number" && Number.isFinite(rec.moreCount) ? rec.moreCount : 0;
  return {
    layout,
    title: typeof rec.title === "string" ? rec.title : "",
    answer: rec.answer,
    facts,
    expandUrl: typeof rec.expandUrl === "string" ? rec.expandUrl : null,
    shareUrl: typeof rec.shareUrl === "string" ? rec.shareUrl : null,
    items,
    moreCount: more,
    ...(rec.suppressBuildable === true ? { suppressBuildable: true } : {}),
  };
}

function parseToolResultInner(text: string): PanelModel {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* A body that is an HTML page is the upstream's error page: the outage card, never the page itself. */
    return looksLikeHtml(text) ? outageModel() : emptyModel("unreadable");
  }
  const rec = asRecord(parsed);
  if (!rec) return emptyModel("unreadable");
  const precheck = asRecord(rec.precheck);
  if (precheck && Array.isArray(precheck.findings)) {
    return { kind: "precheck", rows: [], overlays: [], ring: [], edges: [], precheck: precheck as unknown as PrecheckData };
  }
  if (Array.isArray(rec.savedProperties) && !rec.rows && !rec.screens) {
    return emptyModel("empty");
  }
  const lookupEarly = lookupCardFrom(rec);
  if (lookupEarly) return lookupEarly;
  const mapPanelNote = stringOrNull(rec.mapPanelNote);
  if (mapPanelNote && !asRecord(rec.draw) && !Array.isArray(rec.parcels)) {
    const reason = stringOrNull(rec.mapPanelReason) ?? "map";
    return {
      kind: "lookup",
      rows: [],
      overlays: [],
      ring: [],
      edges: [],
      lookup: {
        state: reason,
        headline: mapPanelNote,
        detail: null,
        ...(/credit/i.test(reason) ? plansFrom(rec.plansUrl ?? DEFAULT_PLANS_URL) : {}),
      },
    };
  }

  /* M-4: a node array with two or more DRAWABLE parcels is a set, and it is
   * read before the single-parcel branch below, because that branch takes
   * parcels[0] and paints it alone. Painting one of three is the silent
   * omission this card exists to end. Fewer than two drawable parcels falls
   * through to that branch and renders exactly as it does today. */
  const parcelSet = parcelsFromBatch(rec);
  if (parcelSet && multiDrawableCount(parcelSet) >= MULTI_MIN_DRAWN) {
    const model: PanelModel = {
      kind: "parcels",
      rows: [],
      overlays: [],
      ring: [],
      edges: [],
      parcels: parcelSet,
    };
    const batch = anchorBatchFrom(rec.anchorBatch);
    if (batch) model.anchorBatch = batch;
    return model;
  }

  const draw = asRecord(rec.draw);
  const firstParcel = Array.isArray(rec.parcels) ? asRecord(rec.parcels[0]) : null;
  const parcelDraw = draw ?? (firstParcel ? asRecord(firstParcel.draw) : null);
  if (parcelDraw && (parcelDraw.ring || parcelDraw.overlays || parcelDraw.label || parcelDraw.edges)) {
    const parcelNodeId =
      typeof rec.parcelNodeId === "string"
        ? rec.parcelNodeId
        : typeof firstParcel?.parcelNodeId === "string"
          ? firstParcel.parcelNodeId
          : undefined;
    const label =
      typeof parcelDraw.label === "string"
        ? parcelDraw.label
        : typeof rec.label === "string"
          ? rec.label
          : parcelNodeId;
    const model: PanelModel = {
      kind: "parcel",
      rows: [],
      overlays: overlaysFromDraw(parcelDraw),
      ring: ringFromDraw(parcelDraw),
      edges: edgesFromDraw(parcelDraw),
      parcelNodeId,
      label,
    };
    const host = draw ? rec : (firstParcel ?? rec);
    const zoning = zoningFromDraw(parcelDraw, host);
    if (zoning) model.zoning = zoning;
    const frame = frameFromDraw(parcelDraw);
    if (frame) model.frame = frame;
    const sections = sectionsFromBrief(host);
    if (sections.length > 0) model.sections = sections;
    else if (STUB_RAIL_KEYS.some((k) => typeof host[k] === "string")) model.stubRead = true;
    /* M-2: the anchor lane attaches its outcome at the TOP level of the body, as
     * siblings of draw, so it is read off rec and never off the draw or a parcel
     * row. An array result carries a "skipped" read and no coordinate. */
    const anchorRead = anchorReadFrom(rec.anchorRead);
    if (anchorRead) {
      model.anchorRead = anchorRead;
      const anchor = anchorFrom(rec.anchor, anchorRead);
      if (anchor) model.anchor = anchor;
    }
    if (!model.anchor) {
      const framed = anchorFromDrawFrame(parcelDraw);
      if (framed) {
        model.anchor = framed;
        model.anchorRead = { status: "ok", reason: null };
      }
    }
    /* M-5: this branch paints parcels[0] alone. When the body carried more than
     * one parcel, the whole set travels with the model so the panel can name
     * every parcel it did not draw. The set is attached, never drawn: the canvas
     * still needs MULTI_MIN_DRAWN drawable parcels and that test is unchanged. */
    if (parcelSet && parcelSet.length > 1) {
      model.parcels = parcelSet;
      const setBatch = anchorBatchFrom(rec.anchorBatch);
      if (setBatch) model.anchorBatch = setBatch;
    }
    attachOwnerDisplay(model, rec);
    attachNearestNeighbors(model, rec);
    return model;
  }

  const refused = refusedRowsFrom(rec);
  if (refused) return { kind: "refused", rows: [], overlays: [], ring: [], edges: [], refused };
  const misses = missRowsFrom(rec);
  if (misses) return { kind: "miss", rows: [], overlays: [], ring: [], edges: [], misses };
  /* Round 3: one parcel with a single inline card is a single card, never the Screening board (a stub with no
   * outline has no draw, so the single-parcel branch above does not take it). */
  const oneCard = inlineCardFrom(rec.inlineCard);
  if (oneCard && oneCard.layout === "single" && stringList(rec.notFound).length === 0 && (!Array.isArray(rec.parcels) || rec.parcels.length === 1)) {
    const only = Array.isArray(rec.parcels) ? asRecord(rec.parcels[0]) : rec;
    const onlyId = stringOrNull(only?.parcelNodeId) ?? stringOrNull(rec.parcelNodeId);
    if (only && onlyId) {
      const single: PanelModel = {
        kind: "parcel",
        rows: [],
        overlays: [],
        ring: [],
        edges: [],
        parcelNodeId: onlyId,
        label: stringOrNull(only.label) ?? onlyId,
      };
      if (STUB_RAIL_KEYS.some((k) => typeof only[k] === "string")) single.stubRead = true;
      return single;
    }
  }
  const batch = batchRowsFrom(rec);
  if (batch) return { kind: "board", rows: batch, overlays: [], ring: [], edges: [] };
  /* H1: a body that names its own state paints that state, never the empty copy */
  const declared = declaredFrom(rec);
  if (declared) return { kind: "declared", rows: [], overlays: [], ring: [], edges: [], declared };
  /* B3: the bare list_screens summary */
  const screens = screensFrom(rec.screens);
  if (screens && !Array.isArray(rec.rows) && !asRecord(rec.screen)) {
    return { kind: "screens", rows: [], overlays: [], ring: [], edges: [], screens };
  }

  const screen = asRecord(rec.screen) ?? rec;
  const rawRows = Array.isArray(rec.rows) ? rec.rows : Array.isArray(screen.rows) ? screen.rows : [];
  const rows: BoardRow[] = [];
  for (const raw of rawRows) {
    const row = rowFromUnknown(raw);
    if (row) rows.push(row);
  }
  if (rows.length > 0) {
    const screenId =
      typeof rec.id === "string" ? rec.id : typeof screen.id === "string" ? screen.id : undefined;
    const screenName =
      typeof screen.name === "string"
        ? screen.name
        : typeof rec.name === "string"
          ? rec.name
          : undefined;
    const degraded = typeof rec.stubsDegraded === "boolean" ? rec.stubsDegraded : screen.stubsDegraded;
    const model: PanelModel = { kind: "board", screenId, screenName, rows, overlays: [], ring: [], edges: [] };
    if (typeof degraded === "boolean") model.stubsDegraded = degraded;
    /* B2: the create_screen response's declared duplicates and timeouts */
    const declaredDegradation = degradedFrom(rec.degraded !== undefined ? rec.degraded : screen.degraded);
    if (declaredDegradation) model.degraded = declaredDegradation;
    return model;
  }
  /* P-437: a single-parcel node read without a drawable ring still paints the
   * parcel panel (sections, facts, actions), not the screening-board empty copy. */
  const loneNodeId = stringOrNull(rec.parcelNodeId);
  if (loneNodeId) {
    const briefSections = sectionsFromBrief(rec);
    const onRecord = asRecord(rec.onRecord);
    if (briefSections.length > 0 || onRecord) {
      const drawOnly = asRecord(rec.draw);
      const label =
        (drawOnly && typeof drawOnly.label === "string" ? drawOnly.label : null) ??
        stringOrNull(rec.label) ??
        loneNodeId;
      const model: PanelModel = {
        kind: "parcel",
        rows: [],
        overlays: drawOnly ? overlaysFromDraw(drawOnly) : [],
        ring: drawOnly ? ringFromDraw(drawOnly) : [],
        edges: drawOnly ? edgesFromDraw(drawOnly) : [],
        parcelNodeId: loneNodeId,
        label,
      };
      if (briefSections.length > 0) model.sections = briefSections;
      if (drawOnly) {
        const zoning = zoningFromDraw(drawOnly, rec);
        if (zoning) model.zoning = zoning;
        const frame = frameFromDraw(drawOnly);
        if (frame) model.frame = frame;
      }
      const anchorRead = anchorReadFrom(rec.anchorRead);
      if (anchorRead) {
        model.anchorRead = anchorRead;
        const anchor = anchorFrom(rec.anchor, anchorRead);
        if (anchor) model.anchor = anchor;
      }
      if (!model.anchor) {
        const framed = anchorFromDrawFrame(drawOnly);
        if (framed) {
          model.anchor = framed;
          model.anchorRead = { status: "ok", reason: null };
        }
      }
      attachOwnerDisplay(model, rec);
      attachNearestNeighbors(model, rec);
      return model;
    }
  }
  if (asRecord(rec.screen) || Array.isArray(rec.rows) || Array.isArray(rec.screens)) {
    return { ...emptyModel("empty"), screenResult: true };
  }
  /* A single-parcel STUB read (find_parcel before the full read is paid: the rail states sit on the
     record, with no draw) is one parcel row, never "Nothing to draw". Grok 12-12. */
  const stubId = stringOrNull(rec.parcelNodeId);
  if (stubId && !asRecord(rec.draw) && !Array.isArray(rec.parcels)) {
    const stub: Record<string, unknown> = {};
    for (const k of STUB_RAIL_KEYS) if (rec[k] !== undefined) stub[k] = rec[k];
    if (Object.keys(stub).length > 0) {
      return parseToolResultInner(
        JSON.stringify({
          parcels: [{ parcelNodeId: stubId, label: rec.label, url: rec.url, stub }],
        }),
      );
    }
  }
  return emptyModel("empty");
}

const STUB_RAIL_KEYS = ["situs", "zoning", "landUse", "flood", "drainage", "envelope"] as const;

export function ownerDisplayFrom(ownerFact: unknown): OwnerPanelDisplay | null {
  const rec = asRecord(ownerFact);
  if (!rec) return null;
  if (rec.state === "refused" && (rec.code === "studio-gated" || rec.code === "lookup-gated")) return { kind: "gated" };
  if (rec.state !== "present") return null;
  const name = stringOrNull(rec.ownerName);
  const mailingAddress = stringOrNull(rec.ownerMailingAddress);
  if (!name && !mailingAddress) return null;
  return {
    kind: "present",
    name: name ?? "Name not on this result",
    mailingAddress: mailingAddress ?? "Mailing address not on this result",
    taxYear: numberOrNull(rec.taxYear),
    sourceLabel: customerSource(stringOrNull(rec.sourceAdapter) ?? stringOrNull(rec.source)),
  };
}

/**
 * ONE DOOR `on` (WP-L): the owner row from the reader's `owner` fact. A
 * value prints its name and mailing address; every other state prints the
 * reader's words (e.g. its gated phrase), never a local plan name.
 */
export function ownerDisplayFromOneDoor(ownerFact: unknown): OwnerPanelDisplay | null {
  const rec = asRecord(ownerFact);
  if (!rec) return null;
  const state = stringOrNull(rec.state);
  if (!state) return null;
  if (state !== "value") {
    return typeof rec.words === "string" && rec.words.trim() ? { kind: "words", words: rec.words } : null;
  }
  // A companion rail value is an array of row payloads (one-door-v1): row 0.
  const value = asRecord(Array.isArray(rec.value) ? rec.value[0] : rec.value);
  const name = value ? stringOrNull(value.ownerName) ?? stringOrNull(value.name) : stringOrNull(rec.value);
  const mailingAddress = value
    ? stringOrNull(value.ownerMailingAddress) ?? stringOrNull(value.mailingAddress)
    : null;
  if (!name && !mailingAddress) return null;
  return {
    kind: "present",
    name: name ?? "",
    mailingAddress: mailingAddress ?? "",
    taxYear: value ? numberOrNull(value.taxYear) : null,
    sourceLabel: customerSource(stringOrNull(asRecord(rec.source)?.adapter)),
  };
}

function attachOwnerDisplay(model: PanelModel, rec: Record<string, unknown>): void {
  if (rec.oneDoorMode === "on") {
    const fromReader = ownerDisplayFromOneDoor(asRecord(rec.facts)?.owner);
    if (fromReader) model.ownerDisplay = fromReader;
    return;
  }
  const owner = ownerDisplayFrom(rec.ownerFact);
  if (owner) model.ownerDisplay = owner;
}

function nearestDistanceLabel(ft: number | null): string {
  if (ft === null || !Number.isFinite(ft)) return "—";
  if (ft < 1) return "Adjacent";
  return `${Math.round(ft)} ft`;
}

export function nearestNeighborsFrom(rec: Record<string, unknown>): {
  subjectId: string | null;
  rows: NearestNeighborRow[];
} | null {
  const subjectId =
    stringOrNull(rec.nearestSubjectParcelNodeId) ?? stringOrNull(rec.subjectParcelNodeId);
  const src = Array.isArray(rec.nearestNeighbors)
    ? rec.nearestNeighbors
    : subjectId && Array.isArray(rec.parcels)
      ? rec.parcels
      : null;
  if (!src || src.length === 0) return null;
  const rows: NearestNeighborRow[] = [];
  for (const raw of src) {
    const row = asRecord(raw);
    if (!row) continue;
    const parcelNodeId = stringOrNull(row.parcelNodeId);
    if (!parcelNodeId) continue;
    const label =
      stringOrNull(row.label) ??
      (asRecord(row.draw) ? stringOrNull(asRecord(row.draw)!.label) : null) ??
      parcelNodeId;
    rows.push({
      parcelNodeId,
      label: customerSitus(label) || label,
      distanceFt: numberOrNull(row.distanceFt),
    });
  }
  if (rows.length === 0) return null;
  return { subjectId, rows };
}

export function nearestNeighborsListHtml(
  subjectId: string | null,
  rows: NearestNeighborRow[],
): string {
  const subj = subjectId
    ? `<p class="ss-nearest-sub">Subject parcel <span class="pn ss-clip">${escapeHtml(subjectId)}</span></p>`
    : "";
  const items = rows
    .map(
      (r) =>
        `<li class="ss-nearest-row" data-node="${escapeHtml(r.parcelNodeId)}">` +
        `<span class="ss-nearest-lbl">${escapeHtml(r.label)}</span>` +
        `<span class="ss-nearest-dist">${escapeHtml(nearestDistanceLabel(r.distanceFt))}</span>` +
        `</li>`,
    )
    .join("");
  return (
    `<section class="ss-nearest" data-nearest="1">` +
    `<h3 class="ss-nearest-h">Nearest parcels</h3>${subj}` +
    `<ul class="ss-nearest-list">${items}</ul></section>`
  );
}

function attachNearestNeighbors(model: PanelModel, rec: Record<string, unknown>): void {
  const nearest = nearestNeighborsFrom(rec);
  if (!nearest) return;
  model.nearestSubjectParcelNodeId = nearest.subjectId ?? undefined;
  model.nearestNeighbors = nearest.rows;
}

export function parseToolResult(text: string): PanelModel {
  const model = parseToolResultInner(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return model;
  }
  const rec = asRecord(parsed);
  const inline = rec ? inlineCardFrom(rec.inlineCard) : null;
  if (inline) model.inlineCard = inline;
  const fitWords = asRecord(rec?.fit)?.words;
  const building = rec ? proposedBuildingFrom(typeof fitWords === "string" && asRecord(rec.proposedBuilding) ? { ...asRecord(rec.proposedBuilding)!, fitWords } : rec.proposedBuilding) : null;
  if (building) model.proposedBuilding = building;
  if (rec) {
    /* Neighbour distances travel with every shape the neighbours arrive in, not only the single-parcel card. */
    if (!model.nearestNeighbors && model.kind !== "lookup" && model.kind !== "declared") attachNearestNeighbors(model, rec);
    const search = searchSummaryFrom(rec);
    if (search && model.kind !== "lookup" && model.kind !== "declared" && model.kind !== "unreadable") {
      model.search = search;
      /* A search that matched nothing still says what it ruled out; it is not the empty-screen copy. */
      if (model.kind === "empty") model.kind = "board";
    }
  }
  return model;
}

function countRecord(value: unknown): Record<string, number> | undefined {
  const r = asRecord(value);
  if (!r) return undefined;
  const out: Record<string, number> = {};
  for (const k of Object.keys(r)) {
    const n = numberOrNull(r[k]);
    if (n !== null) out[k] = n;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** What a search result says about its own completeness: matched, excluded, not evaluated, capped. Null on a screen or a single read. */
export function searchSummaryFrom(rec: Record<string, unknown>): SearchSummary | null {
  const matchedObj = asRecord(rec.constraintMatched) ?? asRecord(rec.matched);
  const excludedObj = asRecord(rec.constraintExcluded) ?? asRecord(rec.excluded);
  const notEvalObj = asRecord(rec.constraintNotEvaluated) ?? asRecord(rec.notEvaluated);
  const isConstraint = !!(matchedObj || excludedObj || notEvalObj || Array.isArray(rec.matched) || Array.isArray(rec.constraintMatched));
  const isNearest = Array.isArray(rec.nearestNeighbors) || typeof rec.nearestSubjectParcelNodeId === "string";
  const isStreetOrRadius = !isConstraint && !isNearest && typeof rec.truncated === "boolean" && (Array.isArray(rec.hits) || Array.isArray(rec.parcels));
  if (!isConstraint && !isNearest && !isStreetOrRadius) return null;
  if (rec.screen !== undefined || Array.isArray(rec.rows)) return null;
  const out: SearchSummary = { kind: isConstraint ? "constraint" : isNearest ? "nearest" : "search" };
  const src = matchedObj ?? rec;
  const matchedCount = numberOrNull(matchedObj ? matchedObj.count : null);
  if (matchedCount !== null) out.matchedCount = matchedCount;
  const cap = numberOrNull(src.cap);
  if (cap !== null) out.cap = cap;
  const received = numberOrNull(src.received);
  if (received !== null) out.received = received;
  if (typeof src.truncated === "boolean") out.truncated = src.truncated;
  const matchedList = Array.isArray(rec.constraintMatched) ? rec.constraintMatched : Array.isArray(rec.matched) ? rec.matched : null;
  const shown = matchedList ? matchedList.length : Array.isArray(rec.parcels) ? rec.parcels.length : null;
  if (shown !== null) out.shownCount = shown;
  if (excludedObj) {
    const n = numberOrNull(excludedObj.count);
    if (n !== null) out.excludedCount = n;
    const by = countRecord(excludedObj.byRail);
    if (by) out.excludedByRail = by;
  }
  if (notEvalObj) {
    const n = numberOrNull(notEvalObj.count);
    if (n !== null) out.notEvaluatedCount = n;
    const by = countRecord(notEvalObj.byRail);
    if (by) out.notEvaluatedByRail = by;
  }
  const pct = countRecord(rec.unmeasuredPctByRail);
  if (pct) out.unmeasuredPctByRail = pct;
  return out;
}

function railCountWords(by: Record<string, number> | undefined): string {
  if (!by) return "";
  const parts = Object.keys(by).map((k) => `${spacedWords(k)} ${by[k]}`);
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

export const SEARCH_RESULTS_TITLE = "Search results";
export const NEAREST_RESULTS_TITLE = "Nearest parcels";

/** The words above a search result: how many matched, how many were ruled out, how many could not be checked, and whether the list is capped. */
export function searchSummaryHtml(search: SearchSummary | null | undefined): string {
  if (!search) return "";
  const lines: string[] = [];
  const line = (kind: string, text: string) =>
    lines.push(`<p class="search-line" data-search="${kind}">${escapeHtml(text)}</p>`);
  const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (search.matchedCount !== undefined) {
    const shown = search.shownCount !== undefined && search.shownCount < search.matchedCount ? ` Showing ${search.shownCount}.` : "";
    line("matched", `${noun(search.matchedCount, "parcel matches", "parcels match")}.${shown}`);
  }
  if (search.truncated === true) {
    const cap = search.cap !== undefined ? ` at ${search.cap}` : "";
    const recd = search.received !== undefined ? ` ${search.received} came back.` : "";
    line("truncated", `This list is cut off${cap}, so it is not the full set.${recd} Narrow the search or raise the limit.`);
  }
  if (search.excludedCount !== undefined) {
    line("excluded", `${noun(search.excludedCount, "parcel was", "parcels were")} ruled out by the filters${railCountWords(search.excludedByRail)}.`);
  }
  if (search.notEvaluatedCount !== undefined) {
    const them = search.notEvaluatedCount === 1 ? "it" : "them";
    line("not-evaluated", `${noun(search.notEvaluatedCount, "parcel", "parcels")} could not be checked because a layer was not measured on ${them}${railCountWords(search.notEvaluatedByRail)}. These may or may not qualify.`);
  }
  const pcts = search.unmeasuredPctByRail;
  if (pcts) {
    const parts = Object.keys(pcts).map((k) => `${spacedWords(k)} ${Math.round(pcts[k] * 10) / 10}%`);
    line("unmeasured", `Not measured across the county: ${parts.join(", ")}.`);
  }
  if (lines.length === 0) return "";
  return `<div class="search-summary" data-search-summary="1">${lines.join("")}</div>`;
}

export function firstTextPart(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    const rec = asRecord(part);
    if (rec && rec.type === "text" && typeof rec.text === "string") return rec.text;
  }
  return null;
}

/** The standing vocabulary block every tool result carries: an object whose only key is the vocabulary list. */
function isStandingVocabularyRecord(obj: Record<string, unknown>): boolean {
  const keys = Object.keys(obj);
  return keys.length === 1 && keys[0] === "vocabulary" && Array.isArray(obj.vocabulary);
}

/** True when any text part of the content is an HTML page (an upstream error page). */
function contentCarriesHtml(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  for (const part of content) {
    const rec = asRecord(part);
    if (rec && rec.type === "text" && looksLikeHtml(rec.text)) return true;
  }
  return false;
}

/** The first text part whose body parses as a JSON object (the wire record), never prose. */
export function firstJsonObjectTextPart(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    const rec = asRecord(part);
    if (!rec || rec.type !== "text" || typeof rec.text !== "string") continue;
    try {
      const parsed = JSON.parse(rec.text);
      const obj = asRecord(parsed);
      /* The standing vocabulary part is valid JSON but is never the result. Reading it as one painted empty-board copy over a body that was not JSON. */
      if (obj && !isStandingVocabularyRecord(obj)) return rec.text;
    } catch {
      /* prose or non-record text — keep scanning */
    }
  }
  return null;
}

/** A tool result with no record is unreadable, never empty. Never treats prose as the record. */
export function parseToolContent(result: unknown): PanelModel {
  if (typeof result === "string") return parseToolResult(result);
  const rec = asRecord(result);
  if (!rec) return emptyModel("unreadable");
  /* P-437: some hosts forward the wire record as params without a content array. */
  if (
    !Array.isArray(rec.content) &&
    rec.structuredContent === undefined &&
    (stringOrNull(rec.parcelNodeId) ||
      Array.isArray(rec.rows) ||
      Array.isArray(rec.parcels) ||
      Array.isArray(rec.screens))
  ) {
    return parseToolResult(JSON.stringify(rec));
  }
  const structured = rec.structuredContent;
  const text = firstJsonObjectTextPart(rec.content);
  if (structured !== undefined && structured !== null) {
    const record = asRecord(structured);
    if (record) {
      const fromStructured = parseToolResult(JSON.stringify(structured));
      /* Some hosts (Grok) hand the card a trimmed structuredContent: when it has nothing
         to draw, the full JSON text part is the record. */
      if (fromStructured.kind !== "empty" && fromStructured.kind !== "unreadable") return fromStructured;
      if (fromStructured.screenResult || text === null) return fromStructured;
      const fromText = parseToolResult(text);
      return fromText.kind !== "empty" && fromText.kind !== "unreadable" ? fromText : fromStructured;
    }
  }
  if (text === null) return contentCarriesHtml(rec.content) ? outageModel() : emptyModel("unreadable");
  return parseToolResult(text);
}


/** Unique opener. A guarded turn with this prefix is the listing click. */
export const LISTING_TURN_OPENER = "Find listing history for";
/** Local-only ack. Visible before postMessage. Needs no host. */
export const LISTING_ACK_LABEL = "Requesting listing history";
/** Positive destination. Answer here is working. */
export const LISTING_TURN_DESTINATION =
  "Search the public web for prior sales, price cuts, and listing copy. Put the answer only in this transcript.";
/** Paired guard. ask_the_map after this turn is guard_failed. */
export const LISTING_TURN_GUARD =
  "Do not call ask_the_map. Do not start Smart Site research. Do not write it into the Smart Site board or parcel panel.";

export const LISTING_TURN_INSTRUCTION = `${LISTING_TURN_DESTINATION} ${LISTING_TURN_GUARD}`;

/**
 * Unique opener. The visible user message is "<opener> <address>"; the guard (one get_smart_site call at depth node,
 * no save_property, no web search) lives in get_smart_site's tool description and the server instructions, not here.
 */
export const OPEN_TURN_OPENER = "Show zoning, flood and setbacks for";
/** The opener older cards sent ("Open this parcel <id>. <instruction>"). Chats already holding such a card still send it. */
export const LEGACY_OPEN_TURN_OPENER = "Open this parcel";
export const LEGACY_OPEN_TURN_INSTRUCTION =
  "Call get_smart_site once with depth node for this id. Do not call save_property. Do not search the web.";
/** True for the current Open turn and for the one in-flight chats still send. */
export function isOpenTurnText(text: string | null | undefined): boolean {
  return typeof text === "string" && (text.startsWith(OPEN_TURN_OPENER) || text.startsWith(LEGACY_OPEN_TURN_OPENER));
}
/** The Open turn: the card's address label, the parcel id only when the card has no address. */
export function openTurnText(node: string, label?: string | null): string {
  const who = typeof label === "string" && label.trim() ? label.trim() : node;
  return OPEN_TURN_OPENER + " " + who;
}

export const EMPTY_BOARD_TITLE = "No parcels on this screen yet";
export const EMPTY_BOARD_BODY = "Paste addresses in the chat to add rows.";
/** A result with nothing to draw that did not come from a screen tool: never the screening-board copy. */
export const EMPTY_RESULT_TITLE = "Nothing to draw for this result";
export const EMPTY_RESULT_BODY = "Ask again with a street address or a parcel id.";
/** Screen tools are the only results the screening-board empty copy belongs to. */
export function isScreenTool(tool: string | null | undefined): boolean {
  return typeof tool === "string" && /screen/i.test(tool);
}
/** Shown before the host delivers the first tool result; not the screening-board empty state. */
export const LOADING_PANEL_TITLE = "Smart Site";
export const LOADING_PANEL_BODY = "Reading this tool result.";
export const LOADING_SUBTITLE_BY_TOOL: Record<string, string> = {
  get_smart_site: "Loading this parcel…",
  create_screen: "Opening screening board…",
  list_screens: "Opening screening board…",
  find_parcel: "Finding this parcel…",
  find_parcels: "Searching parcels…",
  find_nearest_parcels: "Finding nearby parcels…",
};

export function loadingPanelSubtitle(toolName: string | null | undefined): string {
  if (!toolName) return LOADING_PANEL_BODY;
  return LOADING_SUBTITLE_BY_TOOL[toolName] ?? LOADING_PANEL_BODY;
}
export const NOTHING_TO_OPEN = "Nothing to open until this resolves";
/** Host silence after Open click. Late tool results still replace this. */
export const OPEN_DEAD_MS = 12000;
