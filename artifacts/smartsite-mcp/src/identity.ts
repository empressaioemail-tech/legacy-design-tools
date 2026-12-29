/**
 * AuthKit / OIDC subject → Smart Site user join (A-037).
 * Never creates a second account from the MCP path.
 */

import { and, eq, isNotNull } from "drizzle-orm";
import type { PeOidcProvider } from "@workspace/db/schema";
import {
  db,
  peUserEntitlements,
  peUserIdentities,
  users,
} from "@workspace/db";

export type PeEntitlementRow = {
  devRole: boolean;
};

export type IdentityClaims = {
  provider?: PeOidcProvider;
  subject: string;
  email?: string | null;
};

function normalizeEmail(email: string | undefined | null): string | null {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.includes("@") ? trimmed : null;
}

async function getPeEntitlementRow(userId: string): Promise<PeEntitlementRow> {
  const [row] = await db
    .select({
      devRole: peUserEntitlements.devRole,
    })
    .from(peUserEntitlements)
    .where(eq(peUserEntitlements.ownerUserId, userId))
    .limit(1);
  return {
    devRole: row?.devRole === true,
  };
}

/** An email on one of the account's sign-in identities: AuthKit access tokens carry none of their own. */
async function identityEmail(userId: string): Promise<string | null> {
  const rows = await db
    .select({ email: peUserIdentities.email })
    .from(peUserIdentities)
    .where(and(eq(peUserIdentities.userId, userId), isNotNull(peUserIdentities.email)))
    .limit(1);
  return rows[0]?.email ?? null;
}

/** An operator account is never charged (the same flag the signed-in connector reads). */
export async function isOperatorAccount(userId: string): Promise<boolean> {
  return (await getPeEntitlementRow(userId)).devRole;
}

export async function resolveSmartsiteUserFromClaims(
  claims: IdentityClaims,
): Promise<
  | { ok: true; userId: string; email: string | null; entitlement: PeEntitlementRow }
  | { ok: false; reason: "no_identity_row" | "email_mismatch" }
> {
  const email = normalizeEmail(claims.email);

  if (claims.provider) {
    const [bySubject] = await db
      .select({ userId: peUserIdentities.userId, email: peUserIdentities.email })
      .from(peUserIdentities)
      .where(
        and(
          eq(peUserIdentities.provider, claims.provider),
          eq(peUserIdentities.subject, claims.subject),
        ),
      )
      .limit(1);

    if (bySubject) {
      if (email && bySubject.email && email !== bySubject.email) {
        return { ok: false, reason: "email_mismatch" };
      }
      const entitlement = await getPeEntitlementRow(bySubject.userId);
      return { ok: true, userId: bySubject.userId, email: email ?? bySubject.email ?? null, entitlement };
    }

    if (email) {
      const [byEmail] = await db
        .select({ userId: peUserIdentities.userId })
        .from(peUserIdentities)
        .where(
          and(
            eq(peUserIdentities.provider, claims.provider),
            eq(peUserIdentities.email, email),
          ),
        )
        .limit(1);

      if (byEmail) {
        const entitlement = await getPeEntitlementRow(byEmail.userId);
        return { ok: true, userId: byEmail.userId, email, entitlement };
      }
    }
  }

  // WorkOS Standalone Connect: complete API user.id may appear as token sub.
  const [userRow] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, claims.subject))
    .limit(1);
  if (userRow) {
    const entitlement = await getPeEntitlementRow(userRow.id);
    return { ok: true, userId: userRow.id, email: email ?? userRow.email ?? (await identityEmail(userRow.id)), entitlement };
  }

  return { ok: false, reason: "no_identity_row" };
}
