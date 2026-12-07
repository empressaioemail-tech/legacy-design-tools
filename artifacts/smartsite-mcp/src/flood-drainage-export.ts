/**
 * Flood and Drainage study export (export_instrument kind "flood").
 *
 * The same study PDF the web app sells (engine format pdf-flood-drainage),
 * produced by the same engine-api routes the web app's own BFF calls
 * (hauska-map api/_lib/pe-flood-drainage-handler.ts):
 *   GET  /v1/property-nodes/{id}/flood-drainage            job status
 *   POST /v1/property-nodes/{id}/flood-drainage/refresh    202, starts a job
 *   GET  /v1/property-nodes/{id}/flood-drainage/download?format=pdf-flood-drainage
 * Like feasibility, there is no hauska-mcp-server tool for it, so this talks
 * to engine-api directly (engine-client.ts).
 *
 * ASYNC, AND WHAT THIS CALL DOES ABOUT IT. The engine accepts the job (202)
 * and composes for about 56 to 75 seconds (measured on Travis parcels). That
 * is longer than a calling host will wait on one tool call, so this follows
 * the pattern feasibility-export.ts already uses:
 *   1. Read job status first. A job already `ready` and recent is served as
 *      is, never recomposed. A running job is joined, never restarted.
 *   2. Nothing in flight, the last job failed, or the ready job is old: start
 *      one (POST refresh).
 *   3. Poll inside this call's own budget. Ready: return the PDF (a short
 *      link when links are configured, else the bytes).
 *   4. Still running at the end of the budget: return a declared
 *      `in_progress` result (not an error) saying the study is being
 *      prepared and to ask for it again with the same parcelNodeId, which
 *      finds the same job and returns the file once it is ready.
 *
 * The plan check (Solo or above, or a 30-day unlock on the property) is the
 * caller's (tools.ts); `callerTier` is threaded to the engine's own gate
 * exactly as feasibility does.
 */

import type { ToolResult } from "./tools-types.js";
import {
  buildEngineGateHeaders,
  loadEngineApiConfig,
  type EngineApiConfig,
} from "./engine-client.js";
import { mintFileLink } from "./file-links.js";
import { engineRefreshBody, type DescriptorResolver } from "./export-descriptor.js";

/** Same package id the web app's flood BFF sends, so engine logs line up. */
export const FLOOD_DRAINAGE_PACKAGE_ID = "flood-drainage-report";
export const FLOOD_DRAINAGE_FORMAT = "pdf-flood-drainage";
/** The data table of every figure, as a CSV (engine 2026-12-07). Offered next to the PDF only when the engine has it. */
export const FLOOD_DRAINAGE_CSV_FORMAT = "csv-flood-drainage";
const TOOL = "export_instrument";
const KIND = "flood";

/** Own credential id in gate-front logs (not the feasibility one). */
export const FLOOD_DRAINAGE_CREDENTIAL_ID = "smartsite-mcp-flood-drainage";
const ACK_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;
/**
 * Whole-call wall-time ceiling. Every read, refresh, descriptor lookup, sleep
 * and download is capped at the time left, so the call ends inside this (and
 * well inside a host's own tool timeout) and answers "being prepared" if it
 * has not finished.
 */
const TOTAL_BUDGET_MS = 40_000;
/** Part of the total spent waiting for the job before it answers "being prepared". */
const POLL_BUDGET_MS = 20_000;
/** Below this much time left a download is not started; the file is fetched on the next call. */
const MIN_DOWNLOAD_MS = 3_000;
const POLL_MIN_INTERVAL_MS = 3_000;
const POLL_MAX_INTERVAL_MS = 8_000;
/**
 * A `ready` job finished within this window is a continuation of the request
 * this caller (or one moments before it) made, and is served as is. Older
 * than this, the study is treated as old and a fresh one is composed, so a
 * file made days ago is never presented as current. Same window and same
 * reason as feasibility-export.ts (F23).
 */
const READY_REUSE_WINDOW_MS = 15 * 60_000;

export type FloodDrainageExportArgs = {
  parcelNodeId: string;
  /** Always "public-paid" today: the caller's plan check has already passed. Threaded, never defaulted. */
  callerTier: "public-free" | "public-paid";
  /** Credits: the parcel whose lookup is paid, when it is. */
  lookupPaidParcel?: string;
  /** Address, county and live-view link, as the web sends. Called only when a new study is started. */
  resolveDescriptor?: DescriptorResolver;
};

