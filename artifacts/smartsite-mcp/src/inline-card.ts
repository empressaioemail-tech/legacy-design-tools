/**
 * P-448. The answer line and the four facts are written here, on the tool
 * result, before the widget sees them. The widget displays `inlineCard` and
 * does not derive it.
 */

import {
  customerDate,
  customerSitus,
  customerSource,
  landUseCustomerName,
  landUseNameFromCode,
  oneDoorLandUseValue,
  plainHeldWords,
  HELD_PLAIN,
  floodMixHeadline,
} from "./card/panel-lib.js";
import { withZoningDate } from "./zoning-date.js";
import { customerBriefReason, isMachineCustomerString } from "./customer-brief-reason.js";

/** P-458's land-use table. The inline card does not keep a second copy. */
export function cardLandUseName(rawCode: string): string | null {
  return landUseNameFromCode(rawCode);
}

export type InlineFactState =
  | "present"
  | "absent"
  | "absent-verified"
  | "refused"
  | "unknown"
  | "not-read"
  | "gated";

export type InlineFact = {
  label: string;
  value: string;
  state: InlineFactState;
  /** Source and date already on the section, or an honest absence. The widget prints this. */
  detail?: string;
};

export type InlineItem = {
  parcelNodeId: string;
  answer: string;
  actionLabel: "Open";
  actionUrl: string | null;
  /** Card grid: the tile's heading (the address) and its short fact rows. */
  title?: string;
  facts?: InlineFact[];
};

export type InlineCard = {
  layout: "single" | "carousel";
  title: string;
  answer: string;
  facts: InlineFact[];
  expandUrl: string | null;
  shareUrl: string | null;
  items: InlineItem[];
  /** Parcels or rows past the carousel cap of 8. Zero when the set fits. */
  moreCount: number;
  /** Ruling 4: set when the record says the owner is a public body (display fact or the ungated suppress signal). The map draws no envelope for it. */
  suppressBuildable?: boolean;
};

const CAROUSEL_MIN = 3;
const CAROUSEL_MAX = 8;

