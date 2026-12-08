import { bigint, boolean, check, index, integer, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./users";

/**
 * Licensed data meter (Dec 7). Migration 0120. Provider-neutral: one row per
 * call the outside data partner bills us for. Append-only.
 * See `lib/db/src/licensedData/`.
 */
export const licensedDataEvents = pgTable(
  "licensed_data_events",
  {
    eventId: uuid("event_id").defaultRandom().primaryKey(),
    accountId: text("account_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    provider: text("provider").notNull(),
    module: text("module").notNull(),
    propertyId: text("property_id").notNull(),
    product: text("product").notNull(),
    providerCallKind: text("provider_call_kind").notNull(),
    callSeq: integer("call_seq").notNull(),
    providerCostCents: numeric("provider_cost_cents", { precision: 12, scale: 4 }).notNull(),
    markup: numeric("markup", { precision: 8, scale: 4 }).notNull(),
    priceCredits: bigint("price_credits", { mode: "number" }).notNull(),
    billed: boolean("billed").notNull(),
    failureReason: text("failure_reason"),
    requestId: text("request_id").notNull(),
    ledgerRef: text("ledger_ref"),
    period: text("period").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("licensed_data_events_cost_chk", sql`${t.providerCostCents} >= 0 AND ${t.priceCredits} >= 0 AND ${t.markup} >= 0`),
    check("licensed_data_events_call_seq_chk", sql`${t.callSeq} >= 0`),
    check("licensed_data_events_failure_chk", sql`${t.billed} OR ${t.failureReason} IS NOT NULL`),
    uniqueIndex("licensed_data_events_billed_uidx").on(t.accountId, t.requestId, t.callSeq).where(sql`${t.billed}`),
    index("licensed_data_events_account_created_idx").on(t.accountId, t.createdAt),
    index("licensed_data_events_recon_idx").on(t.provider, t.period, t.providerCallKind).where(sql`${t.billed}`),
  ],
);

export const licensedDataAccountModules = pgTable(
  "licensed_data_account_modules",
  {
    accountId: text("account_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    module: text("module").notNull(),
    enabled: boolean("enabled").notNull(),
    acceptedByUserId: text("accepted_by_user_id").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull(),
    termsVersion: text("terms_version").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.module] })],
);

export const licensedDataUserPrefs = pgTable(
  "licensed_data_user_prefs",
  {
    accountId: text("account_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    module: text("module").notNull(),
    hidden: boolean("hidden").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.userId, t.module] })],
);

export type LicensedDataEventRow = typeof licensedDataEvents.$inferSelect;
