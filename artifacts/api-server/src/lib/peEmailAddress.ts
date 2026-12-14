/**
 * Pure email normalisation shared by the magic-link sign-in and the room
 * invites. Kept free of any database import so unit tests can load it
 * without a DATABASE_URL.
 */
export function normalizeMagicLinkEmail(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  // Deliberately loose — a real deliverability check happens by virtue of
  // the email either arriving or not; this just rejects obvious garbage
  // before we mint a token and call Resend.
  if (!trimmed || trimmed.length > 254 || !trimmed.includes("@")) return null;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return null;
  return trimmed;
}