const FACT_ORDER = ["zoning", "land-use", "flood", "setbacks-envelope"] as const;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Customer text. A machine-shaped string is replaced, never shown. */
export function safeCustomer(text: string, fallback: string): string {
  const s = text.replace(/\s+/g, " ").trim();
  if (!s) return fallback;
  if (isMachineCustomerString(s)) return fallback;
  if (/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/.test(s)) return fallback;
  if (/\b(adapter|degraded|provenance)\b/i.test(s)) return fallback;
  if (/\d{4}-\d{2}-\d{2}T/.test(s)) return fallback;
  if (/@empressaio\//i.test(s)) return fallback;
  if (/\b\d{5}:[A-Za-z0-9]/.test(s)) return fallback;
  const reasoned = customerBriefReason(s);
  if (!reasoned || isMachineCustomerString(reasoned)) return fallback;
  return reasoned;
}

function cleanAddress(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = customerSitus(raw);
  if (/\b\d{5}:[A-Za-z0-9]/.test(cleaned)) return null;
  if (/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/.test(cleaned)) return null;
  return safeCustomer(cleaned, "") || null;
}

function sectionsOf(host: Record<string, unknown>): Record<string, unknown>[] {
  const brief = asRecord(host.brief);
  const raw = brief && Array.isArray(brief.sections) ? brief.sections : [];
  return raw.map(asRecord).filter((s): s is Record<string, unknown> => !!s);
}

function section(host: Record<string, unknown>, id: string): Record<string, unknown> | null {
  return sectionsOf(host).find((s) => s.id === id) ?? null;
}

function disposition(sectionRec: Record<string, unknown> | null): string {
  return str(sectionRec?.disposition) ?? "unstated";
}

function stateOf(dispositionWord: string): InlineFactState {
  if (dispositionWord === "present") return "present";
  if (dispositionWord === "refused") return "refused";
  if (dispositionWord === "unknown") return "unknown";
  if (dispositionWord === "unread") return "not-read";
  if (dispositionWord === "absent-verified") return "absent-verified";
  if (dispositionWord === "gated") return "gated";
  if (dispositionWord === "absent") return "absent";
  return "absent";
}

/** Plain words, one wording rule: "Not on record" when a fact was read and is absent; "Not available yet" when it was not read or could not be. */
export const NOT_ON_RECORD = "Not on record";
export const NOT_AVAILABLE_YET = "Not available yet";
/** A rail the row marks present whose value was not carried: the last resort (the free lookup carries the value). */
export const PRESENT_NO_VALUE = "On record";

function absentValue(state: InlineFactState): string {
  if (state === "gated") return "Paid lookup";
  if (state === "absent-verified" || state === "absent") return NOT_ON_RECORD;
  return NOT_AVAILABLE_YET;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dateLong(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return iso;
  return `${month} ${Number(m[3])}, ${m[1]}`;
}

function httpsCitationLabel(sec: Record<string, unknown>): string | null {
  const raw = asRecord(sec)?.citations;
  if (!Array.isArray(raw)) return null;
  for (const item of raw) {
    if (typeof item !== "string" || !/^https:\/\//i.test(item.trim())) continue;
    const url = item.trim();
    if (/arcgis\.com/i.test(url)) {
      const title = str(sec.title) ?? "County map layer";
      return `${title} (county GIS)`;
    }
    const named = customerSource(url);
    if (named && !/^https:\/\//i.test(named)) return named;
  }
  return null;
}

const SOURCE_NOT_ON_RECORD = "Source not on record.";

/**
 * A refusal reason in plain words. An engine reason can lead with a machine clause ("zoningDistrict rail refused for this
 * place_key: Not read: the city's ..."); when the whole line is not customer-safe, its plain tail after the first ": " is.
 */
function customerReason(raw: string): string {
  const whole = safeCustomer(raw, "");
  if (whole) return whole;
  const i = raw.indexOf(": ");
  return i > 0 ? safeCustomer(raw.slice(i + 2), "") : "";
}

function factDetail(sec: Record<string, unknown> | null, state: InlineFactState): string {
  if (!sec) return SOURCE_NOT_ON_RECORD;
  const data = asRecord(sec.data);
  const refusal = asRecord(sec.refusal);
  const sourceRaw = str(data?.sourceAdapter) || str(refusal?.producer) || str(data?.source) || str(data?.provenance);
  const vintageRaw = str(sec.asOf) || str(data?.asOf) || str(data?.sourceVintage) || str(data?.vintage);
  const source =
    httpsCitationLabel(sec) ??
    (sourceRaw ? customerSource(sourceRaw) : null) ??
    (vintageRaw && /^NFHL_/i.test(vintageRaw) ? "FEMA flood map" : null);
  const dated = dateLong(customerDate(vintageRaw) || "");
  const reasonRaw = str(sec.reason) || str(refusal?.declineReason) || str(refusal?.reason);
  const reason = reasonRaw ? customerReason(reasonRaw) : "";
  const bits: string[] = [];
  if (source) bits.push(source);
  if (dated) bits.push(dated);
  if (reason) bits.push(reason);
  if (bits.length) return safeCustomer(bits.join(". "), SOURCE_NOT_ON_RECORD);
  if (state === "unknown" || state === "refused" || state === "not-read" || state === "gated") {
    return SOURCE_NOT_ON_RECORD;
  }
  return SOURCE_NOT_ON_RECORD;
}

function districtCode(data: Record<string, unknown> | null): string | null {
  const code = str(data?.district);
  if (!code) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9./-]{0,12}$/.test(code)) return null;
  if (code.includes("_")) return null;
  return code;
}

function cityName(host: Record<string, unknown>): string | null {
  const city = asRecord(host.cityLimitsFact);
  const name = str(city?.cityName);
  if (!name) return null;
  return cleanAddress(name);
}

function zoningFact(host: Record<string, unknown>): InlineFact {
  const sec = section(host, "zoning");
  const state = stateOf(disposition(sec));
  if (!sec || state !== "present") {
    const reason = sec ? str(sec.reason) : null;
    const value =
      sec && reason && state === "absent-verified"
        ? safeCustomer(reason, absentValue(state))
        : sec
          ? absentValue(state)
          : NOT_AVAILABLE_YET;
    return { label: "Zoning", value, state: sec ? state : "absent" };
  }
  const data = asRecord(sec.data);
  const code = districtCode(data);
  const city = cityName(host);
  const value = code ? withZoningDate(city ? `${code} in ${city}` : code, data) : NOT_ON_RECORD;
  return { label: "Zoning", value: safeCustomer(value, NOT_ON_RECORD), state: "present" };
}

function landUseFact(host: Record<string, unknown>): InlineFact {
  const sec = section(host, "land-use");
  const state = stateOf(disposition(sec));
  if (!sec || state !== "present") {
    return { label: "Land use", value: sec ? absentValue(state) : NOT_AVAILABLE_YET, state: sec ? state : "absent" };
  }
  const data = asRecord(sec.data);
  const named = data ? landUseCustomerName(data) : null;
  const value = (named && cleanAddress(named)) || NOT_ON_RECORD;
  return { label: "Land use", value: safeCustomer(value, NOT_ON_RECORD), state: "present" };
}

function floodZoneCode(data: Record<string, unknown> | null): string | null {
  const zone = str(data?.floodZone);
  if (!zone) return null;
  if (!/^[A-Za-z0-9]{1,6}$/.test(zone)) return null;
  return zone.toUpperCase();
}

function floodFact(host: Record<string, unknown>): InlineFact {
  const sec = section(host, "flood");
  const state = stateOf(disposition(sec));
  if (!sec || state !== "present") {
    return { label: "Flood", value: sec ? absentValue(state) : NOT_AVAILABLE_YET, state: sec ? state : "absent" };
  }
  const data = asRecord(sec.data);
  const mix = floodMixHeadline(data);
  if (mix) return { label: "Flood", value: safeCustomer(mix, NOT_ON_RECORD), state: "present" };
  const zone = floodZoneCode(data);
  if (!zone) {
    return { label: "Flood", value: NOT_ON_RECORD, state: "present" };
  }
  const method = str(data?.method);
  const point = method === "point-on-surface" ? ", read at a point on the parcel" : "";
  const value = `Zone ${zone}${point}`;
  return { label: "Flood", value: safeCustomer(value, `Zone ${zone}`), state: "present" };
}

function feet(v: unknown): string | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return String(v);
}

function setbackFact(host: Record<string, unknown>): InlineFact {
  const sec = section(host, "setbacks-envelope");
  const state = stateOf(disposition(sec));
  if (!sec || state !== "present") {
    return {
      label: "Setbacks",
      value: sec ? absentValue(state) : NOT_AVAILABLE_YET,
      state: sec ? state : "absent",
    };
  }
  const data = asRecord(sec.data);
  /* Owner spec 12-23: a whole-lot envelope has no setbacks to check against. The check is "not judged", never a pass. */
  if (data?.envelopeBasis === "whole_lot_no_setbacks_on_record") {
    return { label: "Setbacks", value: "Not judged. Whole lot: no setbacks on record", state: "absent" };
  }
  const front = feet(data?.frontFt);
  const side = feet(data?.sideFt);
  const rear = feet(data?.rearFt);
  const corner = feet(data?.cornerFt);
  if (!front && !side && !rear && !corner) {
    return { label: "Setbacks", value: NOT_ON_RECORD, state: "present" };
  }
  const part = (n: string | null, word: string) => (n ? `${n} ft ${word}` : `${word} not stated`);
  const value = [part(front, "front"), part(side, "side"), part(rear, "rear"), part(corner, "corner")].join(", ");
  return { label: "Setbacks", value: safeCustomer(value, NOT_ON_RECORD), state: "present" };
}

function stampFact(host: Record<string, unknown>, id: (typeof FACT_ORDER)[number], fact: InlineFact): InlineFact {
  const sec = section(host, id);
  const refusal = asRecord(sec?.refusal);
  const code = str(refusal?.code);
  let next = fact;
  if (code === "studio-gated" || code === "lookup-gated" || code === "gated") {
    next = { ...fact, state: "gated", value: "Paid lookup" };
  }
  return { ...next, detail: factDetail(sec, next.state) };
}

// ---------------------------------------------------------------------------
// ONE DOOR `on` (WP-L). Every inline fact is the reader's: a value rendered
// from the section's data, or the reader's `words` verbatim. No local absence
// wording ("absent, verified", "Not on this result"), no local plan name
// ("Paid lookup"), no local land-use code table. A fact the reader did not
// return is omitted rather than worded here.
// ---------------------------------------------------------------------------

/** True when this result's facts come from the one-door reader. */
export function isOneDoorOn(host: Record<string, unknown>): boolean {
  return host.oneDoorMode === "on";
}

const ONE_DOOR_INLINE_STATE: Record<string, InlineFactState> = {
  value: "present",
  "not-on-record": "absent-verified",
  "not-applicable": "absent",
  "not-loaded": "not-read",
  held: "refused",
  "plan-gated": "gated",
  "lookup-gated": "gated",
  failed: "unknown",
};

const ONE_DOOR_LABELS: Record<(typeof FACT_ORDER)[number], string> = {
  zoning: "Zoning",
  "land-use": "Land use",
  flood: "Flood",
  "setbacks-envelope": "Setbacks",
};

/** A reader scalar in feet: a number, or a numeric string, printed verbatim. */
function readerFeet(v: unknown): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim())) return v.trim();
  return null;
}

