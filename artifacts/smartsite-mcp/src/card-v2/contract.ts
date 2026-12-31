/**
 * Card v2: the shapes the card reads from the server (open_property, property_details, run_study, study_status,
 * get_report; the server's types are in ../property-card-v2-contract.ts) and the tolerant parsing of them. Pure: no DOM.
 */
import { parsePlanView, type PlanView } from "./plan.js";

export type StudyKind = "siteplan" | "feasibility" | "flood";
export type StudyState = "not_started" | "preparing" | "ready" | "failed" | "unknown";
export const STUDY_KINDS: readonly StudyKind[] = ["siteplan", "feasibility", "flood"];
export const STUDY_NAMES: Record<StudyKind, string> = {
  siteplan: "Site plan",
  feasibility: "Feasibility",
  flood: "Flood and drainage",
};

export type FactRow = { label: string; value: string | null; state: "ok" | "not_on_record" | "not_available_yet" };
export type FactGroup = { group: string; rows: FactRow[] };
export type Study = { kind: StudyKind; label: string; state: StudyState; usesCredits: boolean; readyAt: string | null };

export type PropertyModel = {
  parcel: {
    id: string;
    address: string;
    city: string;
    county: string;
    acres: number | null;
    zoning: string | null;
    /** null when the lookup carried no coordinate: the card then has no map. */
    center: [number, number] | null;
    bbox: [number, number, number, number] | null;
    outline: unknown;
  };
  flood: { zone: string | null; readAt: "point" | "area" | null };
  summary: string;
  facts: FactGroup[];
  studies: Record<StudyKind, Study>;
  tiles: { aerial: string | null; parcels: string | null; flood: string | null };
  /** FEMA flood areas around the lot, drawn under the outline. */
  floodAreas: FloodArea[];
  attribution: string;
  account: { signedIn: boolean; canRun: boolean; creditsUrl: string | null };
  /** The free public card for this property: the link anyone can share. */
  shareUrl: string | null;
  /** "chat": an AI app, which can save and share files through Naevus. */
  channel: "chat" | "web" | "public" | "envelope";
  /** Framed by Smart Site's own public parcel page. Only ever true on the "public" channel. */
  hostPage: boolean;
  /** A share-key card carrying the flood study's overlay. */
  studyShared: boolean;
  /** A share-key card page: the carried study's PDF and the sign-in button. Null everywhere else. */
  link: { pdf: Partial<Record<StudyKind, string>>; buildUrl: string } | null;
  /** "Get permit-ready plans": Smart Site's own lot card and shared links only. Null hides it. */
  permitPlansUrl: string | null;
  preview: boolean;
  /** The host asked for the 3D view first. */
  startIn3d: boolean;
  /** The host has no AI: the card offers the sample houses. */
  noAi: boolean;
  /** place_my_plan: the plan on the lot. Null on a plain property card. */
  plan: PlanView | null;
};

type Rec = Record<string, unknown>;
export function rec(v: unknown): Rec | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
}
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** https only, plus http on this machine for the server's local preview. */
export function httpsUrl(v: unknown): string | null {
  return typeof v === "string" && /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(?=[:/]))[^\s"'<>]+$/i.test(v) ? v : null;
}

export function parseFacts(v: unknown): FactGroup[] {
  if (!Array.isArray(v)) return [];
  const out: FactGroup[] = [];
  for (const g of v) {
    const r = rec(g);
    const name = r && str(r.group);
    if (!r || !name || !Array.isArray(r.rows) || /owner/i.test(name)) continue;
    const rows: FactRow[] = [];
    for (const item of r.rows) {
      const row = rec(item);
      const label = row && str(row.label);
      // The card never shows owner names, whatever it is sent.
      if (!row || !label || /owner/i.test(label)) continue;
      const value = typeof row.value === "number" ? String(row.value) : str(row.value);
      const state = row.state === "not_available_yet" ? "not_available_yet" : row.state === "not_on_record" || value === null ? "not_on_record" : "ok";
      rows.push({ label, value, state });
    }
    if (rows.length) out.push({ group: name, rows });
  }
  return out;
}

