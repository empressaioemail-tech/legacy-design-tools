/**
 * Card v2 PROTOTYPE: "More". The fourth lot-bar slot opens one row under the bar: Record, Ownership, Building,
 * Market, Climate. Record is the existing details page. Ownership, Building and Market are licensed: signed in only,
 * a one-time check on the first look, values drawn in the card only. Climate is ours, from public records.
 * Values come from the tools licensed_item and climate_facts; in this prototype they are seeded demo data and the
 * card says so on every result. No prices: pricing is decided last.
 */
type Tool = (name: string, extra?: Record<string, unknown>) => Promise<{ data: Record<string, unknown> | null }>;

export type MoreGroup = "Record" | "Ownership" | "Building" | "Market" | "Climate";
const LICENSED: Partial<Record<MoreGroup, true>> = { Ownership: true, Building: true, Market: true };
type Item = { key: string; icon: string; title: string; sub: string };
const P = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const I: Record<string, string> = {
  title: P('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3M14 9l2 2"/>'),
  lien: P('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>'),
  alert: P('<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>'),
  tax: P('<path d="M4 21h16M5 21V10M19 21V10M9 21V10M15 21V10M3 10l9-6 9 6z"/>'),
  home: P('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>'),
  roof: P('<path d="M2 13l10-8 10 8"/><path d="M5 11V6h3v2.5"/><path d="M6 13v7h12v-7"/>'),
  index: P('<path d="M3 20h18"/><path d="M4 16l5-5 4 3 7-7"/>'),
  fore: P('<path d="M3 20h18"/><path d="M4 16l5-5 4 3"/><path d="M13 14l7-7" stroke-dasharray="2 3"/>'),
  list: P('<path d="M3 12l9-9h8v8l-9 9z"/><circle cx="16" cy="8" r="1.5"/>'),
  market: P('<path d="M4 20V12M10 20V6M16 20v-9M21 20H3"/>'),
  rent: P('<path d="M4 21V9l8-6 8 6v12z"/><circle cx="12" cy="13" r="2"/><path d="M12 15v3"/>'),
};
export const MORE_ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>`;
const ITEMS: Partial<Record<MoreGroup, Item[]>> = {
  Ownership: [
    { key: "title", icon: "title", title: "Who holds title", sub: "Owner of record and how title is held" },
    { key: "liens", icon: "lien", title: "Liens on record", sub: "Open voluntary and involuntary liens" },
    { key: "foreclosure", icon: "alert", title: "Foreclosure", sub: "Any foreclosure filing on record" },
    { key: "tax", icon: "tax", title: "Tax assessment", sub: "Assessed value and tax, by year" },
  ],
  Building: [
    { key: "details", icon: "home", title: "Property details", sub: "Beds, baths, size, year built, features" },
    { key: "roof", icon: "roof", title: "Age of roof", sub: "Estimated from imagery" },
  ],
  Market: [
    { key: "listings", icon: "list", title: "Listing trends", sub: "Active listings and days on market" },
    { key: "rents", icon: "rent", title: "Rental trends", sub: "Rents in the area over time" },
    { key: "hpi", icon: "index", title: "Home price index", sub: "Price change in the area, as a percent" },
    { key: "market", icon: "market", title: "Market trends", sub: "Sales volume in the area" },
    { key: "forecast", icon: "fore", title: "Price forecast", sub: "Expected change for the area, next 12 months" },
  ],
};
const SUB: Partial<Record<MoreGroup, string>> = {
  Ownership: "Licensed title data.",
  Building: "Licensed building data.",
  Market: "The area around this lot. Never a value for this property.",
};
type Result = { fields: [string, string][]; asOf: string | null; note: string | null; demo: boolean };
type ClimateRow = { label: string; value: string | null; status: "ok" | "demo" | "coming"; source: string | null };
type Climate = { groups: { group: string; rows: ClimateRow[] }[]; note: string | null };

/** The More row's groups. A card with no licensed data to show draws no licensed group at all. */
export function moreGroups(licensed: boolean): MoreGroup[] {
  return licensed ? ["Record", "Ownership", "Building", "Market", "Climate"] : ["Record", "Climate"];
}

/** Licensed groups: a signed-in person's own card only. Never the public parcel page, a share link or an envelope. */
export function showsLicensed(m: { account: { signedIn: boolean }; hostPage?: boolean; channel?: string } | null | undefined): boolean {
  return !!m && m.account.signedIn && !m.hostPage && m.channel !== "public" && m.channel !== "envelope";
}

export function createMore(deps: { esc: (s: unknown) => string; call: Tool; signedIn: () => boolean; render: () => void; openRecord: () => void; closeOthers: () => void; closeIcon: string; headExtra?: () => string }) {
  const { esc } = deps;
  let open = false;
  let group: MoreGroup | null = null;
  let confirmed = false;
  document.addEventListener("change", (e) => {
    const t = e.target as HTMLElement;
    if (!t.matches?.("[data-more-chk]")) return;
    const box = t.closest(".mbox")!;
    const all = [...box.querySelectorAll<HTMLInputElement>("[data-more-chk]")].every((c) => c.checked);
    (box.querySelector('[data-act="more-confirm"]') as HTMLButtonElement).disabled = !all;
  });
  let checking: string | null = null;
  const busy = new Set<string>();
  const results = new Map<string, Result>();
  const errors = new Map<string, string>();
  let climate: Climate | null = null;
  let climateBusy = false;

  const groups = (): MoreGroup[] => moreGroups(deps.signedIn());

  async function look(key: string) {
    busy.add(key);
    errors.delete(key);
    deps.render();
    try {
      const { data } = await deps.call("licensed_item", { item: key });
      const f = Array.isArray(data?.fields) ? (data!.fields as unknown[]).filter((x): x is [string, string] => Array.isArray(x) && x.length === 2) : [];
      if (!f.length) throw new Error(typeof data?.message === "string" ? data.message : "Not available right now.");
      results.set(key, { fields: f.map(([a, b]) => [String(a), String(b)]), asOf: typeof data?.asOf === "string" ? data.asOf : null, note: typeof data?.note === "string" ? data.note : null, demo: data?.demo === true });
    } catch (e) {
      errors.set(key, e instanceof Error ? e.message : "Not available right now.");
    } finally {
      busy.delete(key);
      deps.render();
    }
  }
  async function loadClimate() {
    if (climate || climateBusy) return;
    climateBusy = true;
    deps.render();
    try {
      const { data } = await deps.call("climate_facts");
      if (data && Array.isArray(data.groups)) climate = data as unknown as Climate;
    } catch {
      /* stays empty */
    } finally {
      climateBusy = false;
      deps.render();
    }
  }

  const head = (t: string, tag: string | null, pub = false) =>
    `<div class="cs-head"><span>${esc(t)}${tag ? `<span class="mtag${pub ? " mtag--pub" : ""}">${esc(tag)}</span>` : ""}</span>${deps.headExtra?.() ?? ""}<button type="button" class="pe-btn cs-x" data-variant="bare" data-act="more-close" aria-label="Close ${esc(t.toLowerCase())}">${deps.closeIcon}</button></div>`;
  const checkBox = () => `<div class="mbox" role="group" aria-label="Before you see licensed data"><p><b>Before you see licensed data</b><br>Confirm once for your account.</p>
