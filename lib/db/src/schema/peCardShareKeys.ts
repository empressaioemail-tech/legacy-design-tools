import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Smart Site card share keys (migration 0122; include_full_read 0123): one row per link an owner made to one parcel's property card. Only the
 * SHA-256 hex of the random key is stored. Revoked rows stay, with revokedAt set.
 */
export const peCardShareKeys = pgTable(
  "pe_card_share_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: text("owner_user_id").notNull(),
    parcelNodeId: text("parcel_node_id").notNull(),
    keyHash: text("key_hash").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    includeStudy: boolean("include_study").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** Migration 0123: the link also carries the full read, while its owner's payment for it is current. */
    includeFullRead: boolean("include_full_read").notNull().default(false),
  },
  (t) => [
    uniqueIndex("pe_card_share_keys_key_hash_uidx").on(t.keyHash),
    index("pe_card_share_keys_owner_created_idx").on(t.ownerUserId, t.createdAt),
  ],
);
