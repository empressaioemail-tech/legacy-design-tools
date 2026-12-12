/**
 * The assistant reads the tool output (text and structuredContent), so it gets customer words too.
 * Internal reader sentences, package ids, staging table names, ruling references and bare county
 * land-use codes never reach it. State codes (state, disposition, code) are kept.
 */
import { HELD_PLAIN, customerSource, landUseCustomerName, plainHeldWords } from "./card/panel-lib.js";

const INTERNAL = /(@empressaio\/|rail-writer-registry|operator ruling|_staging\b|engine-refused|tx_zoning_district)/i;
const HELD_RE = /Held while we verify this source/gi;
/** Keys whose string value names a source or a reason; mapped to a customer label, else dropped. */
const SOURCE_KEYS = new Set(["adapter", "sourceAdapter", "producer", "provenance", "source", "reason", "declineReason"]);

function isRec(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function cleanLandUse(data: Record<string, unknown>): Record<string, unknown> {
  const named = landUseCustomerName(data);
  const out = { ...data };
  if (named) {
    if (typeof out.description !== "string" || !out.description.trim()) out.description = named;
    return out;
  }
  /* no description and no code table: a bare code is not an answer */
  delete out.landUseCode;
  delete out.code;
  return out;
}

function walk(value: unknown, key: string | null): unknown {
  if (typeof value === "string") {
    let s = value.replace(HELD_RE, HELD_PLAIN);
    if (key && SOURCE_KEYS.has(key) && key !== "reason") {
      const named = customerSource(s);
      if (named === null || INTERNAL.test(s)) return named && !INTERNAL.test(named) ? named : undefined;
      s = named;
    }
    return INTERNAL.test(s) ? undefined : s;
  }
  if (Array.isArray(value)) {
    return value.map((v) => walk(v, null)).filter((v) => v !== undefined);
  }
  if (isRec(value)) {
    const base = value.id === "land-use" && isRec(value.data) ? { ...value, data: cleanLandUse(value.data) } : value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(base)) {
      const next = walk(v, k);
      if (next !== undefined) out[k] = next;
    }
    if (typeof out.words === "string" && out.state === "held") out.words = plainHeldWords(out.words);
    return out;
  }
  return value;
}

export function customerizePayload(data: Record<string, unknown>): Record<string, unknown> {
  return walk(data, null) as Record<string, unknown>;
}
