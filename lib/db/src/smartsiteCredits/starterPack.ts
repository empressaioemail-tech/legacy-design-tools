/**
 * The free credit a new account gets, once per person (migration 0124).
 *
 * The amount is ONE runtime row, `smartsite_settings.starter_pack_credits`, read at every grant, so it changes
 * without a deploy:
 *   - no row: unchanged behaviour, the catalog's one-time free grant ({@link grantFree});
 *   - N > 0:  the starter pack of N credits, instead of that grant (the two never stack);
 *   - 0, or a value that is not a whole number: nothing is granted.
 *
 * The starter pack is a ledger row of kind `grant_free` with note {@link STARTER_PACK_NOTE}, so the ledger's
 * once-per-account and once-per-email indexes cover both grants. It is PROMOTIONAL: no cash value, never refunded
 * or cashed out. Nothing returns money for ledger credit today; code that ever does must leave these rows out.
 */
import { createHash } from "node:crypto";
import { grantFree, lockAccount, normalizeEmailKey, type PoolLike, type Queryable } from "./ledger";
import { periodOf } from "./period";

export const STARTER_PACK_SETTING_KEY = "starter_pack_credits";
export const STARTER_PACK_NOTE = "starter_pack";
export const STARTER_PACK_REF = "starter-pack";

export type GrantKeyKind = "email" | "google" | "phone" | "card";

/**
 * The hashed keys one person is known by. A grant takes all of them; any one already taken refuses it.
 * `phones` and `cardFingerprints` are the hook for a later block: nothing stores a phone number or a Stripe card
 * fingerprint today (and the grant happens before any card), so no caller passes them.
 */
export function grantGuardKeys(input: {
  emails: readonly string[];
  googleSubjects?: readonly string[];
  phones?: readonly string[];
  cardFingerprints?: readonly string[];
}): Array<{ kind: GrantKeyKind; hash: string }> {
  const raw: Array<[GrantKeyKind, string]> = [
    ...input.emails.map((e): [GrantKeyKind, string] => ["email", normalizeEmailKey(e)]),
    ...(input.googleSubjects ?? []).map((s): [GrantKeyKind, string] => ["google", s]),
    ...(input.phones ?? []).map((p): [GrantKeyKind, string] => ["phone", p.replace(/\D/g, "")]),
    ...(input.cardFingerprints ?? []).map((f): [GrantKeyKind, string] => ["card", f]),
  ];
  const byHash = new Map<string, GrantKeyKind>();
  for (const [kind, value] of raw) {
    if (value) byHash.set(createHash("sha256").update(`${kind}:${value}`).digest("hex"), kind);
  }
  // Sorted: two grants sharing keys take them in the same order, so they cannot deadlock.
  return [...byHash].map(([hash, kind]) => ({ kind, hash })).sort((a, b) => a.hash.localeCompare(b.hash));
}

/** The setting: null when there is no row (or the table is not migrated yet), 0 when the value is unusable. */
export async function readStarterPackSetting(q: Queryable): Promise<number | null> {
  let rows: Array<{ value?: unknown }>;
  try {
    ({ rows } = await q.query(`SELECT value FROM smartsite_settings WHERE key = $1`, [STARTER_PACK_SETTING_KEY]));
  } catch (err) {
    if ((err as { code?: unknown }).code === "42P01") return null;
    throw err;
  }
  if (!rows[0]) return null;
  const value = String(rows[0].value).trim();
  return /^\d{1,9}$/.test(value) ? Number(value) : 0;
}

export type SignupGrantResult =
  | { granted: true; program: "starter_pack" | "free"; credits?: number }
  | { granted: false; reason: "no_verified_email" | "disabled" | "already_granted" | "already_claimed" };

/**
 * Gives this account its one free grant, if it is due. Safe to call on every sign-in and read: retries and
 * concurrent calls write one grant. Reads the account's own identities (`pe_user_identities`); only a VERIFIED
 * email earns anything.
 */
export async function grantSignupCredits(pool: PoolLike, input: { owner: string; now?: Date }): Promise<SignupGrantResult> {
  const { owner } = input;
  const now = input.now ?? new Date();
  const { rows: identities } = await pool.query(
    `SELECT provider, subject, email, email_verified FROM pe_user_identities WHERE user_id = $1 ORDER BY created_at`,
    [owner],
  );
  const emails: string[] = identities.filter((i) => i.email_verified === true && i.email).map((i) => String(i.email));
  if (emails.length === 0) return { granted: false, reason: "no_verified_email" };

  const amount = await readStarterPackSetting(pool);
  if (amount === null) {
    const free = await grantFree(pool, { owner, email: emails[0]!, emailVerified: true, now });
    return free.granted ? { granted: true, program: "free" } : { granted: false, reason: "already_granted" };
  }
  if (amount === 0) return { granted: false, reason: "disabled" };

  const keys = grantGuardKeys({
    emails,
    googleSubjects: identities.filter((i) => i.provider === "google").map((i) => String(i.subject)),
  });
  const emailKeys = emails.map(normalizeEmailKey);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockAccount(client, owner);
    const refuse = async (reason: "already_granted" | "already_claimed"): Promise<SignupGrantResult> => {
      await client.query("ROLLBACK");
      return { granted: false, reason };
    };
    const mine = await client.query(`SELECT 1 FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'grant_free' LIMIT 1`, [owner]);
    if (mine.rows.length > 0) return await refuse("already_granted");
    // Grants made before the guard keys existed are known by their ledger email only.
    const byEmail = await client.query(`SELECT 1 FROM smartsite_credit_ledger WHERE kind = 'grant_free' AND email_key = ANY($1::text[]) LIMIT 1`, [emailKeys]);
    if (byEmail.rows.length > 0) return await refuse("already_claimed");
    for (const key of keys) {
      const taken = await client.query(
        `INSERT INTO smartsite_signup_grant_keys (key_hash, key_kind, owner_user_id) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING RETURNING key_hash`,
        [key.hash, key.kind, owner],
      );
      if (taken.rows.length === 0) return await refuse("already_claimed");
    }
    const entry = await client.query(
      `INSERT INTO smartsite_credit_ledger (owner_user_id, kind, delta_credits, email_key, period, ref, note, created_at)
       VALUES ($1, 'grant_free', $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING entry_id`,
      [owner, amount, emailKeys[0], periodOf(now), STARTER_PACK_REF, STARTER_PACK_NOTE, now.toISOString()],
    );
    if (entry.rows.length === 0) return await refuse("already_claimed");
    await client.query("COMMIT");
    return { granted: true, program: "starter_pack", credits: amount };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface StarterPackState {
  starterPackGranted: boolean;
  /** What the pack gave (not what is left of it: that is the balance). 0 when none. */
  starterPackCredits: number;
}

export async function readStarterPack(q: Queryable, owner: string): Promise<StarterPackState> {
  const { rows } = await q.query(
    `SELECT delta_credits FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'grant_free' AND note = $2 LIMIT 1`,
    [owner, STARTER_PACK_NOTE],
  );
  return { starterPackGranted: rows.length > 0, starterPackCredits: rows[0] ? Number(rows[0].delta_credits) : 0 };
}
