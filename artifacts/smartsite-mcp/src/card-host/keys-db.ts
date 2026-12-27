/** The pe_card_share_keys table (migration 0122). */

import { and, desc, eq, isNull } from "drizzle-orm";
import { db, peCardShareKeys } from "@workspace/db";

import type { CardKeyStore } from "./keys.js";

export function dbCardKeyStore(): CardKeyStore {
  return {
    async insert(row) {
      await db.insert(peCardShareKeys).values(row);
    },
    async listByOwner(ownerUserId) {
      return db
        .select()
        .from(peCardShareKeys)
        .where(eq(peCardShareKeys.ownerUserId, ownerUserId))
        .orderBy(desc(peCardShareKeys.createdAt))
        .limit(500);
    },
    async findByHash(keyHash) {
      const [row] = await db.select().from(peCardShareKeys).where(eq(peCardShareKeys.keyHash, keyHash)).limit(1);
      return row ?? null;
    },
    async revoke(ownerUserId, id, at) {
      const rows = await db
        .update(peCardShareKeys)
        .set({ revokedAt: at })
        .where(and(eq(peCardShareKeys.id, id), eq(peCardShareKeys.ownerUserId, ownerUserId), isNull(peCardShareKeys.revokedAt)))
        .returning({ id: peCardShareKeys.id });
      return rows.length > 0;
    },
  };
}
