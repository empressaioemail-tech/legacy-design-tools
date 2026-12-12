/**
 * The operator-supplied parcel facts file for the county constraint index build
 * (--parcel-facts-file). The tier-1 bake carries no flood, cityLimits, etj or specialDistrict, so those
 * four rails are 100 percent unmeasured in pe_parcel_constraint_index. Their source is the Factory's
 * parcel_record, a different database that cortex holds no credential for (R-8). The sanctioned way in
 * is a file the operator exports read-only and hands to the build, the same pattern as
 * --parcel-keys-file. This module only PARSES that file; it never connects to anything.
 *
 * FORMAT: NDJSON, one object per parcel, county-scoped by the caller:
 *   {"key":"<fips>:<acct>",
 *    "flood":          {"sfha":true|false,"zones":["AE","X"]} | null,
 *    "cityLimits":     {"status":"incorporated"|"unincorporated","city":"<name>"|null} | null,
 *    "etj":            {"status":"present","city":"<name>"} | {"status":"absent","absentVerified":true} | null,
 *    "specialDistrict":{"names":["<id>", ...]} | {"absentVerified":true} | null}
 *
 * null (or a missing key) means UNMEASURED. Only a determination counts as measured:
 * - flood.sfha is the parcel-level SFHA answer (parcel_record resolveInSfha). A parcel whose SFHA answer
 *   is itself unknown is exported as flood:null, not as sfha:false. zones[0] is the primary zone
 *   (the largest-share row); an empty zones list under sfha:false is a mapped parcel with no zone letter.
 * - an ABSENT etj or special district counts only with absentVerified:true. Anything else is unmeasured.
 * - etj is NOT a parcel_record rail (the served etjStatus overlays tx_etj_boundary at request time). The export
 *   states only what parcel_record settles: an INCORPORATED parcel is outside every ETJ by law (P-376,
 *   incorporationSettlesEtj), so it exports etj absent with absentVerified:true; an unincorporated parcel
 *   exports etj:null. A "present" ETJ needs a ring read this file's source does not have; the parser accepts
 *   it for a later source.
 * - etj present needs a city name and specialDistrict names needs at least one id: a determination with
 *   no value to store cannot satisfy the table's value-iff-present check, so it stays unmeasured.
 * Strictness: a line that is not valid JSON, has no valid key, is over the line cap, or carries a rail in
 * the wrong shape is MALFORMED: skipped whole and counted, never partly applied.
 * Bounds: line length, total lines and a wall clock; hitting the lines or wall cap marks the load
 * truncated and the CLI refuses to use a partial file.
 */

import { StringDecoder } from "node:string_decoder";

export const PARCEL_FACTS_MAX_LINE_CHARS = 64 * 1024;
export const PARCEL_FACTS_MAX_LINES = 5_000_000;
export const PARCEL_FACTS_MAX_WALL_MS = 10 * 60 * 1000;
const MAX_LIST = 50;
const MAX_STRING = 200;
const KEY_RE = /^\d{5}:\S{1,100}$/;

export const PARCEL_FACT_RAILS = ["flood", "cityLimits", "etj", "specialDistrict"] as const;
export type ParcelFactRail = (typeof PARCEL_FACT_RAILS)[number];

/** One parcel's measured rails. A rail that is undefined is unmeasured. */
export type ParcelFacts = {
  flood?: { sfha: boolean; zone: string | null };
  /** "in-city" | "unincorporated": the only two values pe_pci_city_limits_grammar_chk admits. */
  cityLimits?: "in-city" | "unincorporated";
  etj?: { kind: "present"; city: string } | { kind: "absent" };
  specialDistrict?: { kind: "present"; districtId: string } | { kind: "absent" };
};

export type ParcelFactsLoad = {
  facts: Map<string, ParcelFacts>;
  linesRead: number;
  malformed: number;
  /** Well-formed lines whose key is not in the parcel-keys set (or not in the county). */
  ignoredKeys: number;
  duplicateKeys: number;
  /** Rails the file stated a determination for, among accepted lines. */
  measuredInFile: Record<ParcelFactRail, number>;
  /** Rails stated but not usable (etj present without a city, unverified absence, empty names). */
  unusableByRail: Record<ParcelFactRail, number>;
  truncated: "max-lines" | "wall-clock" | null;
};

const zeroRails = (): Record<ParcelFactRail, number> => ({ flood: 0, cityLimits: 0, etj: 0, specialDistrict: 0 });

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function cleanString(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" || t.length > MAX_STRING ? null : t;
}
function stringList(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_LIST) return null;
  const out: string[] = [];
  for (const item of v) {
    const s = cleanString(item);
    if (s === null) return null;
    out.push(s);
  }
  return out;
}

type LineResult =
  | { ok: false }
  | { ok: true; key: string; facts: ParcelFacts; stated: ParcelFactRail[]; unusable: ParcelFactRail[] };

