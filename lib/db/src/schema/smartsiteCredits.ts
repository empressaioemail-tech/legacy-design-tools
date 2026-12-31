import {
  bigint,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./users";

/**
 * Smart Site credits (Dec 6 build). Migration 0118.
 *
 * The ledger is APPEND-ONLY and the balance / amount owed are SUMMED, never
 * stored. 1 credit = 1 cent. Separate store and account from Naevus.
 * See `lib/db/src/smartsiteCredits/` for the catalog, ledger and billing.
 */
export const SMARTSITE_CREDIT_KINDS = [
  "grant_free",
  "grant_paid",
  "spend",
  "reversal",
  "monthly_bill",
  "bill_payment",
  "grant_conversion",
] as const;
export type SmartsiteCreditKind = (typeof SMARTSITE_CREDIT_KINDS)[number];

/** Billing state + the per-account lock row a spend takes. */
export const smartsiteCreditAccounts = pgTable(
  "smartsite_credit_accounts",
  {
    ownerUserId: text("owner_user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    stripeCustomerId: text("stripe_customer_id"),
    paymentMethodId: text("payment_method_id"),
    monthlyCapCredits: bigint("monthly_cap_credits", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      "smartsite_credit_accounts_cap_chk",
      sql`${t.monthlyCapCredits} IS NULL OR ${t.monthlyCapCredits} >= 0`,
    ),
  ],
);

export const smartsiteCreditLedger = pgTable(
  "smartsite_credit_ledger",
  {
    entryId: uuid("entry_id").defaultRandom().primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<SmartsiteCreditKind>(),
    deltaCredits: bigint("delta_credits", { mode: "number" }).notNull(),
    action: text("action"),
    parcelNodeId: text("parcel_node_id"),
    ref: text("ref"),
    period: text("period"),
    emailKey: text("email_key"),
    billCredits: bigint("bill_credits", { mode: "number" }),
    billReason: text("bill_reason"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      "smartsite_credit_ledger_kind_chk",
      sql`${t.kind} IN ('grant_free', 'grant_paid', 'spend', 'reversal', 'monthly_bill', 'bill_payment', 'grant_conversion')`,
    ),
    check(
      "smartsite_credit_ledger_sign_chk",
      sql`(${t.kind} IN ('grant_free', 'grant_paid', 'reversal', 'bill_payment', 'grant_conversion') AND ${t.deltaCredits} > 0) OR (${t.kind} = 'spend' AND ${t.deltaCredits} < 0) OR (${t.kind} = 'monthly_bill' AND ${t.deltaCredits} = 0 AND ${t.billCredits} IS NOT NULL AND ${t.billCredits} > 0)`,
    ),
    check(
      "smartsite_credit_ledger_bill_reason_chk",
      sql`${t.billReason} IS NULL OR ${t.billReason} IN ('month_end', 'safety_limit')`,
    ),
    uniqueIndex("smartsite_credit_ledger_owner_kind_ref_uidx")
      .on(t.ownerUserId, t.kind, t.ref)
      .where(sql`${t.ref} IS NOT NULL`),
    uniqueIndex("smartsite_credit_ledger_free_owner_uidx")
      .on(t.ownerUserId)
      .where(sql`${t.kind} = 'grant_free'`),
    uniqueIndex("smartsite_credit_ledger_free_email_uidx")
      .on(t.emailKey)
      .where(sql`${t.kind} = 'grant_free'`),
    index("smartsite_credit_ledger_owner_created_idx").on(t.ownerUserId, t.createdAt),
    index("smartsite_credit_ledger_lookup_idx")
      .on(t.ownerUserId, t.parcelNodeId, t.createdAt)
      .where(sql`${t.kind} = 'spend' AND ${t.action} = 'lookup'`),
  ],
);

export type SmartsiteCreditLedgerRow = typeof smartsiteCreditLedger.$inferSelect;
export type SmartsiteCreditAccount = typeof smartsiteCreditAccounts.$inferSelect;

/** Runtime settings changed without a deploy (migration 0124). `starter_pack_credits` is the only key. */
export const smartsiteSettings = pgTable("smartsite_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Hashed guard keys of every starter pack given (migration 0124). The primary key makes a grant once per person.
 * No FK to users on purpose: the keys outlive a deleted account.
 */
export const smartsiteSignupGrantKeys = pgTable(
  "smartsite_signup_grant_keys",
  {
    keyHash: text("key_hash").primaryKey(),
    keyKind: text("key_kind").notNull().$type<"email" | "google" | "phone" | "card">(),
    ownerUserId: text("owner_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check("smartsite_signup_grant_keys_kind_chk", sql`${t.keyKind} IN ('email', 'google', 'phone', 'card')`)],
);
