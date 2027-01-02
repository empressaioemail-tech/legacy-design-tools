/**
 * Card v2, the multi-property list (board approved 12-29): one card per property with a picture of the lot, zoning,
 * flood zone and lot size, grouped by county. "Open" shows that property's full card in the same frame.
 */
import { tapAgain } from "./host.js";
import type { CardV2List, CardV2ListFact, CardV2ListRow } from "../property-card-v2-contract.js";
import { creditNotice, httpsUrl, parseProperty, rec, street, titleCase, toolPayload, type PropertyModel } from "./contract.js";
import { outlineRings, project, TILE, tileUrl, isRasterTemplate } from "./geo.js";

type PropertyRow = Extract<CardV2ListRow, { kind: "property" }>;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function parseRow(v: unknown): CardV2ListRow | null {
  const r = rec(v);
  if (!r) return null;
  if (r.kind === "not_found") return str(r.query) ? { kind: "not_found", query: str(r.query)! } : null;
  if (r.kind === "choose") {
    const candidates = (Array.isArray(r.candidates) ? r.candidates : []).flatMap((c) => {
      const parcelId = str(rec(c)?.parcelId);
      return parcelId ? [{ parcelId, label: str(rec(c)?.label) ?? parcelId }] : [];
    });
    return { kind: "choose", query: str(r.query) ?? "that address", candidates };
  }
  const parcelId = str(r.parcelId);
  if (r.kind !== "property" || !parcelId) return null;
  const flood = rec(r.flood);
  return {
    kind: "property",
    parcelId,
    address: str(r.address),
    city: str(r.city),
    county: str(r.county),
    zoning: str(r.zoning),
    flood: flood && str(flood.text) ? { text: str(flood.text)!, warn: flood.warn === true } : null,
    acres: typeof r.acres === "number" && Number.isFinite(r.acres) && r.acres > 0 ? r.acres : null,
    outline: (rec(r.outline) as PropertyRow["outline"]) ?? null,
    unread: (Array.isArray(r.unread) ? r.unread : []).filter((f): f is CardV2ListFact => f === "zoning" || f === "flood" || f === "lot"),
  };
}

/**
 * The list in a tool result, or null. A host that hands the card only the result's text has no `listCard`: the rows of
 * that text are drawn with their facts "Not available yet", and Open still works.
 */
export function parseList(data: unknown): CardV2List | null {
  const d = rec(data);
  if (!d || d.v === 2) return null;
  const l = rec(d.listCard);
  if (l && l.view === "list") {
    const note = rec(l.note);
    return {
      v: 2,
      view: "list",
      title: str(l.title) ?? "Your list",
      rows: (Array.isArray(l.rows) ? l.rows : []).map(parseRow).filter((r): r is CardV2ListRow => r !== null),
      lists: Array.isArray(l.lists)
        ? l.lists.flatMap((x) => {
            const screenId = str(rec(x)?.screenId);
            const count = rec(x)?.count;
            return screenId ? [{ screenId, name: str(rec(x)?.name) ?? "Untitled list", count: typeof count === "number" ? count : null }] : [];
          })
        : null,
      note: note && str(note.message) ? { message: str(note.message)!, url: httpsUrl(note.url), button: str(note.button) } : null,
      tiles: { aerial: httpsUrl(rec(l.tiles)?.aerial) ?? "" },
    };
  }
  const screen = rec(d.screen);
  const raw = [screen?.rows, d.rows, d.parcels].find((x): x is unknown[] => Array.isArray(x));
  if (!raw) return null;
  const rows = raw.flatMap((x): CardV2ListRow[] => {
    const r = rec(x);
    if (!r) return [];
    const parcelId = str(r.parcelNodeId);
    if (!parcelId || r.resolution === "unresolved" || r.resolution === "ambiguous") {
      return str(r.query) ? [{ kind: "not_found", query: str(r.query)! }] : [];
    }
    const address = str(rec(r.draw)?.label) ?? str(rec(r.stub)?.label) ?? str(r.label);
    return [{ kind: "property", parcelId, address, city: null, county: null, zoning: null, flood: null, acres: null, outline: null, unread: ["zoning", "flood", "lot"] }];
  });
  return { v: 2, view: "list", title: str(screen?.name) ?? "Your list", rows, lists: null, note: null, tiles: { aerial: "" } };
}

/* ---------- words ---------- */