<label class="mchk"><input type="checkbox" class="mck" data-more-chk><span>I'm a real estate professional, or I'm researching a property I may buy, invest in or develop.</span></label>
<label class="mchk"><input type="checkbox" class="mck" data-more-chk><span>I won't use it to decide on a loan, insurance or a tenant.</span></label>
<label class="mchk"><input type="checkbox" class="mck" data-more-chk><span>Model training is off in this AI app.</span></label>
<div class="macts"><button type="button" class="pe-btn mbtn mbtn--pri" data-variant="bare" data-act="more-confirm" disabled>Confirm</button><button type="button" class="pe-btn mbtn mbtn--q" data-variant="bare" data-act="more-cancel">Not now</button></div></div>`;
  const resultBox = (r: Result) => `<div class="mbox">${r.demo ? `<span class="mdemo">Demo data · made up for the walkthrough</span>` : ""}<dl class="mkv">${r.fields.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join("")}</dl>${r.note ? `<p class="mnote">${esc(r.note)}</p>` : ""}<div class="msmall">${r.asOf ? `Read ${esc(r.asOf)} · ` : ""}shown here for 30 days</div></div>`;

  function licensedPanel(g: MoreGroup): string {
    let h = `<section class="cs" aria-label="${g}">${head(g, "Licensed")}<div class="msub">${esc(SUB[g] ?? "")}</div>`;
    for (const it of ITEMS[g] ?? []) {
      const r = results.get(it.key);
      const right = r ? `<span class="mseen">Seen</span>` : busy.has(it.key) ? `<span class="msmall">Reading…</span>` : `<button type="button" class="pe-btn mbtn" data-variant="bare" data-act="more-look" data-k="${it.key}">Show</button>`;
      h += `<div class="mrow"><span class="mic">${I[it.icon]}</span><div><div class="mt">${esc(it.title)}</div><div class="md">${esc(it.sub)}</div></div>${right}</div>`;
      if (checking === it.key) h += checkBox();
      if (r) h += resultBox(r);
      const err = errors.get(it.key);
      if (err) h += `<div class="mbox"><p>${esc(err)}</p></div>`;
    }
    return h + `<div class="mfoot">Shown on this card only, for you. Your AI is told what you looked at, not what it says. <a href="#" data-act="more-source">Where's this from?</a></div></section>`;
  }
  function climatePanel(): string {
    let body = climateBusy || !climate ? `<p class="msub">Reading…</p>` : "";
    if (climate) {
      body += `<div class="v2c">${climate.groups.map((g) => `<section class="v2c-sec"><h4>${esc(g.group)}</h4><dl>${g.rows.map((r) => {
        const v = r.status === "coming" ? `Coming${r.source ? ` · ${esc(r.source)}` : ""}` : `${esc(r.value ?? "")}${r.status === "demo" ? ` <span class="mdemo mdemo--s">demo</span>` : ""}`;
        return `<div class="row"${r.status === "coming" ? ' data-tone="absent"' : ""}><dt>${esc(r.label)}</dt><dd>${v}</dd></div>`;
      }).join("")}</dl></section>`).join("")}${climate.note ? `<p class="v2c-caveat">${esc(climate.note)}</p>` : ""}</div>`;
    }
    return `<section class="cs" aria-label="Climate">${head("Climate", "Public records", true)}<div class="msub">What nature does at this lot: facts with sources, not scores or costs.</div>${body}</section>`;
  }

  return {
    get open() { return open; },
    get group() { return group; },
    rowHtml(): string {
      if (!open) return "";
      return `<div class="mrow-bar" role="group" aria-label="More">${groups().map((g) => `<button type="button" class="pe-btn mg" data-variant="bare" data-act="more-g" data-g="${g}" aria-pressed="${group === g}">${LICENSED[g] ? '<i class="mg-dot" aria-hidden="true"></i>' : ""}${g}</button>`).join("")}</div>`;
    },
    panelHtml(): string {
      if (!open || !group || group === "Record") return "";
      return group === "Climate" ? climatePanel() : licensedPanel(group);
    },
    /** A study panel or the details page took over below. */
    closePanel() { if (group && group !== "Record") group = null; },
    /** Esc in full screen: the row and its panel go; what was read stays. */
    close() { open = false; group = null; checking = null; },
    reset() { open = false; group = null; checking = null; results.clear(); errors.clear(); climate = null; },
    handle(act: string, el: HTMLElement): boolean {
      switch (act) {
        case "more": open = !open; if (!open) group = null; deps.render(); return true;
        case "more-g": {
          const g = el.dataset.g as MoreGroup;
          deps.closeOthers();
          checking = null;
          group = group === g ? null : g;
          if (group === "Record") deps.openRecord();
          if (group === "Climate") void loadClimate();
          deps.render();
          return true;
        }
        case "more-close": group = null; checking = null; deps.render(); return true;
        case "more-look": {
          const k = el.dataset.k!;
          if (!confirmed) { checking = k; deps.render(); return true; }
          void look(k);
          return true;
        }
        case "more-confirm": { confirmed = true; const k = checking; checking = null; if (k) void look(k); else deps.render(); return true; }
        case "more-cancel": checking = null; deps.render(); return true;
        case "more-source": return true;
      }
      return false;
    },
  };
}
export type More = ReturnType<typeof createMore>;

