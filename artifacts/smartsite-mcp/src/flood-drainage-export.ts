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
 *   1. Read job status first. A job already `ready` is served as is, never
 *      recomposed: one run covers every format of the study for 30 days. (A
 *      call that was charged for a new run takes only a job finished in the
 *      last 15 minutes.) A running job is joined, never restarted.
 *   2. Nothing in flight, the last job failed, the ready job is too old, or its
 *      file is gone: start one (POST refresh).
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

import { sha256Hex, sha256OfBody } from "./file-hash.js";
import type { ToolResult } from "./tools-types.js";
import {
  buildEngineGateHeaders,
  loadEngineApiConfig,
  type EngineApiConfig,
} from "./engine-client.js";
import { createHash } from "node:crypto";
import { LONG_LINK_TTL_MS, mintFileLink } from "./file-links.js";
import { REPORT_REUSE_WINDOW_DAYS } from "@workspace/db/smartsite-credits";
import { exportFileName, formatsFor, type FormatSpec } from "./export-formats.js";
import { engineRefreshBody, type DescriptorResolver } from "./export-descriptor.js";
import { checkProposedBuilding, proposedBuildingHash, type ProposedBuildingInput } from "./proposed-building-input.js";
import { floodHeadlineLines } from "./flood-headline.js";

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
 * A call that was just CHARGED for a new run takes a `ready` job only when it finished within this window (it is the
 * run this caller, or one moments before it, asked for). Older than that, a fresh one is composed: a new charge never
 * buys an old file (F23, same window as feasibility-export.ts).
 */
const NEW_RUN_READY_WINDOW_MS = 15 * 60_000;
/**
 * A call that was NOT charged is covered by a run already paid for, so it is served from that run's results: one run
 * covers every format of the study for 30 days (the ledger's own reuse window). Recomposing here would answer
 * "being prepared" and replace the study the person already has.
 */
const COVERED_READY_WINDOW_MS = REPORT_REUSE_WINDOW_DAYS * 86_400_000;
/** Below this much time left the headline numbers are not read; the file is still returned. */
const MIN_HEADLINE_MS = 1_000;
const HEADLINE_TIMEOUT_MS = 8_000;

