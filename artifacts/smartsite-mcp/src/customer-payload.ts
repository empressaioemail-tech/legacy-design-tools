/**
 * The assistant reads the tool output (text and structuredContent), so it gets customer words only.
 *
 * Whitelist, not blacklist: a free-text string (anything with whitespace in it) is kept only when it passes
 * `isCustomerText`. Otherwise it becomes the customer sentence for its state, or is dropped. A string with no
 * whitespace is an identifier or an enum token (state codes, ids, tool and mode names) and is kept, except where it
 * names a source, which maps to a customer label or is dropped. URLs, ids, dates and numbers are never touched.
 */
import { TEXAS_ONLY_NOT_APPLICABLE, TEXAS_ONLY_WORDS } from "./coverage.js";
import { NOT_AVAILABLE_YET, NOT_ON_RECORD } from "./inline-card.js";
import { HELD_PLAIN, customerSource, floodMixHeadline, landUseCustomerName, plainHeldWords } from "./card/panel-lib.js";

const HELD_RE = /Held while we verify this source/gi;

/** Words that only make sense inside the pipeline. */
const INTERNAL_WORDS =
  /\b(rail|rails|place_key|atoms?|slates?|gated?|bak(?:e|ed|ing)|ledger|writers?|ruling|probe|corpus|registry|staged|staging|CONFIRMED_\w*|adapter|provenance)\b|@empressaio\/|\bCONFIRMED_/i;
