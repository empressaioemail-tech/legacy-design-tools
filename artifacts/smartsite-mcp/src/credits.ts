/**
 * Smart Site credits, MCP side (Dec 6 build).
 *
 * One price per action on every surface: this file reads the SAME catalog the
 * web reads (`@workspace/db/smartsite-credits`, MCP_TOOL_COSTS) and charges
 * through api-server's ledger routes, so a tool call costs what the same action
 * costs on the web, and there is one ledger.
 *
 *   find_parcel, find_nearest_parcels, the list and status tools, my_account:
 *       2c each (an AI action)
 *   get_smart_site (node read), run_report: the property lookup, $1 per
 *       property per 30 days, no extra 2c; the stub (short) read is a 2c action
 *   export_instrument: that report's price, no extra 2c; asking again for the
 *       same file in the same window is free
 *   create_screen, add_to_screen: charged 10c per parcel by the screens routes
 *       themselves, so never here (no double charge)
 *   save_property: starts the 10c-a-month watch, billed by the daily watch job
 *   place_my_plan: free (reading, placing and moving the person's own plan)
 *
 * A call that fails is given back (reversal). A refusal is the out-of-credit or
 * add-a-card message, never a plan notice.
 */

import { randomUUID } from "node:crypto";

import { LIST_NODE_DEPTH_CAP } from "./map-reliability.js";
import {
  mcpToolCost,
  REPORT_KIND_ACTION,
  type McpToolCost,
} from "@workspace/db/smartsite-credits";

import { cortexFetch, loadCortexClientConfig, type CortexClientConfig } from "./cortex-client.js";
import { SMARTSITE_CREDITS_URL } from "./entitlement.js";
import { normalizeExportKind } from "./export-instrument.js";
import { checkProposedBuilding, proposedBuildingHash } from "./proposed-building-input.js";
import type { ToolResult } from "./tools-types.js";

export type ToolChargePlan =
  | { kind: "none" }
  | { kind: "flat" }
  | { kind: "lookup"; parcelNodeIds: string[] }
  | {
      kind: "report";
      reportKind: "feasibility" | "flood" | "siteplan" | "terrain";
      parcelNodeId: string;
      /** A with-building run: short hash of the building. It is a different run and a different 30-day unlock than the plain one. Same price. */
      buildingHash?: string;
    };

/** How long one report run stays "the same run": asking again inside it is free. */
export const REPORT_RUN_WINDOW_MS = 30 * 60 * 1000;
/** Failed runs of one report in one window that can each be retried as a new run. */
const MAX_REPORT_RUN_RETRIES = 8;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** What one call will charge, from the catalog's MCP table and the call's own arguments. */
export function planToolCharge(tool: string, args: Record<string, unknown>): ToolChargePlan {
  const cost: McpToolCost = mcpToolCost(tool);
  switch (cost.kind) {
    case "flat":
      return { kind: "flat" };
    case "free":
      return { kind: "none" };
    case "per_parcel":
    case "starts_watch":
      // Charged by the screens routes (per parcel) and the daily watch job.
      return { kind: "none" };
    case "action": {
      // get_smart_site: the full (node) read is the lookup; the stub is the short read.
      const raw = args.parcelNodeId;
      const ids = (Array.isArray(raw) ? raw : [raw]).filter((p): p is string => typeof p === "string" && p.trim() !== "").map((p) => p.trim());
      if (ids.length === 0) return { kind: "none" };
      const depth = typeof args.depth === "string" ? args.depth : undefined;
      if (depth === "hop1" || depth === "subgraph") return { kind: "none" };
      const effective =
        depth ??
        (Array.isArray(raw) ? (ids.length > 0 && ids.length <= LIST_NODE_DEPTH_CAP ? "node" : "stub") : "node");
      return effective === "node" ? { kind: "lookup", parcelNodeIds: ids } : { kind: "flat" };
    }
    case "report": {
      if (tool === "run_report") {
        // run_report reads the stored property record: it is the lookup.
        const id = typeof args.parcelNodeId === "string" ? args.parcelNodeId.trim() : "";
        return id ? { kind: "lookup", parcelNodeIds: [id] } : { kind: "none" };
      }
      const kind = normalizeExportKind(args.kind);
      const id = typeof args.parcelNodeId === "string" ? args.parcelNodeId.trim() : "";
      if (!kind || !id || !(kind in REPORT_KIND_ACTION)) return { kind: "none" };
      const reportKind = kind as "feasibility" | "flood" | "siteplan" | "terrain";
      // Only a site plan and a flood study draw a building; for the others the tool layer refuses one before this runs.
      const building = reportKind === "siteplan" || reportKind === "flood" ? checkProposedBuilding(args.proposedBuilding) : null;
      return building && building.ok
        ? { kind: "report", reportKind, parcelNodeId: id, buildingHash: proposedBuildingHash(building.value) }
        : { kind: "report", reportKind, parcelNodeId: id };
    }
  }
}

export type CreditsDeps = {
  loadConfig?: () => CortexClientConfig | null;
  fetchImpl?: typeof cortexFetch;
  now?: () => number;
  newCallId?: () => string;
};

export type ToolCharge = {
  /** The ledger references this call charged: given back if the call fails. */
  refs: string[];
  lookupPaid: boolean;
  /** Properties in this call whose lookup is paid (so the engine may open owner and the dollar rails). */
  paidParcels: string[];
};

