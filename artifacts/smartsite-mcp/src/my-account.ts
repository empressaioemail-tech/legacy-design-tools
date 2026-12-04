/**
 * my_account: a read-only answer to "which account and plan am I on, what
 * does it include, and why was that refused".
 *
 * ONE SOURCE OF TRUTH. Nothing here re-derives entitlement:
 *  - account email and plan come from the request's auth context, which
 *    identity.ts (resolveSmartsiteUserFromClaims) built from the same
 *    pe_user_entitlements row api-server's resolvePeEntitlement reads, passed
 *    through entitlement.ts (resolveEntitlementSnapshot, its mirror);
 *  - renewal, property unlocks and connected AIs are READ from api-server's
 *    own routes (GET subscription, entitlement/unlocks, ai-connections), the
 *    same ones the web app's Account screen calls, scoped to this caller's
 *    user id by the service call. Never another user's data.
 * A read that fails is reported as "Not available yet", never guessed.
 */

import { cortexFetch, loadCortexClientConfig, type CortexClientConfig } from "./cortex-client.js";
import {
  planCoverage,
  planLabel,
  PROPERTY_UNLOCK_PRICE_LABEL,
  SMARTSITE_PLANS_URL,
  type SmartsiteEntitlementSnapshot,
} from "./entitlement.js";
import type { ToolResult } from "./tools-types.js";

const READ_TIMEOUT_MS = 8_000;

export type MyAccountCaller = {
  userId: string;
  email: string | null;
  entitlement: SmartsiteEntitlementSnapshot;
};

export type MyAccountDeps = {
  loadConfig?: () => CortexClientConfig | null;
  fetchImpl?: typeof cortexFetch;
  now?: () => Date;
};

type Json = Record<string, unknown>;

function asRecord(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

/** "Dec 23, 2026", in the Texas calendar (the product's date rule). */
export function formatAccountDate(iso: string): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(t));
}

/** Client ids are not names: known ones map to the product, the rest read as "another AI". */
export function aiClientLabel(clientName: string): string {
  const n = clientName.toLowerCase();
  if (n.includes("claude-code") || n.includes("claude code")) return "Claude Code";
  if (n.includes("claude")) return "Claude";
  if (n.includes("grok") || n.includes("xai")) return "Grok";
  if (n.includes("chatgpt") || n.includes("openai")) return "ChatGPT";
  return "Another AI";
}

