import { describe, it, expect } from "vitest";
import {
  ROOM_INVITE_TTL_MS,
  deriveRoomInviteState,
  generateRoomInviteToken,
  hashRoomInviteToken,
  inviterDisplayName,
  isInviteId,
  parseCreateRoomInvite,
  peekRoomInviteState,
  roomInviteExpiry,
} from "./peRoomInviteCore";
import { buildRoomInviteEmail } from "./peRoomInviteEmail";

const now = new Date("2026-12-13T12:00:00Z");
const future = new Date(now.getTime() + 1000);
const past = new Date(now.getTime() - 1000);

describe("token", () => {
  it("is 32 random bytes base64url, hashed to sha256 hex, unique", () => {
    const a = generateRoomInviteToken();
    const b = generateRoomInviteToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const h = hashRoomInviteToken(a);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(a);
    expect(hashRoomInviteToken(a)).toBe(h);
    expect(hashRoomInviteToken(b)).not.toBe(h);
  });
  it("lives 14 days", () => {
    expect(ROOM_INVITE_TTL_MS).toBe(14 * 86400 * 1000);
    expect(roomInviteExpiry(now).getTime() - now.getTime()).toBe(ROOM_INVITE_TTL_MS);
  });
});

describe("derived state", () => {
  it("maps stored state + expiry", () => {
    expect(deriveRoomInviteState({ state: "accepted", expiresAt: past }, now)).toBe("joined");
    expect(deriveRoomInviteState({ state: "cancelled", expiresAt: future }, now)).toBe("cancelled");
    expect(deriveRoomInviteState({ state: "pending", expiresAt: past }, now)).toBe("expired");
    expect(deriveRoomInviteState({ state: "pending", expiresAt: now }, now)).toBe("expired");
    expect(deriveRoomInviteState({ state: "pending", expiresAt: future }, now)).toBe("pending");
  });
  it("maps peek states", () => {
    expect(peekRoomInviteState({ state: "pending", expiresAt: future }, now)).toBe("open");
    expect(peekRoomInviteState({ state: "pending", expiresAt: past }, now)).toBe("expired");
    expect(peekRoomInviteState({ state: "accepted", expiresAt: future }, now)).toBe("used");
    expect(peekRoomInviteState({ state: "cancelled", expiresAt: future }, now)).toBe("cancelled");
  });
});

describe("validation", () => {
  const ok = {
    inviterUserId: "u_1",
    roomId: "room_1",
    roomName: "Lot 12 plans",
    email: "  Client@Example.com ",
    role: "viewer",
  };
  it("accepts and normalises", () => {
    const r = parseCreateRoomInvite({ ...ok, property: "12 Main St" });
    expect(r).toEqual({
      ok: true,
      value: expect.objectContaining({ email: "client@example.com", property: "12 Main St", role: "viewer" }),
    });
  });
  it("refuses bad input", () => {
    const bad = (o: object) => parseCreateRoomInvite({ ...ok, ...o });
    expect(bad({ email: "nope" })).toEqual({ ok: false, error: "invalid_email" });
    expect(bad({ email: "@example.com" })).toEqual({ ok: false, error: "invalid_email" });
    expect(bad({ role: "owner" })).toEqual({ ok: false, error: "invalid_input" });
    expect(bad({ roomName: "" })).toEqual({ ok: false, error: "invalid_input" });
    expect(bad({ roomName: "x".repeat(121) })).toEqual({ ok: false, error: "invalid_input" });
    expect(bad({ property: "x".repeat(201) })).toEqual({ ok: false, error: "invalid_input" });
    expect(bad({ roomId: "" })).toEqual({ ok: false, error: "invalid_input" });
    expect(bad({ roomId: "r".repeat(201) })).toEqual({ ok: false, error: "invalid_input" });
    expect(parseCreateRoomInvite({}).ok).toBe(false);
  });
  it("boundary lengths pass", () => {
    const r = parseCreateRoomInvite({ ...ok, roomName: "x".repeat(120), property: "p".repeat(200) });
    expect(r.ok).toBe(true);
  });
  it("display name falls back to the email local part", () => {
    expect(inviterDisplayName("Alex Morgan", "a@example.com")).toBe("Alex Morgan");
    expect(inviterDisplayName("  ", "alex@example.com")).toBe("alex");
    expect(inviterDisplayName(null, null)).toBe("Someone");
  });
  it("recognises uuids only", () => {
    expect(isInviteId("3f2b8a64-5b7c-4c1e-9d3a-0a1b2c3d4e5f")).toBe(true);
    expect(isInviteId("nope")).toBe(false);
  });
});

describe("email builder", () => {
  const token = "RAW_TOKEN_abc-123";
  const mail = buildRoomInviteEmail({
    inviterName: 'Alex <b>"Morgan"</b>',
    roomName: "Room <script>x</script> & co",
    property: "12 <i>Main</i> St",
    email: "client@example.com",
    rawToken: token,
  });
  it("escapes html in every interpolation", () => {
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<b>");
    expect(mail.html).not.toContain("<i>");
    expect(mail.html).toContain("Room &lt;script&gt;x&lt;/script&gt; &amp; co");
    expect(mail.html).toContain("Alex &lt;b&gt;&quot;Morgan&quot;&lt;/b&gt;");
  });
  it("puts the raw token only in the button href", () => {
    const hrefs = [...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toHaveLength(1);
    expect(hrefs[0]).toMatch(/\/invite\?t=RAW_TOKEN_abc-123$/);
    expect(mail.html.split(token)).toHaveLength(2);
    expect(mail.html).toContain("Open the room");
  });
  it("carries the fixed copy and subject", () => {
    expect(mail.subject).toBe('Alex <b>"Morgan"</b> invited you to a room on Smart Site');
    for (const body of [mail.text, mail.html.replace(/&#39;/g, "'")]) {
      expect(body).toContain("Fits is not the same as allowed. Check with the city or county before you build.");
      expect(body).toContain("Nothing is charged.");
      expect(body).toContain("14 days, once");
      expect(body).toContain("client@example.com");
    }
    expect(mail.text).toContain(`/invite?t=${token}`);
  });
  it("omits the property clause when absent", () => {
    const m = buildRoomInviteEmail({ inviterName: "Alex Morgan", roomName: "R", email: "c@example.com", rawToken: "t" });
    expect(m.text).toContain('the room "R". The room holds');
  });
});