function oneDoorValueText(id: (typeof FACT_ORDER)[number], data: Record<string, unknown> | null): string | null {
  if (!data) return null;
  if (id === "zoning") {
    const district = str(data.district);
    return district ? withZoningDate(district, data) : null;
  }
  if (id === "land-use") return oneDoorLandUseValue(data);
  if (id === "flood") {
    const mix = floodMixHeadline(data);
    if (mix) return mix;
    const zone = str(data.floodZone) ?? str(data.zone);
    if (zone) {
      const point = str(data.method) === "point-on-surface" ? ", read at a point on the parcel" : "";
      return `Zone ${zone.toUpperCase()}${point}`;
    }
    return str(data.value);
  }
  const front = readerFeet(data.frontFt);
  const side = readerFeet(data.sideFt);
  const rear = readerFeet(data.rearFt);
  const corner = readerFeet(data.cornerFt);
  if (!front && !side && !rear && !corner) return null;
  const part = (n: string | null, word: string) => (n ? `${n} ft ${word}` : null);
  return [part(front, "front"), part(side, "side"), part(rear, "rear"), part(corner, "corner")]
    .filter((x): x is string => !!x)
    .join(", ");
}

function oneDoorDetail(oneDoor: Record<string, unknown>, sec: Record<string, unknown>): string | undefined {
  const source = asRecord(oneDoor.source);
  const adapter = str(source?.adapter);
  const named = adapter ? customerSource(adapter) : null;
  const dated = dateLong(customerDate(str(sec.asOf) || str(source?.asOf) || str(source?.vintage)) || "");
  const bits = [named, dated].filter((b): b is string => !!b);
  return bits.length ? bits.join(". ") : undefined;
}