/** "214 GOFORTH RD, KYLE, TX 78640" to "214 Goforth Rd". */
export function rowAddress(row: Pick<PropertyRow, "address" | "parcelId">): string {
  const s = row.address ? street(row.address) : "";
  return s && s !== row.parcelId && !/^TX\b/i.test(s) ? titleCase(s) : `Parcel ${row.parcelId}`;
}
export function rowCity(row: Pick<PropertyRow, "city">): string {
  return row.city ? `${titleCase(row.city)}, TX` : "TX";
}
export function lotWords(acres: number): string {
  const text = acres < 0.995 ? acres.toFixed(2) : acres.toFixed(1);
  return `${text} ${text === "1.0" || acres < 0.995 ? "acre" : "acres"}`;
}
export function summaryLine(rows: CardV2ListRow[]): string {
  const total = rows.length;
  if (total === 0) return "No properties yet";
  const count = `${total} ${total === 1 ? "property" : "properties"}`;
  const found = rows.filter((r) => r.kind === "property").length;
  const need = total - found;
  if (need === 0) return count;
  if (found === 0) return `${count} · none found yet`;
  return `${count} · ${found} found · ${need} ${need === 1 ? "needs" : "need"} a better address`;
}
/** Found rows by county, in the order the counties first appear. */
export function byCounty(rows: CardV2ListRow[]): Array<[string, PropertyRow[]]> {
  const groups = new Map<string, PropertyRow[]>();
  for (const r of rows) {
    if (r.kind !== "property") continue;
    const name = r.county ? `${titleCase(r.county.replace(/\s+county$/i, ""))} County` : "Other";
    groups.set(name, [...(groups.get(name) ?? []), r]);
  }
  return [...groups];
}
/** The sentence the card sends to look a new address up; the same words the list board used (lookupMessage). */
export const lookUpMessage = (query: string) => `Run find_parcel for "${query}". Do not add anything to a screen yet.`;

/* ---------- the picture of the lot ---------- */
const SIDE = 80;
const PAD = 14;

/** Aerial tiles under the lot's line, in an 80 unit square. */
export function thumbSvg(outline: unknown, aerial: string, label: string): string {
  const rings = outlineRings(outline);
  const ring = rings[0];
  const open = (imagery: boolean) =>
    `<svg class="ssl-thumb" viewBox="0 0 ${SIDE} ${SIDE}" role="img" aria-label="${esc(ring ? `Map of the lot at ${label}` : `No map of the lot at ${label}`)}" data-imagery="${imagery}"><rect class="ssl-ground" width="${SIDE}" height="${SIDE}"/>`;
  if (!ring || ring.length < 3) return open(false) + "</svg>";
  const pts = ring.map((p) => project(p[0]!, p[1]!, 0));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const w = Math.max(1e-9, Math.max(...xs) - Math.min(...xs));
  const h = Math.max(1e-9, Math.max(...ys) - Math.min(...ys));
  const z = Math.min(Math.log2((SIDE - 2 * PAD) / w), Math.log2((SIDE - 2 * PAD) / h), 19.5);
  const k = 2 ** z;
  const left = ((Math.min(...xs) + Math.max(...xs)) / 2) * k - SIDE / 2;
  const top = ((Math.min(...ys) + Math.max(...ys)) / 2) * k - SIDE / 2;
  let tiles = "";
  if (isRasterTemplate(aerial)) {
    const tz = Math.max(0, Math.min(19, Math.ceil(z)));
    const size = TILE * 2 ** (z - tz);
    for (let x = Math.floor(left / size); x <= Math.floor((left + SIDE) / size); x++) {
      for (let y = Math.floor(top / size); y <= Math.floor((top + SIDE) / size); y++) {
        tiles += `<image href="${esc(tileUrl(aerial, tz, x, y))}" x="${(x * size - left).toFixed(2)}" y="${(y * size - top).toFixed(2)}" width="${size.toFixed(2)}" height="${size.toFixed(2)}" preserveAspectRatio="none"/>`;
      }
    }
  }
  const line = pts.map((p) => `${(p.x * k - left).toFixed(1)},${(p.y * k - top).toFixed(1)}`).join(" ");
  return `${open(tiles !== "")}${tiles}<polygon points="${line}"/></svg>`;
}

/* ---------- the view ---------- */

type Deps = {
  el: HTMLElement;
  call(name: string, args: Record<string, unknown>): Promise<unknown>;
  sendMessage(text: string): Promise<boolean>;
  openLink(url: string): void;
  /** Shows the property's full card in this frame. */
  show(model: PropertyModel): void;
  fit(): void;
  brand: string;
};