function minutesAgo(iso: string, now: Date): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const mins = Math.max(0, Math.round((now.getTime() - t) / 60_000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

async function readJson(
  fetcher: typeof cortexFetch,
  config: CortexClientConfig,
  path: string,
  userId: string,
): Promise<Json | null> {
  try {
    const res = await fetcher(config, path, { userId, timeoutMs: READ_TIMEOUT_MS });
    if (!res.ok) return null;
    return asRecord(await res.json());
  } catch {
    return null;
  }
}

export async function executeMyAccount(
  caller: MyAccountCaller,
  deps: MyAccountDeps = {},
): Promise<ToolResult> {
  const now = (deps.now ?? (() => new Date()))();
  const fetcher = deps.fetchImpl ?? cortexFetch;
  const config = (deps.loadConfig ?? loadCortexClientConfig)();
  const base = "/api/property-explorer/v1";

  const [subscription, unlocks, connections] = config
    ? await Promise.all([
        readJson(fetcher, config, `${base}/subscription`, caller.userId),
        readJson(fetcher, config, `${base}/entitlement/unlocks`, caller.userId),
        readJson(fetcher, config, `${base}/ai-connections`, caller.userId),
      ])
    : [null, null, null];

  const plan = planLabel(caller.entitlement);
  const coverage = planCoverage(caller.entitlement);

  // Renewal: only a live subscription has one, and its status decides the words.
  // active -> renews, or ends when a cancellation is scheduled; trialing -> trial
  // ends; past_due / unpaid -> payment problem. No live subscription on a paid
  // account (promo, comped, cancelled) is "not on record", never an invented date.
  let planLine = `Plan: ${plan}.`;
  let renews: string | null = null;
  let cancelsAtPeriodEnd = false;
  let subscriptionStatus: string | null = null;
  if (caller.entitlement.subscriptionTier && !caller.entitlement.devRole) {
    if (subscription === null) {
      planLine = `Plan: ${plan}. Renewal date: not available yet.`;
    } else if (subscription.hasSubscription === true && typeof subscription.currentPeriodEnd === "string") {
      const end = formatAccountDate(subscription.currentPeriodEnd);
      const status = typeof subscription.status === "string" ? subscription.status : "active";
      subscriptionStatus = status;
      cancelsAtPeriodEnd = subscription.cancelAtPeriodEnd === true;
      if (end === null) {
        planLine = `Plan: ${plan}. Renewal date: not available yet.`;
      } else if (status === "past_due" || status === "unpaid") {
        planLine = `Plan: ${plan}. The last payment did not go through; update billing to keep the plan (period ends ${end}).`;
      } else if (status === "canceled" || status === "cancelled") {
        planLine = `Plan: ${plan}, cancelled; it ended ${end}.`;
      } else if (cancelsAtPeriodEnd) {
        planLine = `Plan: ${plan}, cancelled and ends ${end}.`;
      } else if (status === "trialing") {
        planLine = `Plan: ${plan}, free trial ends ${end}.`;
        renews = end;
      } else {
        planLine = `Plan: ${plan}, renews ${end}.`;
        renews = end;
      }
    } else if (subscription.hasSubscription === false) {
      planLine = `Plan: ${plan}. Renewal: not on record.`;
    } else {
      planLine = `Plan: ${plan}. Renewal date: not available yet.`;
    }
  }

  const unlockRows = Array.isArray(unlocks?.unlocks) ? (unlocks.unlocks as unknown[]) : null;
  const unlockedProperties = (unlockRows ?? [])
    .map((r) => asRecord(r))
    .filter((r): r is Json => r !== null && typeof r.parcelNodeId === "string")
    .map((r) => ({
      parcelNodeId: r.parcelNodeId as string,
      until: typeof r.expiresAt === "string" ? formatAccountDate(r.expiresAt) : null,
    }));

  const connRows = Array.isArray(connections?.connections)
    ? (connections.connections as unknown[])
    : null;
  const aiConnected = (connRows ?? [])
    .map((r) => asRecord(r))
    .filter((r): r is Json => r !== null && typeof r.client === "string")
    .map((r) => ({
      ai: aiClientLabel(r.client as string),
      lastUsed: typeof r.lastSeenAt === "string" ? minutesAgo(r.lastSeenAt, now) : null,
    }));

  const who = caller.email && caller.email.includes("@") ? caller.email : "your Smart Site account";
  const lines: string[] = [`You are signed in as ${who}.`];
  lines.push(planLine);
  lines.push(`Included: ${coverage.included.join(", ")}.`);
  if (coverage.notIncluded.length) {
    lines.push(`Not included: ${coverage.notIncluded.join(", ")}.`);
  }
  if (plan === "Free") {
    lines.push(
      `Unlock a property for ${PROPERTY_UNLOCK_PRICE_LABEL} to get its reports for 30 days.`,
    );
  }
  if (unlockRows === null) {
    lines.push("Unlocked properties: not available yet.");
  } else if (unlockedProperties.length === 0) {
    lines.push("Unlocked properties: none.");
  } else {
    lines.push(
      `Unlocked properties: ${unlockedProperties
        .map((u) => `Parcel ID ${u.parcelNodeId}${u.until ? ` until ${u.until}` : ""}`)
        .join("; ")}.`,
    );
  }
  if (connRows !== null) {
    lines.push(
      aiConnected.length === 0
        ? "AI connected: none."
        : `AI connected: ${aiConnected
            .map((c) => `${c.ai}${c.lastUsed ? ` (last used ${c.lastUsed})` : ""}`)
            .join(", ")}.`,
    );
  }
  lines.push(`Change plan: ${SMARTSITE_PLANS_URL}`);

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "ok",
          tool: "my_account",
          account: { email: caller.email },
          plan,
          renews,
          cancelsAtPeriodEnd,
          subscriptionStatus,
          included: coverage.included,
          notIncluded: coverage.notIncluded,
          unlockedProperties: unlockRows === null ? null : unlockedProperties,
          aiConnected: connRows === null ? null : aiConnected,
          plansUrl: SMARTSITE_PLANS_URL,
          summary: lines.join("\n"),
        }),
      },
    ],
    isError: false,
  };
}