export function oneDoorFacts(host: Record<string, unknown>): InlineFact[] {
  const out: InlineFact[] = [];
  for (const id of FACT_ORDER) {
    const sec = section(host, id);
    const oneDoor = asRecord(sec?.oneDoor);
    const state = str(oneDoor?.state);
    if (!sec || !oneDoor || !state) continue;
    const rawWords = typeof oneDoor.words === "string" ? oneDoor.words : "";
    const words = state === "held" ? plainHeldWords(rawWords) : rawWords;
    const value = state === "value" ? oneDoorValueText(id, asRecord(sec.data)) : null;
    /* A land-use value that is only a bare county code is "Not on record", never the code. */
    const text = value ?? (state === "value" && id === "land-use" && !words ? NOT_ON_RECORD : words);
    if (!text) continue;
    const detail = oneDoorDetail(oneDoor, sec);
    out.push({
      label: ONE_DOOR_LABELS[id],
      value: text,
      state: ONE_DOOR_INLINE_STATE[state] ?? "unknown",
      ...(detail ? { detail } : {}),
    });
  }
  return out;
}

export function fourFacts(host: Record<string, unknown>): InlineFact[] {
  if (isOneDoorOn(host)) return oneDoorFacts(host);
  const byId: Record<(typeof FACT_ORDER)[number], InlineFact> = {
    zoning: zoningFact(host),
    "land-use": landUseFact(host),
    flood: floodFact(host),
    "setbacks-envelope": setbackFact(host),
  };
  return FACT_ORDER.map((id) => stampFact(host, id, byId[id]));
}

/**
 * Optional full-read facts (engine facts.lotDimensions / facts.publicOwner). Shown only
 * from the value's own display string; nothing is computed here. publicOwner is
 * positive-only: it is set when the owner is a public body, and absent otherwise.
 */
function displayOf(host: Record<string, unknown>, key: string): string | null {
  const v = asRecord(asRecord(asRecord(host.facts)?.[key])?.value);
  const d = str(v?.display);
  return d ? safeCustomer(d, "") || null : null;
}

export function lotDimensionsFact(host: Record<string, unknown>): InlineFact | null {
  const d = displayOf(host, "lotDimensions");
  return d ? { label: "Lot size", value: d, state: "present" } : null;
}

export function publicOwnerFact(host: Record<string, unknown>): InlineFact | null {
  const d = displayOf(host, "publicOwner");
  return d ? { label: PUBLIC_OWNER_LABEL, value: d, state: "present" } : null;
}

// Nick 12-11: "Publicly owned is fine."
export const PUBLIC_OWNER_LABEL = "Publicly owned";
export const BUILDABLE_AREA_LABEL = "Buildable area";
export const VACANT_LABEL = "Vacant";

/** Whole feet, rounded DOWN: a box that reads one foot short still fits; one that reads long does not. */
function wholeFeetDown(n: number): number {
  return Math.floor(n + 0.05);
}

