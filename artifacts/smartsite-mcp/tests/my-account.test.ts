import { describe, expect, it, vi } from "vitest";

import { aiClientLabel, executeMyAccount, formatAccountDate } from "../src/my-account.js";
import type { SmartsiteEntitlementSnapshot } from "../src/entitlement.js";

const CONFIG = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
const NOW = new Date("2026-12-03T18:00:00Z");

const SOLO: SmartsiteEntitlementSnapshot = { tier: "paid", subscriptionTier: "solo", devRole: false };
const FREE: SmartsiteEntitlementSnapshot = { tier: "free", subscriptionTier: null, devRole: false };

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

describe("my_account", () => {
  it("Solo: account, plan, renewal, included and not included, unlocks and the connected AI, all for the caller only", async () => {
    const r = reads({
      "/subscription": { ok: true, hasSubscription: true, status: "active", currentPeriodEnd: "2026-12-23T15:00:00Z", cancelAtPeriodEnd: false },
      "/entitlement/unlocks": { asOf: NOW.toISOString(), unlocks: [{ parcelNodeId: "48021:34137", tenantId: "default", unlockedAt: "2026-12-01T00:00:00Z", expiresAt: "2027-01-02T18:00:00Z", source: "stripe" }] },
      "/ai-connections": { connections: [{ client: "claude-ai", clientVersion: null, firstSeenAt: "2026-11-01T00:00:00Z", lastSeenAt: "2026-12-03T17:14:00Z" }], claude: null },
    });
    const out = await executeMyAccount(
      { userId: "user-1", email: "sample@example.com", entitlement: SOLO },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW },
    );
    expect(out.isError).toBe(false);
    const body = parse(out);
    expect(body).toMatchObject({ status: "ok", tool: "my_account", plan: "Solo", renews: "Dec 23, 2026", plansUrl: "https://smartsite.cloud/?plans=1" });
    expect(body.account).toEqual({ email: "sample@example.com" });
    expect(body.included).toEqual(expect.arrayContaining(["X-ray", "Flood and Drainage"]));
    expect(body.notIncluded).toEqual(expect.arrayContaining(["Terrain", "Lists of addresses"]));
    expect(body.unlockedProperties).toEqual([{ parcelNodeId: "48021:34137", until: "Jan 2, 2027" }]);
    expect(body.aiConnected).toEqual([{ ai: "Claude", lastUsed: "46 minutes ago" }]);
    expect(body.summary).toBe(
      [
        "You are signed in as sample@example.com.",
        "Plan: Solo, renews Dec 23, 2026.",
        `Included: ${body.included.join(", ")}.`,
        `Not included: ${body.notIncluded.join(", ")}.`,
        "Unlocked properties: Parcel ID 48021:34137 until Jan 2, 2027.",
        "AI connected: Claude (last used 46 minutes ago).",
        "Change plan: https://smartsite.cloud/?plans=1",
      ].join("\n"),
    );
    // Every read was made as this caller, never another user.
    expect(r.calls.map((c) => c.userId)).toEqual(["user-1", "user-1", "user-1"]);
  });

  it("Free: no renewal line, the $15 unlock line, and no invented renewal", async () => {
    const r = reads({
      "/subscription": { ok: true, hasSubscription: false },
      "/entitlement/unlocks": { asOf: NOW.toISOString(), unlocks: [] },
      "/ai-connections": { connections: [], claude: null },
    });
    const body = parse(
      await executeMyAccount(
        { userId: "u2", email: "free@example.com", entitlement: FREE },
        { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW },
      ),
    );
    expect(body.plan).toBe("Free");
    expect(body.renews).toBeNull();
    expect(body.summary).toContain("Plan: Free.");
    expect(body.summary).toContain("Unlock a property for $15 to get its reports for 30 days.");
    expect(body.summary).toContain("Unlocked properties: none.");
    expect(body.summary).toContain("AI connected: none.");
  });

  it("a read that fails is 'not available yet', never a guess", async () => {
    const r = reads({});
    const body = parse(
      await executeMyAccount(
        { userId: "u3", email: "solo@example.com", entitlement: SOLO },
        { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW },
      ),
    );
    expect(body.plan).toBe("Solo");
    expect(body.renews).toBeNull();
    expect(body.unlockedProperties).toBeNull();
    expect(body.summary).toContain("Plan: Solo. Renewal date: not available yet.");
    expect(body.summary).toContain("Unlocked properties: not available yet.");
    expect(body.summary).not.toContain("AI connected");
  });

  it("no email on the token: says your Smart Site account, and the backend not configured still answers plan from the auth context", async () => {
    const body = parse(
      await executeMyAccount({ userId: "u4", email: null, entitlement: FREE }, { loadConfig: () => null, now: () => NOW }),
    );
    expect(body.summary.split("\n")[0]).toBe("You are signed in as your Smart Site account.");
    expect(body.plan).toBe("Free");
  });

  it("a scheduled cancellation says the plan ends, not renews", async () => {
    const r = reads({
      "/subscription": { ok: true, hasSubscription: true, status: "active", currentPeriodEnd: "2026-12-23T15:00:00Z", cancelAtPeriodEnd: true },
      "/entitlement/unlocks": { unlocks: [] },
      "/ai-connections": { connections: [] },
    });
    const body = parse(
      await executeMyAccount({ userId: "u5", email: "a@example.com", entitlement: SOLO }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW }),
    );
    expect(body.summary).toContain("Plan: Solo, cancelled and ends Dec 23, 2026.");
  });

  it.each([
    ["past_due", false, "Plan: Solo. The last payment did not go through; update billing to keep the plan (period ends Dec 23, 2026)."],
    ["unpaid", false, "Plan: Solo. The last payment did not go through; update billing to keep the plan (period ends Dec 23, 2026)."],
    ["trialing", false, "Plan: Solo, free trial ends Dec 23, 2026."],
    ["canceled", false, "Plan: Solo, cancelled; it ended Dec 23, 2026."],
    ["active", true, "Plan: Solo, cancelled and ends Dec 23, 2026."],
    ["past_due", true, "Plan: Solo. The last payment did not go through; update billing to keep the plan (period ends Dec 23, 2026)."],
  ])("subscription status %s (cancelAtPeriodEnd %s) is worded by its status, never always 'renews'", async (status, cancel, line) => {
    const r = reads({
      "/subscription": { ok: true, hasSubscription: true, status, currentPeriodEnd: "2026-12-23T15:00:00Z", cancelAtPeriodEnd: cancel },
      "/entitlement/unlocks": { unlocks: [] },
      "/ai-connections": { connections: [] },
    });
    const body = parse(
      await executeMyAccount({ userId: "u6", email: "a@example.com", entitlement: SOLO }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => NOW }),
    );
    expect(body.summary).toContain(line);
    if (status !== "active" && status !== "trialing") expect(body.summary).not.toMatch(/renews/);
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
