/**
 * Test fixtures for Smart Site credits: a real ledger spend row, the way the
 * route would write it, so a gate under test reads the same table production does.
 */
import type { Pool } from "pg";
import { charge, grantFree, grantPaid } from "@workspace/db/smartsite-credits";

/** The first $10 paid (free grant plus the $10 continue charge). */
export async function payFirstTen(pool: Pool, userId: string): Promise<void> {
  await grantFree(pool, { owner: userId, email: `${userId}@example.test`, emailVerified: true });
  await grantPaid(pool, { owner: userId, paymentRef: `pi_test_${userId}` });
}

/** This property's lookup is paid: a real spend row inside its 30 days. */
export async function payLookup(pool: Pool, userId: string, parcelNodeId: string, now?: Date): Promise<void> {
  await grantFree(pool, { owner: userId, email: `${userId}@example.test`, emailVerified: true, now });
  const r = await charge(pool, {
    owner: userId,
    action: "lookup",
    parcelNodeId,
    ref: `test-lookup:${parcelNodeId}`,
    now,
  });
  if (!r.ok) throw new Error(`payLookup refused: ${r.error}`);
}