/**
 * Site-to-house (Nick 12-11 ruling 6). The modelled envelope's width and depth, from the draw's own
 * `envelopeDimensions` (computed once, in the api-server's envelopeDimensions.ts). Positive-only: absent unless the
 * block is exactly the modelled shape. Never an area. Never for a public owner (ruling 4; withExtraFacts).
 */
export function envelopeDimensionsFact(host: Record<string, unknown>): InlineFact | null {
  const d = asRecord(asRecord(host.draw)?.envelopeDimensions);
  const wholeLot = d?.envelopeBasis === "whole_lot_no_setbacks_on_record";
  if (!d || d.status !== "modelled") return null;
  if (wholeLot ? d.basis !== "whole lot, no setbacks on record" : d.basis !== "modelled from setbacks") return null;
  const w = d.maxWidthFt;
  const h = d.maxDepthFt;
  if (typeof w !== "number" || typeof h !== "number" || !Number.isFinite(w) || !Number.isFinite(h)) return null;
  const ww = wholeFeetDown(w);
  const dd = wholeFeetDown(h);
  if (ww <= 0 || dd <= 0) return null;
  return {
    label: BUILDABLE_AREA_LABEL,
    value: `${ww} ft x ${dd} ft (modelled, not a survey)`,
    state: "present",
    detail: wholeLot
      ? "Whole lot: no setbacks on record. No setbacks are on record for this parcel; the envelope is the whole lot. Modelled from the lot outline, not a survey."
      : "Modelled from the city's setbacks and the lot outline. Not a survey.",
  };
}

/**
 * Positive-only: a Vacant row exists only when the record says the roll shows no recorded improvements. The definition
 * (engine `vacantFromRoll`) is a STATED ASSUMPTION for Nick to confirm or correct; this card only reads its verdict.
 */
export function vacantFact(host: Record<string, unknown>): InlineFact | null {
  const v = asRecord(asRecord(asRecord(host.facts)?.vacant)?.value);
  if (!v || v.vacant !== true) return null;
  return { label: VACANT_LABEL, value: "No recorded improvements", state: "present", detail: "The county roll records no improvements on this parcel." };
}

function factsForQuestion(host: Record<string, unknown>): InlineFact[] {
  const all = fourFacts(host);
  const question = str(host.question);
  if (!question) return all;
  const q = question.toLowerCase();
  const want: string[] = [];
  if (/flood/.test(q)) want.push("Flood");
  if (/zon/.test(q)) want.push("Zoning");
  if (/setback|build|envelope/.test(q)) want.push("Setbacks");
  if (/land use|\buse\b/.test(q)) want.push("Land use");
  if (!want.length) return all;
  const picked = all.filter((f) => want.includes(f.label));
  for (const fact of all) {
    if (picked.length >= 4) break;
    if (!picked.includes(fact)) picked.push(fact);
  }
  return picked.slice(0, 4);
}

function addressOf(host: Record<string, unknown>): string {
  const fromLabel = cleanAddress(str(host.label));
  const draw = asRecord(host.draw);
  const fromDraw = cleanAddress(str(draw?.label));
  const hitList = Array.isArray(host.findParcelHits)
    ? host.findParcelHits
    : Array.isArray(host.hits)
      ? host.hits
      : [];
  const fromHit = cleanAddress(str(asRecord(hitList[0])?.situsAddress));
  // Stub / free lookup: `label` carries the full composed situs; `draw.label`
  // historically short-circuited before city/ZIP (P-270).
  if (fromLabel && (isFlatStubHost(host) || !fromDraw || fromLabel.length >= fromDraw.length)) {
    return fromLabel;
  }
  if (fromDraw) return fromDraw;
  if (fromHit) return fromHit;
  if (fromLabel) return fromLabel;
  const id = str(host.parcelNodeId);
  if (id) return `Parcel ${id}`;
  return "This parcel";
}

export function answerLineFromHost(host: Record<string, unknown>): string {
  if (isOneDoorOn(host)) {
    // ONE DOOR on: the reader's values and words, verbatim (no customer-reason rewrite).
    const bits = oneDoorFacts(host)
      .filter((f) => f.label !== "Setbacks")
      .map((f) => `${f.label}: ${f.value}`);
    return bits.length ? `${addressOf(host)}. ${bits.join(". ")}.` : `${addressOf(host)}.`;
  }
  const facts = fourFacts(host).filter((f) => f.label !== "Setbacks");
  const bits = facts.map((f) => `${f.label}: ${f.value}`);
  const owner = publicOwnerFact(host);
  if (owner) bits.push(`Owner: ${owner.value}`);
  const line = `${addressOf(host)}. ${bits.join(". ")}.`;
  return safeCustomer(line, `${addressOf(host)}.`);
}