export type FloodDrainageExportDeps = {
  loadConfig?: () => EngineApiConfig | null;
  fetchImpl?: typeof fetch;
  /** Test-only: overrides the poll budget so the still-running branch runs in milliseconds. */
  pollBudgetMs?: number;
  /** Test-only: no real waiting between polls. */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Test-only clock. */
  now?: () => number;
};

type JobState = "never-requested" | "queued" | "running" | "ready" | "failed";

type StatusRead = {
  state: JobState;
  jobRef?: string;
  pollAfterMs?: number;
  errorClass?: string;
  errorMessage?: string;
  completedAt?: string;
};

function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function declared(input: {
  status: "error" | "in_progress" | "degraded";
  isError: boolean;
  reason?: string;
  message?: string;
  extra?: Record<string, unknown>;
}): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: input.status,
          tool: TOOL,
          kind: KIND,
          ...(input.reason ? { reason: input.reason } : {}),
          ...(input.message ? { message: input.message } : {}),
          ...input.extra,
        }),
      },
    ],
    isError: input.isError,
  };
}

export function floodDrainageNotConfiguredResult(): ToolResult {
  return declared({
    status: "degraded",
    isError: true,
    reason: "engine_api_not_configured",
    message:
      "The Flood and Drainage study is temporarily unavailable. Everything else still works. Try again in a minute.",
  });
}

function engineThrew(err: unknown): ToolResult {
  const aborted = (err as { name?: string } | null)?.name === "AbortError";
  return declared({
    status: "error",
    isError: true,
    reason: aborted ? "engine_timeout" : "engine_unreachable",
    message: "The Flood and Drainage study could not be reached just now. Try again in a minute.",
  });
}

function timeoutSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

function clampPollInterval(pollAfterMs: unknown): number {
  const ms =
    typeof pollAfterMs === "number" && Number.isFinite(pollAfterMs)
      ? pollAfterMs
      : POLL_MIN_INTERVAL_MS;
  return Math.min(POLL_MAX_INTERVAL_MS, Math.max(POLL_MIN_INTERVAL_MS, ms));
}

/** A ready study with no usable completion time is undated, so it is never served as current. */
function isStaleReady(status: StatusRead, now: number): boolean {
  if (status.state !== "ready") return false;
  if (!status.completedAt) return true;
  const at = Date.parse(status.completedAt);
  return !Number.isFinite(at) || now - at > READY_REUSE_WINDOW_MS;
}

async function readStatus(
  path: string,
  headers: Record<string, string>,
  config: EngineApiConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; status: StatusRead } | { ok: false; result: ToolResult }> {
  const t = timeoutSignal(timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(`${config.baseUrl}${path}`, { headers, signal: t.signal });
  } catch (err) {
    return { ok: false, result: engineThrew(err) };
  } finally {
    t.clear();
  }
  const body = asRecord(await res.json().catch(() => ({})));
  if (!res.ok) {
    return {
      ok: false,
      result: declared({
        status: "error",
        isError: true,
        reason: "upstream_error",
        message: "The Flood and Drainage study could not be read just now. Try again in a minute.",
        extra: { upstreamStatus: res.status },
      }),
    };
  }
  const state = typeof body.state === "string" ? (body.state as JobState) : "never-requested";
  return {
    ok: true,
    status: {
      state,
      jobRef: typeof body.jobRef === "string" ? body.jobRef : undefined,
      pollAfterMs: typeof body.pollAfterMs === "number" ? body.pollAfterMs : undefined,
      errorClass: typeof body.errorClass === "string" ? body.errorClass : undefined,
      errorMessage: typeof body.errorMessage === "string" ? body.errorMessage : undefined,
      completedAt: typeof body.completedAt === "string" ? body.completedAt : undefined,
    },
  };
}

