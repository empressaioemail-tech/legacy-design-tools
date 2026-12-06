/**
 * Smart Site report push notifications (Dec 6 build): the run record.
 *
 * A run is registered by the BFF right after the engine accepts the job
 * (`POST /property-explorer/v1/report-runs`). The sweep
 * (`smartsiteReportRunsSweep.ts`) settles it and pushes. This module holds the
 * parts the route and the sweep share: registering, marking seen, and the
 * notification text.
 *
 * Privacy: a notification shows a short street address and the report name,
 * never report contents, prices or an owner's name (lock screens are public).
 */
import { sql } from "drizzle-orm";
import { db as prodDb } from "@workspace/db";
import { REPORT_KIND_ACTION } from "@workspace/db/smartsite-credits";
import type { SmartsiteReportKind, SmartsiteReportRunState } from "@workspace/db";
import { shortAddress, type PushMessage } from "./peWebPush";

export const REPORT_KINDS: readonly SmartsiteReportKind[] = ["feasibility", "flood", "siteplan", "terrain"];

/** The most open runs one person can have registered at once (bounds the sweep's load). */
export const MAX_OPEN_RUNS_PER_USER = 25;

const MAX_LABEL = 60;

export const REPORT_LABEL: Record<SmartsiteReportKind, string> = {
  feasibility: "Feasibility",
  flood: "Flood and drainage",
  siteplan: "Site plan",
  terrain: "Terrain",
};

type Db = Pick<typeof prodDb, "execute">;

export type RegisterRunInput = {
  owner: string;
  kind: SmartsiteReportKind;
  parcelNodeId: string;
  /** The engine's job reference; '' when it gave none. */
  jobRef?: string;
  /** Any address words; only the street part is kept. */
  address?: string | null;
  /**
   * The run id the BFF charged this report under (`web-<n>[-rN]`), or undefined
   * when nothing was charged. The ledger ref is built from it here, so the
   * sweep reverses exactly the spend the BFF made.
   */
  creditRunId?: string | null;
};

export type RegisterRunResult =
  | { ok: true; runId: string; state: SmartsiteReportRunState; created: boolean }
  | { ok: false; error: "too_many_open_runs" };

/** The ledger `spend` ref of a charged run: `<action>:<parcel>:<runId>`. */
export function creditRefFor(kind: SmartsiteReportKind, parcelNodeId: string, creditRunId: string): string {
  return `${REPORT_KIND_ACTION[kind]}:${parcelNodeId}:${creditRunId}`;
}

export function addressLabelFor(address: string | null | undefined, parcelNodeId: string): string {
  return shortAddress(address ?? null, parcelNodeId).slice(0, MAX_LABEL);
}

/**
 * Registers a run. Idempotent on (owner, kind, parcel, job): a second call for
 * the same job (the BFF retried, or the person tapped Run again while it ran)
 * returns the same run and keeps the first charge's ref. A run that never got a
 * job reference ('') starts over once the earlier one is settled.
 */