function parcelId(host: Record<string, unknown>): string | null {
  return str(host.parcelNodeId);
}

/** A public owner is never a buildable lot: the setback tile goes, and the public-owner line leads. */
/** True when the record says the owner is public, even if the caller is not granted the owner rails (publicOwnerSuppress). */
export function publicOwnerSuppressed(host: Record<string, unknown>): boolean {
  const sup = asRecord(asRecord(host.facts)?.publicOwnerSuppress);
  return sup?.state === "value" && sup.value === true;
}

function withExtraFacts(host: Record<string, unknown>, base: InlineFact[]): InlineFact[] {
  const owner = publicOwnerFact(host);
  const suppressed = !!owner || publicOwnerSuppressed(host);
  const lot = lotDimensionsFact(host);
  const core = suppressed ? base.filter((f) => f.label !== "Setbacks") : base;
  /* Ruling 4: a publicly owned parcel gets no envelope row and no vacant claim. */
  const envelope = suppressed ? null : envelopeDimensionsFact(host);
  const vacant = suppressed ? null : vacantFact(host);
  return [...(owner ? [owner] : []), ...core, ...(lot ? [lot] : []), ...(envelope ? [envelope] : []), ...(vacant ? [vacant] : [])];
}

/**
 * A single-parcel STUB read (find_parcel before the full read is paid): the flat rail states sit on the record
 * and no brief section does. Its draw is the free outline (ring and frame only). The facts are the rails' own
 * states, never a value the stub does not carry.
 */
export function isFlatStubHost(host: Record<string, unknown>): boolean {
  if (sectionsOf(host).length > 0) return false;
  if (!str(host.parcelNodeId)) return false;
  return STUB_FACTS.some(([, , rail]) => typeof host[rail] === "string");
}

function singleCard(
  host: Record<string, unknown>,
  shareUrl: string | null,
): InlineCard {
  const address = addressOf(host);
  if (isFlatStubHost(host)) {
    /* A stub tile has no source: no detail line (never the "Source not on record." placeholder). */
    const facts = carouselFacts(host)
      /* A land use rail marked present with no description to show: the full read says "Not on record" (a bare county code is never a value), so the free card does too, never a bare "On record" (Grok QA 12-12). */
      .map((f) => (f.label === "Land use" && f.value === PRESENT_NO_VALUE ? { ...f, value: NOT_ON_RECORD } : f))
      .map((f) =>
        f.detail === SOURCE_NOT_ON_RECORD ? { label: f.label, value: f.value, state: f.state } : f,
      );
    return {
      layout: "single",
      title: address,
      answer: carouselAnswerLine(host, facts),
      facts,
      expandUrl: shareUrl,
      shareUrl,
      items: [],
      moreCount: 0,
    };
  }
  return {
    layout: "single",
    title: address,
    answer: answerLineFromHost(host),
    facts: withExtraFacts(host, factsForQuestion(host)),
    ...(publicOwnerSuppressed(host) ? { suppressBuildable: true } : {}),
    expandUrl: shareUrl,
    shareUrl,
    items: [],
    moreCount: 0,
  };
}

const RAIL_WORDS: Record<string, string> = {
  zoning: "Zoning",
  landUse: "Land use",
  flood: "Flood",
  envelope: "Buildable envelope",
};

function railPhrase(name: string, raw: unknown): string {
  const label = RAIL_WORDS[name] ?? name;
  if (raw === "present") return `${label} on record`;
  if (raw === "absent" || raw === "absent-verified") return `${label} not on record`;
  /* The one door's held / plan-gated state reaches a stub as "refused": it is not confirmed yet, never "could not be read". */
  if (raw === "refused") return `${label} not confirmed yet`;
  if (raw === "unknown" || raw === "unread") return `${label} not available yet`;
  return `${label} not available yet`;
}

function rowHost(row: Record<string, unknown>): { id: string | null; answer: string } {
  const id = str(row.parcelNodeId);
  const stub = asRecord(row.stub) ?? asRecord(row.rails);
  const address =
    cleanAddress(str(row.label)) ??
    cleanAddress(str(stub?.label)) ??
    cleanAddress(str(row.query)) ??
    "Parcel on this selection";
  const rails = ["zoning", "landUse", "flood", "envelope"].map((name) => railPhrase(name, stub?.[name]));
  const answer = safeCustomer(`${address}. ${rails.join(". ")}.`, address);
  return { id, answer };
}