async function downloadReady(
  parcelNodeId: string,
  path: string,
  headers: Record<string, string>,
  config: EngineApiConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  knownCompletedAt?: string,
): Promise<ToolResult> {
  const t = timeoutSignal(timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(
      `${config.baseUrl}${path}/download?format=${FLOOD_DRAINAGE_FORMAT}`,
      { headers, signal: t.signal },
    );
  } catch (err) {
    return engineThrew(err);
  } finally {
    t.clear();
  }

  if (res.status === 404 || res.status === 410 || res.status === 422) {
    const body = asRecord(await res.json().catch(() => ({})));
    // 404 with a state is the engine's own "still being prepared" answer.
    if (res.status === 404 && (body.state === "queued" || body.state === "running")) {
      return inProgress(body.state, typeof body.jobRef === "string" ? body.jobRef : undefined, body.pollAfterMs);
    }
    return declared({
      status: "error",
      isError: true,
      reason:
        typeof body.error === "string"
          ? body.error
          : res.status === 410
            ? "artifact_evicted"
            : "artifact_unavailable",
      message: "The Flood and Drainage study is not available for this property right now.",
    });
  }
  if (!res.ok) {
    return declared({
      status: "error",
      isError: true,
      reason: "upstream_error",
      message: "The Flood and Drainage study could not be downloaded just now. Try again in a minute.",
      extra: { upstreamStatus: res.status },
    });
  }

  const generatedAt =
    res.headers.get("x-flood-drainage-generated-at") ?? knownCompletedAt ?? undefined;
  const head = {
    status: "ok",
    tool: TOOL,
    kind: KIND,
    parcelNodeId,
    format: FLOOD_DRAINAGE_FORMAT,
  };

  // The data table CSV rides along when the engine has it (a 404 data_table_unavailable, or any failure, leaves it off).
  const csv = await probeDataCsv(path, headers, config, fetchImpl, timeoutMs);

  // A short-lived link instead of ~MBs of base64, when links are configured.
  const link = mintFileLink("flood", parcelNodeId);
  if (link) {
    const length = Number(res.headers.get("content-length"));
    await res.body?.cancel().catch(() => undefined);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ...head,
            download: {
              format: FLOOD_DRAINAGE_FORMAT,
              contentType: "application/pdf",
              url: link.url,
              expiresAt: link.expiresAt,
              ...(Number.isFinite(length) && length > 0 ? { byteCount: length } : {}),
            },
            ...(csv ? { dataCsv: csvDownload(parcelNodeId, csv) } : {}),
            ...(generatedAt ? { generatedAt } : {}),
          }),
        },
      ],
      isError: false,
    };
  }

  const buf = await res.arrayBuffer();
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ...head,
          download: {
            format: FLOOD_DRAINAGE_FORMAT,
            contentType: "application/pdf",
            base64: Buffer.from(buf).toString("base64"),
            byteCount: buf.byteLength,
          },
          ...(csv ? { dataCsv: csvDownload(parcelNodeId, csv) } : {}),
          ...(generatedAt ? { generatedAt } : {}),
        }),
      },
    ],
    isError: false,
  };
}

