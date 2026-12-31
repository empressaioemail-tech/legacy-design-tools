/**
 * The multi-property list on card v2 (board "Smart Site multi-property card", approved 12-29). Shapes what a list tool
 * already returned into rows with words: zoning, flood zone, lot size and the lot's outline. It never charges. A row
 * the paid compare already read uses that read; every other row uses the free public parcel card (no sign-in, the page
 * any visitor sees), the same one find_parcel takes its acreage from.
 */
import { lotRing, readPublicCard, type PublicCard, type PublicCardRead } from "../card-host/public-card.js";
import { GROUND_TILE_URL_TEMPLATE } from "../card/panel-lib.js";
import { SMARTSITE_CREDITS_URL } from "../entitlement.js";
import type { CardV2List, CardV2ListFact, CardV2ListFlood, CardV2ListRow, CardV2Outline } from "../property-card-v2-contract.js";
import type { ToolResult } from "../tools-types.js";
import { STANDING_VOCAB_CONTENT_PART } from "../vocabulary.js";
import { anchorOf, countyOfId, fullFacts, outlineFromDraw } from "./shape.js";

export const LIST_CARD_TOOLS = ["create_screen", "list_screens", "find_parcels", "find_nearest_parcels", "compare_parcels"] as const;
export type ListCardTool = (typeof LIST_CARD_TOOLS)[number];

export const COUNTY_DOES_NOT_ZONE = "County does not zone";
/** Public card reads per list: past this a row's facts read "Not available yet" and Open still works. */
export const LIST_READ_CAP = 30;
const READ_CONCURRENCY = 6;
const READ_WAIT_MS = 6_000;

type Json = Record<string, unknown>;
const rec = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const PARCEL_ID = /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/* ---------- the words ---------- */

export function zoningWord(value: string | null): string | null {
  if (!value) return null;
  return /^(no zoning\b|does not apply: the county does not zone)/i.test(value) ? COUNTY_DOES_NOT_ZONE : value;
}

const RISKY_ZONE = /^(A|AE|AH|AO|AR|A99|V|VE)$/i;

/**
 * The record's flood words ("Zone X", "Mostly Zone X; 12% in a special flood hazard area (AE)", "Zone AE FLOODWAY") to
 * the row's: a risky zone that covers only part of the lot says so. No share of the lot is printed.
 */
export function floodWord(value: string | null): CardV2ListFlood | null {
  if (!value) return null;
  const lead = /Zone\s+([A-Z0-9]+)/i.exec(value)?.[1]?.toUpperCase();
  if (!lead) return { text: value, warn: /floodway/i.test(value) };
  const hazard = /special flood hazard area \(([^)]+)\)/i.exec(value)?.[1]?.split(",")[0]?.trim().toUpperCase() ?? null;
  const floodway = /floodway/i.test(value);
  const zone = RISKY_ZONE.test(lead) ? lead : (hazard ?? lead);
  const risky = floodway || RISKY_ZONE.test(zone);
  // "Mostly" / "Largest share" mean other zones lie on the lot too; a hazard named beside another lead zone is part of it.
  const part = RISKY_ZONE.test(zone) && (/^(mostly|largest share)\b/i.test(value) || zone !== lead);
  return { text: `Zone ${zone}${floodway ? " floodway" : ""}${part ? ", part of lot" : ""}`, warn: risky };
}

/* ---------- what the tool returned ---------- */

export type ListItem =
  | { kind: "parcel"; parcelId: string; label: string | null; full?: Json }
  | { kind: "not_found"; query: string }
  | { kind: "choose"; query: string; candidates: Array<{ parcelId: string; label: string }> };

export type ListSource = {
  title: string;
  items: ListItem[];
  lists: CardV2List["lists"];
  note: CardV2List["note"];
};

const TITLES: Record<ListCardTool, string> = {
  create_screen: "Your list",
  list_screens: "Your list",
  find_parcels: "Matching properties",
  find_nearest_parcels: "Nearby properties",
  compare_parcels: "Compare properties",
};

function screenItem(raw: unknown): ListItem | null {
  const row = rec(raw);
  const query = str(row.query);
  const id = str(row.parcelNodeId);
  if (row.resolution === "ambiguous") {
    const candidates = arr(row.candidates).flatMap((c) => {
      const parcelId = str(rec(c).parcelNodeId);
      return parcelId ? [{ parcelId, label: str(rec(c).label) ?? parcelId }] : [];
    });
    return query ? { kind: "choose", query, candidates: candidates.slice(0, 4) } : null;
  }
  if (id && row.resolution !== "unresolved") {
    const label = str(rec(row.stub).label) ?? str(row.label) ?? (query && !PARCEL_ID.test(query) ? query : null);
    return { kind: "parcel", parcelId: id, label };
  }
  return query ? { kind: "not_found", query } : null;
}