export function createList(deps: Deps) {
  let list: CardV2List | null = null;
  let key = "";
  /** Keys: a parcel id (Open), "l:" and a list id, or "q:" and a row number (another address). */
  const busy = new Set<string>();
  const notes = new Map<string, string>();
  const credit = new Map<string, { button: string; url: string }>();
  let editing = new Set<number>();
  const drafts = new Map<number, string>();
  const sent = new Set<number>();

  const button = (act: string, label: string, attrs = "", cls = "") => `<button type="button" class="ssl-btn ${cls}" data-act="${act}" ${attrs}>${label}</button>`;
  const note = (k: string) => {
    const c = credit.get(k);
    const text = notes.get(k);
    return text ? `<p class="ssl-line" role="status">${esc(text)}</p>${c ? button("list-credit", esc(c.button), `data-url="${esc(c.url)}"`) : ""}` : "";
  };

  function fact(label: string, value: string | null, unread: boolean, warn = false): string {
    const gap = unread ? "Not available yet" : "Not on record";
    return `<div><dt>${label}</dt><dd${value === null ? ` class="ssl-none"` : warn ? ` class="ssl-warn"` : ""}>${esc(value ?? gap)}</dd></div>`;
  }

  function propertyRow(r: PropertyRow): string {
    const address = rowAddress(r);
    const opening = busy.has(r.parcelId);
    return `<div class="ssl-row" data-parcel="${esc(r.parcelId)}">${thumbSvg(r.outline, list!.tiles.aerial, address)}<div class="ssl-who"><p class="ssl-addr">${esc(address)}</p><p class="ssl-city">${esc(rowCity(r))}</p></div>` +
      `<dl class="ssl-facts">${fact("Zoning", r.zoning, r.unread.includes("zoning"))}${fact("Flood", r.flood?.text ?? null, r.unread.includes("flood"), r.flood?.warn)}${fact("Lot", r.acres === null ? null : lotWords(r.acres), r.unread.includes("lot"))}</dl>` +
      `${button("list-open", opening ? "Opening…" : "Open", `data-id="${esc(r.parcelId)}" aria-label="Open ${esc(address)}"${opening ? " disabled" : ""}`, "ssl-open")}${note(r.parcelId)}</div>`;
  }

  function missRow(r: Exclude<CardV2ListRow, PropertyRow>, i: number): string {
    const says = r.kind === "choose" ? `More than one property matches <b>${esc(r.query)}</b>` : `We couldn't find <b>${esc(r.query)}</b>`;
    const picks = r.kind === "choose"
      ? r.candidates.map((c) => button("list-open", esc(titleCase(c.label)), `data-id="${esc(c.parcelId)}"${busy.has(c.parcelId) ? " disabled" : ""}`) + note(c.parcelId)).join("")
      : "";
    const again = editing.has(i)
      ? `<div class="ssl-find"><input type="text" aria-label="Address" data-row="${i}" value="${esc(drafts.get(i) ?? r.query)}">${button("list-find", "Find", `data-row="${i}"`, "ssl-primary")}</div>`
      : button("list-again", "Try another address", `data-row="${i}"`);
    const after = sent.has(i) ? `<p class="ssl-line" role="status">Sent to your AI.</p>` : note(`q:${i}`);
    return `<div class="ssl-miss"><p>${says}</p>${picks}${again}${after}</div>`;
  }

  function html(): string {
    const l = list!;
    const head = `<div class="ssl-brand">${deps.brand}<span>SMART SITE</span></div><h3 class="ssl-title">${esc(l.title)}</h3>`;
    if (l.note) {
      return `${head}<div class="ssl-miss"><p>${esc(l.note.message)}</p>${l.note.url ? button("list-credit", esc(l.note.button ?? "Add credit"), `data-url="${esc(l.note.url)}"`, "ssl-primary") : ""}</div>`;
    }
    const empty = (h: string, p: string) => `<div class="ssl-empty"><p class="ssl-h">${h}</p><p>${p}</p></div>`;
    if (l.lists) {
      if (!l.lists.length) return `${head}<p class="ssl-sum">No lists yet</p>${empty("Nothing here yet", "Give your AI a few addresses to add them.")}`;
      return head + `<p class="ssl-sum">${l.lists.length} ${l.lists.length === 1 ? "list" : "lists"}</p>` + l.lists.map((s) => {
        const count = s.count === null ? "" : ` · ${s.count} ${s.count === 1 ? "property" : "properties"}`;
        return `<div class="ssl-miss"><p><b>${esc(s.name)}</b>${count}</p>${button("list-show", busy.has("l:" + s.screenId) ? "Opening…" : "Open", `data-id="${esc(s.screenId)}" aria-label="Open ${esc(s.name)}"`)}${note("l:" + s.screenId)}</div>`;
      }).join("");
    }
    const summary = `<p class="ssl-sum">${esc(summaryLine(l.rows))}</p>`;
    if (!l.rows.length) return head + summary + empty("Nothing here yet", "Give your AI a few addresses to add them.");
    const groups = byCounty(l.rows).map(([county, rows]) => `<p class="ssl-group">${esc(county)}</p>${rows.map(propertyRow).join("")}`).join("");
    const found = l.rows.some((r) => r.kind === "property");
    const misses = l.rows.map((r, i) => (r.kind === "property" ? "" : missRow(r, i))).join("");
    return head + summary + groups + (misses && found ? `<p class="ssl-group">Needs a better address</p>` : "") + misses;
  }

  function render() {
    if (!list) return;
    deps.el.innerHTML = html();
    deps.fit();
  }

  function set(next: CardV2List) {
    const k = JSON.stringify(next);
    if (k === key) return false; // hosts repeat the same result
    key = k;
    list = next;
    busy.clear();
    notes.clear();
    credit.clear();
    editing = new Set();
    drafts.clear();
    sent.clear();
    render();
    return true;
  }

  async function ask(k: string, name: string, args: Record<string, unknown>, fallback: string, take: (result: unknown) => boolean) {
    if (busy.has(k)) return;
    const from = key;
    busy.add(k);
    notes.delete(k);
    credit.delete(k);
    render();
    let failed: string | null = null;
    try {
      const result = await deps.call(name, args);
      if (from !== key) return;
      busy.delete(k);
      if (take(result)) return;
      const { data } = toolPayload(result);
      const c = creditNotice(data, null);
      if (c?.url) credit.set(k, { button: c.button, url: c.url });
      failed = c?.message ?? str(data?.message) ?? "That could not be opened just now.";
    } catch (err) {
      if (from !== key) return;
      busy.delete(k);
      // Smart Site's page wants another tap; otherwise the host takes no tool calls from a card: the AI is asked instead.
      failed = tapAgain(err) ?? ((await deps.sendMessage(fallback)) ? "Sent to your AI." : "Ask your AI to open it.");
    }
    notes.set(k, failed);
    render();
  }

  async function find(i: number) {
    const row = list?.rows[i];
    if (!row || row.kind === "property") return;
    const query = (drafts.get(i) ?? row.query).trim();
    if (!query) return;
    const ok = await deps.sendMessage(lookUpMessage(query));
    editing.delete(i);
    if (ok) sent.add(i);
    else notes.set(`q:${i}`, "Type the address in the chat.");
    render();
  }

  function input(i: number) {
    return deps.el.querySelector<HTMLInputElement>(`input[data-row="${i}"]`);
  }

  function handle(el: HTMLElement): boolean {
    const act = el.dataset.act;
    if (!list || !act?.startsWith("list-")) return false;
    const i = Number(el.dataset.row);
    const id = el.dataset.id ?? "";
    if (act === "list-open") {
      const row = list.rows.find((r) => r.kind === "property" && r.parcelId === id) as PropertyRow | undefined;
      const name = row ? `${rowAddress(row)}, ${rowCity(row)}` : id;
      void ask(id, "open_property", { query: id }, `Open ${name} in Smart Site.`, (result) => {
        const model = parseProperty(toolPayload(result).data);
        if (!model) return false;
        render();
        deps.show(model);
        return true;
      });
    } else if (act === "list-show") {
      void ask("l:" + id, "list_screens", { screenId: id }, `Show my list ${id} with list_screens.`, (result) => {
        const next = parseList(toolPayload(result).data);
        return next ? (set(next), true) : false;
      });
    } else if (act === "list-again") {
      editing.add(i);
      sent.delete(i);
      render();
      input(i)?.focus();
    } else if (act === "list-find") void find(i);
    else if (act === "list-credit") deps.openLink(el.dataset.url ?? "");
    return true;
  }

  deps.el.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.row !== undefined) drafts.set(Number(t.dataset.row), t.value);
  });
  // A sandboxed card may not submit forms, so Enter is read from the field.
  deps.el.addEventListener("keydown", (e) => {
    const t = e.target as HTMLInputElement;
    if (e.key !== "Enter" || t.dataset.row === undefined) return;
    e.preventDefault();
    void find(Number(t.dataset.row));
  });

  return { set, handle, render };
}
