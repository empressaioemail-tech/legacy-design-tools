/**
 * Property card v2: the wire contract between the server tools and the card (src/card-v2/).
 * Flag SMARTSITE_PROPERTY_CARD_V2. Types only; no imports, so the card can import it.
 */

export type CardV2StudyKind = "siteplan" | "feasibility" | "flood";

export type CardV2StudyState = "not_started" | "preparing" | "ready" | "failed" | "unknown";

export type CardV2Study = {
  kind: CardV2StudyKind;
  label: string;
  state: CardV2StudyState;
  /** True when running it would use the account's credits. No amount travels to the card or the model (Nick 12-12). */
  usesCredits: boolean;
  readyAt: string | null;
  /** Flood only, when ready: the study's own headline figures, two or three lines. */
  headline?: string;
};

export type CardV2FactState = "ok" | "not_on_record" | "not_available_yet";

export type CardV2FactGroup = {
  group: string;
  rows: Array<{ label: string; value: string | null; state: CardV2FactState }>;
};

export type CardV2Outline =
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] };

/** One FEMA flood area around the lot, cut to the map's box. floodway and high are the 1% annual chance (SFHA); moderate is the shaded 0.2%. */
export type CardV2FloodArea = {
  kind: "floodway" | "high" | "moderate";
  zone: string;
  geometry: { type: "Polygon"; coordinates: number[][][] } | { type: "MultiPolygon"; coordinates: number[][][][] };
};

/** structuredContent of open_property. */
export type CardV2Payload = {
  v: 2;
  parcel: {
    id: string;
    address: string | null;
    city: string | null;
    county: string | null;
    acres: number | null;
    zoning: string | null;
    /** [lon, lat]; null when the free lookup carried no coordinate (never 0,0). */
    center: [number, number] | null;
    /** [west, south, east, north]; null with no outline and no center. */
    bbox: [number, number, number, number] | null;
    outline: CardV2Outline | null;
  };
  flood: { zone: string | null; readAt: "point" | "area" | null; share: number | null };
  summary: string;
  facts: CardV2FactGroup[];
  studies: CardV2Study[];
  map: {
    tiles: { aerial: string; parcels: string | null; flood: string | null };
    attribution: string;
    /** FEMA flood areas around the lot (empty when none are mapped or the read did not finish). */
    floodAreas?: CardV2FloodArea[];
  };
  account: { signedIn: boolean; canRun: boolean; creditsUrl: string | null };
  preview: boolean;
  /** The link the Share sheet gives (no account needed): the free public card, or on a share-key page that same link. */
  shareUrl?: string | null;
  /** A share-key card that carries the flood study's overlay on the 3D view. */
  studyShared?: boolean;
  /** Where the card is open. "chat" (an AI app) offers to save or share the files through Naevus, which the AI does. */
  channel?: "chat" | "web" | "public" | "envelope";
  /** A public card framed by Smart Site's own parcel page (/card/p?in=page): the lot bar shows, a study tap asks to
   * sign in (account.creditsUrl carries the sign-in link), and the facts stay off the card (the page lists them). */
  hostPage?: boolean;
  /** A share-key card page (never inside an envelope). Only read with hostPage. */
  link?: CardV2Link;
  /** "Get permit-ready plans", on the public lot card and a shared one. Only read with hostPage. */
  permitPlansUrl?: string;
  /** Open on the 3D view instead of the map. Set only by a host that asks (?view=3d on a card page, or the web app). */
  startView?: "3d";
  /** "none": no AI acts for the person, so the card offers the sample houses. Set by /card/p?in=page and the web app. */
  ai?: "none";
  /** Set only by GET /card/browse (the shared-map card): the lot was opened from "find a lot", which "All lots" goes back to. */
  browse?: CardV2Browse;
  /** ?gestures=page on a card page (/card/browse, /card/p): the card is the page's main viewer, so inline gestures are full
   * screen's (a plain wheel zooms, one finger pans). Read by the shared-map card only; unset is the chat's rule. */
  gestures?: "page";
};