function parcelItem(raw: unknown): ListItem | null {
  const p = rec(raw);
  const id = str(p.parcelNodeId);
  if (!id) return null;
  const label = str(rec(p.draw).label) ?? str(p.situsAddress) ?? str(p.label);
  return { kind: "parcel", parcelId: id, label: label === id ? null : label, ...(p.brief ? { full: p } : {}) };
}

/** Null when the result is not a list at all (an upstream error): the card then keeps its plain "no card" line. */
export function listSource(tool: ListCardTool, data: Json, isError: boolean): ListSource | null {
  const base: ListSource = { title: TITLES[tool], items: [], lists: null, note: null };
  if (data.status === "credit_required") {
    const message = (str(data.message) ?? "Add credit to keep going.").replace(/\s*https?:\/\/\S+\s*$/, "");
    return { ...base, note: { message, url: SMARTSITE_CREDITS_URL, button: str(data.button) ?? "Add credit" } };
  }
  if (isError) return null;
  const screen = rec(data.screen);
  const rows = Array.isArray(screen.rows) ? screen.rows : Array.isArray(data.rows) ? data.rows : null;
  if (rows) {
    return { ...base, title: str(screen.name) ?? str(data.name) ?? base.title, items: rows.map(screenItem).filter((x): x is ListItem => x !== null) };
  }
  if (Array.isArray(data.screens)) {
    return {
      ...base,
      title: "Your lists",
      lists: data.screens.flatMap((s) => {
        const screenId = str(rec(s).id);
        const count = rec(s).rowCount;
        return screenId ? [{ screenId, name: str(rec(s).name) ?? "Untitled list", count: typeof count === "number" ? count : null }] : [];
      }),
    };
  }
  const matched = rec(data.matched);
  const parcels = [data.parcels, data.hits, data.nearestNeighbors, data.matched, matched.parcels].find(
    (l): l is unknown[] => Array.isArray(l) && l.length > 0,
  );
  const items = (parcels ?? []).map(parcelItem).filter((x): x is ListItem => x !== null);
  // compare: an id the record does not hold is a row too.
  for (const missing of arr(data.notFound)) {
    const id = str(missing) ?? str(rec(missing).parcelNodeId);
    if (id && !items.some((i) => i.kind === "parcel" && i.parcelId === id)) items.push({ kind: "not_found", query: id });
  }
  if (items.length === 0) {
    const message = str(data.reasonDisplayText) ?? str(data.missClassDisplayText);
    if (data.status === "refused" || data.status === "degraded") {
      return { ...base, note: { message: message ?? "That could not be listed.", url: null, button: null } };
    }
    if (!parcels && !Array.isArray(data.parcels) && !Array.isArray(data.matched) && !matched.parcels) return null;
  }
  return { ...base, items };
}

/* ---------- the rows ---------- */

