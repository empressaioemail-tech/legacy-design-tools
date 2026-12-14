/**
 * Room invites — pure rules (no database import, unit-testable without one).
 *
 * Token: 32 random bytes, base64url. Only its SHA-256 hex is stored. Link
 * lifetime 14 days, single use.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod/v4";
import { normalizeMagicLinkEmail } from "./peEmailAddress";

export const ROOM_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const ROOM_INVITE_RATE_LIMIT_MAX = 30;
export const ROOM_INVITE_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

export type RoomInviteRole = "viewer" | "editor";
export type RoomInviteStoredState = "pending" | "accepted" | "cancelled";
export type RoomInviteDerivedState =
  | "pending"
  | "joined"
  | "cancelled"
  | "expired";
export type RoomInvitePeekState = "open" | "expired" | "used" | "cancelled";

export function generateRoomInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashRoomInviteToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function roomInviteExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + ROOM_INVITE_TTL_MS);
}

export function deriveRoomInviteState(
  row: { state: string; expiresAt: Date },
  now: Date = new Date(),
): RoomInviteDerivedState {
  if (row.state === "accepted") return "joined";
  if (row.state === "cancelled") return "cancelled";
  if (row.expiresAt.getTime() <= now.getTime()) return "expired";
  return "pending";
}

export function peekRoomInviteState(
  row: { state: string; expiresAt: Date },
  now: Date = new Date(),
): RoomInvitePeekState {
  const d = deriveRoomInviteState(row, now);
  if (d === "joined") return "used";
  if (d === "pending") return "open";
  return d;
}

export const CreateRoomInviteBodySchema = z.object({
  inviterUserId: z.string().min(1).max(200),
  roomId: z.string().min(1).max(200),
  roomName: z.string().trim().min(1).max(120),
  property: z.string().trim().max(200).nullish(),
  email: z.string().min(1).max(254),
  role: z.enum(["viewer", "editor"]),
});

export type ParsedCreateRoomInvite = {
  inviterUserId: string;
  roomId: string;
  roomName: string;
  property: string | null;
  email: string;
  role: RoomInviteRole;
};

export function parseCreateRoomInvite(
  body: unknown,
): { ok: true; value: ParsedCreateRoomInvite } | { ok: false; error: string } {
  const parsed = CreateRoomInviteBodySchema.safeParse(body);
  if (!parsed.success) {
    const keys = new Set(parsed.error.issues.map((i) => String(i.path[0])));
    return { ok: false, error: keys.has("email") ? "invalid_email" : "invalid_input" };
  }
  const email = normalizeMagicLinkEmail(parsed.data.email);
  if (!email) return { ok: false, error: "invalid_email" };
  const property = parsed.data.property?.trim() || null;
  return {
    ok: true,
    value: {
      inviterUserId: parsed.data.inviterUserId,
      roomId: parsed.data.roomId,
      roomName: parsed.data.roomName,
      property,
      email,
      role: parsed.data.role,
    },
  };
}

/** Inviter display name; falls back to the part of their email before the @. */
export function inviterDisplayName(
  displayName: string | null | undefined,
  email: string | null | undefined,
): string {
  const name = displayName?.trim();
  if (name) return name;
  const local = email?.split("@")[0]?.trim();
  return local || "Someone";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isInviteId(s: string): boolean {
  return UUID_RE.test(s);
}