function carousel(
  title: string,
  items: InlineItem[],
  moreCount: number,
  shareUrl: string | null,
): InlineCard {
  const shown = items.length;
  const answer =
    moreCount > 0
      ? `${shown} parcels on this card. ${moreCount} more on the card page.`
      : `${shown} parcels.`;
  return {
    layout: "carousel",
    title,
    answer: safeCustomer(answer, `${shown} parcels.`),
    facts: [],
    expandUrl: shareUrl,
    shareUrl,
    items,
    moreCount,
  };
}

/** The free lookup's display value for a public rail (Nick 12-12), from the stub's own `values`. */
function stubValue(host: Record<string, unknown>, stub: Record<string, unknown>, rail: string): string | null {
  const values = asRecord(stub.values) ?? asRecord(host.values);
  const v = values ? str(values[rail]) : null;
  return v ? safeCustomer(v, "") || null : null;
}

const STUB_FACTS: Array<[string, (typeof FACT_ORDER)[number], string]> = [
  ["Zoning", "zoning", "zoning"],
  ["Land use", "land-use", "landUse"],
  ["Flood", "flood", "flood"],
];

/**
 * A parcel in a list carries its own section only when a full read was made. Where it carries none, the row's own
 * rail state speaks: a rail the row marks present is never "Not available yet", and with no value text it says "On record" as a last resort (the free lookup carries `values`).
 */
function carouselFacts(host: Record<string, unknown>): InlineFact[] {
  const base = fourFacts(host).filter((f) => f.label !== "Setbacks");
  /* Live street-mode rows carry FLAT rail states (zoning, landUse, flood on the row); stub and rails are fallbacks. */
  const stub = asRecord(host.stub) ?? asRecord(host.rails) ?? host;
  const out: InlineFact[] = [];
  for (const [label, id, rail] of STUB_FACTS) {
    const have = base.find((f) => f.label === label);
    const sec = section(host, id);
    const word = str(stub[rail]);
    if (have && sec && (!word || have.state === "present")) {
      out.push(have);
      continue;
    }
    if (!word) {
      if (have) out.push(have);
      continue;
    }
    if (word === "present") out.push({ label, value: stubValue(host, stub, rail) ?? PRESENT_NO_VALUE, state: "present" });
    else if (word === "absent" || word === "absent-verified") out.push({ label, value: stubValue(host, stub, `${rail}Note`) ?? NOT_ON_RECORD, state: "absent-verified" });
    else if (have && have.state !== "absent") out.push(have);
    else if (word === "refused") out.push({ label, value: HELD_PLAIN, state: "refused" });
    else out.push({ label, value: NOT_AVAILABLE_YET, state: stateOf(word) });
  }
  return out;
}

/**
 * A carousel item's answer line says what the item's own facts say. The answer used to come from the full-read
 * facts while the facts came from the row's rails, so one item read "Zoning: Not available yet" above a
 * "Zoning: On record" fact (live find_nearest_parcels, Bastrop, 12-11).
 */
function carouselAnswerLine(host: Record<string, unknown>, facts: InlineFact[]): string {
  const bits = facts.map((f) => `${f.label}: ${f.value}`);
  if (!isOneDoorOn(host)) {
    const owner = publicOwnerFact(host);
    if (owner) bits.push(`Owner: ${owner.value}`);
  }
  const line = bits.length ? `${addressOf(host)}. ${bits.join(". ")}.` : `${addressOf(host)}.`;
  // ONE DOOR on keeps the reader's words verbatim, as answerLineFromHost does.
  return isOneDoorOn(host) ? line : safeCustomer(line, `${addressOf(host)}.`);
}

function itemsFromParcels(
  parcels: unknown[],
  mint: (id: string) => string | null,
): { items: InlineItem[]; moreCount: number } {
  const hosts = parcels.map(asRecord).filter((p): p is Record<string, unknown> => !!p);
  const moreCount = Math.max(0, hosts.length - CAROUSEL_MAX);
  const items: InlineItem[] = [];
  for (const host of hosts.slice(0, CAROUSEL_MAX)) {
    const id = parcelId(host) ?? "";
    const facts = carouselFacts(host);
    items.push({
      parcelNodeId: id,
      answer: carouselAnswerLine(host, facts),
      actionLabel: "Open",
      actionUrl: id ? mint(id) : null,
      title: addressOf(host),
      facts,
    });
  }
  return { items, moreCount };
}

