/**
 * One-tap email sign-in link (Nick, 2027-01-01: no 6-digit codes, ever).
 * Modelled on Naevus smart-files #1224.
 *
 *  - POST /api/auth/email/start with `asker` (the link-era BFF): ONE email,
 *    ONE button, no code anywhere; the link goes to the BFF's
 *    /api/auth/email/confirm?t=…&s=… and the row holds no code hash.
 *  - Tapping the link in the browser that asked (sameBrowserOnly + the same
 *    asker) signs in; reusing it is link_used.
 *  - Another browser is answered 409 other_browser and nothing is spent; its
 *    Sign in button (a plain POST) then signs in.
 *  - The connector's externalAuthId comes back only to the browser that asked.
 *  - A seal from another link is refused and spends nothing.
 *  - An old code is a 400 codes_retired with the plain words, never a 500.
 *  - A start without an asker still sends the one-tap link, never a code.
 *  - Only successful sends count toward the rate limit.
 *  - A GET on the confirm route never consumes the link; returnTo is
 *    validated (anything but a same-site relative path is "/").
 *  - Only the newest link works.
 *  - No real email: every Resend call is captured by a fetch mock.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request, { type Test } from "supertest";
import type { Express } from "express";
import { eq } from "drizzle-orm";
import { ctx } from "./test-context";
import { db, peMagicLinkTokens } from "@workspace/db";

vi.mock("@workspace/db", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) throw new Error("pe-signin-link: ctx.schema not set");
      return ctx.schema.db;
    },
  };
});

const { setupRouteTests } = await import("./setup");
const { CODES_RETIRED_WORDS } = await import("../lib/peSignInLinkSeal");

let getApp: () => Express;
setupRouteTests((g) => {
  getApp = g;
});

function exchangeAuth(req: Test): Test {
  const secret =
    process.env["PE_SESSION_EXCHANGE_SECRET"] ||
    process.env["SESSION_SECRET"] ||
    "test-session-secret";
  return req.set("Authorization", `Bearer ${secret}`);
}

type Captured = { to: string[]; subject: string; text: string; html: string };
let sent: Captured[] = [];
let resendFails = false;

beforeEach(() => {
  process.env["RESEND_API_KEY"] = "test_resend_key";
  sent = [];
  resendFails = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url) !== "https://api.resend.com/emails") {
      throw new Error(`unexpected outbound fetch in test: ${String(url)}`);
    }
    if (resendFails) {
      return new Response(JSON.stringify({ message: "resend down" }), { status: 500 });
    }
    sent.push(JSON.parse(String((init as RequestInit).body)) as Captured);
    return new Response(JSON.stringify({ id: "resend_msg" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env["RESEND_API_KEY"];
});

const ASKER = "askerHashAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "askerHashBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function start(email: string, extra: Record<string, unknown> = {}) {
  return exchangeAuth(request(getApp()).post("/api/auth/email/start")).send({
    email,
    asker: ASKER,
    ...extra,
  });
}
function verify(body: Record<string, unknown>) {
  return exchangeAuth(request(getApp()).post("/api/auth/email/verify")).send(body);
}
function lastLink(): { token: string; seal: string } {
  const m = sent[sent.length - 1]!.text.match(
    /\/api\/auth\/email\/confirm\?t=([^\s&]+)&s=([^\s&]+)/,
  );
  if (!m) throw new Error("no /api/auth/email/confirm?t=…&s=… link in the captured email");
  return { token: decodeURIComponent(m[1]!), seal: decodeURIComponent(m[2]!) };
}

describe("POST /api/auth/email/start with an asker: one button, no code", () => {
  it("sends ONE email with ONE sign-in link and no code anywhere", async () => {
    const res = await start("Link-User@Example.com", { returnTo: "/p/1" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: true, link: true });
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toEqual(["link-user@example.com"]);
    expect(mail.subject).toBe("Your Smart Site sign-in link");
    for (const part of [mail.subject, mail.text, mail.html]) {
      expect(part).not.toMatch(/\b\d{6}\b/);
      expect(part).not.toMatch(/\bcode\b/i);
    }
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    expect(mail.text).toContain("/api/auth/email/confirm?t=");
    expect(lastLink().seal).toMatch(/^v1\./);
    const rows = await db
      .select()
      .from(peMagicLinkTokens)
      .where(eq(peMagicLinkTokens.email, "link-user@example.com"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).toBeNull();
    expect(rows[0]!.expiresAt.getTime() - rows[0]!.createdAt.getTime()).toBe(10 * 60 * 1000);
  });
});

describe("the link", () => {
  it("tapping it in the browser that asked signs in at once; reuse is link_used", async () => {
    await start("tap@example.com", { returnTo: "/p/2" });
    const { token, seal } = lastLink();
    const ok = await verify({ token, seal, asker: ASKER, sameBrowserOnly: true });
    expect([200, 201]).toContain(ok.status);
    expect(ok.body.sameBrowser).toBe(true);
    expect(ok.body.returnTo).toBe("/p/2");
    expect(typeof ok.body.token).toBe("string");

    const reuse = await verify({ token, seal, asker: ASKER, sameBrowserOnly: true });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error).toBe("link_used");
    const reuseButton = await verify({ token, seal });
    expect(reuseButton.status).toBe(400);
    expect(reuseButton.body.error).toBe("link_used");
  });

  it("another browser gets other_browser and nothing is spent; its Sign in button then works", async () => {
    await start("elsewhere@example.com");
    const { token, seal } = lastLink();
    for (const asker of [OTHER, undefined]) {
      const first = await verify({ token, seal, ...(asker ? { asker } : {}), sameBrowserOnly: true });
      expect(first.status).toBe(409);
      expect(first.body.error).toBe("other_browser");
      expect(first.body.token).toBeUndefined();
    }
    const button = await verify({ token, seal, asker: OTHER });
    expect([200, 201]).toContain(button.status);
    expect(button.body.sameBrowser).toBe(false);
  });

  it("the connector's externalAuthId comes back only to the browser that asked", async () => {
    await start("connector@example.com", { externalAuthId: "ext_01ABC" });
    const mine = lastLink();
    const same = await verify({ token: mine.token, seal: mine.seal, asker: ASKER, sameBrowserOnly: true });
    expect(same.body.externalAuthId).toBe("ext_01ABC");

    await start("connector2@example.com", { externalAuthId: "ext_01DEF" });
    const theirs = lastLink();
    const other = await verify({ token: theirs.token, seal: theirs.seal, asker: OTHER });
    expect([200, 201]).toContain(other.status);
    expect(other.body.externalAuthId).toBeNull();
  });

  it("a seal from another link is refused and spends nothing", async () => {
    await start("seal-a@example.com");
    const a = lastLink();
    await start("seal-b@example.com");
    const b = lastLink();
    const swapped = await verify({ token: a.token, seal: b.seal, asker: ASKER, sameBrowserOnly: true });
    expect(swapped.status).toBe(400);
    expect(swapped.body.error).toBe("link_expired");
    const still = await verify({ token: a.token, seal: a.seal, asker: ASKER, sameBrowserOnly: true });
    expect([200, 201]).toContain(still.status);
  });

  it("only the newest link works", async () => {
    await start("twice-link@example.com");
    const first = lastLink();
    await start("twice-link@example.com");
    const second = lastLink();
    const old = await verify({ token: first.token, seal: first.seal, asker: ASKER, sameBrowserOnly: true });
    expect(old.status).toBe(400);
    expect(old.body.error).toBe("link_expired");
    const ok = await verify({ token: second.token, seal: second.seal, asker: ASKER, sameBrowserOnly: true });
    expect([200, 201]).toContain(ok.status);
  });

  it("an expired link is link_expired", async () => {
    await start("late-link@example.com");
    const { token, seal } = lastLink();
    await db
      .update(peMagicLinkTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(peMagicLinkTokens.email, "late-link@example.com"));
    const res = await verify({ token, seal, asker: ASKER, sameBrowserOnly: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("link_expired");
  });
});

describe("an old code", () => {
  it("is a 400 codes_retired with the plain words, never a 500, and costs no attempt", async () => {
    await start("old-code@example.com");
    for (const code of ["123456", "123 456", "abc"]) {
      const res = await verify({ email: "old-code@example.com", code });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "codes_retired", message: CODES_RETIRED_WORDS });
    }
    // An address with no row at all (an old email from before the link) gets the same words.
    const unknown = await verify({ email: "never-linked@example.com", code: "123456" });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toEqual({ error: "codes_retired", message: CODES_RETIRED_WORDS });
    expect(CODES_RETIRED_WORDS).toBe(
      "Codes are not used any more. Use the link in your newest email.",
    );
    const [row] = await db
      .select()
      .from(peMagicLinkTokens)
      .where(eq(peMagicLinkTokens.email, "old-code@example.com"));
    expect(row!.attempts).toBe(0);
    const { token, seal } = lastLink();
    const ok = await verify({ token, seal, asker: ASKER, sameBrowserOnly: true });
    expect([200, 201]).toContain(ok.status);
  });
});

describe("POST /api/auth/email/start: the rest of the contract", () => {
  it("a start without an asker still sends the one-tap link and no code", async () => {
    const res = await exchangeAuth(request(getApp()).post("/api/auth/email/start")).send({
      email: "no-asker@example.com",
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: true, link: true });
    expect(sent).toHaveLength(1);
    for (const part of [sent[0]!.subject, sent[0]!.text, sent[0]!.html]) {
      expect(part).not.toMatch(/\b\d{6}\b/);
      expect(part).not.toMatch(/\bcode\b/i);
    }
    // Nothing to seal, so the link carries no `s`.
    const m = sent[0]!.text.match(/\/api\/auth\/email\/confirm\?t=([^\s&]+)/);
    expect(m).not.toBeNull();
    const token = decodeURIComponent(m![1]!);
    const [row] = await db
      .select()
      .from(peMagicLinkTokens)
      .where(eq(peMagicLinkTokens.email, "no-asker@example.com"));
    expect(row!.codeHash).toBeNull();
    // No asker was sealed, so no browser is "the one that asked": the Sign in button signs in.
    const first = await verify({ token, asker: ASKER, sameBrowserOnly: true });
    expect(first.status).toBe(409);
    const button = await verify({ token });
    expect([200, 201]).toContain(button.status);
  });

  it("an invalid email shape is a 400 and sends nothing", async () => {
    const res = await start("not-an-email");
    expect(res.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("failed sends do NOT count toward the rate limit; successful ones do", async () => {
    resendFails = true;
    for (let i = 0; i < 4; i++) {
      const r = await start("flaky@example.com");
      expect(r.status).toBe(502);
    }
    resendFails = false;
    for (let i = 0; i < 3; i++) {
      const r = await start("flaky@example.com");
      expect(r.status).toBe(200);
    }
    const limited = await start("flaky@example.com");
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("rate_limited");
    expect(limited.body.retryAfterSec).toBeGreaterThan(0);
  });

  it("an off-site returnTo becomes /", async () => {
    for (const bad of ["https://evil.example/x", "//evil.example", "/\\evil.example", "/api/auth/logout"]) {
      sent = [];
      await db.delete(peMagicLinkTokens);
      await start("redirect@example.com", { returnTo: bad });
      const { token, seal } = lastLink();
      const res = await verify({ token, seal, asker: ASKER, sameBrowserOnly: true });
      expect(res.body.returnTo).toBe("/");
    }
  });
});

describe("the confirm route: a GET never consumes the link", () => {
  it("GET the confirm page twice, then POST the token: signs in; a second POST is link_used", async () => {
    await start("confirm@example.com", { returnTo: "/p/1" });
    const { token } = lastLink();

    for (let i = 0; i < 2; i++) {
      const page = await request(getApp()).get(
        `/api/auth/email/confirm?t=${encodeURIComponent(token)}`,
      );
      expect(page.status).toBe(200);
      expect(page.text).toContain("Finish signing in");
      expect(page.text).toMatch(/<form method="post" action="\/api\/auth\/email\/verify">/);
      expect(page.headers["cache-control"]).toContain("no-store");
    }
    const status = await request(getApp()).get(
      `/api/auth/email/confirm?t=${encodeURIComponent(token)}&format=json`,
    );
    expect(status.body).toEqual({ status: "valid", returnTo: "/p/1" });

    const ok = await verify({ token });
    expect([200, 201]).toContain(ok.status);
    expect(ok.body.returnTo).toBe("/p/1");

    const reuse = await verify({ token });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error).toBe("link_used");

    const after = await request(getApp())
      .get(`/api/auth/email/confirm?t=${encodeURIComponent(token)}`)
      .redirects(0);
    expect(after.status).toBe(302);
    expect(after.headers["location"]).toBe("/?auth_error=link_used&returnTo=%2Fp%2F1");
  });

  it("an unknown or expired link redirects with auth_error=link_expired", async () => {
    const res = await request(getApp())
      .get("/api/auth/email/confirm?t=nope")
      .redirects(0);
    expect(res.status).toBe(302);
    expect(res.headers["location"]).toBe("/?auth_error=link_expired");
    const post = await verify({ token: "nope" });
    expect(post.status).toBe(400);
    expect(post.body.error).toBe("link_expired");
  });
});
