import { createHash } from "node:crypto";
import type { ToolResult } from "./tools-types.js";
import {
  buildEngineGateHeaders,
  loadEngineApiConfig,
  type EngineApiConfig,
  type EngineDepHealth,
} from "./engine-client.js";
import { exportFileName, resolveExportFormat, type FormatSpec } from "./export-formats.js";
import { mintFileLink } from "./file-links.js";
import { engineStreamRoutes } from "./export-link-routes.js";
import { sha256OfBody } from "./file-hash.js";
import { checkProposedBuilding, type ProposedBuildingInput } from "./proposed-building-input.js";
import { NEW_RUN_READY_WINDOW_MS, readyWindowMs, reusedStudyRun } from "./study-reuse.js";

/**
 * The kinds export_instrument lists to a customer, in the word list's names
 * (Words C3): Flood and Drainage, Terrain, Feasibility, Site plan.
 */
export const LISTED_EXPORT_KINDS = [
  "flood",
  "terrain",
  "feasibility",
  "siteplan",
  "sitecontext",
] as const;
export type ExportKind = (typeof LISTED_EXPORT_KINDS)[number];

/** Maps any accepted spelling of a kind to the one it behaves as. Null when unknown. */
export function normalizeExportKind(raw: unknown): ExportKind | null {
  if (typeof raw !== "string") return null;
  if ((LISTED_EXPORT_KINDS as readonly string[]).includes(raw)) return raw as ExportKind;
  return null;
}

/** Kinds this module serves straight from engine-api (flood and feasibility have their own modules). */
export type UpstreamExportKind = Extract<ExportKind, "siteplan" | "terrain">;

/**
 * Site plan and terrain go to engine-api directly, the same way flood and feasibility do. (They used to go through
 * hauska-mcp-server, which only added its own key, metering and gate-signing layer in front of these same routes.)
 *   site plan   GET  /v1/property-nodes/{id}/site-plan-export[?footprint=key]    job status
 *               POST /v1/property-nodes/{id}/site-plan-export/refresh            202, starts one job for pdf, dxf and ifc
 *               GET  /v1/property-nodes/{id}/site-plan-export/download?format=   the bytes
 *   terrain     POST /v1/property-nodes/{id}/terrain-export/refresh              synchronous
 *               GET  /v1/property-nodes/{id}/terrain-export/download?format=     the bytes
 * Upstream format values come from export-formats.ts (customer word to engine name). Site plan refresh takes no format: one
 * job builds the pdf, dxf and ifc together. Terrain refresh builds the formats the engine offers; the download names one.
 */
const ENGINE_SEGMENT: Record<UpstreamExportKind, string> = {
  siteplan: "site-plan-export",
  terrain: "terrain-export",
};
const PACKAGE_ID: Record<UpstreamExportKind, string> = {
  siteplan: "site-plan-export",
  terrain: "terrain-export",
};
/** Own credential ids, so gate-front logs tell these calls from the feasibility and flood ones (same ids the download links use). */
const CREDENTIAL_ID: Record<UpstreamExportKind, string> = {
  siteplan: "smartsite-mcp-site-plan",
  terrain: "smartsite-mcp-terrain",
};

export type ExportInstrumentArgs = {
  parcelNodeId: string;
  kind: UpstreamExportKind;
  /** The customer's word for the format (pdf, dxf, ifc, glb, dxf-contour, dxf-surface; terrain pdf is the contour sheet). Absent means the kind's default. */
  format?: string;
  /**
   * Always "public-paid" today: the caller's credit charge has already passed. Threaded to the engine's own gate, never
   * defaulted here, exactly as flood and feasibility do.
   */
  callerTier: "public-free" | "public-paid";
  /**
   * Site plan only: true when this call was charged for a new run. Absent or false = the call cost nothing, so a ready
   * plan from the last 30 days is reused (study-reuse.ts). Terrain keeps its own 30-day stored-file rule.
   */
  newRunPaid?: boolean;
  /**
   * Site plan only: the building the person placed on their lot. When present the job is always refreshed with it (a plain
   * ready job is never reused) and the footprintKey the refresh returns rides on every status and download call.
   * Terrain ignores it (it has no building layer); the tool layer refuses it for terrain before any charge.
   */
  proposedBuilding?: ProposedBuildingInput;
};

