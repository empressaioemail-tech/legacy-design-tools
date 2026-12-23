/**
 * GET /auth/whoami and the X-Hauska-Key gate it sits behind. Ported from
 * hauska-mcp-server src/auth.ts with the same status codes, JSON-RPC-shaped
 * error bodies and rate-limit behaviour:
 *
 *   No X-Hauska-Key header        -> anonymous, IP-bucketed free limits.
 *   Header present, shape invalid -> 401 code -32001 "Invalid API key format."
 *   Header valid, DB miss         -> 401 code -32001 "Unknown API key."
 *   DB error                      -> 503 code -32002 "Auth backend unavailable."
 *   Header valid, DB hit, !active -> 403 code -32003
 *   Either rate band trips        -> 429 code -32000
 *   Otherwise 200 {anonymous, jurisdiction_tenant}
 *
 * The raw key is never logged.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

import { constantTimeEquals, parseKey } from "./keys.js";
import { checkRateLimit, type RateLimitDecision, type RateLimitStore } from "./rate-limit.js";
import type { KeyStore } from "./store.js";
import { freeIpLimits, limitsForTier, type Tier } from "./tiers.js";

const HEADER_KEY = "x-hauska-key";
const HEADER_ADMIN = "x-hauska-admin-key";

export type KeyLog = (event: string, data: Record<string, unknown>) => void;

export const defaultKeyLog: KeyLog = (event, data) => {
  console.log(JSON.stringify({ event: `hauska_keys.${event}`, ...data }));
};

export interface WhoamiResponse {
  anonymous: boolean;
  jurisdiction_tenant: string | null;
}

export interface KeyContext {
  tier: Tier | "free_anonymous";
  key_id?: string;
  jurisdiction_tenant?: string | null;
}

export function whoamiFromContext(ctx: KeyContext | undefined): WhoamiResponse {
  const identified = typeof ctx?.key_id === "string" && ctx.key_id.length > 0;
  if (!identified) return { anonymous: true, jurisdiction_tenant: null };
  const tenant = ctx?.jurisdiction_tenant?.trim() ?? "";
  return { anonymous: false, jurisdiction_tenant: tenant.length > 0 ? tenant : null };
}

function clientIp(req: Request): string {
  const raw = req.ip ?? "unknown";
  return raw.startsWith("::ffff:") ? raw.slice("::ffff:".length) : raw;
}

function rateLimitErrorResponse(res: Response, reqId: unknown, decision: RateLimitDecision, tier: Tier | "free_anonymous") {
  const message =
    tier === "free_anonymous"
      ? "Rate limit exceeded for the free tier. Request an API key at hauska.dev for higher limits."
      : `Rate limit exceeded for tier "${tier}" on band "${decision.reason}".`;
  return res.status(429).json({
    jsonrpc: "2.0",
    error: { code: -32000, message, data: { band: decision.reason, tier } },
    id: reqId ?? null,
  });
}

export interface WhoamiDeps {
  keys: KeyStore;
  rateLimits: RateLimitStore;
  log?: KeyLog;
}

/** Resolves X-Hauska-Key and answers {anonymous, jurisdiction_tenant}. */
export function buildWhoamiHandler(deps: WhoamiDeps): RequestHandler {
  const log = deps.log ?? defaultKeyLog;
  return async (req: Request, res: Response) => {
    const reqId = req.body?.id;
    const rawKey = (req.headers[HEADER_KEY] as string | undefined)?.trim();

    if (rawKey) {
      const parsed = parseKey(rawKey);
      if (!parsed) {
        log("auth_shape_invalid", { ip: req.ip });
        return res.status(401).json({
          jsonrpc: "2.0",
          error: { code: -32001, message: "Invalid API key format." },
          id: reqId ?? null,
        });
      }
      let row;
      try {
        row = await deps.keys.findKeyByHash(parsed.hash);
      } catch (err) {
        log("auth_db_error", { error: String(err) });
        return res.status(503).json({
          jsonrpc: "2.0",
          error: { code: -32002, message: "Auth backend unavailable." },
          id: reqId ?? null,
        });
      }
      if (!row) {
        log("auth_hash_miss", { ip: req.ip, hash_prefix: parsed.hash.slice(0, 12) });
        return res.status(401).json({
          jsonrpc: "2.0",
          error: { code: -32001, message: "Unknown API key." },
          id: reqId ?? null,
        });
      }
      if (row.status !== "active") {
        log("auth_inactive", { key_id: row.key_id, status: row.status });
        return res.status(403).json({
          jsonrpc: "2.0",
          error: { code: -32003, message: `API key status is "${row.status}". Contact support@hauska.dev.` },
          id: reqId ?? null,
        });
      }

      let decision: RateLimitDecision;
      try {
        decision = await checkRateLimit(deps.rateLimits, `key:${row.key_id}`, limitsForTier(row.tier));
      } catch (err) {
        log("rate_limit_store_error", { error: String(err), identifier_class: "key" });
        decision = { allowed: true, reason: "ok", remaining_rpm: -1, remaining_daily: -1 };
      }
      if (!decision.allowed) {
        log("auth_rate_limited", { key_id: row.key_id, tier: row.tier, band: decision.reason });
        return rateLimitErrorResponse(res, reqId, decision, row.tier);
      }

      deps.keys.touchLastUsed(row.key_id);
      return res.json(
        whoamiFromContext({ tier: row.tier, key_id: row.key_id, jurisdiction_tenant: row.jurisdiction_tenant }),
      );
    }

    // Free-tier anonymous path.
    const ip = clientIp(req);
    let decision: RateLimitDecision;
    try {
      decision = await checkRateLimit(deps.rateLimits, `ip:${ip}`, freeIpLimits());
    } catch (err) {
      log("rate_limit_store_error", { error: String(err), identifier_class: "ip" });
      decision = { allowed: true, reason: "ok", remaining_rpm: -1, remaining_daily: -1 };
    }
    if (!decision.allowed) {
      log("auth_rate_limited", { ip, tier: "free_anonymous", band: decision.reason });
      return rateLimitErrorResponse(res, reqId, decision, "free_anonymous");
    }
    return res.json(whoamiFromContext({ tier: "free_anonymous" }));
  };
}

/**
 * Bootstrap-key gate for /admin/*. 503 when HAUSKA_ADMIN_BOOTSTRAP_KEY is unset
 * so the admin routes never accept "any key works" by accident.
 */
export function adminAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.HAUSKA_ADMIN_BOOTSTRAP_KEY;
  if (!expected) {
    res.status(503).json({ error: "Admin endpoints disabled: HAUSKA_ADMIN_BOOTSTRAP_KEY not set." });
    return;
  }
  const provided = (req.headers[HEADER_ADMIN] as string | undefined)?.trim();
  if (!provided || !constantTimeEquals(provided, expected)) {
    res.status(401).json({ error: "Invalid admin bootstrap key." });
    return;
  }
  next();
}
