/**
 * site-facts/1 canonical JSON and document hash.
 *
 * CANONICALIZATION (named "site-facts-canonical-json/1" inside every document):
 *   - UTF-8 text, no whitespace outside strings.
 *   - Object keys sorted by Unicode CODE POINT at every depth (not JS's default UTF-16 code-unit order, which differs for
 *     characters above U+FFFF against U+E000-U+FFFF).
 *   - Array order is kept as served.
 *   - Strings, booleans and null are written as `JSON.stringify` writes them (only the required escapes; no \u escaping of
 *     non-ASCII text).
 *   - NUMBER RULE (explicit, because it is where languages differ): ECMAScript Number::toString, as RFC 8785 section 3.2.2.3.
 *     Shortest round-trip digits; an integral value has no ".0" (5.0 -> 5); negative zero -> 0; plain decimal when
 *     1e-6 <= |x| < 1e21, otherwise exponent form with a sign and no padding (1e-7 -> 1e-7, 1e21 -> 1e+21). Python's
 *     json.dumps differs on all four (5.0, -0.0, 1e-7 -> 1e-07, and its -0.0), so `scripts/site-facts-canonical-check.py` formats
 *     numbers by this rule and checks the shared test vector.
 *   - A key whose value is `undefined` is dropped. A non-finite number is an error, never written.
 *
 * HASH: `sha256` is the lowercase hex SHA-256 of the canonical JSON (UTF-8 bytes) of the document with its own
 * top-level `sha256` key REMOVED. `retrievedAt` is inside the document, so two reads of the same property
 * carry different hashes unless the same document is re-read from a saved file.
 */
import { createHash } from "node:crypto";

export const SITE_FACTS_CANONICALIZATION = "site-facts-canonical-json/1" as const;

/** Order by Unicode code point (iterating code points, so a surrogate pair sorts by its real value). */
export function compareCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done && y.done) return 0;
    if (x.done) return -1;
    if (y.done) return 1;
    const d = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (d !== 0) return d;
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new Error("site-facts canonical JSON: non-finite number");
      return JSON.stringify(Object.is(value, -0) ? 0 : value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(",")}]`;
      const rec = value as Record<string, unknown>;
      const parts: string[] = [];
      for (const key of Object.keys(rec).sort(compareCodePoints)) {
        if (rec[key] === undefined) continue;
        parts.push(`${JSON.stringify(key)}:${canonicalJson(rec[key])}`);
      }
      return `{${parts.join(",")}}`;
    }
    default:
      throw new Error(`site-facts canonical JSON: unsupported type ${typeof value}`);
  }
}

/** The hash a document must carry: over the document without its own `sha256` key. */
export function siteFactsSha256(doc: Record<string, unknown>): string {
  const { sha256: _omit, ...rest } = doc;
  void _omit;
  return createHash("sha256").update(canonicalJson(rest), "utf8").digest("hex");
}
