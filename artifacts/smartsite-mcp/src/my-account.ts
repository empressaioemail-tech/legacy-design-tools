/**
 * my_account: a read-only answer to "how much credit is left, what did I use
 * this month, when is the next bill".
 *
 * Nothing here re-derives a balance. The numbers are READ from api-server's
 * credits route (the same ledger the web app's account screen reads), scoped to
 * this caller's user id by the service call, never another user's data. A read
 * that fails is reported as "not available yet", never guessed.
 */

import { cortexFetch, loadCortexClientConfig, type CortexClientConfig } from "./cortex-client.js";
import { formatCredits } from "@workspace/db/smartsite-credits";
import { SMARTSITE_CREDITS_URL, type SmartsiteEntitlementSnapshot } from "./entitlement.js";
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

  const [credits, connections] = config
    ? await Promise.all([
        readJson(fetcher, config, `${base}/credits`, caller.userId),
        readJson(fetcher, config, `${base}/ai-connections`, caller.userId),
      ])
    : [null, null];

  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const balance = credits ? num(credits.balanceCredits) : null;
  const monthUse = credits ? num(credits.monthUseCredits) : null;
  const owed = credits ? num(credits.owedCredits) : null;
  const cap = credits ? num(credits.monthlyCapCredits) : null;
  const nextBill = credits && typeof credits.nextBillDate === "string" ? credits.nextBillDate : null;
  const hasPaid = credits ? credits.hasPaidFirstTenDollars === true : null;
  const hasCard = credits ? credits.hasCard === true : null;
  const paused = credits ? credits.paused === true : null;
  const starterPackGranted = credits ? credits.starterPackGranted === true : null;
  const starterPackCredits = credits ? num(credits.starterPackCredits) : null;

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
  if (credits === null) {
    lines.push("Credit and this month's use: not available yet.");
  } else {
    if (balance !== null) {
      lines.push(
        balance > 0
          ? `Credit left: ${formatCredits(balance)}.`
          : hasPaid
            ? "Credit left: none; usage is billed once a month."
            : "Credit left: none. Add a card to keep going.",
      );
    }
    if (starterPackGranted && starterPackCredits !== null) lines.push(`Free starter credit given to this account: ${formatCredits(starterPackCredits)}.`);
    if (monthUse !== null) lines.push(`Used this month: ${formatCredits(monthUse)}.`);
    if (owed !== null && owed > 0) lines.push(`Owed so far: ${formatCredits(owed)}.`);
    const billDate = nextBill ? formatAccountDate(nextBill + "T12:00:00-06:00") : null;
    if (billDate) lines.push(`Next bill: ${billDate}.`);
    if (cap !== null) lines.push(`Monthly cap: ${formatCredits(cap)}.`);
    if (hasCard !== null) lines.push(hasCard ? "Card on file: yes." : "Card on file: none.");
    if (paused) lines.push("Paid actions are paused because the last bill did not go through. Update your card to continue; your saved properties and free features are unchanged.");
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
  lines.push(`Add credit or a card: ${SMARTSITE_CREDITS_URL}`);

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "ok",
          tool: "my_account",
          account: { email: caller.email },
          balanceCredits: balance,
          monthUseCredits: monthUse,
          owedCredits: owed,
          nextBillDate: nextBill,
          monthlyCapCredits: cap,
          hasPaidFirstTenDollars: hasPaid,
          hasCard,
          paused,
          starterPackGranted,
          starterPackCredits,
          aiConnected: connRows === null ? null : aiConnected,
          creditsUrl: SMARTSITE_CREDITS_URL,
          summary: lines.join("\n"),
        }),
      },
    ],
    isError: false,
  };
}
