/**
 * Direct hauska-engine-api client: the one place smartsite-mcp reads its engine-api address and gate credential, and builds
 * the gate-front headers. Every export kind calls engine-api directly through it: Feasibility Study (P-119 / OPS-16 A-103),
 * Flood and Drainage, and, since the 2026-12-23 ruling, Site plan and Terrain (export-instrument.ts). There is no
 * hauska-mcp-server hop; its own key, metering and gate-signing layer is not used. smartsite-mcp's credits are the metering.
 *
 * The route shapes and the header contract are read from hauska-map's BFF, the already-live caller (feasibility:
 * apps/property-explorer/api/_lib/pe-feasibility-export-handler.ts). Same env var names as that BFF
 * (HAUSKA_ENGINE_API_KEY / ENGINE_API_GATE_TOKEN, HAUSKA_ENGINE_API_URL / ENGINE_API_URL), so a credential already
 * provisioned for one BFF clears the other with no new secret to mint.
 */

import { randomUUID } from "node:crypto";

export type EngineApiConfig = {
  baseUrl: string;
  gateToken: string;
};

export function loadEngineApiConfig(): EngineApiConfig | null {
  const baseUrl = (
    process.env.HAUSKA_ENGINE_API_URL ?? process.env.ENGINE_API_URL ?? ""
  ).trim();
  const gateToken = (
    process.env.HAUSKA_ENGINE_API_KEY ?? process.env.ENGINE_API_GATE_TOKEN ?? ""
  ).trim();
  if (!baseUrl || !gateToken) return null;
  return { baseUrl: baseUrl.replace(/\/$/, ""), gateToken };
}

/**
 * Gate-front headers engine-api requires on every non-health call. Mirrors
 * hauska-map's `buildFeasibilityEngineGateHeaders` / `buildSitePlanEngine
 * GateHeaders` shape with this connector's own credential id so gate-front
 * logging can tell the two callers (BFF vs. MCP connector) apart.
 *
 * P152-ENTITLEMENT (OPS-23 wave 4, CP1 approved 2026-09-13): `callerTier`
 * is now a REQUIRED caller-supplied value, never a hardcoded constant. The
 * one production call site (`feasibility-export.ts`) only reaches this
 * function after its own local Studio/property-unlock gate has already
 * passed, so it always passes `"public-paid"` today -- but the value is
 * threaded explicitly rather than baked in here so a FUTURE call site that
 * skips that local gate sends `"public-free"` and the engine's own
 * independent tier check (P152-ENTITLEMENT, hauska-engine) refuses it —
 * defense in depth, not merely trust in this file's own caller discipline.
 */
export function buildEngineGateHeaders(opts: {
  packageId: string;
  requestId?: string;
  callerTier: "public-free" | "public-paid";
  /** Names this caller in gate-front logs. Each report passes its own. */
  credentialId?: string;
  /**
   * Smart Site credits: the ONE parcel whose property lookup is paid for this
   * caller. The engine opens owner of record and the dollar rails on this, not
   * on a plan tier. Omit when the lookup is not paid: the sections stay closed.
   */
  lookupPaidParcel?: string;
}): Record<string, string> {
  const requestId = opts.requestId?.trim() || randomUUID();
  return {
    ...(opts.lookupPaidParcel ? { "x-hauska-lookup-paid": opts.lookupPaidParcel } : {}),
    "x-hauska-product": "cortex",
    "x-hauska-tenant-id": "public-catalog",
    "x-hauska-package-id": opts.packageId,
    "x-hauska-access-tier": opts.callerTier,
    "x-hauska-gate-credential-id": opts.credentialId?.trim() || "smartsite-mcp-feasibility",
    "x-hauska-request-id": requestId,
  };
}

// ---------------------------------------------------------------------------
// Engine-api dependency probe (GET /health). Failure domain is tool-scoped:
// engine health never rolls into GET /health, only into /health/dependencies.
// ---------------------------------------------------------------------------

const PROBE_TIMEOUT_MS = 2_000;

export type EngineDepState = "ok" | "degraded" | "down" | "skipped";

export type EngineDepHealth = {
  state: EngineDepState;
  latency_ms: number | null;
  detail?: string;
};

export async function probeEngineApiHealth(
  config: EngineApiConfig | null = loadEngineApiConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<EngineDepHealth> {
  if (!config) {
    return {
      state: "skipped",
      latency_ms: null,
      detail: "HAUSKA_ENGINE_API_URL / HAUSKA_ENGINE_API_KEY not configured",
    };
  }
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${config.baseUrl}/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const latency = Date.now() - started;
    if (res.status >= 500) {
      return { state: "degraded", latency_ms: latency, detail: `HTTP ${res.status}` };
    }
    return { state: "ok", latency_ms: latency, detail: `HTTP ${res.status}` };
  } catch (err) {
    const latency = Date.now() - started;
    const detail = err instanceof Error ? err.message : "probe_failed";
    return { state: "down", latency_ms: latency, detail };
  } finally {
    clearTimeout(timer);
  }
}
