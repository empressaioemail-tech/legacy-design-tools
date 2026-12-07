/**
 * Account-level module turn-on (the account accepts the terms) and the
 * per-user hide. The account is the credits account (`users.id` of the owner).
 */
import type { Queryable } from "../smartsiteCredits/ledger";
import { moduleSpec } from "./config";

export interface ModuleState {
  module: string;
  known: boolean;
  /** The account has it on. */
  enabled: boolean;
  acceptedByUserId: string | null;
  acceptedAt: string | null;
  acceptedTermsVersion: string | null;
  /** The terms version a new acceptance would record. */
  currentTermsVersion: string | null;
  /** The account accepted an older terms version: it must accept again. */
  termsStale: boolean;
  /** This user hid the module for themselves. */
  hiddenForUser: boolean;
  /** On for the account, current terms, not hidden by this user. */
  visible: boolean;
}

export async function getModuleState(q: Queryable, accountId: string, userId: string, module: string): Promise<ModuleState> {
  const spec = moduleSpec(module);
  const m = await q.query(
    `SELECT enabled, accepted_by_user_id, accepted_at, terms_version FROM licensed_data_account_modules WHERE account_id = $1 AND module = $2`,
    [accountId, module],
  );
  const p = await q.query(
    `SELECT hidden FROM licensed_data_user_prefs WHERE account_id = $1 AND user_id = $2 AND module = $3`,
    [accountId, userId, module],
  );
  const row = m.rows[0];
  const enabled = row?.enabled === true;
  const accepted = row ? String(row.terms_version) : null;
  const termsStale = Boolean(spec && enabled && accepted !== spec.termsVersion);
  const hiddenForUser = p.rows[0]?.hidden === true;
  return {
    module,
    known: Boolean(spec),
    enabled,
    acceptedByUserId: row ? String(row.accepted_by_user_id) : null,
    acceptedAt: row ? new Date(row.accepted_at).toISOString() : null,
    acceptedTermsVersion: accepted,
    currentTermsVersion: spec?.termsVersion ?? null,
    termsStale,
    hiddenForUser,
    visible: Boolean(spec) && enabled && !termsStale && !hiddenForUser,
  };
}

/** Is the module usable for this account (on, current terms)? A user's hide does not matter here. */
export function moduleUsable(s: ModuleState): boolean {
  return s.known && s.enabled && !s.termsStale;
}

/**
 * Turn on: records who accepted, when, and which terms version. The caller must
 * pass the version the person actually saw; an old version is refused so a
 * stale screen cannot accept new terms.
 */
export async function enableModule(
  pool: Queryable,
  input: { accountId: string; userId: string; module: string; termsVersion: string; now?: Date },
): Promise<{ ok: true } | { ok: false; error: "unknown_module" | "terms_version_mismatch" }> {
  const spec = moduleSpec(input.module);
  if (!spec) return { ok: false, error: "unknown_module" };
  if (input.termsVersion !== spec.termsVersion) return { ok: false, error: "terms_version_mismatch" };
  const now = (input.now ?? new Date()).toISOString();
  await pool.query(
    `INSERT INTO licensed_data_account_modules (account_id, module, enabled, accepted_by_user_id, accepted_at, terms_version, updated_at)
     VALUES ($1, $2, true, $3, $4, $5, $4)
     ON CONFLICT (account_id, module) DO UPDATE
       SET enabled = true, accepted_by_user_id = EXCLUDED.accepted_by_user_id, accepted_at = EXCLUDED.accepted_at,
           terms_version = EXCLUDED.terms_version, updated_at = EXCLUDED.updated_at`,
    [input.accountId, input.module, input.userId, now, spec.termsVersion],
  );
  return { ok: true };
}

/** Turn off for the whole account. The acceptance record stays. */
export async function disableModule(pool: Queryable, input: { accountId: string; module: string }): Promise<void> {
  await pool.query(
    `UPDATE licensed_data_account_modules SET enabled = false, updated_at = now() WHERE account_id = $1 AND module = $2`,
    [input.accountId, input.module],
  );
}

export async function setUserHidden(
  pool: Queryable,
  input: { accountId: string; userId: string; module: string; hidden: boolean },
): Promise<void> {
  await pool.query(
    `INSERT INTO licensed_data_user_prefs (account_id, user_id, module, hidden) VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id, user_id, module) DO UPDATE SET hidden = EXCLUDED.hidden, updated_at = now()`,
    [input.accountId, input.userId, input.module, input.hidden],
  );
}