export const MORE_CSS = `
#morerow:empty, #morebelow:empty { display: none; }
.mrow-bar { display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; padding: 10px 16px; border-top: 1px solid var(--ss-line); background: var(--ss-panel); }
#card .pe-btn.mg { flex: none; display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 14px; border-radius: var(--ss-r-full); border: 1px solid var(--ss-line); background: var(--ss-panel); color: var(--ss-text); font: 600 var(--ss-fs-14)/1 var(--ss-font); }
#card .pe-btn.mg[aria-pressed=true] { background: var(--ss-accent-soft); border-color: transparent; }
.mg-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ss-warn); }
#morebelow .cs { position: static; max-width: none; margin: 0; border: 0; border-top: 1px solid var(--ss-line); border-radius: 0; box-shadow: none; }
#morebelow .cs-head { padding-top: var(--ss-sp-3); }
#morebelow .v2c { padding: 0 var(--ss-sp-4) var(--ss-sp-3); }
/* Full screen: the map fills the card, so the row sits over it just above the bar (57 px tall) and its panel opens above
   the row, like the other panels. Whatever else sits above the bar moves up while the row is there. */
#card.is-full #morerow { position: absolute; left: 0; right: 0; bottom: 108px; z-index: 41; }
#card.is-full #rail[hidden] ~ #morerow { display: none; }
#card.is-full #morebelow .cs { position: absolute; display: block; bottom: 165px; z-index: 35; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--ss-line); border-bottom: 0; border-radius: var(--ss-r-16) var(--ss-r-16) 0 0; box-shadow: var(--ss-sh-2); }
#card.is-full #morebelow .cs-head { position: sticky; top: 0; z-index: 1; background: var(--ss-panel); }
#card.is-full:has(.mrow-bar) #sheet .cs:not(.cs-layer) { bottom: 165px; }
#card.is-full:has(.mrow-bar) :is(.cs-mapbox, .v2-legend, .v2-rail-confirm) { bottom: 173px; }
.mtag { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; margin-left: 8px; border-radius: var(--ss-r-full); background: var(--ss-warn-bg); font-size: 11px; font-weight: 600; vertical-align: 1px; }
.mtag--pub { background: var(--ss-sunken); }
.msub { padding: 0 var(--ss-sp-4) 8px; color: var(--ss-text-2); font-size: var(--ss-fs-12); line-height: var(--ss-lh-12); margin: 0; }
.mrow { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 12px; align-items: center; min-height: 64px; padding: 6px var(--ss-sp-4); }
.mrow + .mrow { border-top: 1px solid var(--ss-line); }
.mic { width: 40px; height: 40px; border-radius: 50%; background: var(--ss-sunken); display: grid; place-items: center; color: var(--ss-text); }
.mic svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.mt { font-weight: 600; font-size: var(--ss-fs-14); } .md { color: var(--ss-text-2); font-size: var(--ss-fs-12); line-height: var(--ss-lh-12); margin-top: 2px; }
#card .pe-btn.mbtn { display: inline-flex; align-items: center; justify-content: center; min-height: var(--ss-h-button); padding: 0 16px; border-radius: var(--ss-r-full); border: 1px solid var(--ss-line); background: var(--ss-panel); color: var(--ss-accent-ink); font: 600 var(--ss-fs-14)/1 var(--ss-font); white-space: nowrap; }
#card .pe-btn.mbtn--pri { background: var(--ss-accent); border-color: var(--ss-accent); color: var(--ss-on-accent); }
#card .pe-btn.mbtn--q { border-color: transparent; background: transparent; }
.mseen { display: inline-flex; align-items: center; height: 28px; padding: 0 10px; border-radius: var(--ss-r-full); background: var(--ss-ok-bg); font-size: var(--ss-fs-12); font-weight: 600; }
.mbox { margin: 0 var(--ss-sp-4) 10px; padding: 14px; border-radius: var(--ss-r-12); background: var(--ss-sunken); font-size: var(--ss-fs-14); }
.mbox p { margin: 0 0 10px; }
.macts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.mchk { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 10px; align-items: start; padding: 8px 0; }
.mchk + .mchk { border-top: 1px solid var(--ss-line); }
.mchk { cursor: pointer; }
.mck { width: 20px; height: 20px; margin: 1px 0 0; accent-color: var(--ss-accent); cursor: pointer; }
.mbtn[disabled] { opacity: .45; cursor: default; }
.mdemo { display: inline-flex; height: 20px; align-items: center; padding: 0 8px; border-radius: var(--ss-r-full); border: 1px dashed var(--ss-outline); font-size: 11px; font-weight: 600; color: var(--ss-text-2); margin-bottom: 10px; }
.mdemo--s { margin: 0 0 0 6px; height: 18px; }
.mkv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 16px; margin: 0 0 8px; }
.mkv dt { color: var(--ss-text-2); } .mkv dd { margin: 0; font-weight: 600; }
.mnote { color: var(--ss-text-2); font-size: var(--ss-fs-12); line-height: var(--ss-lh-12); }
.msmall { color: var(--ss-text-2); font-size: var(--ss-fs-12); }
.mfoot { padding: 10px var(--ss-sp-4) 14px; color: var(--ss-text-2); font-size: var(--ss-fs-12); line-height: var(--ss-lh-12); }
.mfoot a { color: var(--ss-accent-ink); font-weight: 600; text-decoration: none; }
`;