/** The CSV, or null when the engine has none for this study. Bounded by the same timeout; never throws. */
async function probeDataCsv(
  path: string,
  headers: Record<string, string>,
  config: EngineApiConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string | null> {
  const t = timeoutSignal(timeoutMs);
  try {
    const res = await fetchImpl(`${config.baseUrl}${path}/download?format=${FLOOD_DRAINAGE_CSV_FORMAT}`, { headers, signal: t.signal });
    if (!res.ok || !/csv/i.test(res.headers.get("content-type") ?? "")) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    return await res.text();
  } catch {
    return null;
  } finally {
    t.clear();
  }
}

/** A short-lived link when links are configured, else the CSV text inline (one row per figure, so small). */
function csvDownload(parcelNodeId: string, text: string): Record<string, unknown> {
  const link = mintFileLink("flood-data", parcelNodeId);
  const base = { format: FLOOD_DRAINAGE_CSV_FORMAT, contentType: "text/csv", byteCount: Buffer.byteLength(text, "utf8") };
  return link ? { ...base, url: link.url, expiresAt: link.expiresAt } : { ...base, csv: text };
}

function inProgress(state: unknown, jobRef: string | undefined, pollAfterMs: unknown): ToolResult {
  return declared({
    status: "in_progress",
    isError: false,
    extra: {
      state: state === "queued" ? "queued" : "running",
      jobRef,
      pollAfterMs: typeof pollAfterMs === "number" ? pollAfterMs : POLL_MIN_INTERVAL_MS,
      message:
        "The Flood and Drainage study is being prepared. It usually takes about a minute. Ask for it again with the same parcelNodeId in a minute and the finished file will be returned; asking again does not start it over.",
    },
  });
}

/** One run per property at a time in this process: parallel calls share it instead of starting a second study. */
const inFlight = new Map<string, Promise<ToolResult>>();

export function executeFloodDrainageExport(
  args: FloodDrainageExportArgs,
  deps: FloodDrainageExportDeps = {},
): Promise<ToolResult> {
  const existing = inFlight.get(args.parcelNodeId);
  if (existing) return existing;
  const run = runFloodDrainageExport(args, deps).finally(() => {
    inFlight.delete(args.parcelNodeId);
  });
  inFlight.set(args.parcelNodeId, run);
  return run;
}

async function runFloodDrainageExport(
  args: FloodDrainageExportArgs,
  deps: FloodDrainageExportDeps,
): Promise<ToolResult> {
  const loadConfig = deps.loadConfig ?? loadEngineApiConfig;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleepImpl ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;

  const config = loadConfig();
  if (!config) return floodDrainageNotConfiguredResult();

  const started = now();
  const hardDeadline = started + TOTAL_BUDGET_MS;
  const pollDeadline = started + Math.min(deps.pollBudgetMs ?? POLL_BUDGET_MS, TOTAL_BUDGET_MS);
  const left = () => hardDeadline - now();
  const slice = (max: number) => Math.min(max, left());

  const path = `/v1/property-nodes/${encodeURIComponent(args.parcelNodeId)}/flood-drainage`;
  const headers = {
    Authorization: `Bearer ${config.gateToken}`,
    ...buildEngineGateHeaders({
      packageId: FLOOD_DRAINAGE_PACKAGE_ID,
      callerTier: args.callerTier,
      lookupPaidParcel: args.lookupPaidParcel,
      credentialId: FLOOD_DRAINAGE_CREDENTIAL_ID,
    }),
  };

  let current: StatusRead = { state: "queued" };
  const first = await readStatus(path, headers, config, fetchImpl, slice(ACK_TIMEOUT_MS));
  if (!first.ok) return first.result;
  current = first.status;

  if (
    current.state === "never-requested" ||
    current.state === "failed" ||
    isStaleReady(current, now())
  ) {
    // The web sends address, county and live-view link; without them the sheet
    // prints "PARCEL <id>" and, stored per property, replaces a good sheet.
    const descriptor = args.resolveDescriptor ? await args.resolveDescriptor(slice(8_000)) : null;
    if (left() <= 0) return inProgress("queued", undefined, undefined);
    const t = timeoutSignal(slice(ACK_TIMEOUT_MS));
    let refresh: Response;
    try {
      refresh = await fetchImpl(`${config.baseUrl}${path}/refresh`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(engineRefreshBody(descriptor)),
        signal: t.signal,
      });
    } catch (err) {
      return engineThrew(err);
    } finally {
      t.clear();
    }
    if (!refresh.ok) {
      return declared({
        status: "error",
        isError: true,
        reason: "upstream_error",
        message: "The Flood and Drainage study could not be started just now. Try again in a minute.",
        extra: { upstreamStatus: refresh.status },
      });
    }
    const body = asRecord(await refresh.json().catch(() => ({})));
    current = {
      state: body.state === "queued" || body.state === "running" ? body.state : "queued",
      jobRef: typeof body.jobRef === "string" ? body.jobRef : undefined,
      pollAfterMs: typeof body.pollAfterMs === "number" ? body.pollAfterMs : undefined,
    };
  }

  while (current.state !== "ready" && current.state !== "failed" && now() < pollDeadline && left() > 0) {
    await sleep(Math.max(0, Math.min(clampPollInterval(current.pollAfterMs), pollDeadline - now(), left())));
    if (left() <= 0) break;
    const next = await readStatus(path, headers, config, fetchImpl, slice(ACK_TIMEOUT_MS));
    if (!next.ok) return next.result;
    current = next.status;
  }

  if (current.state === "ready") {
    if (left() < MIN_DOWNLOAD_MS) return inProgress("running", current.jobRef, current.pollAfterMs);
    return downloadReady(args.parcelNodeId, path, headers, config, fetchImpl, slice(DOWNLOAD_TIMEOUT_MS), current.completedAt);
  }
  if (current.state === "failed") {
    return declared({
      status: "error",
      isError: true,
      reason: current.errorClass ?? "compose_failed",
      message:
        "The Flood and Drainage study could not be produced for this property. Try again later.",
    });
  }
  return inProgress(current.state, current.jobRef, current.pollAfterMs);
}
