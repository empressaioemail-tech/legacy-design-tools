/**
 * Smart Site room invites — "invite a client to a room by email".
 *
 * Server-to-server only: every route sits behind the same
 * `PE_SESSION_EXCHANGE_SECRET` bearer as /auth/email/* (Smart Site's server is
 * the only caller). Mounted under /api, so:
 *
 *   POST /api/pe/room-invites                  create (or replace a pending one) + email
 *   GET  /api/pe/room-invites?roomId&inviterUserId   list (cancelled omitted)
 *   GET  /api/pe/room-invites/:id?inviterUserId      one invite
 *   POST /api/pe/room-invites/:id/resend       new token + expiry, email again
 *   POST /api/pe/room-invites/:id/cancel
 *   POST /api/pe/room-invites/peek             reads only, never spends
 *   POST /api/pe/room-invites/accept           spends once; proves the email by link possession
 *   POST /api/pe/room-invites/:id/reopen       undo a spend (caller failed to add the member)
 *
 * There is no GET that spends: the Smart Site /invite page calls peek, and
 * the token is spent only by the accept POST. Only the SHA-256 of the token is
 * stored; neither the token nor its hash is ever returned.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod/v4";
import { and, desc, eq, gt, gte, isNotNull, ne, sql } from "drizzle-orm";
import { db, peRoomInvites, users, type PeRoomInvite } from "@workspace/db";
import { verifyPeExchangeAuth } from "../lib/peExchangeAuth";
import { upsertPeOidcIdentity, getPeUserEmail } from "../lib/peIdentity";
import { completePeSignIn } from "../lib/peSignInCompletion";
import { readPeSessionUser } from "../lib/peSessionUser";
import { normalizeAdMatch } from "../lib/peAdMatch";
import { logger } from "../lib/logger";
import { sendRoomInviteEmail } from "../lib/peRoomInviteEmail";
import {
  ROOM_INVITE_RATE_LIMIT_MAX,
  ROOM_INVITE_RATE_LIMIT_WINDOW_MS,
  deriveRoomInviteState,
  generateRoomInviteToken,
  hashRoomInviteToken,
  inviterDisplayName,
  isInviteId,
  parseCreateRoomInvite,
  peekRoomInviteState,
  roomInviteExpiry,
} from "../lib/peRoomInviteCore";

const router: IRouter = Router();

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

function publicInvite(row: PeRoomInvite, now: Date = new Date()) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    state: deriveRoomInviteState(row, now),
    sent_at: iso(row.sentAt),
    expires_at: row.expiresAt.toISOString(),
  };
}

function listedInvite(row: PeRoomInvite, now: Date = new Date()) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    state: deriveRoomInviteState(row, now),
    sent_at: iso(row.sentAt),
    joined_at: iso(row.usedAt),
    joined_user_id: row.joinedUserId ?? null,
  };
}

async function readInviter(
  userId: string,
): Promise<{ name: string; email: string | null } | null> {
  const [u] = await db
    .select({ displayName: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u) return null;
  return { name: inviterDisplayName(u.displayName, u.email), email: u.email };
}

async function rateLimited(inviterUserId: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - ROOM_INVITE_RATE_LIMIT_WINDOW_MS);
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(peRoomInvites)
    .where(
      and(
        eq(peRoomInvites.inviterUserId, inviterUserId),
        isNotNull(peRoomInvites.sentAt),
        gte(peRoomInvites.sentAt, since),
      ),
    );
  return (r?.n ?? 0) >= ROOM_INVITE_RATE_LIMIT_MAX;
}

function sendFailure(res: Response, error: string): void {
  logger.error({ error }, "pe room invite: email send failed");
  if (error === "RESEND_API_KEY unset") {
    res.status(503).json({ error: "email_unavailable" });
    return;
  }
  res.status(502).json({ error: "email_failed" });
}

async function getOwnInvite(
  id: string,
  inviterUserId: string,
): Promise<PeRoomInvite | null> {
  if (!isInviteId(id)) return null;
  const [row] = await db
    .select()
    .from(peRoomInvites)
    .where(
      and(
        eq(peRoomInvites.id, id),
        eq(peRoomInvites.inviterUserId, inviterUserId),
      ),
    )
    .limit(1);
  return row ?? null;
}

function guard(req: Request, res: Response): boolean {
  if (!verifyPeExchangeAuth(req)) {
    res.status(401).json({ error: "exchange_unauthorized" });
    return false;
  }
  return true;
}

// ---- 1. create ------------------------------------------------------------

router.post("/pe/room-invites", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const parsed = parseCreateRoomInvite(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  try {
    const inviter = await readInviter(v.inviterUserId);
    if (!inviter) {
      res.status(404).json({ error: "inviter_not_found" });
      return;
    }
    if (inviter.email && inviter.email.trim().toLowerCase() === v.email) {
      res.status(400).json({ error: "cannot_invite_self" });
      return;
    }
    const [existing] = await db
      .select()
      .from(peRoomInvites)
      .where(
        and(
          eq(peRoomInvites.roomId, v.roomId),
          eq(peRoomInvites.email, v.email),
          ne(peRoomInvites.state, "cancelled"),
        ),
      )
      .orderBy(desc(peRoomInvites.createdAt))
      .limit(1);
    if (existing && existing.state === "accepted") {
      res.status(409).json({ error: "already_joined" });
      return;
    }
    const now = new Date();
    if (await rateLimited(v.inviterUserId, now)) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }
    const rawToken = generateRoomInviteToken();
    const tokenHash = hashRoomInviteToken(rawToken);
    const expiresAt = roomInviteExpiry(now);

    let row: PeRoomInvite;
    if (existing) {
      // Replace the token on the same row (no duplicate); keep the previous
      // values so a failed send can put the delivered link back.
      const [updated] = await db
        .update(peRoomInvites)
        .set({
          tokenHash,
          expiresAt,
          role: v.role,
          roomName: v.roomName,
          property: v.property,
          inviterUserId: v.inviterUserId,
        })
        .where(
          and(eq(peRoomInvites.id, existing.id), eq(peRoomInvites.state, "pending")),
        )
        .returning();
      if (!updated) {
        res.status(409).json({ error: "already_joined" });
        return;
      }
      row = updated;
    } else {
      const [inserted] = await db
        .insert(peRoomInvites)
        .values({
          tokenHash,
          roomId: v.roomId,
          roomName: v.roomName,
          property: v.property,
          inviterUserId: v.inviterUserId,
          email: v.email,
          role: v.role,
          state: "pending",
          expiresAt,
        })
        .returning();
      row = inserted!;
    }

    const sent = await sendRoomInviteEmail({
      to: v.email,
      inviterName: inviter.name,
      roomName: v.roomName,
      property: v.property,
      rawToken,
    });
    if (!sent.ok) {
      if (existing) {
        await db
          .update(peRoomInvites)
          .set({
            tokenHash: existing.tokenHash,
            expiresAt: existing.expiresAt,
            role: existing.role,
            roomName: existing.roomName,
            property: existing.property,
          })
          .where(eq(peRoomInvites.id, existing.id));
      } else {
        await db.delete(peRoomInvites).where(eq(peRoomInvites.id, row.id));
      }
      sendFailure(res, sent.error);
      return;
    }
    const [stamped] = await db
      .update(peRoomInvites)
      .set({ sentAt: new Date() })
      .where(eq(peRoomInvites.id, row.id))
      .returning();
    res.status(existing ? 200 : 201).json({ invite: publicInvite(stamped ?? row) });
  } catch (err) {
    logger.error({ err }, "pe room invite: create failed");
    res.status(500).json({ error: "invite_failed" });
  }
});

// ---- 2. list --------------------------------------------------------------

router.get("/pe/room-invites", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const roomId = typeof req.query["roomId"] === "string" ? req.query["roomId"] : "";
  const inviterUserId =
    typeof req.query["inviterUserId"] === "string" ? req.query["inviterUserId"] : "";
  if (!roomId || !inviterUserId || roomId.length > 200 || inviterUserId.length > 200) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const rows = await db
    .select()
    .from(peRoomInvites)
    .where(
      and(
        eq(peRoomInvites.roomId, roomId),
        eq(peRoomInvites.inviterUserId, inviterUserId),
        ne(peRoomInvites.state, "cancelled"),
      ),
    )
    .orderBy(desc(peRoomInvites.createdAt));
  const now = new Date();
  res.status(200).json({ invites: rows.map((r) => listedInvite(r, now)) });
});

// ---- 6. peek / 7. accept (static paths before /:id) -------------------------

const PeekBodySchema = z.object({ t: z.string().min(1).max(512) });

router.post("/pe/room-invites/peek", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const parsed = PeekBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(404).json({ error: "invite_not_found" });
    return;
  }
  const [row] = await db
    .select()
    .from(peRoomInvites)
    .where(eq(peRoomInvites.tokenHash, hashRoomInviteToken(parsed.data.t)))
    .limit(1);
  if (!row) {
    res.status(404).json({ error: "invite_not_found" });
    return;
  }
  const inviter = await readInviter(row.inviterUserId);
  res.status(200).json({
    state: peekRoomInviteState(row),
    room_id: row.roomId,
    room_name: row.roomName,
    property: row.property ?? null,
    inviter: inviter?.name ?? "Someone",
    email: row.email,
    role: row.role,
  });
});

const AcceptBodySchema = z.object({
  t: z.string().min(1).max(512),
  signedInUserId: z.string().min(1).max(200).optional(),
  installId: z.string().min(8).max(256).optional(),
  campaign: z.string().max(512).optional(),
  metaMatch: z.unknown().optional(),
});

router.post("/pe/room-invites/accept", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const parsed = AcceptBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(404).json({ error: "invite_not_found" });
    return;
  }
  const body = parsed.data;
  try {
    const tokenHash = hashRoomInviteToken(body.t);
    const [row] = await db
      .select()
      .from(peRoomInvites)
      .where(eq(peRoomInvites.tokenHash, tokenHash))
      .limit(1);
    if (!row) {
      res.status(404).json({ error: "invite_not_found" });
      return;
    }
    const peeked = peekRoomInviteState(row);
    if (peeked !== "open") {
      res.status(410).json({ error: "invite_not_open", state: peeked });
      return;
    }
    if (body.signedInUserId) {
      const signedEmail = await getPeUserEmail(body.signedInUserId);
      if (!signedEmail || signedEmail.trim().toLowerCase() !== row.email.toLowerCase()) {
        res.status(409).json({ error: "other_account", email: row.email });
        return;
      }
    }

    // Spend atomically; a lost race returns zero rows.
    const [spent] = await db
      .update(peRoomInvites)
      .set({ state: "accepted", usedAt: sql`now()` })
      .where(
        and(
          eq(peRoomInvites.id, row.id),
          eq(peRoomInvites.state, "pending"),
          gt(peRoomInvites.expiresAt, sql`now()`),
        ),
      )
      .returning();
    if (!spent) {
      const [again] = await db
        .select()
        .from(peRoomInvites)
        .where(eq(peRoomInvites.id, row.id))
        .limit(1);
      res.status(410).json({
        error: "invite_not_open",
        state: again ? peekRoomInviteState(again) : "used",
      });
      return;
    }

    try {
      // The email is proven by possession of the link, exactly like a magic link.
      const identity = await upsertPeOidcIdentity({
        provider: "email",
        subject: row.email,
        email: row.email,
        emailVerified: true,
      });
      await db
        .update(peRoomInvites)
        .set({ joinedUserId: identity.userId })
        .where(eq(peRoomInvites.id, row.id));

      let completion: Awaited<ReturnType<typeof completePeSignIn>> | null = null;
      if (body.signedInUserId !== identity.userId) {
        completion = await completePeSignIn(req, res, identity, {
          ...(body.installId ? { installId: body.installId } : {}),
          ...(body.campaign ? { campaign: body.campaign } : {}),
          adMatch: normalizeAdMatch(body.metaMatch),
        });
      }
      const user = await readPeSessionUser(identity.userId);
      res.status(200).json({
        inviteId: row.id,
        roomId: row.roomId,
        role: row.role,
        inviterUserId: row.inviterUserId,
        userId: identity.userId,
        email: identity.email ?? row.email,
        user,
        displayName: identity.displayName,
        token: completion ? completion.token : null,
        lifecycleEventId: completion?.lifecycleEventId ?? null,
        claimedInstallHistory: completion?.claimedInstallHistory ?? false,
      });
    } catch (err) {
      // The person never got in: give the link back so they can retry.
      logger.error({ err }, "pe room invite: accept sign-in failed, reopening");
      await db
        .update(peRoomInvites)
        .set({ state: "pending", usedAt: null, joinedUserId: null })
        .where(and(eq(peRoomInvites.id, row.id), eq(peRoomInvites.state, "accepted")));
      res.status(500).json({ error: "sign_in_failed" });
    }
  } catch (err) {
    logger.error({ err }, "pe room invite: accept failed");
    res.status(500).json({ error: "accept_failed" });
  }
});

// ---- 3. get one -----------------------------------------------------------

router.get("/pe/room-invites/:id", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const inviterUserId =
    typeof req.query["inviterUserId"] === "string" ? req.query["inviterUserId"] : "";
  const row = inviterUserId
    ? await getOwnInvite(String(req.params["id"]), inviterUserId)
    : null;
  if (!row) {
    res.status(404).json({ error: "invite_not_found" });
    return;
  }
  const l = listedInvite(row);
  res.status(200).json({
    invite: {
      id: l.id,
      room_id: row.roomId,
      email: l.email,
      role: l.role,
      state: l.state,
      sent_at: l.sent_at,
      joined_at: l.joined_at,
      joined_user_id: l.joined_user_id,
    },
  });
});

// ---- 4. resend ------------------------------------------------------------

const InviterBodySchema = z.object({ inviterUserId: z.string().min(1).max(200) });

router.post("/pe/room-invites/:id/resend", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const parsed = InviterBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  try {
    const row = await getOwnInvite(String(req.params["id"]), parsed.data.inviterUserId);
    if (!row || row.state === "cancelled") {
      res.status(404).json({ error: "invite_not_found" });
      return;
    }
    if (row.state === "accepted") {
      res.status(409).json({ error: "already_joined" });
      return;
    }
    const inviter = await readInviter(row.inviterUserId);
    if (!inviter) {
      res.status(404).json({ error: "inviter_not_found" });
      return;
    }
    const now = new Date();
    if (await rateLimited(row.inviterUserId, now)) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }
    const rawToken = generateRoomInviteToken();
    const [updated] = await db
      .update(peRoomInvites)
      .set({
        tokenHash: hashRoomInviteToken(rawToken),
        expiresAt: roomInviteExpiry(now),
      })
      .where(and(eq(peRoomInvites.id, row.id), eq(peRoomInvites.state, "pending")))
      .returning();
    if (!updated) {
      res.status(409).json({ error: "already_joined" });
      return;
    }
    const sent = await sendRoomInviteEmail({
      to: row.email,
      inviterName: inviter.name,
      roomName: row.roomName,
      property: row.property,
      rawToken,
    });
    if (!sent.ok) {
      await db
        .update(peRoomInvites)
        .set({ tokenHash: row.tokenHash, expiresAt: row.expiresAt })
        .where(eq(peRoomInvites.id, row.id));
      sendFailure(res, sent.error);
      return;
    }
    const [stamped] = await db
      .update(peRoomInvites)
      .set({ sentAt: new Date() })
      .where(eq(peRoomInvites.id, row.id))
      .returning();
    res.status(200).json({ invite: publicInvite(stamped ?? updated) });
  } catch (err) {
    logger.error({ err }, "pe room invite: resend failed");
    res.status(500).json({ error: "invite_failed" });
  }
});

// ---- 5. cancel ------------------------------------------------------------

router.post("/pe/room-invites/:id/cancel", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const parsed = InviterBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input" });
    return;
  }
  const row = await getOwnInvite(String(req.params["id"]), parsed.data.inviterUserId);
  if (!row) {
    res.status(404).json({ error: "invite_not_found" });
    return;
  }
  const [cancelled] = await db
    .update(peRoomInvites)
    .set({ state: "cancelled" })
    .where(and(eq(peRoomInvites.id, row.id), ne(peRoomInvites.state, "accepted")))
    .returning({ id: peRoomInvites.id });
  if (!cancelled) {
    res.status(409).json({ error: "already_joined" });
    return;
  }
  res.status(200).json({ invite: { id: cancelled.id, state: "cancelled" } });
});

// ---- 8. reopen ------------------------------------------------------------

router.post("/pe/room-invites/:id/reopen", async (req: Request, res: Response) => {
  if (!guard(req, res)) return;
  const id = String(req.params["id"]);
  if (!isInviteId(id)) {
    res.status(404).json({ error: "invite_not_found" });
    return;
  }
  const [reopened] = await db
    .update(peRoomInvites)
    .set({ state: "pending", usedAt: null, joinedUserId: null })
    .where(
      and(
        eq(peRoomInvites.id, id),
        eq(peRoomInvites.state, "accepted"),
        gt(peRoomInvites.expiresAt, sql`now()`),
      ),
    )
    .returning({ id: peRoomInvites.id });
  if (!reopened) {
    res.status(409).json({ error: "cannot_reopen" });
    return;
  }
  res.status(200).json({ invite: { id: reopened.id, state: "pending" } });
});

export default router;
