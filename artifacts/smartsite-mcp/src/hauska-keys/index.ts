/**
 * Mounts the two hauska-mcp-server capabilities smartcity-dashboards still
 * calls, so hauska-mcp-server can retire:
 *
 *   GET  /auth/whoami          X-Hauska-Key -> {anonymous, jurisdiction_tenant}
 *   *    /admin/keys[/:key_id] key mint / list / patch / revoke (bootstrap key)
 *
 * Both read the SAME api_keys table (HAUSKA_MCP_DATABASE_URL) with the SAME
 * SHA-256 key hash, so no key is re-issued.
 */
import type { Express } from "express";

import { buildAdminRouter } from "./admin.js";
import { adminAuthMiddleware, buildWhoamiHandler, defaultKeyLog, type KeyLog } from "./auth.js";
import { PostgresRateLimitStore, ResilientRateLimitStore, type RateLimitStore } from "./rate-limit.js";
import { getKeysPool, pgKeyStore, type KeyStore } from "./store.js";

export interface HauskaKeysOptions {
  keys?: KeyStore;
  rateLimits?: RateLimitStore;
  log?: KeyLog;
}

export function mountHauskaKeys(app: Express, options: HauskaKeysOptions = {}): void {
  const log = options.log ?? defaultKeyLog;
  const keys = options.keys ?? pgKeyStore();
  const rateLimits =
    options.rateLimits ?? new ResilientRateLimitStore(new PostgresRateLimitStore(getKeysPool), log);

  app.get("/auth/whoami", buildWhoamiHandler({ keys, rateLimits, log }));
  app.use("/admin", adminAuthMiddleware, buildAdminRouter(keys, log));
}
