-- Smart Site report push notifications (Dec 6 build): the server-side record of
-- report runs, plus the two per-device notification toggles.
--
-- WRITTEN, NOT APPLIED. Nothing applies this on the lane's say-so: the
-- integration seat applies it before the api-server build that imports
-- `smartsite_report_runs` deploys. Depends on 0118 (the credits ledger: a failed
-- run reverses its spend there) and 0116 (pe_push_subscriptions).
--
-- smartsite_report_runs: one row per report a person started. The BFF registers
-- a run after the engine accepts the job; the api-server sweep polls the engine
-- for open runs, settles them, pushes to the owner's devices, and on a failure
-- gives the credits back (the ledger reverses a given spend once).
--   job_ref        '' when the engine gave none
--   credit_ref     the ledger spend ref this run charged, NULL when not charged
--   state          queued | running | ready | failed | abandoned (past the max age)
--   notified_at    set (before the send) once the push was claimed: at most once
--   seen_at        the app showed the result in the foreground: no push
--
-- pe_push_subscriptions gains the two per-device toggles; both default on, so
-- every existing Watching subscription keeps getting Watching pushes and starts
-- getting "report ready" pushes.

CREATE TABLE IF NOT EXISTS smartsite_report_runs (
  run_id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  owner_user_id text NOT NULL
    CONSTRAINT smartsite_report_runs_owner_user_id_users_id_fk
    REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  parcel_node_id text NOT NULL,
  address_label text,
  job_ref text DEFAULT '' NOT NULL,
  credit_ref text,
  state text DEFAULT 'queued' NOT NULL,
  error_class text,
  credits_returned boolean DEFAULT false NOT NULL,
  poll_failures integer DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  completed_at timestamp with time zone,
  last_polled_at timestamp with time zone,
  notified_at timestamp with time zone,
  seen_at timestamp with time zone,
  CONSTRAINT smartsite_report_runs_kind_chk CHECK (
    kind IN ('feasibility', 'flood', 'siteplan', 'terrain')
  ),
  CONSTRAINT smartsite_report_runs_state_chk CHECK (
    state IN ('queued', 'running', 'ready', 'failed', 'abandoned')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS smartsite_report_runs_owner_kind_parcel_job_uidx
  ON smartsite_report_runs (owner_user_id, kind, parcel_node_id, job_ref);
CREATE INDEX IF NOT EXISTS smartsite_report_runs_open_idx
  ON smartsite_report_runs (created_at) WHERE state IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS smartsite_report_runs_unnotified_idx
  ON smartsite_report_runs (completed_at)
  WHERE notified_at IS NULL AND state IN ('ready', 'failed', 'abandoned');
CREATE INDEX IF NOT EXISTS smartsite_report_runs_owner_idx
  ON smartsite_report_runs (owner_user_id, created_at);

ALTER TABLE pe_push_subscriptions
  ADD COLUMN IF NOT EXISTS notify_reports boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS notify_watching boolean DEFAULT true NOT NULL;
