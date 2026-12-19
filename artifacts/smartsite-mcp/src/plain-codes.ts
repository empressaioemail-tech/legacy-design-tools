/**
 * One plain sentence for every refusal, error and status code this server
 * emits. The assistant reads the text of a tool result aloud, so the text
 * carries the sentence; the machine code stays in structuredContent (`code`,
 * and the original `reason`) where a card or a client can still read it.
 */
import { COUNTY_BY_FIPS, REFUSAL_PLAIN } from "./card/panel-lib.js";
import type { ToolResult } from "./tools-types.js";

/** Defined next to the card (panel-lib REFUSAL_PLAIN) so the card and the tool text share one table. */
export const PLAIN_CODE_SENTENCES: Readonly<Record<string, string>> = {
  tile_source_not_configured: "The aerial photo is not available right now.",
  tile_unavailable: "The aerial photo is not available right now.",
  county_out_of_coverage: "Smart Site doesn't cover this county yet.",
  ...REFUSAL_PLAIN,
  /* Not in the card table: the served card must not carry this token (htmlContractViolations). */
  export_format_unknown: "That file format is not available for this report. Nothing was charged.",
  building_unusable: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  building_not_supported: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  no_building: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  bad_ring: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  ring_too_short: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  ring_too_long: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  ring_out_of_range: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  bad_label: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  label_too_long: "Your building could not be used for this file. Nothing was charged. Place it again on the lot and ask once more.",
  study_unavailable: "The Flood and Drainage zones are not available for this property right now. Nothing was charged.",
  atom_path_pending: "That part of the property read is not available yet.",
};

const FILE_LINK_SENTENCE = "That file link cannot be used.";
/** place_my_plan and with_building codes: plan_*, room_*, with_building_*, rooms_off. */
const OWN_PLAN_CODE_RE = /^(plan_[a-z0-9_]+|room_[a-z0-9_]+|with_building_[a-z0-9_]+|rooms_off)$/;
const OWN_PLAN_SENTENCE = "Smart Site could not use your plan file for this. Nothing was placed or charged.";
export const GENERIC_PLAIN_SENTENCE = "Smart Site could not run this request as asked.";
const TOKEN_RE = /^[a-z0-9]+([_-][a-z0-9]+)+_?$/;

/** True for a registered code or any machine-shaped token (snake_case or kebab-case, no spaces). */
export function isRawCode(value: string): boolean {
  const v = value.trim();
  return Object.prototype.hasOwnProperty.call(PLAIN_CODE_SENTENCES, v) || TOKEN_RE.test(v);
}

const RAIL_WORDS: Record<string, string> = {
  acreage: "acreage", landUse: "land use", cityLimits: "city limits", etj: "ETJ", zoningDistrict: "zoning",
  flood: "flood", specialDistrict: "special districts", marketValue: "market value", landValue: "land value",
  improvementValue: "improvement value", yearBuilt: "year built",
};

function countyOf(body: Record<string, unknown>): string | null {
  const fips = typeof body.countyFips === "string" ? body.countyFips : /\b(48\d{3})\b/.exec(String(body.message ?? ""))?.[1];
  const name = fips ? COUNTY_BY_FIPS[fips] : undefined;
  return name ? `${name} County` : null;
}

/** The sentence for a code, naming the county and the field when the refusal body carries them. */
export function plainSentenceForBody(code: string, body: Record<string, unknown>): string {
  // Own plan file (place_my_plan, export_instrument with_building): the body's own message is already the plain sentence, and it
  // carries the specifics (which files, which unit, what to do next) a table sentence would lose.
  if (OWN_PLAN_CODE_RE.test(code.trim()) && typeof body.message === "string" && body.message.trim() && !isRawCode(body.message)) {
    return body.message.trim();
  }
  const county = countyOf(body);
  if (code === "constraint_projection_missing" && county) {
    return `Smart Site has not built its county-wide search for ${county} yet. I can still look up a specific address or parcel.`;
  }
  if (code === "constraint_rail_unmeasured") {
    const detail = asRecord(body.detail);
    const rail = typeof detail?.rail === "string" ? RAIL_WORDS[detail.rail] ?? null : null;
    const where = county ?? "that county";
    if (rail) return `Smart Site has not read ${rail} across ${where} yet, so a filter on it is not possible there.`;
  }
  return plainSentenceForCode(code);
}