/** Parse one NDJSON line. Pure. Any shape violation is `{ ok: false }` (malformed). */
export function parseParcelFactsLine(line: string): LineResult {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return { ok: false };
  }
  if (!isRecord(obj)) return { ok: false };
  const key = typeof obj.key === "string" ? obj.key.trim() : "";
  if (!KEY_RE.test(key)) return { ok: false };
  const facts: ParcelFacts = {};
  const stated: ParcelFactRail[] = [];
  const unusable: ParcelFactRail[] = [];

  const flood = obj.flood;
  if (flood !== undefined && flood !== null) {
    if (!isRecord(flood) || typeof flood.sfha !== "boolean") return { ok: false };
    const zones = stringList(flood.zones ?? []);
    if (zones === null) return { ok: false };
    facts.flood = { sfha: flood.sfha, zone: zones[0] ?? null };
    stated.push("flood");
  }

  const city = obj.cityLimits;
  if (city !== undefined && city !== null) {
    if (!isRecord(city)) return { ok: false };
    if (city.city !== undefined && city.city !== null && cleanString(city.city) === null) return { ok: false };
    if (city.status === "incorporated") facts.cityLimits = "in-city";
    else if (city.status === "unincorporated") facts.cityLimits = "unincorporated";
    else return { ok: false };
    stated.push("cityLimits");
  }

  const etj = obj.etj;
  if (etj !== undefined && etj !== null) {
    if (!isRecord(etj)) return { ok: false };
    if (etj.city !== undefined && etj.city !== null && cleanString(etj.city) === null) return { ok: false };
    stated.push("etj");
    if (etj.status === "present") {
      const name = cleanString(etj.city);
      if (name === null) unusable.push("etj");
      else facts.etj = { kind: "present", city: name };
    } else if (etj.status === "absent") {
      if (etj.absentVerified === true) facts.etj = { kind: "absent" };
      else unusable.push("etj");
    } else return { ok: false };
  }

  const sd = obj.specialDistrict;
  if (sd !== undefined && sd !== null) {
    if (!isRecord(sd)) return { ok: false };
    stated.push("specialDistrict");
    if (sd.names !== undefined) {
      const names = stringList(sd.names);
      if (names === null) return { ok: false };
      if (names.length === 0) unusable.push("specialDistrict");
      // The index holds one district id per parcel: the lexically first, as the serve adapter does.
      else facts.specialDistrict = { kind: "present", districtId: [...names].sort((a, b) => a.localeCompare(b))[0]! };
    } else if (sd.absentVerified === true) {
      facts.specialDistrict = { kind: "absent" };
    } else if (sd.absentVerified !== undefined) {
      unusable.push("specialDistrict");
    } else return { ok: false };
  }
  return { ok: true, key, facts, stated, unusable };
}

/**
 * Read an NDJSON stream of chunks into a per-key facts map, bounded in line length, line count and wall
 * clock. Keys outside `keys` (or, with no key set, outside the county) are counted and ignored.
 */
export async function loadParcelFacts(
  source: AsyncIterable<string | Uint8Array>,
  opts: {
    countyFips: string;
    keys?: ReadonlySet<string>;
    maxLineChars?: number;
    maxLines?: number;
    maxWallMs?: number;
    now?: () => number;
  },
): Promise<ParcelFactsLoad> {
  const maxLineChars = opts.maxLineChars ?? PARCEL_FACTS_MAX_LINE_CHARS;
  const maxLines = opts.maxLines ?? PARCEL_FACTS_MAX_LINES;
  const maxWallMs = opts.maxWallMs ?? PARCEL_FACTS_MAX_WALL_MS;
  const now = opts.now ?? Date.now;
  const started = now();
  const prefix = `${opts.countyFips}:`;
  const out: ParcelFactsLoad = {
    facts: new Map(),
    linesRead: 0,
    malformed: 0,
    ignoredKeys: 0,
    duplicateKeys: 0,
    measuredInFile: zeroRails(),
    unusableByRail: zeroRails(),
    truncated: null,
  };
  const decoder = new StringDecoder("utf8");
  let partial = "";
  let skipping = false;

  const handle = (line: string): void => {
    if (line.trim() === "") return;
    const r = parseParcelFactsLine(line);
    if (!r.ok) {
      out.malformed++;
      return;
    }
    const inScope = opts.keys ? opts.keys.has(r.key) : r.key.startsWith(prefix);
    if (!inScope) {
      out.ignoredKeys++;
      return;
    }
    if (out.facts.has(r.key)) out.duplicateKeys++;
    out.facts.set(r.key, r.facts);
    for (const rail of r.stated) if (!r.unusable.includes(rail)) out.measuredInFile[rail]++;
    for (const rail of r.unusable) out.unusableByRail[rail]++;
  };
  /** A finished line (without its newline). Returns false when a cap says stop. */
  const finishLine = (segment: string): boolean => {
    if (++out.linesRead > maxLines) {
      out.linesRead = maxLines;
      out.truncated = "max-lines";
      return false;
    }
    if (out.linesRead % 1000 === 0 && now() - started > maxWallMs) {
      out.truncated = "wall-clock";
      return false;
    }
    if (skipping) {
      out.malformed++;
      skipping = false;
      partial = "";
      return true;
    }
    const line = partial + segment;
    partial = "";
    if (line.length > maxLineChars) out.malformed++;
    else handle(line);
    return true;
  };

  outer: {
    for await (const chunk of source) {
      if (now() - started > maxWallMs) {
        out.truncated = "wall-clock";
        break outer;
      }
      const text = typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk));
      let start = 0;
      for (;;) {
        const nl = text.indexOf("\n", start);
        if (nl === -1) {
          if (!skipping) {
            partial += text.slice(start);
            if (partial.length > maxLineChars) {
              skipping = true;
              partial = "";
            }
          }
          break;
        }
        const segment = text.slice(start, nl);
        if (!skipping && partial.length + segment.length > maxLineChars) {
          skipping = true;
          partial = "";
        }
        if (!finishLine(skipping ? "" : segment)) break outer;
        start = nl + 1;
      }
    }
    const tail = decoder.end();
    if (skipping || (partial + tail).trim() !== "") {
      // a final line with no trailing newline
      finishLine(skipping ? "" : tail);
    }
  }
  return out;
}