function itemsFromRows(
  rows: unknown[],
  mint: (id: string) => string | null,
): { items: InlineItem[]; moreCount: number } {
  const recs = rows.map(asRecord).filter((r): r is Record<string, unknown> => !!r);
  const moreCount = Math.max(0, recs.length - CAROUSEL_MAX);
  const items: InlineItem[] = [];
  for (const row of recs.slice(0, CAROUSEL_MAX)) {
    const read = rowHost(row);
    items.push({
      parcelNodeId: read.id ?? "",
      answer: read.answer,
      actionLabel: "Open",
      actionUrl: read.id ? mint(read.id) : null,
    });
  }
  return { items, moreCount };
}

/**
 * Returns the inline card for a parcel read, a parcel list of at least three,
 * or a screen of at least three rows. Returns null when this result is not
 * one of those shapes (the widget keeps its previous view).
 */
const DECLARED_ERROR_STATUS = new Set([
  "error",
  "refused",
  "not_implemented",
  "degraded",
  "not_ready",
  "credit_required",
]);

export function composeInlineCard(
  data: Record<string, unknown>,
  shareUrl: string | null,
  mintParcelLink: (parcelNodeId: string) => string | null,
): InlineCard | null {
  if (typeof data.status === "string" && DECLARED_ERROR_STATUS.has(data.status)) return null;
  const parcels = Array.isArray(data.parcels) ? data.parcels : null;
  const topDraw = asRecord(data.draw);
  const topBrief = sectionsOf(data).length > 0;
  if (parcels && parcels.length >= CAROUSEL_MIN && !topDraw) {
    const built = itemsFromParcels(parcels, mintParcelLink);
    // Near and street modes read full records for only some hits; count every
    // hit, not just the ones on the card (fix register B2: "5 of 12", not "5").
    const hitsCount = Array.isArray(data.hits) ? data.hits.length : 0;
    const received = typeof data.received === "number" && Number.isFinite(data.received) ? data.received : 0;
    const total = Math.max(parcels.length, hitsCount, received);
    const shown = built.items.length;
    const more = Math.max(built.moreCount, total - shown);
    const title = total === shown ? `${shown} parcels` : `${shown} of ${total} parcels`;
    return carousel(title, built.items, more, shareUrl);
  }
  /* The card's Open button reads with parcelNodeId as a one-element list (depth node), so the full read comes back as a
   * batch of one: `parcels: [<the whole record>]`, no top-level draw or brief. That is a single parcel read and gets the
   * same single card (zoning, flood, setbacks, lot size) the string-id read gets, linked to that parcel's own card page. */
  const onlyFull = parcels && parcels.length === 1 && !topDraw && !topBrief ? asRecord(parcels[0]) : null;
  const noMiss = !Array.isArray(data.notFound) || data.notFound.length === 0;
  if (onlyFull && noMiss && !Array.isArray(data.rows) && !isFlatStubHost(onlyFull) && (sectionsOf(onlyFull).length > 0 || asRecord(onlyFull.draw))) {
    const id = parcelId(onlyFull);
    return singleCard(onlyFull, (id ? mintParcelLink(id) : null) ?? shareUrl);
  }
  const rows = Array.isArray(data.rows) ? data.rows : null;
  if (rows && rows.length >= CAROUSEL_MIN && !topDraw) {
    const built = itemsFromRows(rows, mintParcelLink);
    const screen = asRecord(data.screen);
    const name = cleanAddress(str(screen?.name) ?? str(data.name));
    return carousel(name ?? "Selected parcels", built.items, built.moreCount, shareUrl);
  }
  if (topDraw || (topBrief && !(parcels && parcels.length >= CAROUSEL_MIN))) {
    return singleCard(data, shareUrl);
  }
  /* Round 3: ONE parcel read for free with no outline (Jarrell 48491:R012163 has no geometry on record) carried a flat
   * stub and no draw, so no card was composed and the panel fell through to the multi-row Screening board. A single
   * parcel is a single card, however little of it is drawn. */
  const notFound = Array.isArray(data.notFound) ? data.notFound : [];
  if (notFound.length === 0 && !(rows && rows.length > 0)) {
    const only = parcels && parcels.length === 1 ? asRecord(parcels[0]) : null;
    if (only && isFlatStubHost(only)) return singleCard(only, shareUrl);
    if (!parcels && isFlatStubHost(data)) return singleCard(data, shareUrl);
  }
  return null;
}

export function attachInlineCard(
  data: Record<string, unknown>,
  shareUrl: string | null,
  mintParcelLink: (parcelNodeId: string) => string | null = () => null,
): Record<string, unknown> {
  const card = composeInlineCard(data, shareUrl, mintParcelLink);
  if (!card) return data;
  return { ...data, inlineCard: card };
}
