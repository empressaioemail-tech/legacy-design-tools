import type { Request, Response, NextFunction } from "express";
import { verifySessionToken } from "../lib/sessionToken";
import { isAnonymousOwnerId } from "../lib/anonymousOwnerCookie";

/**
 * The Chrome extension's "extension_public" tier was retired 2026-09-07 and its
 * code deleted 2026-12-12 (operator ruling). A caller presenting the old
 * BROKERAGE_EXTENSION_PUBLIC_KEY gets the same 401 an unrecognized key gets.
 */
export type BrokerageClientTier = "operator" | "user";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by {@link brokerageAuth} after a valid API key is presented. */
      brokerageAuth?: { tier: BrokerageClientTier };
    }
  }
}

let cachedKeys: Set<string> | null = null;

export function loadBrokerageApiKeys(): Set<string> {
  if (cachedKeys) return cachedKeys;
  const keys = new Set<string>();
  // BROKERAGE_EXTENSION_PUBLIC_KEY is deliberately not in this list: a caller
  // presenting that key must not authenticate as anything.
  for (const envName of [
    "BROKERAGE_OPERATOR_API_KEYS",
    "BROKERAGE_API_KEYS",
  ]) {
    const raw = process.env[envName]?.trim();
    if (!raw) continue;
    for (const part of raw.split(",")) {
      const k = part.trim();
      if (k) keys.add(k);
    }
  }
  cachedKeys = keys;
  return keys;
}

/** TEST-ONLY: reset cached keys after env changes. */
export function resetBrokerageApiKeysForTests(): void {
  cachedKeys = null;
}

export function resolveBrokerageClientTier(_providedKey: string): BrokerageClientTier {
  return "operator";
}

/** Signed-in brokerage user (session Bearer → tier `user`). */
/**
 * A verified session that names a real Smart Site user. The anonymous owner
 * token (`mintAnonymousOwnerToken`, the pr_anon_owner cookie) is ALSO a
 * verified session with requestor kind "user", id "anon_<hex>": it is a
 * browse-only owner, never a signed-in user, so it never earns the user tier.
 */
export function isIdentifiedUserSession(
  session: { requestor?: { kind: string; id: string } } | undefined,
): boolean {
  const r = session?.requestor;
  if (!r || r.kind !== "user") return false;
  const id = r.id.trim();
  return id.length > 0 && !isAnonymousOwnerId(id);
}

export function authenticatedBrokerageUserId(req: Request): string | null {
  if (req.brokerageAuth?.tier !== "user") return null;
  if (req.session?.requestor?.kind !== "user") return null;
  const id = req.session.requestor.id.trim();
  if (!id || id.startsWith("anon_")) return null;
  return id;
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = authHeader.slice("Bearer ".length).trim();
  return token || null;
}

export function extractBrokerageApiKey(req: Request): string | null {
  const fromBearer = extractBearerToken(req.headers.authorization);
  const fromHeader =
    typeof req.headers["x-hauska-key"] === "string"
      ? req.headers["x-hauska-key"].trim()
      : null;
  return fromBearer ?? fromHeader;
}

export function brokerageAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const provided = extractBrokerageApiKey(req);

  // Session-JWT verification is independent of whether any static API key
  // is configured — checked FIRST so an unconfigured key set never blocks a
  // real logged-in user. Production has never provisioned
  // BROKERAGE_OPERATOR_API_KEYS/BROKERAGE_API_KEYS as Cloud Run secrets;
  // BROKERAGE_EXTENSION_PUBLIC_KEY was the only thing keeping
  // loadBrokerageApiKeys() non-empty, so its retirement (2026-09-07) would
  // otherwise 503 every session-authenticated request too, not just
  // API-key callers.
  if (provided?.includes(".")) {
    const verified = verifySessionToken(provided);
    if (verified.ok && isIdentifiedUserSession(verified.session)) {
      req.session = verified.session;
      req.brokerageAuth = { tier: "user" };
      next();
      return;
    }
  }

  const keys = loadBrokerageApiKeys();
  if (keys.size === 0) {
    res.status(503).json({
      error: "property_brief_api_unconfigured",
      message: "Property Brief API key is not configured on this server",
    });
    return;
  }

  if (provided && keys.has(provided)) {
    req.brokerageAuth = { tier: resolveBrokerageClientTier(provided) };
    next();
    return;
  }

  res.status(401).json({
    error: "unauthorized",
    message: "Valid Authorization Bearer or X-Hauska-Key required",
  });
}
