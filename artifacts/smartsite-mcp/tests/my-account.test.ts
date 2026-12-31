import { describe, expect, it, vi } from "vitest";

import { aiClientLabel, executeMyAccount, formatAccountDate } from "../src/my-account.js";
import type { SmartsiteEntitlementSnapshot } from "../src/entitlement.js";

const CONFIG = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
const NOW = new Date("2026-12-03T18:00:00Z");
const ENT: SmartsiteEntitlementSnapshot = { devRole: false, lookupPaid: false };

function reads(map: Record<string, unknown | null>) {
  const calls: { path: string; userId?: string }[] = [];
  const fetchImpl = vi.fn(async (_c: unknown, path: string, init?: { userId?: string }) => {
    calls.push({ path, userId: init?.userId });
    const key = Object.keys(map).find((k) => path.endsWith(k));
    const body = key ? map[key] : null;
    if (body === null || body === undefined) return new Response("{}", { status: 503 });
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return { fetchImpl: fetchImpl as never, calls };
}

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text);

const CREDITS = {
  balanceCredits: 640,
  owedCredits: 0,
  monthUseCredits: 360,
  monthlyCapCredits: null,
  nextBillDate: "2026-12-31",
  hasPaidFirstTenDollars: false,
  hasCard: false,
  paused: false,
};

describe("my_account", () => {
  it("returns the balance, this month's use and the next bill date, read for the caller only", async () => {
    const r = reads({
      "/credits": CREDITS,
      "/ai-connections": { connections: [{ client: "claude-ai", lastSeenAt: "2026-12-03T17:14:00Z" }] },
    });
    const out = await executeMyAccount(
      { userId: "user-1", email: "sample@example.com", entitlement: ENT },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW },
    );
    expect(out.isError).toBe(false);
    const body = parse(out);
    expect(body).toMatchObject({
      status: "ok",
      tool: "my_account",
      balanceCredits: 640,
      monthUseCredits: 360,
      nextBillDate: "2026-12-31",
      creditsUrl: "https://smartsite.cloud/?account=credits",
    });
    expect(body.summary).toBe(
      [
        "You are signed in as sample@example.com.",
        "Credit left: $6.40.",
        "Used this month: $3.60.",
        "Next bill: Dec 31, 2026.",
        "Card on file: none.",
        "AI connected: Claude (last used 46 minutes ago).",
        "Add credit or a card: https://smartsite.cloud/?account=credits",
      ].join("\n"),
    );
    expect(JSON.stringify(body)).not.toMatch(/plan|upgrade|unlock/i);
    expect(r.calls.map((c) => c.userId)).toEqual(["user-1", "user-1"]);
  });

  it("says what the starter pack gave, from the account read, and keeps the real balance", async () => {
    const r = reads({ "/credits": { ...CREDITS, balanceCredits: 250, starterPackGranted: true, starterPackCredits: 300 }, "/ai-connections": { connections: [] } });
    const body = parse(await executeMyAccount({ userId: "u3", email: "a@example.com", entitlement: ENT }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW }));
    expect(body).toMatchObject({ starterPackGranted: true, starterPackCredits: 300, balanceCredits: 250 });
    expect(body.summary).toContain("Free starter credit given to this account: $3.");
  });

  it("out of credit before the first $10 is paid says to add a card and $10", async () => {
    const r = reads({ "/credits": { ...CREDITS, balanceCredits: 0 }, "/ai-connections": { connections: [] } });
    const body = parse(await executeMyAccount({ userId: "u2", email: "a@example.com", entitlement: ENT }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW }));
    expect(body.summary).toContain("Credit left: none. Add a card to keep going.");
  });

  it("after the first $10, usage past zero is billed once a month and the owed amount shows", async () => {
    const r = reads({
      "/credits": { ...CREDITS, balanceCredits: -450, owedCredits: 450, monthUseCredits: 2450, hasPaidFirstTenDollars: true, hasCard: true, monthlyCapCredits: 5000 },
      "/ai-connections": { connections: [] },
    });
    const body = parse(await executeMyAccount({ userId: "u3", email: "a@example.com", entitlement: ENT }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW }));
    expect(body.summary).toContain("Credit left: none; usage is billed once a month.");
    expect(body.summary).toContain("Owed so far: $4.50.");
    expect(body.summary).toContain("Monthly cap: $50.");
    expect(body.summary).toContain("Card on file: yes.");
  });

  it("a failed charge says paid actions are paused and that saved properties and free features stay", async () => {
    const r = reads({ "/credits": { ...CREDITS, paused: true, hasPaidFirstTenDollars: true, hasCard: true }, "/ai-connections": { connections: [] } });
    const body = parse(await executeMyAccount({ userId: "u4", email: "a@example.com", entitlement: ENT }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW }));
    expect(body.paused).toBe(true);
    expect(body.summary).toContain("Paid actions are paused because the last bill did not go through. Update your card to continue; your saved properties and free features are unchanged.");
  });

  it("a read that fails is 'not available yet', never a guess", async () => {
    const r = reads({});
    const body = parse(await executeMyAccount({ userId: "u5", email: "solo@example.com", entitlement: ENT }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW }));
    expect(body.balanceCredits).toBeNull();
    expect(body.summary).toContain("Credit and this month's use: not available yet.");
    expect(body.summary).not.toContain("AI connected");
  });

  it("no email on the token: says your Smart Site account, and an unconfigured backend still answers", async () => {
    const body = parse(await executeMyAccount({ userId: "u6", email: null, entitlement: ENT }, { loadConfig: () => null, now: () => NOW }));
    expect(body.summary.split("\n")[0]).toBe("You are signed in as your Smart Site account.");
  });

  it("formats dates in the Texas calendar and maps client ids to product names", () => {
    expect(formatAccountDate("2026-09-26T03:30:00Z")).toBe("Sep 25, 2026");
    expect(formatAccountDate("nope")).toBeNull();
    expect(aiClientLabel("claude-code")).toBe("Claude Code");
    expect(aiClientLabel("Claude")).toBe("Claude");
    expect(aiClientLabel("grok")).toBe("Grok");
    expect(aiClientLabel("chatgpt-connector")).toBe("ChatGPT");
    expect(aiClientLabel("some-unknown-client")).toBe("Another AI");
  });
});
