import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./users";

/**
 * Smart Site report push notifications (Dec 6 build). Migration 0119.
 *
 * One row per report run a person started (feasibility, flood and drainage,
 * site plan, terrain). The BFF registers a run after the engine accepts the
 * job; the api-server sweep (`lib/smartsiteReportRunsSweep.ts`) polls the
 * engine for open runs and, when one settles, pushes to the owner's devices
 * and, on a failure, gives the credits back.
 *
 * `job_ref` is '' when the engine gave none. `credit_ref` is the ledger
 * `spend` ref (`<action>:<parcel>:<runId>`) of the charge this run made, or
 * NULL when it was not charged (so a failure reverses nothing).
 */
export const SMARTSITE_REPORT_KINDS = ["feasibility", "flood", "siteplan", "terrain"] as const;
export type SmartsiteReportKind = (typeof SMARTSITE_REPORT_KINDS)[number];

export const SMARTSITE_REPORT_RUN_STATES = ["queued", "running", "ready", "failed", "abandoned"] as const;
export type SmartsiteReportRunState = (typeof SMARTSITE_REPORT_RUN_STATES)[number];

export const smartsiteReportRuns = pgTable(
  "smartsite_report_runs",
  {
    runId: uuid("run_id").defaultRandom().primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<SmartsiteReportKind>(),
    parcelNodeId: text("parcel_node_id").notNull(),
    /** Short address for the notification ("512 City Park Rd"), never the owner's name. */
    addressLabel: text("address_label"),
    jobRef: text("job_ref").notNull().default(""),
    creditRef: text("credit_ref"),
    state: text("state").notNull().default("queued").$type<SmartsiteReportRunState>(),
    errorClass: text("error_class"),
    /** True once the sweep found the charge reversed (by it or by the client fallback). */
    creditsReturned: boolean("credits_returned").notNull().default(false),
    /** Consecutive engine-read failures; drives the poll backoff. */
    pollFailures: integer("poll_failures").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("smartsite_report_runs_owner_kind_parcel_job_uidx").on(
      t.ownerUserId,
      t.kind,
      t.parcelNodeId,
      t.jobRef,
    ),
    index("smartsite_report_runs_open_idx")
      .on(t.createdAt)
      .where(sql`${t.state} IN ('queued', 'running')`),
    index("smartsite_report_runs_unnotified_idx")
      .on(t.completedAt)
      .where(sql`${t.notifiedAt} IS NULL AND ${t.state} IN ('ready', 'failed', 'abandoned')`),
    index("smartsite_report_runs_owner_idx").on(t.ownerUserId, t.createdAt),
    check(
      "smartsite_report_runs_kind_chk",
      sql`${t.kind} IN ('feasibility', 'flood', 'siteplan', 'terrain')`,
    ),
    check(
      "smartsite_report_runs_state_chk",
      sql`${t.state} IN ('queued', 'running', 'ready', 'failed', 'abandoned')`,
    ),
  ],
);

export type SmartsiteReportRun = typeof smartsiteReportRuns.$inferSelect;