function cityOf(address: string | null): string | null {
  const parts = (address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length >= 3 && /^TX\b/i.test(parts[parts.length - 1]!) ? parts[parts.length - 2]! : null;
}

function ringOutline(outline: CardV2Outline | null): CardV2Outline | null {
  const ring = lotRing(outline);
  return ring ? { type: "Polygon", coordinates: [ring] } : null;
}

type PropertyRow = Extract<CardV2ListRow, { kind: "property" }>;

/** "20501 POST OAK DR, TX 78645" with a city known: "20501 POST OAK DR, Lago Vista, TX 78645". */
export function withCity(address: string | null, city: string | null): string | null {
  if (!address || !city) return address;
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length === 2 && /^TX\b/i.test(parts[1]!) ? `${parts[0]}, ${city}, ${parts[1]}` : address;
}

/** The city in the public page's own address, /tx/{county}/{city}/...: the city the public site itself names for the lot. */
function cityFromPublicUrl(url: string | undefined): string | null {
  const slug = /\/tx\/[^/]+\/([a-z0-9-]+)\/[^/]+$/.exec(url ?? "")?.[1];
  if (!slug || slug === "other" || slug === "x" || slug === "unincorporated") return null;
  return slug.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

const recordCity = (full: Json) => {
  const city = rec(full.cityLimitsFact);
  return city.status === "incorporated" ? str(city.cityName) : null;
};

const ALL_FACTS: CardV2ListFact[] = ["zoning", "flood", "lot"];
/** A public page value that only says there is no value is not shown as one. */
const NOT_READ = /^not (available|read)\b/i;
const NOT_HELD = /^not on record\b/i;
const held = (v: string | null) => (v && (NOT_READ.test(v) || NOT_HELD.test(v)) ? null : v);

/** A row from the full read the compare already paid for. */
export function rowFromFull(parcelId: string, label: string | null, full: Json): PropertyRow {
  const { facts, acres } = fullFacts(full);
  const fact = (name: string) => facts.flatMap((g) => g.rows).find((r) => r.label === name);
  const value = (name: string) => fact(name)?.value ?? null;
  const notRead = (name: string) => fact(name)?.state === "not_available_yet";
  const unread: CardV2ListFact[] = [];
  if (notRead("Zoning")) unread.push("zoning");
  if (notRead("Flood zone")) unread.push("flood");
  if (notRead("Acreage")) unread.push("lot");
  const line = str(rec(full.draw).label) ?? label;
  const address = withCity(line, recordCity(full));
  return {
    kind: "property",
    parcelId,
    address,
    city: cityOf(address) ?? str(rec(full.cityLimitsFact).cityName),
    county: value("County")?.replace(/\s+county$/i, "") ?? countyOfId(parcelId),
    zoning: zoningWord(value("Zoning")),
    flood: floodWord(value("Flood zone")),
    acres,
    outline: outlineFromDraw(full.draw, anchorOf(full)),
    unread,
  };
}

export function rowFromPublic(parcelId: string, label: string | null, card: PublicCard | null): PropertyRow {
  const flood = card?.facts.flatMap((g) => g.rows).find((r) => r.label === "Flood")?.value ?? (card?.floodZone ? `Zone ${card.floodZone}` : null);
  const zoning = card?.zoning ?? null;
  // The card's address, or the record's label when only that one names the city.
  const line = cityOf(card?.address ?? null) ? card!.address : cityOf(label) ? label : (card?.address ?? label);
  const known = card?.city ?? cityOf(line) ?? cityFromPublicUrl(card?.canonicalUrl);
  const address = withCity(line, known);
  return {
    kind: "property",
    parcelId,
    address,
    city: known,
    county: card?.county ?? countyOfId(parcelId),
    zoning: zoningWord(held(zoning)),
    flood: floodWord(held(flood)),
    acres: card?.acres ?? null,
    outline: ringOutline(card?.outline ?? null),
    unread: card ? ALL_FACTS.filter((f) => NOT_READ.test((f === "zoning" ? zoning : f === "flood" ? flood : null) ?? "")) : [...ALL_FACTS],
  };
}

async function publicCards(ids: string[], read: (id: string) => Promise<PublicCardRead>, waitMs: number): Promise<Map<string, PublicCard>> {
  const out = new Map<string, PublicCard>();
  const queue = [...new Set(ids)].slice(0, LIST_READ_CAP);
  let timer: NodeJS.Timeout | undefined;
  let late = false;
  const deadline = new Promise<void>((done) => {
    timer = setTimeout(() => {
      late = true;
      done();
    }, waitMs);
  });
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined && !late; id = queue.shift()) {
      const got = await read(id).catch(() => null);
      if (got?.ok) out.set(id, got.card);
    }
  };
  await Promise.race([Promise.all(Array.from({ length: READ_CONCURRENCY }, worker)), deadline]);
  clearTimeout(timer);
  return out;
}

export async function buildListCard(
  source: ListSource,
  read: (id: string) => Promise<PublicCardRead> = readPublicCard,
  waitMs = READ_WAIT_MS,
): Promise<CardV2List> {
  // A full read that carries no outline or lot size is topped up from the public card too.
  const fromFull = new Map<string, PropertyRow>();
  for (const i of source.items) if (i.kind === "parcel" && i.full) fromFull.set(i.parcelId, rowFromFull(i.parcelId, i.label, i.full));
  const wanted = source.items.flatMap((i) => {
    if (i.kind !== "parcel") return [];
    const full = fromFull.get(i.parcelId);
    return !full || !full.outline || full.acres === null ? [i.parcelId] : [];
  });
  const cards = await publicCards(wanted, read, waitMs);
  const rows = source.items.map((i): CardV2ListRow => {
    if (i.kind !== "parcel") return i;
    const full = fromFull.get(i.parcelId);
    const card = cards.get(i.parcelId) ?? null;
    if (!full) return rowFromPublic(i.parcelId, i.label, card);
    return {
      ...full,
      city: full.city ?? card?.city ?? cityFromPublicUrl(card?.canonicalUrl),
      address: withCity(full.address, full.city ?? card?.city ?? cityFromPublicUrl(card?.canonicalUrl)),
      outline: full.outline ?? ringOutline(card?.outline ?? null),
      acres: full.acres ?? card?.acres ?? null,
      // A public read that succeeded and holds no lot size settles it: not on record.
      unread: card ? full.unread.filter((f) => f !== "lot") : full.unread,
    };
  });
  return { v: 2, view: "list", title: source.title, rows, lists: source.lists, note: source.note, tiles: { aerial: GROUND_TILE_URL_TEMPLATE } };
}

