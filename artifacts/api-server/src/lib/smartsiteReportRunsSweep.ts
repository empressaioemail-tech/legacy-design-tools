/**
 * Smart Site report push notifications (Dec 6 build): the sweep.
 *
 * Every tick (10 s by default) it:
 *   1. claims the open runs that are due for a look, under the cluster lock
 *      (one winner per tick across instances; the claim only stamps
 *      `last_polled_at`, the engine reads happen after the lock is released);
 *   2. reads each run's job from the engine and settles it: ready, failed, or
 *      still going. A run past the max age settles as `abandoned` only when the
 *      engine ANSWERED on the last look and said it was still going. A run whose
 *      reads are failing (engine down, or not configured) is never timed out:
 *      it keeps being looked at, slowly, until the engine answers. Past the
 *      unreachable ceiling (24 h) it is closed quietly, with no push and no refund;
 *   3. gives the charge back ONLY on a failure the engine confirmed (Nick, Dec 6:
 *      "refund only reports the engine confirms failed"). Abandoned is never
 *      refunded, because the report may well have finished. The ledger reverses a
 *      spend once, so the client's own fallback reversal and this one cannot both pay;
 *   4. pushes the result to the owner's devices, once (`notified_at` is claimed
 *      before the send), unless the app already showed it (`seen_at`).
 *
 * Polling backs off: 10 s for the first 3 minutes, 15 s after, doubled for each
 * consecutive failed engine read (up to 60 s).
 *
 * Engine jobs are per parcel, not per user: a status read names the parcel's
 * CURRENT job. A run matches on `job_ref`; if the engine now shows a newer job
 * for the parcel, the run is done when that newer job is ready.
 */
import { sql } from "drizzle-orm";
import type { Logger } from "pino";
import { db as prodDb, pool as prodPool, withClusterSweepLock } from "@workspace/db";
import { reverse } from "@workspace/db/smartsite-credits";
import type { SmartsiteReportKind } from "@workspace/db";
import { getEngineSpine, EngineSpineError } from "./engineSpineClient";
import { sendPushToUser, type SendToUserResult } from "./peWebPush";
import { reportPushPayload, type RunOutcome } from "./smartsiteReportRuns";

type SweepLogger = Pick<Logger, "info" | "warn" | "error" | "debug">;

const SWEEP_LOCK_NAMESPACE = "smartsite_report_runs_sweep";

export const DEFAULT_REPORT_RUNS_TICK_MS = 10_000;
/** Past this a run is `abandoned` (engine render deadline 7 min, stall ceiling 10 min). */
export const DEFAULT_REPORT_RUN_MAX_AGE_MS = 12 * 60 * 1000;
/** A run the engine never answered for this long is closed quietly: no push, no refund. */
export const REPORT_RUN_UNREACHABLE_CEILING_MS = 24 * 60 * 60 * 1000;
/** A settled run waits this long before its push, so a foreground "seen" can cancel it. */
export const DEFAULT_REPORT_RUN_SEEN_GRACE_MS = 5_000;
/** A "report ready" push is noise after an hour. */
export const REPORT_PUSH_TTL_SECONDS = 60 * 60;
const MAX_RUNS_PER_TICK = 500;
const POLL_CONCURRENCY = 4;

// ---------------------------------------------------------------------------
// Pure parts
// ---------------------------------------------------------------------------

/** When a run is next due for a look: 10 s early on, 15 s later, doubling per failed read, capped at 60 s. */
export function pollIntervalMs(ageMs: number, pollFailures: number): number {
  const base = ageMs < 3 * 60 * 1000 ? 10_000 : 15_000;
  return Math.min(60_000, base * 2 ** Math.min(Math.max(pollFailures, 0), 3));
}

export type EngineRead = { status: number; body: unknown };

export type Verdict =
  | { kind: "ready" }
  | { kind: "failed"; errorClass: string }
  | { kind: "waiting"; engineState: "queued" | "running" | "other" }
  | { kind: "error" };

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * What an engine status read says about one run. A read that is not a clean
 * answer (5xx, gate refusal, junk) is `error`, never `failed`: only the engine
 * saying `failed` refunds early.
 */
export function judgeRun(run: { kind: SmartsiteReportKind; jobRef: string }, read: EngineRead): Verdict {
  if (run.kind === "terrain") {
    // Terrain has no job record: the export is on file (200) or not yet (404).
    if (read.status === 200) return { kind: "ready" };
    if (read.status === 404) return { kind: "waiting", engineState: "other" };
    return { kind: "error" };
  }
  if (read.status !== 200) return { kind: "error" };
  const body = asRecord(read.body);
  const state = typeof body["state"] === "string" ? body["state"] : "";
  const engineJob = typeof body["jobRef"] === "string" ? body["jobRef"] : "";
  const sameJob = !run.jobRef || !engineJob || run.jobRef === engineJob;
  if (state === "ready") return { kind: "ready" };
  if (state === "failed") {
    // A newer job that failed says nothing certain about this run's job: keep waiting.
    if (!sameJob) return { kind: "waiting", engineState: "other" };
    const errorClass = typeof body["errorClass"] === "string" && body["errorClass"] ? body["errorClass"] : "failed";
    return { kind: "failed", errorClass: errorClass.slice(0, 120) };
  }
  if (state === "queued" || state === "running") return { kind: "waiting", engineState: state };
  return { kind: "waiting", engineState: "other" };
}

