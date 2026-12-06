-- Smart Site credits (Dec 6 build, PART A): the append-only credits ledger and
-- the per-account billing state.
--
-- WRITTEN, NOT APPLIED. Nothing applies this on the lane's say-so: the
-- integration seat applies it before the api-server / smartsite-mcp build that
-- imports `@workspace/db/smartsite-credits` deploys.
--
-- A SEPARATE store and a separate account from Naevus (smart-files). The
-- account is the Smart Site user (users.id); nothing here joins Naevus.
--
-- smartsite_credit_ledger is append-only: rows are inserted, never updated or
-- deleted by code (a test scans the sources for it; no trigger, because the
-- schema fixture is built by drizzle-kit push and cannot carry one). The
-- balance and the amount owed are SUMMED from it, never stored. 1 credit = 1 cent. Row kinds:
--   grant_free    +  the free $10, once per verified email
--   grant_paid    +  the one $10 charge to continue
--   spend         -  a priced action
--   reversal      +  gives back a spend whose report failed (one per spend)
--   monthly_bill  0  a bill raised for the amount owed (bill_credits = amount)
--   bill_payment  +  the payment that settled a bill
--   grant_conversion + the one-time credit for the unused part of an old plan
--                 (plan conversion job). Unlike grant_paid it does NOT mean the
--                 first $10 was paid: it opens no third-party items and saves no card.
--
-- smartsite_credit_accounts is mutable billing state (card on file, the
-- customer's monthly cap) and doubles as the per-account lock row a spend
-- takes (SELECT ... FOR UPDATE) so two spends of the last credit cannot both win.

CREATE TABLE IF NOT EXISTS smartsite_credit_accounts (
  owner_user_id text PRIMARY KEY
    CONSTRAINT smartsite_credit_accounts_owner_user_id_users_id_fk
    REFERENCES users(id) ON DELETE CASCADE,
  stripe_customer_id text,
  payment_method_id text,
  monthly_cap_credits bigint,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT smartsite_credit_accounts_cap_chk CHECK (monthly_cap_credits IS NULL OR monthly_cap_credits >= 0)
);

CREATE TABLE IF NOT EXISTS smartsite_credit_ledger (
  entry_id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  owner_user_id text NOT NULL
    CONSTRAINT smartsite_credit_ledger_owner_user_id_users_id_fk
    REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  delta_credits bigint NOT NULL,
  action text,
  parcel_node_id text,
  ref text,
  period text,
  email_key text,
  bill_credits bigint,
  bill_reason text,
  note text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT smartsite_credit_ledger_kind_chk CHECK (
    kind IN ('grant_free', 'grant_paid', 'spend', 'reversal', 'monthly_bill', 'bill_payment', 'grant_conversion')
  ),
  CONSTRAINT smartsite_credit_ledger_sign_chk CHECK (
    (kind IN ('grant_free', 'grant_paid', 'reversal', 'bill_payment', 'grant_conversion') AND delta_credits > 0)
    OR (kind = 'spend' AND delta_credits < 0)
    OR (kind = 'monthly_bill' AND delta_credits = 0 AND bill_credits IS NOT NULL AND bill_credits > 0)
  ),
  CONSTRAINT smartsite_credit_ledger_bill_reason_chk CHECK (
    bill_reason IS NULL OR bill_reason IN ('month_end', 'safety_limit')
  )
);

-- One row per (account, kind, ref): a replayed spend, report, Stripe event,
-- month-end job or reversal lands on the existing row and writes nothing.
CREATE UNIQUE INDEX IF NOT EXISTS smartsite_credit_ledger_owner_kind_ref_uidx
  ON smartsite_credit_ledger (owner_user_id, kind, ref) WHERE ref IS NOT NULL;
-- The free $10 is once per account and once per verified email.
CREATE UNIQUE INDEX IF NOT EXISTS smartsite_credit_ledger_free_owner_uidx
  ON smartsite_credit_ledger (owner_user_id) WHERE kind = 'grant_free';
CREATE UNIQUE INDEX IF NOT EXISTS smartsite_credit_ledger_free_email_uidx
  ON smartsite_credit_ledger (email_key) WHERE kind = 'grant_free';
CREATE INDEX IF NOT EXISTS smartsite_credit_ledger_owner_created_idx
  ON smartsite_credit_ledger (owner_user_id, created_at);
CREATE INDEX IF NOT EXISTS smartsite_credit_ledger_lookup_idx
  ON smartsite_credit_ledger (owner_user_id, parcel_node_id, created_at)
  WHERE kind = 'spend' AND action = 'lookup';
