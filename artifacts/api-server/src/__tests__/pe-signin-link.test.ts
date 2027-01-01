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

beforeEach(() => {
  process.env["RESEND_API_KEY"] = "test_resend_key";
  sent = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url) !== "https://api.resend.com/emails") {
      throw new Error(`unexpected outbound fetch in test: ${String(url)}`);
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