const ENGINE_ROUTE: Record<Exclude<SmartsiteReportKind, "terrain">, { suffix: string; packageId: string; credential: string }> = {
  feasibility: { suffix: "feasibility-export", packageId: "feasibility-export", credential: "ldt-report-runs-sweep" },
  flood: { suffix: "flood-drainage", packageId: "flood-drainage-report", credential: "ldt-report-runs-sweep" },
  siteplan: { suffix: "site-plan-export", packageId: "site-plan-export", credential: "ldt-report-runs-sweep" },
};

/** The engine status GET for a run, with the same gate-front headers the BFF sends for that report. */
export function engineStatusRequest(
  kind: SmartsiteReportKind,
  parcelNodeId: string,
): { path: string; headers: Record<string, string> } {
  const route =
    kind === "terrain"
      ? { suffix: "terrain-export", packageId: "terrain-export", credential: "ldt-report-runs-sweep" }
      : ENGINE_ROUTE[kind];
  return {
    path: `/v1/property-nodes/${encodeURIComponent(parcelNodeId)}/${route.suffix}`,
    headers: {
      "x-hauska-product": "cortex",
      "x-hauska-tenant-id": "public-catalog",
      "x-hauska-package-id": route.packageId,
      "x-hauska-access-tier": "public-paid",
      "x-hauska-gate-credential-id": route.credential,
      "x-hauska-request-id": `ldt-report-runs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    },
  };
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

type RunRow = {
  run_id: string;
  owner_user_id: string;
  kind: SmartsiteReportKind;
  parcel_node_id: string;
  address_label: string | null;
  job_ref: string;
  credit_ref: string | null;
  state: string;
  credits_returned: boolean;
  poll_failures: number;
  created_at: Date;
  last_polled_at: Date | null;
};

export interface SweepReportRunsOptions {
  db?: typeof prodDb;
  pool?: typeof prodPool;
  now?: Date;
  maxAgeMs?: number;
  seenGraceMs?: number;
  logger?: SweepLogger;
  /** The engine status read. Tests inject this; production reads engine-api. */
  readEngine?: (run: { kind: SmartsiteReportKind; parcelNodeId: string }) => Promise<EngineRead>;
  /** The push send. Tests inject a spy; production uses the shared send path. */
  send?: typeof sendPushToUser;
}

export interface SweepReportRunsResult {
  acquired: boolean;
  polled: number;
  ready: number;
  failed: number;
  abandoned: number;
  readErrors: number;
  creditsReturned: number;
  pushed: number;
  skippedSeen: number;
}

async function defaultReadEngine(run: { kind: SmartsiteReportKind; parcelNodeId: string }): Promise<EngineRead> {
  const req = engineStatusRequest(run.kind, run.parcelNodeId);
  return getEngineSpine({ path: req.path, headers: req.headers });
}

function resolveMaxAgeMs(explicit?: number): number {
  if (explicit !== undefined) return explicit;
  const raw = Number(process.env["REPORT_RUNS_MAX_AGE_MS"]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_REPORT_RUN_MAX_AGE_MS;
}

export async function sweepReportRuns(opts: SweepReportRunsOptions = {}): Promise<SweepReportRunsResult> {
  const db = opts.db ?? prodDb;
  const pool = opts.pool ?? prodPool;
  const now = opts.now ?? new Date();
  const maxAgeMs = resolveMaxAgeMs(opts.maxAgeMs);
  const graceMs = opts.seenGraceMs ?? DEFAULT_REPORT_RUN_SEEN_GRACE_MS;
  const log = opts.logger;
  const readEngine = opts.readEngine ?? defaultReadEngine;
  const send = opts.send ?? sendPushToUser;
  const out: SweepReportRunsResult = {
    acquired: false,
    polled: 0,
    ready: 0,
    failed: 0,
    abandoned: 0,
    readErrors: 0,
    creditsReturned: 0,
    pushed: 0,
    skippedSeen: 0,
  };

  // 1) Claim what is due. Only a timestamp is written under the lock.
  const claim = await withClusterSweepLock(db, SWEEP_LOCK_NAMESPACE, async (tx) => {
    const open = await tx.execute<RunRow>(sql`
      SELECT run_id::text AS run_id, owner_user_id, kind, parcel_node_id, address_label, job_ref,
             credit_ref, state, credits_returned, poll_failures, created_at, last_polled_at
        FROM smartsite_report_runs
       WHERE state IN ('queued', 'running')
       ORDER BY created_at
       LIMIT ${MAX_RUNS_PER_TICK}`);
    const expire: RunRow[] = [];
    const closeQuietly: RunRow[] = [];
    const poll: RunRow[] = [];
    for (const r of open.rows) {
      const age = now.getTime() - new Date(r.created_at).getTime();
      // Timed out only on the engine's own word: it answered last time (no failed
      // reads since) and the run is still open. Never on silence.
      if (age >= maxAgeMs && r.last_polled_at !== null && r.poll_failures === 0) {
        expire.push(r);
        continue;
      }
      if (age >= REPORT_RUN_UNREACHABLE_CEILING_MS) {
        closeQuietly.push(r);
        continue;
      }
      const last = r.last_polled_at ? new Date(r.last_polled_at).getTime() : null;
      if (last === null || now.getTime() - last >= pollIntervalMs(age, r.poll_failures)) poll.push(r);
    }
    if (poll.length > 0) {
      await tx.execute(sql`
        UPDATE smartsite_report_runs SET last_polled_at = ${now.toISOString()}::timestamptz
         WHERE run_id IN (${sql.join(poll.map((r) => sql`${r.run_id}::uuid`), sql`, `)})`);
    }
    return { expire, closeQuietly, poll };
  });
  if (!claim.acquired) return out;
  out.acquired = true;

  // 2) Settle. A conditional UPDATE decides the winner, so a run settles once.
  const settle = async (
    run: RunRow,
    outcome: RunOutcome,
    errorClass: string | null,
  ): Promise<void> => {
    const won = await db.execute(sql`
      UPDATE smartsite_report_runs
         SET state = ${outcome}, error_class = ${errorClass}, completed_at = ${now.toISOString()}::timestamptz,
             poll_failures = 0
       WHERE run_id = ${run.run_id}::uuid AND state IN ('queued', 'running')`);
    if ((won.rowCount ?? 0) === 0) return;
    if (outcome === "ready") out.ready += 1;
    else if (outcome === "failed") out.failed += 1;
    else out.abandoned += 1;
    if (outcome === "failed" && run.credit_ref) {
      // Reverse once (the ledger finds a second attempt already written). The words
      // "credits returned" are claimed only when the ledger no longer shows this
      // spend as paid, whether this call or the client's fallback reversed it.
      try {
        const r = await reverse(pool, { owner: run.owner_user_id, ref: run.credit_ref, note: "report failed" });
        // A reversal row exists whether this call wrote it or the client fallback did.
        const had = await pool.query(
          `SELECT 1 FROM smartsite_credit_ledger WHERE owner_user_id = $1 AND kind = 'reversal' AND ref = $2 LIMIT 1`,
          [run.owner_user_id, run.credit_ref],
        );
        if ((had.rowCount ?? 0) > 0) {
          await db.execute(sql`
            UPDATE smartsite_report_runs SET credits_returned = true WHERE run_id = ${run.run_id}::uuid`);
          if (r.reversed) out.creditsReturned += 1;
        }
      } catch (err) {
        log?.error({ err, runId: run.run_id }, "report runs sweep: credit reversal failed");
      }
    }
  };

  for (const run of claim.result.expire) await settle(run, "abandoned", "max_age");
  // Never answered for a day: close it without telling anyone or refunding anything.
  for (const run of claim.result.closeQuietly) {
    const won = await db.execute(sql`
      UPDATE smartsite_report_runs
         SET state = 'abandoned', error_class = 'engine_unreachable',
             completed_at = ${now.toISOString()}::timestamptz, notified_at = ${now.toISOString()}::timestamptz
       WHERE run_id = ${run.run_id}::uuid AND state IN ('queued', 'running')`);
    if ((won.rowCount ?? 0) > 0) out.abandoned += 1;
  }

  const pollOne = async (run: RunRow): Promise<void> => {
    out.polled += 1;
    let verdict: Verdict;
    try {
      verdict = judgeRun(
        { kind: run.kind, jobRef: run.job_ref },
        await readEngine({ kind: run.kind, parcelNodeId: run.parcel_node_id }),
      );
    } catch (err) {
      verdict = { kind: "error" };
      if (!(err instanceof EngineSpineError)) log?.warn({ err, runId: run.run_id }, "report runs sweep: engine read threw");
    }
    if (verdict.kind === "ready") return settle(run, "ready", null);
    if (verdict.kind === "failed") return settle(run, "failed", verdict.errorClass);
    if (verdict.kind === "error") {
      out.readErrors += 1;
      await db.execute(sql`
        UPDATE smartsite_report_runs SET poll_failures = poll_failures + 1
         WHERE run_id = ${run.run_id}::uuid AND state IN ('queued', 'running')`);
      return;
    }
    await db.execute(sql`
      UPDATE smartsite_report_runs
         SET poll_failures = 0, state = ${verdict.engineState === "running" ? "running" : run.state}
       WHERE run_id = ${run.run_id}::uuid AND state IN ('queued', 'running')`);
  };

  const queue = [...claim.result.poll];
  const workers = Array.from({ length: Math.min(POLL_CONCURRENCY, queue.length) }, async () => {
    for (let run = queue.shift(); run; run = queue.shift()) {
      try {
        await pollOne(run);
      } catch (err) {
        log?.error({ err, runId: run.run_id }, "report runs sweep: poll failed");
      }
    }
  });
  await Promise.all(workers);

  // 3) Push what has settled and not been told. `notified_at` is claimed first, so a
  //    crash or a second instance can at worst drop one push, never send two.
  const graceCutoff = new Date(now.getTime() - graceMs).toISOString();
  const due = await db.execute<RunRow & { seen_at: Date | null }>(sql`
    SELECT run_id::text AS run_id, owner_user_id, kind, parcel_node_id, address_label, job_ref,
           credit_ref, state, credits_returned, poll_failures, created_at, last_polled_at, seen_at
      FROM smartsite_report_runs
     WHERE notified_at IS NULL AND state IN ('ready', 'failed', 'abandoned')
       AND completed_at <= ${graceCutoff}::timestamptz
     ORDER BY completed_at
     LIMIT ${MAX_RUNS_PER_TICK}`);
  for (const run of due.rows) {
    const claimed = await db.execute(sql`
      UPDATE smartsite_report_runs SET notified_at = ${now.toISOString()}::timestamptz
       WHERE run_id = ${run.run_id}::uuid AND notified_at IS NULL`);
    if ((claimed.rowCount ?? 0) === 0) continue;
    if (run.seen_at) {
      out.skippedSeen += 1;
      continue;
    }
    try {
      const result: SendToUserResult = await send(
        run.owner_user_id,
        reportPushPayload(
          {
            runId: run.run_id,
            kind: run.kind,
            parcelNodeId: run.parcel_node_id,
            addressLabel: run.address_label,
            creditsReturned: run.credits_returned,
          },
          run.state as RunOutcome,
        ),
        { log, toggle: "notify_reports", ttlSeconds: REPORT_PUSH_TTL_SECONDS, urgency: "high" },
      );
      if (result.sent > 0) out.pushed += 1;
    } catch (err) {
      log?.error({ err, runId: run.run_id }, "report runs sweep: push failed");
    }
  }

  if (out.readErrors > 0) {
    // A dead read path (bad token, bad URL, engine down) must never be silent.
    log?.warn({ ...out }, "report runs sweep: engine read errors");
  } else if (out.ready + out.failed + out.abandoned + out.pushed > 0) {
    log?.info({ ...out }, "report runs sweep: tick");
  }
  return out;
}

// ---------------------------------------------------------------------------
// Boot wiring
// ---------------------------------------------------------------------------

let timer: ReturnType<typeof setInterval> | null = null;
let bootTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;

export async function runReportRunsSweepTick(logger: SweepLogger): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    await sweepReportRuns({ logger });
  } catch (err) {
    logger.error({ err }, "report runs sweep: tick failed");
  } finally {
    inFlight = false;
  }
}

/** REPORT_RUNS_SWEEP_TICK_MS=0 disables it; REPORT_RUNS_SWEEP_BOOT_DELAY_MS defaults to 30 s. */
export function startReportRunsSweep(logger: SweepLogger): void {
  if (timer !== null || bootTimer !== null) return;
  const raw = process.env["REPORT_RUNS_SWEEP_TICK_MS"];
  const tickMs = raw === undefined ? DEFAULT_REPORT_RUNS_TICK_MS : Number(raw);
  if (!Number.isFinite(tickMs) || tickMs <= 0) return;
  const bootRaw = Number(process.env["REPORT_RUNS_SWEEP_BOOT_DELAY_MS"] ?? 30_000);
  const bootDelayMs = Math.max(0, Number.isFinite(bootRaw) ? bootRaw : 30_000);
  logger.info({ tickMs, bootDelayMs }, "report runs sweep: starting");
  bootTimer = setTimeout(() => {
    bootTimer = null;
    void runReportRunsSweepTick(logger);
    timer = setInterval(() => void runReportRunsSweepTick(logger), tickMs);
    timer.unref();
  }, bootDelayMs);
  bootTimer.unref();
}

export function stopReportRunsSweep(): void {
  if (bootTimer) clearTimeout(bootTimer);
  if (timer) clearInterval(timer);
  bootTimer = null;
  timer = null;
  inFlight = false;
}
