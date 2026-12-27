/**
 * site-facts/1 canonical JSON and document hash.
 *
 * CANONICALIZATION (named "site-facts-canonical-json/1" inside every document):
 *   - UTF-8 text, no whitespace outside strings.
 *   - Object keys sorted by code point (the default JS string order), at every depth.
 *   - Array order is kept as served.
 *   - Strings, numbers, booleans and null are written exactly as `JSON.stringify` writes them
 *     (numbers: shortest round-trip decimal; negative zero is written 0).
 *   - A key whose value is `undefined` is dropped. A non-finite number is an error, never written.
 *
 * HASH: `sha256` is the lowercase hex SHA-256 of the canonical JSON (UTF-8 bytes) of the document with its own
 * top-level `sha256` key REMOVED. `retrievedAt` is inside the document, so two reads of the same property
 * carry different hashes unless the same document is re-read from a saved file.
 */
import { createHash } from "node:crypto";

export const SITE_FACTS_CANONICALIZATION = "site-facts-canonical-json/1" as const;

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
      for (const key of Object.keys(rec).sort()) {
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