/** Canonical export-degraded fixture when the export service is not available. */
export type ExportDegradedPayload = {
  status: "degraded";
  tool: "export_instrument";
  reason: "export_unavailable";
  dependency: "export-service";
  message: string;
  exportService: Pick<EngineDepHealth, "state">;
};

export function buildExportDegradedPayload(health: EngineDepHealth): ExportDegradedPayload {
  return {
    status: "degraded",
    tool: "export_instrument",
    reason: "export_unavailable",
    dependency: "export-service",
    message:
      "PDF export is temporarily unavailable. Everything else still works. Try again in a minute.",
    // The probe's detail names internal hosts and env vars, so it stays out of what a model repeats.
    exportService: { state: health.state },
  };
}

export function exportDegradedResult(health: EngineDepHealth): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(buildExportDegradedPayload(health)) }],
    isError: true,
  };
}

export type ExportInstrumentDeps = {
  loadConfig?: () => EngineApiConfig | null;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** SHA-256 of a linked file whose bytes did not come inline; null when it cannot be read. */
  hashLinked?: (spec: FormatSpec, parcelNodeId: string, footprintKey?: string) => Promise<string | null>;
  /** Terrain only: the build failed after this call had already answered "being prepared" (the caller gives the charge back). */
  onLateFailure?: () => void;
};

/** Reads the file from the same engine route the download link streams. */
async function hashFromEngine(
  config: EngineApiConfig,
  fetchImpl: typeof fetch,
  spec: FormatSpec,
  parcelNodeId: string,
  footprintKey?: string,
): Promise<string | null> {
  const route = engineStreamRoutes().find((r) => r.kind === spec.linkKind);
  if (!route) return null;
  try {
    const res = await fetchImpl(`${config.baseUrl}${route.enginePath(parcelNodeId, footprintKey)}`, {
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        ...buildEngineGateHeaders({ packageId: route.packageId, callerTier: "public-paid", credentialId: route.credentialId }),
      },
      signal: AbortSignal.timeout(20_000),
    });
    return res.ok ? await sha256OfBody(res) : null;
  } catch {
    return null;
  }
}

/**
 * Whole-call wall time for the site plan: every poll and sleep is capped at what is left, so the call ends well inside a
 * host's tool timeout and answers "being prepared" when the file is not done (same budget as flood-drainage-export.ts).
 */
const TOTAL_BUDGET_MS = 40_000;
/** Part of the total spent waiting on the site plan job before it answers "being prepared". */
const POLL_BUDGET_MS = 25_000;
const POLL_MIN_INTERVAL_MS = 2_000;
const POLL_MAX_INTERVAL_MS = 6_000;
/** Budget for a status read or a refresh accept (the engine answers these at once; composition runs after). */
const ACK_TIMEOUT_MS = 10_000;
/**
 * Terrain refresh composes synchronously and a big lot takes longer than a host waits for a tool. The call is held open this
 * long in the background; the customer is answered "being prepared" after POLL_BUDGET_MS.
 */
const TERRAIN_BUILD_TIMEOUT_MS = 5 * 60_000;
/** A stored terrain file drawn within this window is served as is (the engine's own reuse window, and the charge's). */
const TERRAIN_REUSE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** A build that failed after "being prepared" was answered is reported to the next ask within this window. */
const TERRAIN_FAILURE_HOLD_MS = 10 * 60_000;
const TERRAIN_POLL_AFTER_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;
/** A file up to this size comes back inline; a bigger one is handed over as a link only (same cap as before). */
const INLINE_MAX_BYTES = 256 * 1024;

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * Some answers still carry the old read envelope { data, atoms, ... } (engine fixtures, older shapes). The fields live under
 * data when it is present. (Bug 2026-12-13, parcel 48053:22871: the file was read from the envelope's top level, so a
 * finished site plan came back as status ok with download {} and was charged.)
 */
export function upstreamData(raw: unknown): Record<string, unknown> {
  const top = rec(raw);
  const inner = rec(top.data);
  return Object.keys(inner).length > 0 ? inner : top;
}