/** Find a lot (GET /card/browse, SMARTSITE_CARD_SHARED_MAP only): the starting view and who may drive the card. */
export type CardV2Browse = {
  /** [lon, lat] */
  center: [number, number];
  zoom: number;
  /** The parent origins whose smartsite:open the card takes and that it tells smartsite:lot: the frame-ancestors list. */
  origins: string[];
};

/** The card on GET /card/browse with no lot chosen yet: the map only. */
export type CardV2BrowsePayload = {
  v: 2;
  view: "browse";
  browse: CardV2Browse;
  map: { tiles: { aerial: string; parcels: string | null; flood: null }; attribution: string };
  channel: "public";
  gestures?: "page";
};

export type CardV2Link = {
  /** The PDF of each study the key carries; those studies are ready, the others ask to sign in. */
  pdf: Partial<Record<CardV2StudyKind, string>>;
  /** "See what you can build here": the same sign-in link the parcel page uses. */
  buildUrl: string;
};

/** structuredContent of property_details {parcelId}. */
export type CardV2Details = {
  parcelId: string;
  state: "ok" | "credit_required" | "failed";
  facts: CardV2FactGroup[];
  acres?: number | null;
  message?: string;
  creditsUrl?: string | null;
};

/** structuredContent of run_study {parcelId, kind}. */
export type CardV2RunStudy = CardV2Study & {
  parcelId: string;
  message?: string;
  creditsUrl?: string | null;
};

/** structuredContent of study_status {parcelId}. */
export type CardV2StudyStatus = { parcelId: string; studies: CardV2Study[] };

/**
 * structuredContent of get_report {parcelId, kind, offset?} when the PDF can be served. offset, total and next are
 * BYTE positions in the PDF. Every chunk but the last is a multiple of 3 bytes, so the base64 strings can be
 * concatenated in order, or decoded one by one.
 */
export type CardV2ReportChunk = {
  parcelId: string;
  kind: CardV2StudyKind;
  mime: "application/pdf";
  base64: string;
  offset: number;
  total: number;
  next: number | null;
  fileName: string;
  /** Signed link for "Open in new tab"; null when links are not configured. */
  url: string | null;
  /** SHA-256 (hex) of the whole PDF, for whoever imports it from url. */
  expectedSha256?: string;
};

/** get_report when there is no file to send. */
export type CardV2ReportState = {
  parcelId: string;
  kind: CardV2StudyKind;
  state: CardV2StudyState;
  message: string;
};

/** The multi-property list (create_screen, list_screens, find_parcels, find_nearest_parcels, compare_parcels): `structuredContent.listCard`. */
export type CardV2ListFlood = { text: string; warn: boolean };

export type CardV2ListFact = "zoning" | "flood" | "lot";

export type CardV2ListRow =
  | {
      kind: "property";
      parcelId: string;
      /** As the record writes it; the card puts it in title case. */
      address: string | null;
      city: string | null;
      county: string | null;
      /** The district, "County does not zone", or null. */
      zoning: string | null;
      flood: CardV2ListFlood | null;
      acres: number | null;
      outline: CardV2Outline | null;
      /** Facts that were not read: an empty one says "Not available yet", any other empty one "Not on record". */
      unread: CardV2ListFact[];
    }
  | { kind: "not_found"; query: string }
  | { kind: "choose"; query: string; candidates: Array<{ parcelId: string; label: string }> };

export type CardV2List = {
  v: 2;
  view: "list";
  title: string;
  rows: CardV2ListRow[];
  /** list_screens with no screen: the saved lists, instead of rows. */
  lists: Array<{ screenId: string; name: string; count: number | null }> | null;
  /** A refusal or credit line, shown in place of rows. */
  note: { message: string; url: string | null; button: string | null } | null;
  tiles: { aerial: string };
};
