/**
 * One-tap email sign-in link: the seal (Nick, 2027-01-01: no 6-digit codes,
 * ever, for sign-in or access). Modelled on Naevus's `src/signin-link.mjs`
 * (smart-files #1224).
 *
 * The link itself is still the existing single-use row in
 * `pe_magic_link_tokens` (random 256-bit token, only its hash stored, 10
 * minutes, newest link wins, spent by one atomic UPDATE). The seal adds the
 * two things that row has no column for, so no migration is needed:
 *
 *   - `a`, the browser that asked: a hash of the BFF's `pe_signin_asker`
 *     cookie on the browser that requested the link. The BFF finishes sign-in
 *     on the first tap ONLY when the opening browser presents the same hash
 *     (a mail scanner holds no such cookie). Any other browser gets a
 *     "Sign in" button first.
 *   - `x`, the AI connector's WorkOS `external_auth_id`, when the connector's
 *     sign-in page asked. Sealed so a link holder cannot swap in another
 *     connection's id.
 *
 * The seal is `v1.<base64url JSON>.<HMAC-SHA256>`, the MAC taken over the
 * raw token AND the body, so a seal is bound to exactly one link. The key is
 * derived with HKDF-SHA256 from the secret that already guards this route
 * family (`PE_SESSION_EXCHANGE_SECRET`, see `peExchangeAuth.ts`): never the
 * secret itself, and no new secret to provision.
 *
 * Nothing here logs. Pure: no database, no fetch.
 */

import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { peExchangeSecret } from "./peExchangeAuth";

/** Fixed public salt; the secret carries the secrecy, the salt only separates this use. */
export const SIGNIN_LINK_SEAL_SALT = "smartsite/signin-link/hkdf-salt/v1";
const SIGNIN_LINK_SEAL_INFO = "signin-link-seal/v1";

/** The asker hash the BFF sends: base64url, 16-128 chars (it sends 43). */
export const ASKER_HASH_RE = /^[A-Za-z0-9_-]{16,128}$/;
/** A WorkOS external_auth_id: opaque, bounded, URL-safe. */
export const EXTERNAL_AUTH_ID_RE = /^[A-Za-z0-9_.:-]{1,256}$/;

export function signInLinkSealKey(secret: string | null = peExchangeSecret()): Buffer | null {
  if (!secret) return null;
  return Buffer.from(hkdfSync("sha256", secret, SIGNIN_LINK_SEAL_SALT, SIGNIN_LINK_SEAL_INFO, 32));
}

function mac(key: Buffer, rawToken: string, body: string): string {
  return createHmac("sha256", key).update(`${rawToken}.${body}`, "utf8").digest("base64url");
}

export type SealContents = { asker?: string; externalAuthId?: string };

/** The seal for one link, or null when there is no key or nothing usable to seal. */
export function sealSignInLink(
  rawToken: string,
  contents: SealContents,
  key: Buffer | null = signInLinkSealKey(),
): string | null {
  if (!key || !rawToken) return null;
  const v: { a?: string; x?: string } = {};
  if (contents.asker && ASKER_HASH_RE.test(contents.asker)) v.a = contents.asker;
  if (contents.externalAuthId && EXTERNAL_AUTH_ID_RE.test(contents.externalAuthId)) {
    v.x = contents.externalAuthId;
  }
  if (!v.a && !v.x) return null;
  const body = Buffer.from(JSON.stringify(v), "utf8").toString("base64url");
  return `v1.${body}.${mac(key, rawToken, body)}`;
}

export type OpenedSeal =
  | { ok: true; asker: string | null; externalAuthId: string | null }
  | { ok: false };

/** Check a seal against the link token it came with. A bad or foreign seal is { ok: false }. */
export function openSignInLinkSeal(
  rawToken: string,
  seal: unknown,
  key: Buffer | null = signInLinkSealKey(),
): OpenedSeal {
  if (!key || !rawToken || typeof seal !== "string" || seal.length > 1024) return { ok: false };
  const parts = seal.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return { ok: false };
  const want = Buffer.from(mac(key, rawToken, parts[1]!), "utf8");
  const have = Buffer.from(parts[2]!, "utf8");
  if (want.length !== have.length || !timingSafeEqual(want, have)) return { ok: false };
  try {
    const v = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as {
      a?: unknown;
      x?: unknown;
    };
    const asker = typeof v.a === "string" && ASKER_HASH_RE.test(v.a) ? v.a : null;
    const externalAuthId =
      typeof v.x === "string" && EXTERNAL_AUTH_ID_RE.test(v.x) ? v.x : null;
    return { ok: true, asker, externalAuthId };
  } catch {
    return { ok: false };
  }
}

/** Constant-time compare of the sealed asker hash with the one the opening browser presented. */
export function sameAsker(sealed: string | null, presented: unknown): boolean {
  if (!sealed || typeof presented !== "string" || !ASKER_HASH_RE.test(presented)) return false;
  const a = Buffer.from(sealed, "utf8");
  const b = Buffer.from(presented, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The words an old 6-digit code gets, everywhere. */
export const CODES_RETIRED_WORDS =
  "Codes are not used any more. Use the link in your newest email.";
