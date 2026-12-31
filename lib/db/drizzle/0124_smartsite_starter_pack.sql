-- Smart Site starter pack (Nick, Dec 30): a one-time grant of free credits to a new account, its amount set by ONE row
-- that can be changed without a deploy, and never given twice to one person.
--
-- WRITTEN, NOT APPLIED. The integration seat applies it before the api-server build that reads these tables deploys.
-- Claimed 0124: main ends at 0123 and no open PR or branch claims a higher number. The repo's migration runner writes
-- the `_schema_migrations` log row; applied by hand, add that row by hand.
--
-- smartsite_settings: runtime settings. 'starter_pack_credits' (whole credits, 1 credit = 1 cent) is the only one.
--   No row is inserted here, on purpose: with NO row nothing changes (the existing one-time free grant keeps its
--   amount). A row of N replaces that amount with N; a row of 0 grants no free credit at all.
--
-- smartsite_signup_grant_keys: the guard keys of every starter pack given, SHA-256 hashed (verified email normalized,
--   Google account subject; phone and card fingerprint are accepted kinds with no writer yet). The primary key is what
--   makes a grant once per person under retries and races. No foreign key to users on purpose: deleting an account
--   removes its ledger rows, and these must outlive it.
--
-- The grant itself is a smartsite_credit_ledger row: kind 'grant_free', note 'starter_pack' (promotional: no cash
-- value, never refunded or cashed out).

CREATE TABLE IF NOT EXISTS smartsite_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS smartsite_signup_grant_keys (
  key_hash text PRIMARY KEY,
  key_kind text NOT NULL,
  owner_user_id text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT smartsite_signup_grant_keys_kind_chk CHECK (key_kind IN ('email', 'google', 'phone', 'card'))
);