export type BeginCharge =
  | { ok: true; charge: ToolCharge }
  | { ok: false; result: ToolResult };

/** The out-of-credit / add-a-card / payment-failed / monthly-cap message, one sentence and one button. */
export function creditRequiredResult(body: Record<string, unknown>): ToolResult {
  const message = typeof body.message === "string" ? body.message : "Add credit to keep going.";
  const reason = typeof body.error === "string" ? body.error : "out_of_credit";
  const envelope = {
    status: "credit_required",
    reason,
    message,
    button: typeof body.button === "string" ? body.button : null,
    balanceCredits: typeof body.balanceCredits === "number" ? body.balanceCredits : null,
    neededCredits: typeof body.neededCredits === "number" ? body.neededCredits : null,
    creditsUrl: SMARTSITE_CREDITS_URL,
    reasonDisplayText: `${message} ${SMARTSITE_CREDITS_URL}`,
  };
  return { content: [{ type: "text", text: JSON.stringify(envelope) }], isError: true };
}

function billingUnavailable(): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "error",
          reason: "billing_unavailable",
          message: "Smart Site could not check your credit just now, so nothing was run or charged. Try again in a minute.",
        }),
      },
    ],
    isError: true,
  };
}

const CHARGE_TIMEOUT_MS = 10_000;

/** Charges the call before it runs. Nothing runs, and nothing is charged, when this refuses. */
export async function beginToolCharge(
  input: { userId: string; devRole: boolean; tool: string; args: Record<string, unknown> },
  deps: CreditsDeps = {},
): Promise<BeginCharge> {
  const plan = planToolCharge(input.tool, input.args);
  if (plan.kind === "none" || input.devRole) {
    return {
      ok: true,
      charge: {
        refs: [],
        lookupPaid: plan.kind === "lookup" || input.devRole,
        paidParcels: plan.kind === "lookup" ? plan.parcelNodeIds : plan.kind === "report" ? [plan.parcelNodeId] : [],
      },
    };
  }
  const config = (deps.loadConfig ?? loadCortexClientConfig)();
  if (!config) return { ok: false, result: billingUnavailable() };
  const fetcher = deps.fetchImpl ?? cortexFetch;
  const callId = (deps.newCallId ?? randomUUID)();
  const body: Record<string, unknown> = { callId, tool: input.tool, kind: plan.kind };
  if (plan.kind === "lookup") body.parcelNodeIds = plan.parcelNodeIds;
  const window = `mcp-${Math.floor((deps.now ?? Date.now)() / REPORT_RUN_WINDOW_MS)}`;
  if (plan.kind === "report") {
    body.parcelNodeIds = [plan.parcelNodeId];
    body.reportKind = plan.reportKind;
    // A with-building run gets its own run key (marker "~b" + the building's hash), so the ledger tells it from the plain run.
    // Plain runs keep exactly the key they always had.
    body.runKey = plan.buildingHash ? `${window}~b${plan.buildingHash}` : window;
  }
  let res: Response;
  let parsed: Record<string, unknown> | null = null;
  // A report run that failed was given back (reversed), and the ledger never reuses a reversed ref. Asking again in the same
  // window walks to the next run key, so a retry after a failure starts a new run (bug 2026-12-13: the Terrain retry was
  // refused "That run was already reversed"), while asking again after a success still lands on the paid run, free.
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetcher(config, "/api/property-explorer/v1/credits/mcp-charge", {
        method: "POST",
        userId: input.userId,
        body: JSON.stringify(body),
        timeoutMs: CHARGE_TIMEOUT_MS,
      });
    } catch {
      return { ok: false, result: billingUnavailable() };
    }
    try {
      parsed = asRecord(await res.json());
    } catch {
      parsed = null;
    }
    if (plan.kind !== "report" || res.status !== 402 || parsed?.error !== "ref_reused" || attempt >= MAX_REPORT_RUN_RETRIES) break;
    body.runKey = `${plan.buildingHash ? `${window}~b${plan.buildingHash}` : window}-r${attempt + 1}`;
  }
  if (res.status === 402 && parsed) return { ok: false, result: creditRequiredResult(parsed) };
  if (!res.ok || !parsed) return { ok: false, result: billingUnavailable() };
  const refs = Array.isArray(parsed.refs) ? parsed.refs.filter((r): r is string => typeof r === "string") : [];
  const paidParcels = Array.isArray(parsed.paidParcels)
    ? parsed.paidParcels.filter((r): r is string => typeof r === "string")
    : [];
  return { ok: true, charge: { refs, lookupPaid: plan.kind === "lookup", paidParcels } };
}

/** A call that failed is given back. Never throws: a failed give-back is logged by the ledger's own replay. */
export async function settleToolCharge(
  input: { userId: string; charge: ToolCharge; result: ToolResult | undefined },
  deps: CreditsDeps = {},
): Promise<void> {
  if (input.charge.refs.length === 0) return;
  if (input.result && input.result.isError !== true) return;
  const config = (deps.loadConfig ?? loadCortexClientConfig)();
  if (!config) return;
  const fetcher = deps.fetchImpl ?? cortexFetch;
  try {
    await fetcher(config, "/api/property-explorer/v1/credits/mcp-reverse", {
      method: "POST",
      userId: input.userId,
      body: JSON.stringify({ refs: input.charge.refs }),
      timeoutMs: CHARGE_TIMEOUT_MS,
    });
  } catch {
    // The reversal is idempotent; the month-end review catches a missed one.
  }
}
