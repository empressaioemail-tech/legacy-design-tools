-- Licensed data meter (Dec 7): one meter event per call the outside data
-- partner bills us for, plus account-level module turn-on and a per-user hide.
--
-- WRITTEN, NOT APPLIED. Nothing applies this on the lane's say-so: the
-- integration seat applies it before the api-server build that imports
-- `@workspace/db/licensed-data` deploys. Claimed 0120: main ends at 0119 and no
-- open PR or branch claims a higher number.
--
-- Provider-neutral: `provider` is an id from config, never a vendor name in
-- code. The credits ledger (0118) stays the one place credits are debited; an
-- event points at its spend through `ledger_ref`.
--
-- licensed_data_events is append-only: rows are inserted, never updated or
-- deleted by code (a test scans the sources). A call that the partner failed is
-- a row with billed = false, so the monthly reconciliation can sum only billed
-- rows and still show every attempt.

CREATE TABLE IF NOT EXISTS licensed_data_events (
  event_id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  account_id text NOT NULL
    CONSTRAINT licensed_data_events_account_id_users_id_fk
    REFERENCES users(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  provider text NOT NULL,
  module text NOT NULL,
  property_id text NOT NULL,
  product text NOT NULL,
  -- The partner's billable unit (what their invoice counts).
  provider_call_kind text NOT NULL,
  -- Position of this call inside the request, so one request with three
  -- billable calls is three rows and a retry of the request finds them.
  call_seq integer NOT NULL,
  -- What the partner charges us for this call, in cents (from config).
  provider_cost_cents numeric(12, 4) NOT NULL,
  -- The markup applied (1.0 = 100%).
  markup numeric(8, 4) NOT NULL,
  -- What the account pays, in credits (1 credit = 1 cent).
  price_credits bigint NOT NULL,
  billed boolean NOT NULL,
  failure_reason text,
  request_id text NOT NULL,
  -- The credits-ledger spend this event debited (null when not billed).
  ledger_ref text,
  period text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT licensed_data_events_cost_chk CHECK (provider_cost_cents >= 0 AND price_credits >= 0 AND markup >= 0),
  CONSTRAINT licensed_data_events_call_seq_chk CHECK (call_seq >= 0),
  CONSTRAINT licensed_data_events_failure_chk CHECK (billed OR failure_reason IS NOT NULL)
);

-- One BILLED event per (account, request, call position): a retried request is
-- not charged twice. Failed attempts are not covered, so they may repeat.
CREATE UNIQUE INDEX IF NOT EXISTS licensed_data_events_billed_uidx
  ON licensed_data_events (account_id, request_id, call_seq) WHERE billed;
CREATE INDEX IF NOT EXISTS licensed_data_events_account_created_idx
  ON licensed_data_events (account_id, created_at);
CREATE INDEX IF NOT EXISTS licensed_data_events_recon_idx
  ON licensed_data_events (provider, period, provider_call_kind) WHERE billed;

-- Account-level turn-on: the account accepts the terms. One row per
-- (account, module); turning off keeps the acceptance record.
CREATE TABLE IF NOT EXISTS licensed_data_account_modules (
  account_id text NOT NULL
    CONSTRAINT licensed_data_account_modules_account_id_users_id_fk
    REFERENCES users(id) ON DELETE CASCADE,
  module text NOT NULL,
  enabled boolean NOT NULL,
  accepted_by_user_id text NOT NULL,
  accepted_at timestamp with time zone NOT NULL,
  terms_version text NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY (account_id, module)
);

-- Each user can hide the module for themselves.
CREATE TABLE IF NOT EXISTS licensed_data_user_prefs (
  account_id text NOT NULL
    CONSTRAINT licensed_data_user_prefs_account_id_users_id_fk
    REFERENCES users(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  module text NOT NULL,
  hidden boolean NOT NULL DEFAULT false,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY (account_id, user_id, module)
);