export type FloodDrainageExportArgs = {
  parcelNodeId: string;
  /** Always "public-paid" today: the caller's plan check has already passed. Threaded, never defaulted. */
  callerTier: "public-free" | "public-paid";
  /** The customer's word: pdf (default), csv or geojson. The caller has already validated it. */
  format?: string;
  /**
   * True when this call was charged for a new run. Absent or false = the call cost nothing (the run is already paid
   * for, or the account is not charged), so a ready study from the last 30 days is reused.
   */
  newRunPaid?: boolean;
  /** Credits: the parcel whose lookup is paid, when it is. */
  lookupPaidParcel?: string;
  /** Address, county and live-view link, as the web sends. Called only when a new study is started. */
  resolveDescriptor?: DescriptorResolver;
  /**
   * The building the person placed on their lot. When present the study is started with it (POST refresh body
   * proposedBuildings), the scenarioKey the engine returns is kept, and it rides as ?scenario= on every status, download and
   * study read. Absent = exactly the plain study.
   */
  proposedBuilding?: ProposedBuildingInput;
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
function isStaleReady(status: StatusRead, now: number, windowMs: number): boolean {
  if (status.state !== "ready") return false;
  if (!status.completedAt) return true;
  const at = Date.parse(status.completedAt);
  return !Number.isFinite(at) || now - at > windowMs;
}

/** Adds fields to a finished ("ok") answer. Anything else (in progress, a refusal, an error) is returned as it is. */
function addToOk(result: ToolResult, fields: Record<string, unknown>): ToolResult {
  const first = result.content[0];
  if (result.isError || first?.type !== "text") return result;
  const body = asRecord(JSON.parse(first.text));
  if (body.status !== "ok") return result;
  return { ...result, content: [{ type: "text", text: JSON.stringify({ ...body, ...fields }) }, ...result.content.slice(1)] };
}

/** The file is gone from the engine (not merely "that format was never made"): only a new run brings it back. */
function fileIsGone(result: ToolResult, spec: FormatSpec): boolean {
  const first = result.content[0];
  if (!result.isError || first?.type !== "text") return false;
  const reason = asRecord(JSON.parse(first.text)).reason;
  return reason === "artifact_evicted" || (spec.word === "pdf" && reason === "artifact_unavailable");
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

function floodSpec(word: string | undefined): FormatSpec {
  const all = formatsFor("flood");
  return all.find((f) => f.word === word) ?? all[0]!;
}

async function downloadReady(
  spec: FormatSpec,
  parcelNodeId: string,
  path: string,
  headers: Record<string, string>,
  config: EngineApiConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  knownCompletedAt?: string,
  scenario?: string,
  /** The engine job that made the file, when the status read names it. */
  jobRef?: string,
): Promise<ToolResult> {
  const t = timeoutSignal(timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(
      `${config.baseUrl}${path}/download?format=${spec.upstream}${scenario ? `&scenario=${scenario}` : ""}`,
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
    format: spec.upstream,
    requestedFormat: spec.word,
  };
  const fileName = exportFileName(spec, parcelNodeId);

  // The data table CSV rides along with the PDF when the engine has it (a 404 data_table_unavailable, or any failure, leaves it off).
  const csv = spec.word === "pdf" ? await probeDataCsv(path, headers, config, fetchImpl, timeoutMs, scenario) : null;

  // A short-lived link instead of ~MBs of base64, when links are configured.
  const link = spec.linkKind ? mintFileLink(spec.linkKind, parcelNodeId, undefined, scenario) : null;
  if (link) {
    const length = Number(res.headers.get("content-length"));
    const expectedSha256 = await sha256OfBody(res);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ...head,
            download: {
              format: spec.upstream,
              contentType: spec.contentType,
              fileName,
              url: link.url,
              expiresAt: link.expiresAt,
              ...(expectedSha256 ? { expectedSha256 } : {}),
              ...(Number.isFinite(length) && length > 0 ? { byteCount: length } : {}),
            },
            ...(csv ? { dataCsv: csvDownload(parcelNodeId, csv, scenario) } : {}),
            ...(generatedAt ? { generatedAt } : {}),
            ...(jobRef ? { jobRef } : {}),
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
            format: spec.upstream,
            contentType: spec.contentType,
            fileName,
            base64: Buffer.from(buf).toString("base64"),
            byteCount: buf.byteLength,
            sha256: createHash("sha256").update(Buffer.from(buf)).digest("hex"),
          },
          ...(csv ? { dataCsv: csvDownload(parcelNodeId, csv, scenario) } : {}),
          ...(generatedAt ? { generatedAt } : {}),
          ...(jobRef ? { jobRef } : {}),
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
  scenario?: string,
): Promise<Buffer | null> {
  const t = timeoutSignal(timeoutMs);
  try {
    const res = await fetchImpl(`${config.baseUrl}${path}/download?format=${FLOOD_DRAINAGE_CSV_FORMAT}${scenario ? `&scenario=${scenario}` : ""}`, { headers, signal: t.signal });
    if (!res.ok || !/csv/i.test(res.headers.get("content-type") ?? "")) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  } finally {
    t.clear();
  }
}

/** A short-lived link when links are configured, else the CSV text inline (one row per figure, so small). */
function csvDownload(parcelNodeId: string, bytes: Buffer, scenario?: string): Record<string, unknown> {
  const link = mintFileLink("flood-data", parcelNodeId, undefined, scenario);
  const base = { format: FLOOD_DRAINAGE_CSV_FORMAT, contentType: "text/csv", byteCount: bytes.length };
  return link
    ? { ...base, url: link.url, expiresAt: link.expiresAt, expectedSha256: sha256Hex(bytes) }
    : { ...base, csv: new TextDecoder().decode(bytes) };
}

/** What the engine's study read gives back: the study object, or the engine's own refusal with its body. */
export type StudyRead = { ok: true; study: Record<string, unknown> } | { ok: false; status: number; body: Record<string, unknown> };

/** GET .../flood-drainage/study. The payload is { data: { parcelNodeId, study } }; a bare { study } is read the same way. */
export async function readFloodStudy(
  config: EngineApiConfig,
  parcelNodeId: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  scenario?: string,
): Promise<StudyRead> {
  const t = timeoutSignal(timeoutMs);
  try {
    const res = await fetchImpl(`${config.baseUrl}/v1/property-nodes/${encodeURIComponent(parcelNodeId)}/flood-drainage/study${scenario ? `?scenario=${scenario}` : ""}`, { headers, signal: t.signal });
    const body = asRecord(await res.json().catch(() => ({})));
    if (!res.ok) return { ok: false, status: res.status, body };
    const raw = asRecord(asRecord(body.data).study ?? body.study);
    // a with-building study is { existing, proposed, proposedBuildings }: the zones are the proposed study's
    const study = scenario && Object.keys(asRecord(raw.proposed)).length > 0 ? asRecord(raw.proposed) : raw;
    return { ok: true, study };
  } catch {
    return { ok: false, status: 0, body: {} };
  } finally {
    t.clear();
  }
}

function featuresOf(gj: unknown): Record<string, unknown>[] {
  const g = asRecord(gj);
  if (g.type === "FeatureCollection" && Array.isArray(g.features)) return g.features.map(asRecord).filter((f) => Object.keys(f).length > 0);
  if (g.type === "Feature") return [g];
  if (typeof g.type === "string" && (g.coordinates !== undefined || g.geometries !== undefined)) return [{ type: "Feature", geometry: g, properties: {} }];
  return [];
}

/**
 * One FeatureCollection from the study's own shapes: the catchment and the drainage zones, each feature tagged
 * `layer: "catchment" | "drainage_zone"` with the properties the payload already carries. Nothing is derived or computed.
 */
export function buildFloodZonesGeoJson(study: Record<string, unknown>): Record<string, unknown> {
  const layers: Array<[string, unknown]> = [
    ["catchment", study.catchmentGeoJson],
    ["drainage_zone", study.drainageZonesGeoJson],
  ];
  const features: Record<string, unknown>[] = [];
  for (const [layer, gj] of layers) {
    for (const f of featuresOf(gj)) {
      features.push({
        type: "Feature",
        ...(f.id !== undefined ? { id: f.id } : {}),
        geometry: f.geometry ?? null,
        properties: { ...asRecord(f.properties), layer },
      });
    }
  }
  return {
    type: "FeatureCollection",
    features,
    ...(features.length === 0 ? { note: "No catchment or drainage-zone shapes are on record for this property." } : {}),
  };
}

async function deliverZones(
  spec: FormatSpec,
  parcelNodeId: string,
  headers: Record<string, string>,
  config: EngineApiConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  scenario?: string,
  jobRef?: string,
): Promise<ToolResult> {
  const read = await readFloodStudy(config, parcelNodeId, headers, fetchImpl, timeoutMs, scenario);
  if (!read.ok) {
    if (read.status === 404 && (read.body.state === "queued" || read.body.state === "running")) {
      return inProgress(read.body.state, typeof read.body.jobRef === "string" ? read.body.jobRef : undefined, read.body.pollAfterMs);
    }
    return declared({
      status: "error",
      isError: true,
      reason: "study_unavailable",
      message: "The Flood and Drainage zones are not available for this property right now. Nothing was charged. Try again in a minute.",
    });
  }
  const collection = buildFloodZonesGeoJson(read.study);
  const bytes = Buffer.from(JSON.stringify(collection), "utf8");
  const link = spec.linkKind ? mintFileLink(spec.linkKind, parcelNodeId, undefined, scenario) : null;
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "ok",
          tool: TOOL,
          kind: KIND,
          parcelNodeId,
          format: spec.upstream,
          requestedFormat: spec.word,
          ...(jobRef ? { jobRef } : {}),
          download: {
            format: spec.upstream,
            contentType: spec.contentType,
            fileName: exportFileName(spec, parcelNodeId),
            byteCount: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            ...(link
              ? { url: link.url, expiresAt: link.expiresAt, expectedSha256: createHash("sha256").update(bytes).digest("hex") }
              : { base64: bytes.toString("base64") }),
          },
        }),
      },
    ],
    isError: false,
  };
}