/* ---------- on the tool result ---------- */

export const LIST_CONTRACT =
  "Card contract: the inline Smart Site card lists the properties, one row each, with zoning, flood zone, lot size and an Open button. Do not describe a grid, a table or one map, and do not repeat the rows.";

function firstJson(result: ToolResult): Json {
  const part = result.content.find((p) => p.type === "text");
  try {
    return part && part.type === "text" ? rec(JSON.parse(part.text)) : {};
  } catch {
    return {};
  }
}

/** The AI's text keeps everything it had; only the sentence that describes the card changes. */
function withListContract(result: ToolResult): ToolResult["content"] {
  return result.content.map((part, i) => {
    if (i !== 0 || part.type !== "text") return part;
    try {
      const data = JSON.parse(part.text) as Json;
      if (typeof data.cardContractText !== "string" || data.cardContract === "screen-list" || data.cardContract === "note") return part;
      return { ...part, text: JSON.stringify({ ...data, cardContractText: LIST_CONTRACT }) };
    } catch {
      return part;
    }
  });
}

export const COMPARE_GUIDANCE =
  "Answer in a few sentences from this table and never estimate a figure it does not give. When the card shows the list, do not repeat the table.";

/** A record's state code in plain words; null for a state that says nothing more than the value itself. */
export function railWords(state: unknown): string | null {
  if (state === "refused") return "not available for this property yet";
  if (state === "unread") return "not read yet";
  if (state === "absent-verified") return "not on record";
  return null;
}

/**
 * compare_parcels' text: address, acres and flood zone, and one short instruction. No vocabulary block and no state codes;
 * the records stay in structuredContent. A result with no rows (a refusal, a credit notice) keeps its own words.
 */
export function compareAsTable<T extends ToolResult>(result: T): T {
  const content = result.content.filter((p) => !(p.type === "text" && p.text === STANDING_VOCAB_CONTENT_PART.text));
  const data = rec(result.structuredContent);
  const rows = (data.listCard as CardV2List | undefined)?.rows;
  if (result.isError || !rows?.length) return { ...result, content };
  const records = new Map(arr(data.parcels).map((p) => [str(rec(p).parcelNodeId), rec(p)]));
  const cell = (v: string) => v.replace(/[|\r\n]+/g, " ").trim();
  const lines = rows.map((r) => {
    if (r.kind !== "property") return `| ${cell(r.query)} | not found | not found |`;
    const gap = (fact: CardV2ListFact) => (r.unread.includes(fact) ? "not read yet" : "not on record");
    const flood = r.flood?.text ?? railWords(records.get(r.parcelId)?.flood) ?? gap("flood");
    return `| ${cell(r.address ?? `Parcel ${r.parcelId}`)} | ${r.acres === null ? gap("lot") : r.acres.toFixed(2)} | ${cell(flood)} |`;
  });
  const table = ["| Address | Acres | Flood zone |", "| --- | --- | --- |", ...lines].join("\n");
  return { ...result, content: [{ type: "text" as const, text: `${table}\n\n${COMPARE_GUIDANCE}` }, ...content.filter((p) => p.type !== "text")] };
}

/** Adds `listCard` to structuredContent, and points any card link in the result at card v2. */
export async function attachListCard<T extends ToolResult>(tool: ListCardTool, result: T, cardUri: string): Promise<T> {
  const structured = rec(result.structuredContent ?? firstJson(result));
  const source = listSource(tool, structured, result.isError === true);
  const content = withListContract(result).map((p) => (p.type === "resource_link" ? { ...p, uri: cardUri } : p));
  if (!source) return { ...result, content };
  const listCard = await buildListCard(source);
  return { ...result, content, structuredContent: { ...structured, listCard } };
}