type EngineReply =
  | { ok: true; status: number; body: Record<string, unknown> }
  /** status null: the call never got an answer (unreachable or timed out). `text` is plain failure words, never shown to a customer. */
  | { ok: false; status: number | null; text: string; body: Record<string, unknown> };

type EngineFile =
  | { ok: true; bytes: Uint8Array | null; contentType: string; byteCount: number }
  | { ok: false; status: number | null; text: string; body: Record<string, unknown> };

type Engine = {
  json: (method: "GET" | "POST", path: string, opts: { body?: unknown; timeoutMs: number }) => Promise<EngineReply>;
  file: (path: string, timeoutMs: number) => Promise<EngineFile>;
};

function makeEngine(config: EngineApiConfig, kind: UpstreamExportKind, fetchImpl: typeof fetch): Engine {
  const headers = (): Record<string, string> => ({
    Authorization: `Bearer ${config.gateToken}`,
    ...buildEngineGateHeaders({ packageId: PACKAGE_ID[kind], callerTier: "public-paid", credentialId: CREDENTIAL_ID[kind] }),
  });
  const send = async (url: string, init: RequestInit, timeoutMs: number): Promise<Response | { threw: string }> => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      return {
        threw: timedOut
          ? `Engine API call timed out after ${timeoutMs}ms. The engine may be cold-starting.`
          : `Engine API unreachable: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  };
  const parse = (text: string): Record<string, unknown> => {
    try {
      return rec(JSON.parse(text));
    } catch {
      return {};
    }
  };
  return {
    async json(method, path, opts) {
      const res = await send(
        `${config.baseUrl}${path}`,
        {
          method,
          headers: { ...headers(), Accept: "application/json", ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
          ...(method === "POST" ? { body: JSON.stringify(opts.body ?? {}) } : {}),
        },
        opts.timeoutMs,
      );
      if ("threw" in res) return { ok: false, status: null, text: res.threw, body: {} };
      const text = await res.text().catch(() => "");
      const body = parse(text);
      if (!res.ok) return { ok: false, status: res.status, text: `Engine API rejected the request (${res.status}): ${text.slice(0, 200)}`, body };
      return { ok: true, status: res.status, body };
    },
    async file(path, timeoutMs) {
      const res = await send(`${config.baseUrl}${path}`, { method: "GET", headers: { ...headers(), Accept: "*/*" } }, timeoutMs);
      if ("threw" in res) return { ok: false, status: null, text: res.threw, body: {} };
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        return { ok: false, status: res.status, text: `Engine API rejected the download (${res.status}): ${text.slice(0, 200)}`, body: parse(text) };
      }
      const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
      const declared = Number(res.headers.get("content-length"));
      // A file known to be past the inline cap is not read: only a link can carry it, and the link route streams it from the engine.
      if (Number.isFinite(declared) && declared > INLINE_MAX_BYTES) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: true, bytes: null, contentType, byteCount: declared };
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { ok: true, bytes: bytes.byteLength <= INLINE_MAX_BYTES ? bytes : null, contentType, byteCount: bytes.byteLength };
    },
  };
}

/**
 * The download answer in the shape the shaping code reads: the file inline (up to the cap) or, for a bigger one, its
 * path and size only.
 */
function downloadData(spec: FormatSpec, path: string, file: Extract<EngineFile, { ok: true }>): Record<string, unknown> {
  if (file.bytes) {
    return {
      download: {
        format: spec.upstream,
        contentType: file.contentType,
        base64: Buffer.from(file.bytes).toString("base64"),
        byteCount: file.byteCount,
      },
    };
  }
  return { download: { format: spec.upstream, contentType: file.contentType, ref: path, byteCount: file.byteCount, downloadPath: path } };
}

/**
 * Site plan: refresh only starts a job, so the file is fetched once the status says ready. A ready job is reused without
 * a new refresh: for 30 days on a call that cost nothing, for 15 minutes on a newly charged one. Terrain: a stored file drawn within 30 days is served as is; otherwise refresh builds it (one build
 * per lot, held open in the background when it outlasts the call). Either way the answer is the
 * file, "being prepared" (not an error; asking again in the charge window is free and returns it), or a declared failure
 * (given back by the charge wrapper). Never "ok" without a file.
 */
export async function executeExportInstrument(
  args: ExportInstrumentArgs,
  deps: ExportInstrumentDeps = {},
): Promise<ToolResult> {
  const config = (deps.loadConfig ?? loadEngineApiConfig)();
  if (!config) return exportDegradedResult({ state: "skipped", latency_ms: null });
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const started = now();

  const resolved = resolveExportFormat(args.kind, args.format);
  // the caller refuses an unknown format before the charge; this keeps direct callers safe too
  if (!resolved.ok) return resolved.result;
  const spec = resolved.spec;
  // Only a site plan draws a building; terrain ignores one. A building that fails the check is refused, never half-sent.
  let building: ProposedBuildingInput | null = null;
  if (args.kind === "siteplan" && args.proposedBuilding !== undefined) {
    const checked = checkProposedBuilding(args.proposedBuilding);
    if (!checked.ok) return exportFailedResult(args.kind, "refresh_refused");
    building = checked.value;
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const engine = makeEngine(config, args.kind, fetchImpl);
  const base = `/v1/property-nodes/${encodeURIComponent(args.parcelNodeId)}/${ENGINE_SEGMENT[args.kind]}`;
  // set from the refresh reply; every later status and download names it so they read the with-building job
  let footprintKey: string | undefined;
  const footprintQuery = (lead: "?" | "&") => (footprintKey ? `${lead}footprint=${encodeURIComponent(footprintKey)}` : "");
  const downloadPath = () => `${base}/download?format=${encodeURIComponent(spec.upstream)}${footprintQuery("&")}`;
  const left = () => Math.max(1_000, started + TOTAL_BUDGET_MS - now());

  // set when the engine says the finished file is no longer there
  let fileGone = false;
  const download = async (timeoutMs: number): Promise<ToolResult> => {
    const path = downloadPath();
    const got = await engine.file(path, timeoutMs);
    if (!got.ok) {
      // the server's log only: the customer gets the plain cause
      console.warn(`[export] ${args.kind} download refused for ${args.parcelNodeId}: ${got.text.slice(0, 400)}`);
      // The job is still being drawn: a declared wait, not a failure.
      if (got.status === 404 && got.body.error === "export_in_progress") return exportInProgress(args.kind, got.body.state, got.body.pollAfterMs);
      fileGone = got.status === 404 || got.status === 410;
      return exportFailedResult(args.kind, "download_failed");
    }
    return withLinkedHash(fileOrFailure(args.kind, spec, args.parcelNodeId, downloadData(spec, path, got), footprintKey));
  };
  // a file that came as a link only is read once here for its fingerprint
  const withLinkedHash = async (result: ToolResult): Promise<ToolResult> => {
    if (result.isError) return result;
    const first = result.content[0] as { type: "text"; text: string };
    const body = rec(JSON.parse(first.text));
    const dl = rec(body.download);
    if (dl.expectedSha256 || typeof dl.url !== "string" || !spec.linkKind) return result;
    const hash = await (deps.hashLinked
      ? deps.hashLinked(spec, args.parcelNodeId, footprintKey)
      : hashFromEngine(config, fetchImpl, spec, args.parcelNodeId, footprintKey));
    if (!hash) return result;
    return { ...result, content: [{ type: "text", text: JSON.stringify({ ...body, download: { ...dl, expectedSha256: hash } }) }] };
  };

  if (args.kind === "terrain") {
    // ---- stored file first: the engine keeps the last set, and reading it takes seconds where drawing it can take minutes
    const read = await engine.json("GET", base, { timeoutMs: Math.min(ACK_TIMEOUT_MS, left()) });
    const stored = read.ok ? storedTerrainFile(read.body, spec.upstream) : null;
    const key = `${config.baseUrl}|${args.parcelNodeId}`;
    if (stored && now() - stored.generatedAtMs <= TERRAIN_REUSE_WINDOW_MS) {
      const served = await download(Math.min(DOWNLOAD_TIMEOUT_MS, left()));
      // listed but no longer downloadable (bytes gone): draw it again
      if (!served.isError) return served;
    }
    // ---- draw it: one build per lot, joined by every ask while it runs
    let build = terrainBuilds.get(key);
    if (!build) {
      const failed = terrainBuildFailures.get(key);
      terrainBuildFailures.delete(key);
      // the last build failed after its caller was told to wait: say so once, the ask after this one draws again
      if (failed && now() - failed.at <= TERRAIN_FAILURE_HOLD_MS) {
        return stored ? download(Math.min(DOWNLOAD_TIMEOUT_MS, left())) : exportFailedResult(args.kind, failed.reason);
      }
      build = engine.json("POST", `${base}/refresh`, { body: {}, timeoutMs: TERRAIN_BUILD_TIMEOUT_MS }).finally(() => terrainBuilds.delete(key));
      terrainBuilds.set(key, build);
    }
    const refreshed = await within(build, Math.max(0, Math.min(started + POLL_BUDGET_MS - now(), left())));
    if (!refreshed) {
      void build.then((late) => {
        if (late.ok) return;
        console.warn(`[export] terrain refresh failed late for ${args.parcelNodeId}: ${late.text.slice(0, 400)}`);
        terrainBuildFailures.set(key, { at: now(), reason: terrainFailureReason(late.text) });
        // with a stored file the next ask still gets one, so the charge stands
        if (!stored) deps.onLateFailure?.();
        if (terrainBuildFailures.size > 500) terrainBuildFailures.delete(terrainBuildFailures.keys().next().value!);
      });
      return exportInProgress(args.kind, "running", TERRAIN_POLL_AFTER_MS);
    }
    if (!refreshed.ok) {
      // the server's log only: the customer gets the plain cause
      console.warn(`[export] terrain refresh refused for ${args.parcelNodeId}: ${refreshed.text.slice(0, 400)}`);
      // an older drawing of this lot beats no file
      if (stored) return download(Math.min(DOWNLOAD_TIMEOUT_MS, left()));
      return exportFailedResult(args.kind, terrainFailureReason(refreshed.text));
    }
    return download(Math.min(DOWNLOAD_TIMEOUT_MS, left()));
  }

  // ---- site plan: status first, refresh only when there is nothing recent to serve
  const statusOf = async (): Promise<Record<string, unknown> | null> => {
    const st = await engine.json("GET", `${base}${footprintQuery("?")}`, { timeoutMs: Math.min(ACK_TIMEOUT_MS, left()) });
    return st.ok ? upstreamData(st.body) : null;
  };
  // when a ready job was drawn, if it is one and says so
  const readyAt = (st: Record<string, unknown>): string | null => {
    if (st.state !== "ready") return null;
    const at = typeof st.completedAt === "string" ? st.completedAt : typeof st.generatedAt === "string" ? st.generatedAt : null;
    return at && Number.isFinite(Date.parse(at)) ? at : null;
  };
  // With a building there is nothing plain to read or reuse: refresh with it first, then follow its footprintKey.
  let st = building ? null : await statusOf();
  const drawnAt = st ? readyAt(st) : null;
  let redraw = false;
  if (drawnAt && now() - Date.parse(drawnAt) <= readyWindowMs(args.newRunPaid)) {
    const served = await download(Math.min(DOWNLOAD_TIMEOUT_MS, left()));
    // An OLDER plan whose file is gone is drawn again (before the 30-day reuse it would have been redrawn anyway).
    redraw = served.isError === true && fileGone && now() - Date.parse(drawnAt) > NEW_RUN_READY_WINDOW_MS;
    if (!redraw) {
      const first = served.content[0];
      if (args.newRunPaid || served.isError || first?.type !== "text") return served;
      const body = rec(JSON.parse(first.text));
      if (body.status !== "ok") return served;
      return { ...served, content: [{ type: "text", text: JSON.stringify({ ...body, studyRun: reusedStudyRun(drawnAt) }) }] };
    }
    st = null;
  }
  if (building || redraw || !st || !(st.state === "queued" || st.state === "running")) {
    const refreshed = await engine.json("POST", `${base}/refresh`, {
      body: building ? { proposedFootprint: { ring: building.ring, label: building.label } } : {},
      timeoutMs: Math.min(ACK_TIMEOUT_MS, left()),
    });
    if (!refreshed.ok) return exportFailedResult(args.kind, refreshed.status === null ? "service_unreachable" : "refresh_refused");
    st = upstreamData(refreshed.body);
    if (building) {
      const key = st.footprintKey;
      if (typeof key !== "string" || !/^[0-9a-f]{16}$/.test(key)) return exportFailedResult(args.kind, "refresh_refused");
      footprintKey = key;
    }
  }
  const pollUntil = started + Math.min(POLL_BUDGET_MS, TOTAL_BUDGET_MS);
  for (;;) {
    if (st && st.state === "ready") return download(Math.min(DOWNLOAD_TIMEOUT_MS, left()));
    if (st && st.state === "failed") return exportFailedResult(args.kind, "drawing_failed");
    const remaining = pollUntil - now();
    if (remaining <= 0) return exportInProgress(args.kind, st?.state, st?.pollAfterMs);
    const wait = typeof st?.pollAfterMs === "number" && Number.isFinite(st.pollAfterMs) ? st.pollAfterMs : POLL_MIN_INTERVAL_MS;
    await sleep(Math.max(0, Math.min(POLL_MAX_INTERVAL_MS, Math.max(POLL_MIN_INTERVAL_MS, wait), remaining)));
    const next = await statusOf();
    // a status read that fails mid-wait is not the job failing: keep the last known state and try again
    if (next) st = next;
  }
}

/** Terrain builds under way and builds that failed unheard, per engine and lot. In memory: the stored file is the lasting record. */
const terrainBuilds = new Map<string, Promise<EngineReply>>();
const terrainBuildFailures = new Map<string, { at: number; reason: ExportFailure }>();

/** The drawn file of one format in the engine's stored terrain set, and when it was drawn (0 when the set does not say). */
function storedTerrainFile(body: Record<string, unknown>, format: string): { generatedAtMs: number } | null {
  const artifact = rec(rec(upstreamData(body).artifacts)[format]);
  if (typeof artifact.ref !== "string" || artifact.deferred) return null;
  const at = typeof artifact.generatedAt === "string" ? Date.parse(artifact.generatedAt) : NaN;
  return { generatedAtMs: Number.isFinite(at) ? at : 0 };
}

/** The promise's value, or null when it is still running after `ms`. */
function within<T>(run: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    run.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

/** Terrain refused: say which of a few plain causes, never the upstream text (hosts, keys, status lines). */
function terrainFailureReason(text: string): ExportFailure {
  if (/timed out|timeout|cold-start/i.test(text)) return "timed_out";
  if (/unreachable/i.test(text)) return "service_unreachable";
  if (/no (elevation|dem)|outside|coverage|3dep/i.test(text)) return "no_elevation_data";
  return "refresh_refused";
}

const KIND_NAMES: Record<ExportKind, string> = {
  flood: "Flood and Drainage study",
  terrain: "Terrain export",
  feasibility: "Feasibility study",
  siteplan: "Site plan",
  sitecontext: "Site context",
};

export type ExportFailure =
  | "service_unreachable"
  | "refresh_refused"
  | "timed_out"
  | "no_elevation_data"
  | "drawing_failed"
  | "download_failed"
  | "too_large"
  | "no_file";

const FAILURE_WORDS: Record<ExportFailure, string> = {
  service_unreachable: "the drawing service could not be reached",
  refresh_refused: "the drawing service refused the request",
  timed_out: "the drawing took too long",
  no_elevation_data: "there is no elevation data for this property",
  drawing_failed: "the drawing failed",
  download_failed: "the finished file could not be fetched",
  too_large: "the file is too large to send in this chat and download links are not available just now",
  no_file: "no file came back",
};

/** A plain, declared failure that says why. Upstream bodies, hosts and status text never reach the customer. Not charged. */
export function exportFailedResult(kind: ExportKind, why?: ExportFailure): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "error",
          tool: "export_instrument",
          kind,
          reason: "export_failed",
          ...(why ? { cause: why } : {}),
          message: why
            ? `The ${KIND_NAMES[kind]} could not be produced: ${FAILURE_WORDS[why]}. Nothing was charged. Try again in a minute.`
            : `The ${KIND_NAMES[kind]} could not be produced just now. Try again in a minute.`,
        }),
      },
    ],
    isError: true,
  };
}

/** Still being drawn: not an error. Asking again with the same parcel returns the file and is not charged again. */
export function exportInProgress(kind: ExportKind, state: unknown, pollAfterMs: unknown): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "in_progress",
          tool: "export_instrument",
          kind,
          state: state === "queued" ? "queued" : "running",
          pollAfterMs: typeof pollAfterMs === "number" && Number.isFinite(pollAfterMs) ? pollAfterMs : 15_000,
          message: `The ${KIND_NAMES[kind]} is being prepared. Ask for it again with the same parcelNodeId in a minute and the finished file will be returned; asking again does not charge again.`,
        }),
      },
    ],
    isError: false,
  };
}

/**
 * The file, or a declared failure when there is none: "ok" never goes out with an empty download.
 * Bytes inline (up to 256 KiB upstream) give size and sha256. A file past that cap comes as a ref only and can be handed over
 * as a link alone. With links configured the link goes out for every file (agent contexts handle a link far better than
 * base64, and CAD files are never small); the bytes are inline only when links are not configured.
 */
function fileOrFailure(kind: UpstreamExportKind, spec: FormatSpec, parcelNodeId: string, data: Record<string, unknown>, footprintKey?: string): ToolResult {
  const shaped = shapeExportSuccess(kind, parcelNodeId, data);
  const dl = rec(shaped.download);
  const nested = rec(upstreamData(data).download);
  const refOnly = typeof nested.ref === "string" || typeof nested.downloadPath === "string";
  const link = spec.linkKind ? mintFileLink(spec.linkKind, parcelNodeId, undefined, footprintKey) : null;
  if (typeof dl.base64 === "string") {
    const bytes = Buffer.from(dl.base64, "base64");
    if (bytes.length === 0) return exportFailedResult(kind, "no_file");
    dl.byteCount = bytes.length;
    dl.sha256 = createHash("sha256").update(bytes).digest("hex");
    if (link) {
      dl.expectedSha256 = dl.sha256;
      delete dl.base64;
      dl.url = link.url;
      dl.expiresAt = link.expiresAt;
    }
  } else if (typeof dl.url !== "string") {
    if (!refOnly) return exportFailedResult(kind, "no_file");
    if (!link) return exportFailedResult(kind, "too_large");
    dl.url = link.url;
    dl.expiresAt = link.expiresAt;
    const size = typeof nested.byteCount === "number" ? nested.byteCount : undefined;
    if (size !== undefined && Number.isFinite(size) && size > 0) dl.byteCount = size;
  }
  dl.format = typeof dl.format === "string" ? dl.format : spec.upstream;
  // ours, never upstream's: an importer matches the media type exactly and octet-stream is not one
  dl.contentType = spec.contentType;
  dl.fileName = exportFileName(spec, parcelNodeId);
  return { content: [{ type: "text", text: JSON.stringify({ ...shaped, requestedFormat: spec.word, download: dl }) }], isError: false };
}

/** Customer words for a stored format name. */
function customerFormat(format: string): string {
  return format.replace(/dossier/gi, "report");
}

function scrub(value: string): string {
  return value.replace(/dossier/gi, "report");
}

const SCALAR_KEYS = ["base64", "url", "expiresAt", "generatedAt", "exportId", "byteCount"] as const;

/**
 * Whitelist what an export success returns: the file (base64 or link), its type,
 * size and time, and nothing else. Unknown upstream fields (hosts, ids, retired
 * names, internal notes) are dropped, and the retired name is scrubbed from what
 * is kept.
 */
export function shapeExportSuccess(kind: ExportKind, parcelNodeId: string, data: unknown): Record<string, unknown> {
  const top = upstreamData(data);
  const nested = rec(top.download);
  const pick = (key: string, alt?: string): unknown => nested[key] ?? nested[alt ?? ""] ?? top[key] ?? top[alt ?? ""];
  const download: Record<string, unknown> = {};
  for (const key of SCALAR_KEYS) {
    const snake = key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
    const v = pick(key, snake);
    if (typeof v === "string" || typeof v === "number") download[key] = typeof v === "string" ? scrub(v) : v;
  }
  const contentType = pick("contentType", "content_type");
  if (typeof contentType === "string") download.contentType = contentType;
  const format = pick("format");
  if (typeof format === "string") download.format = customerFormat(format);
  return { status: "ok", tool: "export_instrument", kind, parcelNodeId, download };
}
