/**
 * Share keys: an opaque random key an owner mints for ONE parcel (and, if asked, its paid flood study). It opens only
 * that card's view (public, plus the study overlay and the full read's public-record facts when the row says so) at /card/k/<key>; it never stands for an account or a paid action.
 * Only the SHA-256 of the key is stored (the same rule as room invite links); the key itself is shown once.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";

export type CardShareKey = {
  id: string;
  ownerUserId: string;
  parcelNodeId: string;
  keyHash: string;
  keyPrefix: string;
  includeStudy: boolean;
  createdAt: Date;
  revokedAt: Date | null;
  /** The link also carries the full read, while its owner's payment for it is current (full-read.ts). */
  includeFullRead: boolean;
};

export type CardKeyStore = {
  insert(row: CardShareKey): Promise<void>;
  listByOwner(ownerUserId: string): Promise<CardShareKey[]>;
  findByHash(keyHash: string): Promise<CardShareKey | null>;
  /** True when a live key of this owner was revoked now. */
  revoke(ownerUserId: string, id: string, at: Date): Promise<boolean>;
};

export const CARD_KEY_RE = /^ck_[A-Za-z0-9_-]{43}$/;
export const MAX_ACTIVE_KEYS = 200;

export function hashCardKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function cardKeyUrl(key: string): string {
  const base = (process.env.SMARTSITE_MCP_PUBLIC_URL?.trim() || "https://mcp.smartsite.cloud").replace(/\/+$/, "");
  return `${base}/card/k/${key}`;
}

export async function mintCardKey(
  store: CardKeyStore,
  input: { ownerUserId: string; parcelNodeId: string; includeStudy: boolean; includeFullRead?: boolean },
): Promise<{ key: string; row: CardShareKey }> {
  const key = `ck_${randomBytes(32).toString("base64url")}`;
  const row: CardShareKey = {
    id: randomUUID(),
    ...input,
    includeFullRead: input.includeFullRead === true,
    keyHash: hashCardKey(key),
    keyPrefix: key.slice(0, 9),
    createdAt: new Date(),
    revokedAt: null,
  };
  await store.insert(row);
  return { key, row };
}

export type KeyLookup = { state: "live"; row: CardShareKey } | { state: "revoked" } | { state: "unknown" };

export async function lookupCardKey(store: CardKeyStore, key: string): Promise<KeyLookup> {
  if (!CARD_KEY_RE.test(key)) return { state: "unknown" };
  const row = await store.findByHash(hashCardKey(key));
  if (!row) return { state: "unknown" };
  return row.revokedAt ? { state: "revoked" } : { state: "live", row };
}
