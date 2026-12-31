/**
 * One run covers every format of a study for 30 days (the ledger's own reuse window, credits.ts). Shared by the
 * Flood and Drainage, Feasibility and Site plan exports, which each decide whether a `ready` engine job is served
 * or made again.
 */
import { REPORT_REUSE_WINDOW_DAYS } from "@workspace/db/smartsite-credits";

/**
 * A call that was just CHARGED for a new run takes a `ready` job only when it finished within this window (it is the
 * run this caller, or one moments before it, asked for). Older than that, a fresh one is composed: a new charge never
 * buys an old file (F23).
 */
export const NEW_RUN_READY_WINDOW_MS = 15 * 60_000;

/**
 * A call that was NOT charged is covered by a run already paid for, so it is served from that run's results.
 * Recomposing would answer "being prepared" and replace the study the person already has.
 */
export const COVERED_READY_WINDOW_MS = REPORT_REUSE_WINDOW_DAYS * 86_400_000;

/** `newRunPaid` absent or false = the call cost nothing (already paid for, or an account that is not charged). */
export const readyWindowMs = (newRunPaid: boolean | undefined): number =>
  newRunPaid ? NEW_RUN_READY_WINDOW_MS : COVERED_READY_WINDOW_MS;

/** What an answer says when this call neither started the run nor paid for it. */
export function reusedStudyRun(ranAt: string): { ranAt: string; reused: true; note: string } {
  return {
    ranAt,
    reused: true,
    note: "This file comes from the study already run on this date. No new study was run and this file cost nothing.",
  };
}
