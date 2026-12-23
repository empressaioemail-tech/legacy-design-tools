/**
 * Tiers, products and per-tier rate limits. Ported unchanged from
 * hauska-mcp-server src/tiers.ts and src/products.ts, including the
 * HAUSKA_* env names that override the limits.
 */
export type Tier = "free" | "developer_pro" | "team" | "embedder";

export const TIERS: readonly Tier[] = ["free", "developer_pro", "team", "embedder"] as const;

export function isTier(value: string): value is Tier {
  return (TIERS as readonly string[]).includes(value);
}

const TIER_PREFIX: Record<Tier, string> = {
  free: "free",
  developer_pro: "pro",
  team: "team",
  embedder: "emb",
};

export function tierPrefix(tier: Tier): string {
  return TIER_PREFIX[tier];
}

export function tierFromPrefix(prefix: string): Tier | null {
  for (const t of TIERS) {
    if (TIER_PREFIX[t] === prefix) return t;
  }
  return null;
}

export type Product = "public" | "codex" | "reporting" | "map";

export const PRODUCTS: readonly Product[] = ["public", "codex", "reporting", "map"] as const;

export function isProduct(value: string): value is Product {
  return (PRODUCTS as readonly string[]).includes(value);
}

/** Legacy `cortex` rows read as `reporting`; anything unknown reads as `public`. */
export function normalizeStoredProduct(value: string): Product {
  if (isProduct(value)) return value;
  if (value === "cortex") return "reporting";
  return "public";
}

export interface RateLimits {
  /** Per-minute burst cap. 0 means unmetered on this axis. */
  rpm: number;
  /** Per-day cap. 0 means unmetered on this axis. */
  daily: number;
}

function readInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = parseInt(raw, 10);
  if (Number.isNaN(n) || n < 0) {
    throw new Error(`Invalid value for ${name}: expected non-negative integer, got "${raw}".`);
  }
  return n;
}

export function freeIpLimits(): RateLimits {
  return {
    rpm: readInt("HAUSKA_FREE_IP_RPM", 60),
    daily: readInt("HAUSKA_FREE_IP_DAILY", 1_000),
  };
}

export function limitsForTier(tier: Tier): RateLimits {
  switch (tier) {
    case "free":
      return { rpm: readInt("HAUSKA_FREE_KEY_RPM", 120), daily: readInt("HAUSKA_FREE_KEY_DAILY", 10_000) };
    case "developer_pro":
      return { rpm: readInt("HAUSKA_DEVELOPER_PRO_RPM", 600), daily: readInt("HAUSKA_DEVELOPER_PRO_DAILY", 50_000) };
    case "team":
      return { rpm: readInt("HAUSKA_TEAM_RPM", 3_000), daily: readInt("HAUSKA_TEAM_DAILY", 500_000) };
    case "embedder":
      return { rpm: readInt("HAUSKA_EMBEDDER_RPM", 0), daily: readInt("HAUSKA_EMBEDDER_DAILY", 0) };
  }
}