export async function registerReportRun(
  input: RegisterRunInput,
  db: Db = prodDb,
): Promise<RegisterRunResult> {
  const jobRef = (input.jobRef ?? "").trim().slice(0, 200);
  const label = addressLabelFor(input.address, input.parcelNodeId);
  const creditRef = input.creditRunId ? creditRefFor(input.kind, input.parcelNodeId, input.creditRunId) : null;

  const open = await db.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM smartsite_report_runs
     WHERE owner_user_id = ${input.owner} AND state IN ('queued', 'running')`);
  const openCount = Number(open.rows[0]?.n ?? 0);

  const inserted = await db.execute<{ run_id: string; state: SmartsiteReportRunState }>(sql`
    INSERT INTO smartsite_report_runs (owner_user_id, kind, parcel_node_id, address_label, job_ref, credit_ref)
    SELECT ${input.owner}, ${input.kind}, ${input.parcelNodeId}, ${label}, ${jobRef}, ${creditRef}
     WHERE ${openCount}::int < ${MAX_OPEN_RUNS_PER_USER}::int
    ON CONFLICT (owner_user_id, kind, parcel_node_id, job_ref) DO NOTHING
    RETURNING run_id::text AS run_id, state`);
  if (inserted.rows[0]) {
    return { ok: true, runId: inserted.rows[0].run_id, state: inserted.rows[0].state, created: true };
  }

  const existing = await db.execute<{ run_id: string; state: SmartsiteReportRunState }>(sql`
    SELECT run_id::text AS run_id, state FROM smartsite_report_runs
     WHERE owner_user_id = ${input.owner} AND kind = ${input.kind}
       AND parcel_node_id = ${input.parcelNodeId} AND job_ref = ${jobRef}`);
  const row = existing.rows[0];
  if (!row) return { ok: false, error: "too_many_open_runs" };

  const isOpen = row.state === "queued" || row.state === "running";
  if (isOpen) {
    // Same job again: keep the run, remember the charge if the first call had none.
    await db.execute(sql`
      UPDATE smartsite_report_runs
         SET credit_ref = coalesce(credit_ref, ${creditRef}),
             address_label = coalesce(address_label, ${label})
       WHERE run_id = ${row.run_id}::uuid`);
    return { ok: true, runId: row.run_id, state: row.state, created: false };
  }
  if (jobRef === "") {
    // No job reference to tell two runs apart: a settled run starts over.
    await db.execute(sql`
      UPDATE smartsite_report_runs
         SET state = 'queued', error_class = NULL, credits_returned = false, poll_failures = 0,
             completed_at = NULL, last_polled_at = NULL, notified_at = NULL, seen_at = NULL,
             created_at = now(), credit_ref = ${creditRef}, address_label = ${label}
       WHERE run_id = ${row.run_id}::uuid`);
    return { ok: true, runId: row.run_id, state: "queued", created: true };
  }
  return { ok: true, runId: row.run_id, state: row.state, created: false };
}

/** The app showed this run's result in the foreground: no push for it. Owner only. */
export async function markReportRunSeen(
  owner: string,
  runId: string,
  db: Db = prodDb,
): Promise<boolean> {
  const r = await db.execute(sql`
    UPDATE smartsite_report_runs SET seen_at = coalesce(seen_at, now())
     WHERE run_id = ${runId}::uuid AND owner_user_id = ${owner}`);
  return (r.rowCount ?? 0) > 0;
}

/**
 * The app opened this report (kind + parcel) in the foreground: every recent run
 * of the owner's for it counts as seen, so the app needs no run id. Owner only.
 */
export async function markReportRunsSeenFor(
  owner: string,
  kind: SmartsiteReportKind,
  parcelNodeId: string,
  db: Db = prodDb,
): Promise<number> {
  const r = await db.execute(sql`
    UPDATE smartsite_report_runs SET seen_at = now()
     WHERE owner_user_id = ${owner} AND kind = ${kind} AND parcel_node_id = ${parcelNodeId}
       AND seen_at IS NULL AND created_at > now() - interval '1 day'`);
  return r.rowCount ?? 0;
}

export type RunOutcome = "ready" | "failed" | "abandoned";

export type PushRun = {
  runId: string;
  kind: SmartsiteReportKind;
  parcelNodeId: string;
  addressLabel: string | null;
  creditsReturned: boolean;
};

/** The deep link a tap opens: the Reader (or the failure note) for this report. */
export function reportDeepLink(kind: SmartsiteReportKind, parcelNodeId: string): string {
  return `/map?parcel=${encodeURIComponent(parcelNodeId)}&report=${kind}`;
}

/**
 * The notification. Titles and bodies are always carried in the payload (the
 * service worker's defaults are Watching copy). "Credits returned" is claimed
 * only when the ledger shows the reversal.
 */
export function reportPushPayload(run: PushRun, outcome: RunOutcome): PushMessage {
  const label = REPORT_LABEL[run.kind];
  const place = run.addressLabel?.trim() || `Parcel ${run.parcelNodeId}`;
  const returned = run.creditsReturned ? " Credits returned." : "";
  let title: string;
  let body: string;
  if (outcome === "ready") {
    title = `${label} ready`;
    body = place;
  } else if (outcome === "failed") {
    title = `${label} didn't finish`;
    body = `${place}.${returned} Tap to try again.`;
  } else {
    title = `${label}: check the report`;
    body = `Still working on ${place}, or it didn't finish.${returned} Check the report.`;
  }
  return {
    title,
    body,
    tag: `ss-report-${run.kind}-${run.parcelNodeId}`,
    data: {
      url: reportDeepLink(run.kind, run.parcelNodeId),
      parcelNodeId: run.parcelNodeId,
      reportKind: run.kind,
      runId: run.runId,
      outcome,
    },
  };
}
