/**
 * Smart Site room invites (Cortex side). DB-backed route suite: runs against
 * the per-file test schema like pe-magic-link.test.ts. The pure rules
 * (hashing, lifetime, derived state, validation, email builder) are covered
 * DB-free in src/lib/peRoomInviteCore.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request, { type Test } from "supertest";
import type { Express } from "express";
import { eq } from "drizzle-orm";
import { ctx } from "./test-context";

vi.mock("@workspace/db", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) throw new Error("pe-room-invites: ctx.schema not set");
      return ctx.schema.db;
    },
  };
});

const { setupRouteTests } = await import("./setup");
const { hashRoomInviteToken } = await import("../lib/peRoomInviteCore");

let getApp: () => Express;
setupRouteTests((g) => {
  getApp = g;
});

function auth(req: Test): Test {
  const secret =
    process.env["PE_SESSION_EXCHANGE_SECRET"] ||
    process.env["SESSION_SECRET"] ||
    "test-session-secret";
  return req.set("Authorization", `Bearer ${secret}`);
}
const post = (path: string, body: object = {}) =>
  auth(request(getApp()).post(`/api/pe/room-invites${path}`)).send(body);
const get = (path: string) => auth(request(getApp()).get(`/api/pe/room-invites${path}`));

let mails: { to: string[]; subject: string; text: string; html: string }[] = [];
function mockResend(mode: "ok" | "fail" = "ok") {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_u, init) => {
    if (mode === "fail") return new Response("{}", { status: 500 });
    mails.push(JSON.parse(String((init as RequestInit).body)));
    return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 });
  });
}
function tokenFromLastMail(): string {
  const m = mails[mails.length - 1]!.text.match(/\/invite\?t=([^\s]+)/);
  return decodeURIComponent(m![1]!);
}

async function dbx() {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return { ...actual, db: ctx.schema!.db };
}
async function seedUser(id: string, displayName: string, email: string | null) {
  const { db, users } = await dbx();
  await db.insert(users).values({ id, displayName, email });
}
async function rowOf(id: string) {
  const { db, peRoomInvites } = await dbx();
  const [r] = await db.select().from(peRoomInvites).where(eq(peRoomInvites.id, id));
  return r!;
}

const BODY = {
  inviterUserId: "u_owner",
  roomId: "room_1",
  roomName: "Lot 12 plans",
  property: "12 Main St",
  email: "Client@Example.com",
  role: "viewer",
};

beforeEach(async () => {
  mails = [];
  process.env["RESEND_API_KEY"] = "test_resend_key";
  mockResend();
  await seedUser("u_owner", "Alex Morgan", "owner@example.com");
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env["RESEND_API_KEY"];
});

describe("POST /api/pe/room-invites", () => {
  it("requires the exchange secret", async () => {
    const res = await request(getApp()).post("/api/pe/room-invites").send(BODY);
    expect(res.status).toBe(401);
  });

  it("creates, emails once, and never returns the token or its hash", async () => {
    const res = await post("", BODY);
    expect(res.status).toBe(201);
    expect(res.body.invite).toMatchObject({ email: "client@example.com", role: "viewer", state: "pending" });
    expect(Object.keys(res.body.invite).sort()).toEqual(["email", "expires_at", "id", "role", "sent_at", "state"]);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toEqual(["client@example.com"]);
    expect(mails[0]!.subject).toBe("Alex Morgan invited you to a room on Smart Site");
    const token = tokenFromLastMail();
    const json = JSON.stringify(res.body);
    expect(json).not.toContain(token);
    expect(json).not.toContain(hashRoomInviteToken(token));
    const row = await rowOf(res.body.invite.id);
    expect(row.tokenHash).toBe(hashRoomInviteToken(token));
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(13.9 * 86400 * 1000);
  });

  it("refuses bad input and unknown inviter", async () => {
    expect((await post("", { ...BODY, email: "nope" })).body.error).toBe("invalid_email");
    expect((await post("", { ...BODY, role: "owner" })).status).toBe(400);
    expect((await post("", { ...BODY, roomName: "" })).status).toBe(400);
    expect((await post("", { ...BODY, inviterUserId: "u_missing" })).status).toBe(404);
    expect(mails).toHaveLength(0);
  });

  it("refuses inviting yourself", async () => {
    const res = await post("", { ...BODY, email: "OWNER@example.com" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("cannot_invite_self");
  });

  it("a pending re-invite replaces the token on the same row and the old link dies", async () => {
    const first = await post("", BODY);
    const oldToken = tokenFromLastMail();
    const second = await post("", { ...BODY, role: "editor" });
    expect(second.status).toBe(200);
    expect(second.body.invite.id).toBe(first.body.invite.id);
    expect(second.body.invite.role).toBe("editor");
    expect(mails).toHaveLength(2);
    const newToken = tokenFromLastMail();
    expect(newToken).not.toBe(oldToken);
    const list = await get("?roomId=room_1&inviterUserId=u_owner");
    expect(list.body.invites).toHaveLength(1);
    expect((await post("/peek", { t: oldToken })).status).toBe(404);
    expect((await post("/peek", { t: newToken })).body.state).toBe("open");
  });

  it("an accepted invite for the same room and email is already_joined", async () => {
    await post("", BODY);
    await post("/accept", { t: tokenFromLastMail() });
    const again = await post("", BODY);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_joined");
  });

  it("rate limits at 30 per inviter per hour", async () => {
    for (let i = 0; i < 30; i++) {
      const r = await post("", { ...BODY, email: `client${i}@example.com` });
      expect(r.status).toBe(201);
    }
    const res = await post("", { ...BODY, email: "client99@example.com" });
    expect(res.status).toBe(429);
    expect(res.body.error).toBe("rate_limited");
  });

  it("a failed send leaves no row and answers 502; no key answers 503", async () => {
    vi.restoreAllMocks();
    mockResend("fail");
    const bad = await post("", BODY);
    expect(bad.status).toBe(502);
    expect(bad.body.error).toBe("email_failed");
    delete process.env["RESEND_API_KEY"];
    const none = await post("", BODY);
    expect(none.status).toBe(503);
    expect(none.body.error).toBe("email_unavailable");
    const list = await get("?roomId=room_1&inviterUserId=u_owner");
    expect(list.body.invites).toHaveLength(0);
  });

  it("a failed re-send restores the link that was already delivered", async () => {
    await post("", BODY);
    const token = tokenFromLastMail();
    vi.restoreAllMocks();
    mockResend("fail");
    expect((await post("", BODY)).status).toBe(502);
    vi.restoreAllMocks();
    mockResend();
    expect((await post("/peek", { t: token })).body.state).toBe("open");
  });
});

describe("list and get", () => {
  it("lists newest first, omits cancelled, and scopes to the inviter", async () => {
    const a = await post("", { ...BODY, email: "a@example.com" });
    await post("", { ...BODY, email: "b@example.com" });
    const c = await post("", { ...BODY, email: "c@example.com" });
    await post(`/${a.body.invite.id}/cancel`, { inviterUserId: "u_owner" });
    const list = await get("?roomId=room_1&inviterUserId=u_owner");
    expect(list.body.invites.map((i: { email: string }) => i.email)).toEqual(["c@example.com", "b@example.com"]);
    expect(list.body.invites[0]).toEqual({
      id: c.body.invite.id, email: "c@example.com", role: "viewer", state: "pending",
      sent_at: expect.any(String), joined_at: null, joined_user_id: null,
    });
    expect((await get("?roomId=room_1&inviterUserId=u_other")).body.invites).toEqual([]);
    expect((await get("?roomId=room_1")).status).toBe(400);
  });

  it("gets one, 404 for another inviter or a junk id", async () => {
    const c = await post("", BODY);
    const ok = await get(`/${c.body.invite.id}?inviterUserId=u_owner`);
    expect(ok.status).toBe(200);
    expect(ok.body.invite).toMatchObject({ id: c.body.invite.id, room_id: "room_1", state: "pending" });
    expect((await get(`/${c.body.invite.id}?inviterUserId=u_other`)).body.error).toBe("invite_not_found");
    expect((await get("/not-a-uuid?inviterUserId=u_owner")).status).toBe(404);
  });

  it("shows expired as derived state", async () => {
    const c = await post("", BODY);
    const { db, peRoomInvites } = await dbx();
    await db.update(peRoomInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(peRoomInvites.id, c.body.invite.id));
    const list = await get("?roomId=room_1&inviterUserId=u_owner");
    expect(list.body.invites[0].state).toBe("expired");
  });
});

describe("peek and accept", () => {
  it("peek never spends: peek twice, then accept works", async () => {
    await post("", BODY);
    const t = tokenFromLastMail();
    const p1 = await post("/peek", { t });
    expect(p1.status).toBe(200);
    expect(p1.body).toEqual({
      state: "open", room_id: "room_1", room_name: "Lot 12 plans", property: "12 Main St",
      inviter: "Alex Morgan", email: "client@example.com", role: "viewer",
    });
    expect((await post("/peek", { t })).body.state).toBe("open");
    const acc = await post("/accept", { t });
    expect(acc.status).toBe(200);
    expect((await post("/peek", { t })).body.state).toBe("used");
    expect((await post("/peek", { t: "unknown-token" })).status).toBe(404);
  });

  it("accept proves the email, makes the account, mints a session, spends once", async () => {
    const created = await post("", BODY);
    const t = tokenFromLastMail();
    const acc = await post("/accept", { t });
    expect(acc.status).toBe(200);
    expect(acc.body).toMatchObject({
      inviteId: created.body.invite.id, roomId: "room_1", role: "viewer",
      inviterUserId: "u_owner", email: "client@example.com",
    });
    expect(acc.body.userId).toBeTruthy();
    expect(acc.body.token).toBeTruthy();
    expect(acc.body.user.email).toBe("client@example.com");
    expect(acc.headers["set-cookie"]).toBeTruthy();
    const row = await rowOf(created.body.invite.id);
    expect(row.state).toBe("accepted");
    expect(row.usedAt).toBeTruthy();
    expect(row.joinedUserId).toBe(acc.body.userId);
    const second = await post("/accept", { t });
    expect(second.status).toBe(410);
    expect(second.body).toEqual({ error: "invite_not_open", state: "used" });
    expect(JSON.stringify(acc.body)).not.toContain(hashRoomInviteToken(t));
  });

  it("two simultaneous accepts: exactly one wins", async () => {
    await post("", BODY);
    const t = tokenFromLastMail();
    const [a, b] = await Promise.all([post("/accept", { t }), post("/accept", { t })]);
    expect([a.status, b.status].sort()).toEqual([200, 410]);
  });

  it("other_account does not spend", async () => {
    await seedUser("u_other", "Sam Lee", "someone-else@example.com");
    const created = await post("", BODY);
    const t = tokenFromLastMail();
    const res = await post("/accept", { t, signedInUserId: "u_other" });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "other_account", email: "client@example.com" });
    expect((await rowOf(created.body.invite.id)).state).toBe("pending");
    expect((await post("/accept", { t })).status).toBe(200);
  });

  it("already signed in as the invited user: no new session", async () => {
    await seedUser("u_client", "Client", "client@example.com");
    const { db, peUserIdentities } = await dbx();
    await db.insert(peUserIdentities).values({
      id: "pui_client", userId: "u_client", provider: "email", subject: "client@example.com", email: "client@example.com", emailVerified: true,
    } as never);
    await post("", BODY);
    const res = await post("/accept", { t: tokenFromLastMail(), signedInUserId: "u_client" });
    expect(res.status).toBe(200);
    expect(res.body.userId).toBe("u_client");
    expect(res.body.token).toBeNull();
    expect(res.body.lifecycleEventId).toBeNull();
  });

  it("an expired link is 410 with state expired", async () => {
    const c = await post("", BODY);
    const t = tokenFromLastMail();
    const { db, peRoomInvites } = await dbx();
    await db.update(peRoomInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(peRoomInvites.id, c.body.invite.id));
    expect((await post("/peek", { t })).body.state).toBe("expired");
    const res = await post("/accept", { t });
    expect(res.status).toBe(410);
    expect(res.body).toEqual({ error: "invite_not_open", state: "expired" });
  });

  it("an unknown token is 404", async () => {
    expect((await post("/accept", { t: "nope" })).body.error).toBe("invite_not_found");
  });

  it("there is no GET that spends", async () => {
    await post("", BODY);
    const t = tokenFromLastMail();
    await auth(request(getApp()).get(`/api/pe/room-invites/accept?t=${t}`));
    await auth(request(getApp()).get(`/api/pe/room-invites/peek?t=${t}`));
    expect((await post("/peek", { t })).body.state).toBe("open");
  });
});

describe("resend, cancel, reopen", () => {
  it("resend invalidates the old token and emails again", async () => {
    const c = await post("", BODY);
    const old = tokenFromLastMail();
    const r = await post(`/${c.body.invite.id}/resend`, { inviterUserId: "u_owner" });
    expect(r.status).toBe(200);
    expect(r.body.invite.state).toBe("pending");
    expect(mails).toHaveLength(2);
    expect((await post("/accept", { t: old })).status).toBe(404);
    expect((await post("/accept", { t: tokenFromLastMail() })).status).toBe(200);
  });

  it("resend revives an expired invite; refuses joined and cancelled", async () => {
    const c = await post("", BODY);
    const { db, peRoomInvites } = await dbx();
    await db.update(peRoomInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(peRoomInvites.id, c.body.invite.id));
    const r = await post(`/${c.body.invite.id}/resend`, { inviterUserId: "u_owner" });
    expect(r.status).toBe(200);
    expect(r.body.invite.state).toBe("pending");
    await post("/accept", { t: tokenFromLastMail() });
    const joined = await post(`/${c.body.invite.id}/resend`, { inviterUserId: "u_owner" });
    expect(joined.status).toBe(409);
    expect(joined.body.error).toBe("already_joined");
    const d = await post("", { ...BODY, email: "d@example.com" });
    await post(`/${d.body.invite.id}/cancel`, { inviterUserId: "u_owner" });
    expect((await post(`/${d.body.invite.id}/resend`, { inviterUserId: "u_owner" })).status).toBe(404);
    expect((await post(`/${d.body.invite.id}/resend`, { inviterUserId: "u_other" })).status).toBe(404);
  });

  it("cancel kills the link; joined cannot be cancelled", async () => {
    const c = await post("", BODY);
    const t = tokenFromLastMail();
    const res = await post(`/${c.body.invite.id}/cancel`, { inviterUserId: "u_owner" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ invite: { id: c.body.invite.id, state: "cancelled" } });
    expect((await post("/peek", { t })).body.state).toBe("cancelled");
    expect((await post("/accept", { t })).status).toBe(410);
    const d = await post("", { ...BODY, email: "d@example.com" });
    await post("/accept", { t: tokenFromLastMail() });
    const no = await post(`/${d.body.invite.id}/cancel`, { inviterUserId: "u_owner" });
    expect(no.status).toBe(409);
    expect(no.body.error).toBe("already_joined");
  });

  it("reopen undoes a spend; refuses a pending, expired or unknown one", async () => {
    const c = await post("", BODY);
    const t = tokenFromLastMail();
    expect((await post(`/${c.body.invite.id}/reopen`)).status).toBe(409);
    await post("/accept", { t });
    const r = await post(`/${c.body.invite.id}/reopen`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ invite: { id: c.body.invite.id, state: "pending" } });
    const row = await rowOf(c.body.invite.id);
    expect(row.usedAt).toBeNull();
    expect(row.joinedUserId).toBeNull();
    expect((await post("/accept", { t })).status).toBe(200);
    const { db, peRoomInvites } = await dbx();
    await db.update(peRoomInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(peRoomInvites.id, c.body.invite.id));
    expect((await post(`/${c.body.invite.id}/reopen`)).body.error).toBe("cannot_reopen");
    expect((await post(`/00000000-0000-4000-8000-000000000000/reopen`)).status).toBe(409);
  });
});
