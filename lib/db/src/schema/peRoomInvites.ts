import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Smart Site room invites (migration 0121). A room owner invites a client to
 * a room by email; the emailed link signs the client in as that address and
 * adds them to the room.
 *
 * Only the SHA-256 hex of the raw link token is stored (`tokenHash`); the raw
 * token exists only inside the emailed link and the body of the one accept
 * call. `state` moves pending -> accepted (single-use, atomic) or
 * pending -> cancelled. "Expired" is derived from `expiresAt`, never stored.
 */
export const peRoomInvites = pgTable(
  "pe_room_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenHash: text("token_hash").notNull(),
    roomId: text("room_id").notNull(),
    roomName: text("room_name").notNull(),
    property: text("property"),
    inviterUserId: text("inviter_user_id").notNull(),
    /** Trimmed, lowercased. */
    email: text("email").notNull(),
    role: text("role").notNull(),
    state: text("state").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    joinedUserId: text("joined_user_id"),
  },
  (t) => [
    uniqueIndex("pe_room_invites_token_hash_uidx").on(t.tokenHash),
    index("pe_room_invites_room_inviter_idx").on(t.roomId, t.inviterUserId),
    index("pe_room_invites_inviter_created_idx").on(
      t.inviterUserId,
      t.createdAt,
    ),
    check("pe_room_invites_role_chk", sql`${t.role} IN ('viewer', 'editor')`),
    check(
      "pe_room_invites_state_chk",
      sql`${t.state} IN ('pending', 'accepted', 'cancelled')`,
    ),
  ],
);

export type PeRoomInvite = typeof peRoomInvites.$inferSelect;
export type NewPeRoomInvite = typeof peRoomInvites.$inferInsert;