export function parseStudy(v: unknown): Study | null {
  const r = rec(v);
  if (!r) return null;
  const kind = STUDY_KINDS.find((k) => k === r.kind);
  if (!kind) return null;
  const states: StudyState[] = ["not_started", "preparing", "ready", "failed", "unknown"];
  return {
    kind,
    label: str(r.label) ?? STUDY_NAMES[kind],
    state: states.find((s) => s === r.state) ?? "unknown",
    usesCredits: r.usesCredits !== false,
    readyAt: str(r.readyAt),
  };
}

export function parseStudies(v: unknown): Study[] {
  return Array.isArray(v) ? v.map(parseStudy).filter((s): s is Study => s !== null) : [];
}

export type FloodArea = { kind: "floodway" | "high" | "moderate"; zone: string; geometry: unknown };
const FLOOD_KINDS = new Set(["floodway", "high", "moderate"]);
function parseFloodAreas(v: unknown): FloodArea[] {
  if (!Array.isArray(v)) return [];
  const out: FloodArea[] = [];
  for (const a of v) {
    const r = rec(a);
    const g = rec(r?.geometry);
    if (!r || !g || !FLOOD_KINDS.has(String(r.kind)) || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
    out.push({ kind: r.kind as FloodArea["kind"], zone: str(r.zone) ?? "", geometry: g });
  }
  return out;
}

function parseLink(v: unknown): PropertyModel["link"] {
  const r = rec(v);
  const buildUrl = httpsUrl(r?.buildUrl);
  if (!r || !buildUrl) return null;
  const pdf: Partial<Record<StudyKind, string>> = {};
  for (const kind of STUDY_KINDS) {
    const url = httpsUrl(rec(r.pdf)?.[kind]);
    if (url) pdf[kind] = url;
  }
  return { pdf, buildUrl };
}

export function parseProperty(sc: unknown): PropertyModel | null {
  const r = rec(sc);
  if (!r || r.v !== 2) return null;
  const p = rec(r.parcel);
  const id = p && str(p.id);
  if (!p || !id) return null;
  const nums = (v: unknown, n: number) => (Array.isArray(v) && v.length === n && v.every((x) => num(x) !== null) ? (v as number[]) : null);
  const center = nums(p.center, 2) as [number, number] | null;
  const bbox = nums(p.bbox, 4) as [number, number, number, number] | null;
  const studies = {} as Record<StudyKind, Study>;
  for (const kind of STUDY_KINDS) studies[kind] = { kind, label: STUDY_NAMES[kind], state: "unknown", usesCredits: true, readyAt: null };
  for (const s of parseStudies(r.studies)) studies[s.kind] = s;
  const flood = rec(r.flood) ?? {};
  const map = rec(r.map) ?? {};
  const tiles = rec(map.tiles) ?? {};
  const account = rec(r.account) ?? {};
  return {
    parcel: {
      id,
      address: str(p.address) ?? id,
      city: str(p.city) ?? "",
      county: str(p.county) ?? "",
      acres: num(p.acres),
      zoning: str(p.zoning),
      center,
      bbox: bbox ?? (center ? [center[0] - 0.0006, center[1] - 0.0005, center[0] + 0.0006, center[1] + 0.0005] : null),
      outline: p.outline ?? null,
    },
    // `share` is deliberately not read: the card never shows a percentage of the lot.
    flood: { zone: str(flood.zone), readAt: flood.readAt === "point" || flood.readAt === "area" ? flood.readAt : null },
    summary: str(r.summary) ?? "",
    facts: parseFacts(r.facts),
    studies,
    tiles: { aerial: httpsUrl(tiles.aerial), parcels: httpsUrl(tiles.parcels), flood: httpsUrl(tiles.flood) },
    floodAreas: parseFloodAreas(map.floodAreas),
    attribution: str(map.attribution) ?? "",
    account: { signedIn: account.signedIn === true, canRun: account.canRun === true, creditsUrl: httpsUrl(account.creditsUrl) },
    preview: r.preview === true,
    studyShared: r.studyShared === true,
    shareUrl: httpsUrl(r.shareUrl),
    channel: r.channel === "chat" || r.channel === "web" || r.channel === "envelope" ? r.channel : "public",
    hostPage: r.hostPage === true && r.channel === "public",
    link: r.hostPage === true && r.channel === "public" ? parseLink(r.link) : null,
    permitPlansUrl: r.hostPage === true && r.channel === "public" ? httpsUrl(r.permitPlansUrl) : null,
    startIn3d: r.startView === "3d",
    noAi: r.ai === "none",
    plan: parsePlanView(r.plan),
  };
}

/** A CallToolResult (or a bare object) to the object it carries: structuredContent first, else the first JSON text part. */
export function toolPayload(result: unknown): { data: Rec | null; isError: boolean } {
  const r = rec(result);
  if (!r) return { data: null, isError: true };
  const isError = r.isError === true;
  const sc = rec(r.structuredContent);
  if (sc) return { data: sc, isError };
  if (Array.isArray(r.content)) {
    for (const part of r.content) {
      const text = rec(part)?.text;
      if (typeof text !== "string") continue;
      try {
        const parsed = rec(JSON.parse(text));
        if (parsed) return { data: parsed, isError };
      } catch {
        /* not JSON; try the next part */
      }
    }
    return { data: null, isError };
  }
  return { data: r, isError };
}

export type CreditNotice = { message: string; button: string; url: string | null };
/**
 * The three ways the server says "no credit": status credit_required (the shared credit result), state
 * credit_required (property_details) and a creditsUrl on a run_study reply. One line and one button.
 */
export function creditNotice(data: Rec | null, fallbackUrl: string | null): CreditNotice | null {
  if (!data) return null;
  if (data.status !== "credit_required" && data.state !== "credit_required" && !httpsUrl(data.creditsUrl)) return null;
  // The server's line ends with the link; the button carries it instead.
  const message = str(data.message)?.replace(/\s*https?:\/\/\S+\s*$/, "");
  return {
    message: message || "Add credit to keep going.",
    button: str(data.button) ?? "Add credit",
    url: httpsUrl(data.creditsUrl) ?? fallbackUrl,
  };
}

export function street(address: string): string {
  return address.split(",")[0]!.trim();
}

/** The hosted pages' channels: public facts and the viewer only; no sign-in, studies or anything paid. */
export function viewOnly(channel: PropertyModel["channel"]): boolean {
  return channel === "public" || channel === "envelope";
}

/**
 * Which parts of the card show. Envelopes and bare card links are view only: no lot bar, the facts printed on the
 * card. On Smart Site's own parcel page the lot bar shows and the page, not the card, prints the facts.
 */
export function cardParts(m: Pick<PropertyModel, "channel" | "hostPage">): { lotBar: boolean; moreRow: boolean; factsList: boolean } {
  const viewer = viewOnly(m.channel);
  return { lotBar: !viewer || m.hostPage, moreRow: !viewer, factsList: viewer && !m.hostPage };
}

const KEEP_CAPS = new Set(["US", "FM", "RM", "CR", "SH", "IH", "TX", "N", "S", "E", "W", "NE", "NW", "SE", "SW", "PR"]);
/** "380 WOODLANDS DR" to "380 Woodlands Dr". A string with any lower-case letter is left as written. */
export function titleCase(s: string): string {
  if (/[a-z]/.test(s)) return s;
  return s.replace(/[A-Z0-9']+/g, (w) =>
    KEEP_CAPS.has(w) ? w : /^\d/.test(w) ? w.toLowerCase() : w.startsWith("MC") && w.length > 2 ? "Mc" + w[2] + w.slice(3).toLowerCase() : w[0] + w.slice(1).toLowerCase(),
  );
}

/** "street, city, state", e.g. "380 Woodlands Dr, Bastrop, TX": how a property is named to the person's AI. */
export function placeLabel(parcel: { id: string; address: string; city: string }): string {
  if (!parcel.address || parcel.address === parcel.id) return parcel.id;
  const parts = [street(parcel.address), parcel.city.trim()].filter(Boolean).map(titleCase);
  return [...parts, "TX"].join(", ");
}

export function dateLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" }).format(d);
}
