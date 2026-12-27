/**
 * Dual-window (per-minute + per-UTC-day) rate limiter. Ported from
 * hauska-mcp-server src/rate-limit.ts, Postgres store only (that is the
 * production store there; Upstash is not carried over).
 *
 * The counter table and the counter_key format (`rl:daily:<id>:<YYYYMMDD>`,
 * `rl:rpm:<id>:<minute>`) are identical, so while both services are up they
 * count against one shared bucket per key.
 */
import type { Pool } from "pg";

import type { RateLimits } from "./tiers.js";

export interface RateLimitDecision {
  allowed: boolean;
  reason: "ok" | "rpm" | "daily";
  /** -1 means unmetered on that axis. */
  remaining_rpm: number;
  remaining_daily: number;
}

export interface RateLimitStore {
  incrWithTtl(key: string, ttlSeconds: number): Promise<number>;
}

const INCR_WITH_TTL_SQL = `
INSERT INTO rate_limit_counters (counter_key, count, expires_at)
VALUES ($1, 1, NOW() + ($2::double precision * INTERVAL '1 second'))
ON CONFLICT (counter_key) DO UPDATE SET
  count = CASE
    WHEN rate_limit_counters.expires_at <= NOW() THEN 1
    ELSE rate_limit_counters.count + 1
  END,
  expires_at = CASE
    WHEN rate_limit_counters.expires_at <= NOW()
      THEN NOW() + ($2::double precision * INTERVAL '1 second')
    ELSE rate_limit_counters.expires_at
  END
RETURNING count;
`;

export class PostgresRateLimitStore implements RateLimitStore {
  constructor(private readonly getPool: () => Pool) {}

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const result = await this.getPool().query<{ count: string }>(INCR_WITH_TTL_SQL, [key, ttlSeconds]);
    const row = result.rows[0];
    if (!row) throw new Error("PostgresRateLimitStore: upsert returned no row");
    return Number(row.count);
  }
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number; expiresAt: number }>();
  private now: () => number = () => Date.now();

  setClock(now: () => number): void {
    this.now = now;
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const t = this.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.expiresAt <= t) {
      this.buckets.set(key, { count: 1, expiresAt: t + ttlSeconds * 1000 });
      return 1;
    }
    existing.count += 1;
    return existing.count;
  }
}

/**
 * Primary store with a per-instance memory fallback when it fails (fail-degraded,
 * never fail-closed), retrying the primary at most once a minute.
 */
export class ResilientRateLimitStore implements RateLimitStore {
  private fallbackStore: MemoryRateLimitStore | null = null;
  private lastFailureTimeMs = 0;
  private readonly retryWindowMs = 60_000;
  private now: () => number = () => Date.now();

  constructor(
    private readonly primary: RateLimitStore,
    private readonly log: (event: string, data: Record<string, unknown>) => void = () => {},
  ) {}

  setClock(now: () => number): void {
    this.now = now;
  }

  get degraded(): boolean {
    return this.fallbackStore !== null;
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const nowMs = this.now();
    if (this.fallbackStore) {
      if (nowMs - this.lastFailureTimeMs >= this.retryWindowMs) {
        try {
          const result = await this.primary.incrWithTtl(key, ttlSeconds);
          this.fallbackStore = null;
          this.log("rate_limit_store_recovered", {});
          return result;
        } catch (err) {
          this.lastFailureTimeMs = nowMs;
          this.log("rate_limit_store_degraded", { error: String(err) });
        }
      }
      return this.fallbackStore!.incrWithTtl(key, ttlSeconds);
    }
    try {
      return await this.primary.incrWithTtl(key, ttlSeconds);
    } catch (err) {
      this.lastFailureTimeMs = nowMs;
      this.fallbackStore = new MemoryRateLimitStore();
      this.fallbackStore.setClock(this.now);
      this.log("rate_limit_store_degraded", { error: String(err) });
      return this.fallbackStore.incrWithTtl(key, ttlSeconds);
    }
  }
}

const DAY_SECONDS = 86_400;

function utcDayBucket(now: number): string {
  const d = new Date(now);
  const y = d.getUTCFullYear().toString().padStart(4, "0");
  const m = (d.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = d.getUTCDate().toString().padStart(2, "0");
  return `${y}${m}${day}`;
}

function minuteBucket(now: number): number {
  return Math.floor(now / 60_000);
}

export async function checkRateLimit(
  store: RateLimitStore,
  identifier: string,
  limits: RateLimits,
  nowMs: number = Date.now(),
): Promise<RateLimitDecision> {
  const rpmUnmetered = limits.rpm === 0;
  const dailyUnmetered = limits.daily === 0;
  if (rpmUnmetered && dailyUnmetered) {
    return { allowed: true, reason: "ok", remaining_rpm: -1, remaining_daily: -1 };
  }

  let dailyCount = 0;
  if (!dailyUnmetered) {
    dailyCount = await store.incrWithTtl(`rl:daily:${identifier}:${utcDayBucket(nowMs)}`, DAY_SECONDS);
    if (dailyCount > limits.daily) {
      return { allowed: false, reason: "daily", remaining_rpm: -1, remaining_daily: 0 };
    }
  }

  let rpmCount = 0;
  if (!rpmUnmetered) {
    rpmCount = await store.incrWithTtl(`rl:rpm:${identifier}:${minuteBucket(nowMs)}`, 60);
    if (rpmCount > limits.rpm) {
      return {
        allowed: false,
        reason: "rpm",
        remaining_rpm: 0,
        remaining_daily: dailyUnmetered ? -1 : Math.max(0, limits.daily - dailyCount),
      };
    }
  }

  return {
    allowed: true,
    reason: "ok",
    remaining_rpm: rpmUnmetered ? -1 : Math.max(0, limits.rpm - rpmCount),
    remaining_daily: dailyUnmetered ? -1 : Math.max(0, limits.daily - dailyCount),
  };
}