export function plainSentenceForCode(code: string): string {
  const c = code.trim();
  if (Object.prototype.hasOwnProperty.call(PLAIN_CODE_SENTENCES, c)) return PLAIN_CODE_SENTENCES[c]!;
  if (OWN_PLAN_CODE_RE.test(c)) return OWN_PLAN_SENTENCE;
  if (c.startsWith("file_link_")) return FILE_LINK_SENTENCE;
  return GENERIC_PLAIN_SENTENCE;
}

const DECLARED_STATUS = new Set(["error", "refused", "not_implemented", "degraded", "not_ready", "credit_required"]);

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Swap a code-valued field for its sentence. Returns the code it replaced. */
function plainField(obj: Record<string, unknown>, key: string, whole?: Record<string, unknown>): string | null {
  const v = obj[key];
  if (typeof v !== "string" || !isRawCode(v)) return null;
  obj[key] = whole ? plainSentenceForBody(v.trim(), whole) : plainSentenceForCode(v);
  return v.trim();
}

function plainRecord(body: Record<string, unknown>): { next: Record<string, unknown>; code: string | null } {
  const next: Record<string, unknown> = { ...body };
  const reasonCode = plainField(next, "reason", body);
  const errorCode = plainField(next, "error", body);
  if (reasonCode && errorCode) delete next.error;
  for (const key of ["reasonDisplayText", "message", "upstreamBodyReason", "declineReason"]) plainField(next, key, body);
  const named = reasonCode ?? errorCode;
  if (named && typeof next.reasonDisplayText === "string" && !isRawCode(next.reasonDisplayText) && /^(constraint_projection_missing|constraint_rail_unmeasured)$/.test(named)) {
    next.reasonDisplayText = plainSentenceForBody(named, body);
  }
  delete next.errorClass;
  for (const listKey of ["refused", "misses", "notFound"]) {
    const list = next[listKey];
    if (!Array.isArray(list)) continue;
    next[listKey] = list.map((item) => {
      const rec = asRecord(item);
      return rec ? plainRecord(rec).next : item;
    });
  }
  const anchor = asRecord(next.anchorRead);
  if (anchor) {
    const a = { ...anchor };
    plainField(a, "reason");
    next.anchorRead = a;
  }
  const refusal = asRecord(next.refusal);
  if (refusal) {
    const r = { ...refusal };
    plainField(r, "code");
    plainField(r, "reason");
    next.refusal = r;
  }
  return { next, code: reasonCode ?? errorCode };
}

function isDeclared(body: Record<string, unknown>, isError: boolean): boolean {
  if (typeof body.status === "string" && DECLARED_STATUS.has(body.status)) return true;
  return isError && (typeof body.reason === "string" || typeof body.error === "string");
}

/**
 * Text parts of a declared refusal or error carry sentences, never codes.
 * structuredContent keeps the original body and gains `code`.
 */
export function plainifyResult<T extends ToolResult>(result: T): T {
  let code: string | null = null;
  let changed = false;
  const content = result.content.map((part) => {
    if (part.type !== "text" || typeof part.text !== "string") return part;
    let parsed: unknown;
    try {
      parsed = JSON.parse(part.text);
    } catch {
      return part;
    }
    const body = asRecord(parsed);
    if (!body || !isDeclared(body, result.isError === true)) return part;
    const out = plainRecord(body);
    code = code ?? out.code;
    changed = true;
    return { ...part, text: JSON.stringify(out.next) };
  });
  if (!changed) return result;
  const structured = asRecord(result.structuredContent);
  return {
    ...result,
    content,
    ...(structured && code ? { structuredContent: { ...structured, code } } : {}),
  };
}