const SNAKE = /\b[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+\b/;
const ADAPTER_ID = /-v\d+\b/i;
const CAMEL = /\b[a-z]+[A-Z][A-Za-z]*\b/;
const CALL = /\b\w+\([^)]*\)/;
const QUOTED_DATE = /['"][^'"]*\d{4}-\d{2}-\d{2}[^'"]*['"]|\(\s*\d{4}-\d{2}-\d{2}/;
const TICKET = /\b[A-Z]-\d{2,}\b/;

/** True when a free-text string is safe to show a customer, and so to give the model. */
export function isCustomerText(text: string): boolean {
  if (!text.trim()) return true;
  return !(
    INTERNAL_WORDS.test(text) ||
    SNAKE.test(text) ||
    ADAPTER_ID.test(text) ||
    CAMEL.test(text) ||
    CALL.test(text) ||
    QUOTED_DATE.test(text) ||
    TICKET.test(text)
  );
}

/** Keys whose string value names a source. */
export const SOURCE_KEYS = new Set(["adapter", "sourceAdapter", "sourceTier", "producer"]);
/** Keys that name a source but also appear as plain tokens elsewhere (an anchor's source): handled only when machine-shaped. */
const LOOSE_SOURCE_KEYS = new Set(["provenance", "source"]);
/** Internal refusal codes that carry no customer meaning. */
const INTERNAL_TOKENS = /^(engine-refused|cell-miss|malformed-cell|unaccounted)$/;
/** Search results state their own counting rule and rail names in words; a declared refusal is its own contract. */
const SKIP_KEYS = new Set(["countingRule", "constraintMatched", "constraintExcluded", "constraintNotEvaluated", "matched", "excluded", "notEvaluated", "unmeasuredPctByRail"]);
const DECLARED = new Set(["error", "refused", "not_implemented", "degraded", "not_ready", "credit_required"]);

const URL_RE = /^https?:\/\//i;
const DATE_RE = /^\d{4}-\d{2}(-\d{2})?([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const ID_RE = /^\d{5}:[A-Za-z0-9._-]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a leaf the check does not apply to: a URL, an id, a date, or a single token (enum or code). */
export function isExemptLeaf(s: string): boolean {
  const t = s.trim();
  return URL_RE.test(t) || DATE_RE.test(t) || ID_RE.test(t) || UUID_RE.test(t) || !/\s/.test(t);
}

function isRec(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** The customer sentence for a state, or null when the state has nothing to say. */
function sentenceFor(state: string | null): string | null {
  if (!state) return null;
  if (state === "held") return HELD_PLAIN;
  if (/^(not-on-record|not-applicable|absent|absent-verified)$/.test(state)) return NOT_ON_RECORD;
  if (/^(refused|unknown|unread|not-read|not-loaded|failed)$/.test(state)) return NOT_AVAILABLE_YET;
  return null;
}

function cleanLandUse(data: Record<string, unknown>): Record<string, unknown> {
  if (typeof data.landUseCode !== "string" && typeof data.code !== "string") return data;
  const named = landUseCustomerName(data);
  const out = { ...data };
  if (named) {
    if (typeof out.description !== "string" || !out.description.trim()) out.description = named;
    return out;
  }
  /* no description and no published code table: a bare code is not an answer */
  delete out.landUseCode;
  if (out.landUseDescription === undefined && out.description === undefined) delete out.code;
  return out;
}

/** The flood section's data: the lead zone is the majority zone, and a headline models read first. */
function cleanFlood(data: Record<string, unknown>): Record<string, unknown> {
  const headline = floodMixHeadline(data);
  if (!headline) return data;
  const lead = /^(?:Mostly|Largest share) Zone ([A-Za-z0-9]+)/.exec(headline)?.[1];
  return { ...data, ...(lead ? { floodZone: lead } : {}), floodHeadline: headline };
}

function walk(value: unknown, key: string | null, state: string | null): unknown {
  if (typeof value === "string") {
    const s = value.replace(HELD_RE, HELD_PLAIN);
    if (INTERNAL_TOKENS.test(s.trim())) return undefined;
    /* The shared reason code is worded, never printed; a `reasonCode` / `code` field keeps it. */
    if (s === TEXAS_ONLY_NOT_APPLICABLE && key !== "reasonCode" && key !== "code") return TEXAS_ONLY_WORDS;
    const loose = !!key && LOOSE_SOURCE_KEYS.has(key) && (SNAKE.test(s) || ADAPTER_ID.test(s) || /^@/.test(s));
    if (isExemptLeaf(s) && !(key && SOURCE_KEYS.has(key)) && !loose) return s;
    if (key && (SOURCE_KEYS.has(key) || loose) && !/\s/.test(s.trim())) {
      if (URL_RE.test(s)) return s;
      const named = customerSource(s);
      return named && named !== s ? named : undefined;
    }
    if (isCustomerText(s)) return s;
    if (key === "agentGuidance") return "Say only what the record states, and do not invent a value.";
    if (key === "reason" || key === "declineReason" || key === "basis" || key === "note") return sentenceFor(state) ?? undefined;
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((v) => walk(v, null, state)).filter((v) => v !== undefined);
  }
  if (isRec(value)) {
    let base: Record<string, unknown> = value;
    if (base.id === "land-use" && isRec(base.data)) base = { ...base, data: cleanLandUse(base.data) };
    if (base.id === "flood" && isRec(base.data)) base = { ...base, data: cleanFlood(base.data) };
    if (key === "landUseCode" && typeof base.value === "string" && !landUseCustomerName({ landUseCode: base.value })) {
      const { value: _gone, ...rest } = base;
      base = { ...rest, ...(rest.words ? {} : { words: NOT_ON_RECORD }) };
    }
    const own = typeof base.state === "string" ? base.state : typeof base.disposition === "string" ? base.disposition : state;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(base)) {
      if (SKIP_KEYS.has(k)) {
        out[k] = v;
        continue;
      }
      const next = walk(v, k, own);
      if (next !== undefined) out[k] = next;
    }
    if (typeof out.words === "string" && out.state === "held") out.words = plainHeldWords(out.words);
    return out;
  }
  return value;
}

export function customerizePayload(data: Record<string, unknown>): Record<string, unknown> {
  if (typeof data.status === "string" && DECLARED.has(data.status)) return data;
  return walk(data, null, null) as Record<string, unknown>;
}
