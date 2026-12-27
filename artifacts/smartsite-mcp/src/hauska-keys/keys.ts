/**
 * Hauska API key generation, hashing and parsing. Ported unchanged from
 * hauska-mcp-server src/keys.ts so every key already minted keeps resolving:
 * the stored value is the SHA-256 hex of the full raw key.
 *
 * Wire format: hk_<tier-prefix>_<43-char-base64url-random>
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { tierFromPrefix, tierPrefix, type Tier } from "./tiers.js";

const KEY_NAMESPACE = "hk";
const KEY_REGEX = /^hk_(free|pro|team|emb)_([A-Za-z0-9_-]{43})$/;

export interface GeneratedKey {
  raw: string;
  hash: string;
  tier: Tier;
}

export function hashKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function generateKey(tier: Tier): GeneratedKey {
  const random = randomBytes(32).toString("base64url");
  const raw = `${KEY_NAMESPACE}_${tierPrefix(tier)}_${random}`;
  return { raw, hash: hashKey(raw), tier };
}

/** Cheap structural validation before the DB: separates shape failures from hash misses. */
export function parseKey(raw: string): { tier: Tier; hash: string } | null {
  const match = KEY_REGEX.exec(raw);
  if (!match) return null;
  const prefix = match[1];
  if (prefix === undefined) return null;
  const tier = tierFromPrefix(prefix);
  if (!tier) return null;
  return { tier, hash: hashKey(raw) };
}

export function constantTimeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}