/**
 * flood-study/1 (contract 7.9): the document, plus the waterSurface values file it names, each by reference (a signed 30-day link).
 * The document's sha256 is the engine's own and does not depend on the links; Hauska keeps (id, sha256, kind).
 *
 * The three hashes: floodStudy.sha256 = download.documentSha256 = the document's embedded `sha256` (canonical JSON without that
 * key, contract 7.7); download.sha256 = expectedSha256 = the file's bytes. Each link also carries the hash it was handed out with
 * and, when the engine kept the file, its store ref, so a later fetch serves those bytes (app.ts) and never different ones.
 */
async function deliverFloodStudy(
  spec: FormatSpec,
  parcelNodeId: string,
  path: string,
  headers: Record<string, string>,
  config: EngineApiConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  jobRef?: string,
): Promise<ToolResult> {
  const unavailable = (message: string, reason = "flood_study_unavailable") =>
    declared({ status: "error", isError: true, reason, message });
  const t = timeoutSignal(timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(`${config.baseUrl}${path}/download?format=${spec.upstream}`, { headers, signal: t.signal });
  } catch (err) {
    return engineThrew(err);
  } finally {
    t.clear();
  }
  if (!res.ok) {
    const body = asRecord(await res.json().catch(() => ({})));
    if (res.status === 404 && (body.state === "queued" || body.state === "running")) {
      return inProgress(body.state, typeof body.jobRef === "string" ? body.jobRef : undefined, body.pollAfterMs);
    }
    return unavailable(
      res.status === 503
        ? "The flood study document could not be placed on the lot just now (the property record was not readable). Try again in a minute."
        : "The flood study document is not available for this property right now.",
      typeof body.error === "string" ? body.error : "flood_study_unavailable",
    );
  }
  const text = await res.text();
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return unavailable("The flood study document came back unreadable. Try again in a minute.", "flood_study_unreadable");
  }
  const bytes = Buffer.from(text, "utf8");
  const fileSha = sha256Hex(bytes);
  const docRef = res.headers.get("x-flood-study-ref") ?? undefined;
  const gridRef = res.headers.get("x-flood-study-grid-ref") ?? undefined;
  const docLink = mintFileLink("flood-study", parcelNodeId, undefined, undefined, { ttlMs: LONG_LINK_TTL_MS, ref: docRef, sha256: fileSha });
  const study = asRecord(asRecord(doc.study).value);
  const ws = asRecord(doc.waterSurface);
  const file = asRecord(asRecord(ws.value).file);
  let gridDownload: Record<string, unknown> | null = null;
  // site-facts 7.9.3: file references are { fileName, contentType, byteLength, sha256 }; `name` is the pre-7.9.3 key.
  const gridFileName = typeof file.fileName === "string" ? file.fileName : typeof file.name === "string" ? file.name : undefined;
  if (gridFileName !== undefined && typeof file.sha256 === "string" && typeof file.byteLength === "number") {
    const gridLink = mintFileLink("flood-study-grid", parcelNodeId, undefined, undefined, {
      ttlMs: LONG_LINK_TTL_MS,
      ref: gridRef,
      ...(/^[0-9a-f]{64}$/.test(file.sha256) ? { sha256: file.sha256 } : {}),
    });
    gridDownload = {
      fileName: gridFileName,
      contentType: "application/octet-stream",
      encoding: asRecord(ws.value).encoding,
      byteCount: file.byteLength,
      byteLength: file.byteLength,
      sha256: file.sha256,
      ...(gridLink ? { url: gridLink.url, expiresAt: gridLink.expiresAt } : {}),
    };
    if (!gridLink) {
      // No link secret configured: hand the values over inline, never silently drop them.
      const g = await fetchImpl(`${config.baseUrl}${path}/download?format=bin-flood-study-1-grid`, { headers, signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
      if (g && g.ok) gridDownload.base64 = Buffer.from(await g.arrayBuffer()).toString("base64");
    }
  }
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "ok",
          tool: TOOL,
          kind: KIND,
          parcelNodeId,
          format: spec.upstream,
          requestedFormat: spec.word,
          ...(jobRef ? { jobRef } : {}),
          floodStudy: { id: study.id ?? null, kind: study.kind ?? null, sha256: doc.sha256 ?? null },
          download: {
            format: spec.upstream,
            contentType: spec.contentType,
            fileName: exportFileName(spec, parcelNodeId),
            byteCount: bytes.length,
            sha256: fileSha,
            documentSha256: doc.sha256 ?? null,
            // expectedSha256 is the served file's own hash (what an importer checks), not the document's canonical one.
            ...(docLink
              ? { url: docLink.url, expiresAt: docLink.expiresAt, expectedSha256: fileSha }
              : { base64: bytes.toString("base64") }),
          },
          ...(gridDownload ? { waterSurfaceFile: gridDownload } : {}),
        }),
      },
    ],
    isError: false,
  };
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
  // one run per property AND format: parallel asks for two formats must each get their own file
  const key = `${args.parcelNodeId}|${floodSpec(args.format).word}${args.proposedBuilding ? `|b${proposedBuildingHash(args.proposedBuilding)}` : ""}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const run = runFloodDrainageExport(args, deps).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, run);
  return run;
}

async function runFloodDrainageExport(
  args: FloodDrainageExportArgs,
  deps: FloodDrainageExportDeps,
  /** Set on the one retry after a reused run's file turned out to be gone. */
  recompose = false,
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

  // With a building there is no plain status to read or reuse: it is always started, and the engine's scenarioKey scopes the rest.
  let building: ProposedBuildingInput | null = null;
  if (args.proposedBuilding !== undefined) {
    const checked = checkProposedBuilding(args.proposedBuilding);
    if (!checked.ok) {
      return declared({
        status: "error",
        isError: true,
        reason: "building_unusable",
        message: "Your building could not be used for this study. Nothing was charged. Place it again on the lot and ask once more.",
      });
    }
    building = checked.value;
  }
  let scenario: string | undefined;
  let statusPath = path;

  let current: StatusRead = { state: "queued" };
  if (!building) {
    const first = await readStatus(path, headers, config, fetchImpl, slice(ACK_TIMEOUT_MS));
    if (!first.ok) return first.result;
    current = first.status;
  } else {
    current = { state: "never-requested" };
  }

  const startRun =
    recompose ||
    building !== null ||
    current.state === "never-requested" ||
    current.state === "failed" ||
    isStaleReady(current, now(), args.newRunPaid ? NEW_RUN_READY_WINDOW_MS : COVERED_READY_WINDOW_MS);
  if (startRun) {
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
        body: JSON.stringify({
          ...engineRefreshBody(descriptor),
          ...(building ? { proposedBuildings: [{ ring: building.ring, label: building.label }] } : {}),
        }),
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
    if (building) {
      if (typeof body.scenarioKey !== "string" || !/^[0-9a-f]{16}$/.test(body.scenarioKey)) {
        return declared({
          status: "error",
          isError: true,
          reason: "upstream_error",
          message: "The Flood and Drainage study could not be started just now. Try again in a minute.",
        });
      }
      scenario = body.scenarioKey;
      statusPath = `${path}?scenario=${scenario}`;
    }
    current = {
      state: body.state === "queued" || body.state === "running" ? body.state : "queued",
      jobRef: typeof body.jobRef === "string" ? body.jobRef : undefined,
      pollAfterMs: typeof body.pollAfterMs === "number" ? body.pollAfterMs : undefined,
    };
  }

  while (current.state !== "ready" && current.state !== "failed" && now() < pollDeadline && left() > 0) {
    await sleep(Math.max(0, Math.min(clampPollInterval(current.pollAfterMs), pollDeadline - now(), left())));
    if (left() <= 0) break;
    const next = await readStatus(statusPath, headers, config, fetchImpl, slice(ACK_TIMEOUT_MS));
    if (!next.ok) return next.result;
    current = next.status;
  }

  if (current.state === "ready") {
    if (left() < MIN_DOWNLOAD_MS) return inProgress("running", current.jobRef, current.pollAfterMs);
    const spec = floodSpec(args.format);
    const delivered =
      spec.word === "flood-study"
        ? await deliverFloodStudy(spec, args.parcelNodeId, path, headers, config, fetchImpl, slice(DOWNLOAD_TIMEOUT_MS), current.jobRef)
        : spec.word === "geojson"
          ? await deliverZones(spec, args.parcelNodeId, headers, config, fetchImpl, slice(DOWNLOAD_TIMEOUT_MS), scenario, current.jobRef)
          : await downloadReady(spec, args.parcelNodeId, path, headers, config, fetchImpl, slice(DOWNLOAD_TIMEOUT_MS), current.completedAt, scenario, current.jobRef);
    // An OLDER run whose file is gone is made again (before the 30-day reuse it would have been recomposed anyway).
    if (!startRun && isStaleReady(current, now(), NEW_RUN_READY_WINDOW_MS) && fileIsGone(delivered, spec)) {
      return runFloodDrainageExport(args, deps, true);
    }
    if (delivered.isError) return delivered;

    // The study's own figures, so the AI can answer from the result and not only hand over a file.
    let lines: string[] | null = null;
    if (left() >= MIN_HEADLINE_MS) {
      const read = await readFloodStudy(config, args.parcelNodeId, headers, fetchImpl, slice(HEADLINE_TIMEOUT_MS), scenario);
      if (read.ok) lines = floodHeadlineLines(read.study);
    }
    return addToOk(delivered, {
      ...(lines ? { headline: lines.join("\n") } : {}),
      // A run this call did not start, and did not pay for: say so, with its date.
      ...(!startRun && !args.newRunPaid && current.completedAt
        ? {
            studyRun: {
              ranAt: current.completedAt,
              reused: true,
              note: "This file comes from the study already run on this date. No new study was run and this file cost nothing.",
            },
          }
        : {}),
    });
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
