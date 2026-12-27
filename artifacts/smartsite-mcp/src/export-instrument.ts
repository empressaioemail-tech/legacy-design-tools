import { createHash } from "node:crypto";
import type { ToolResult } from "./tools-types.js";
import {
  callHauskaMcpTool,
  isHauskaMcpReachable,
  loadHauskaMcpConfig,
  probeHauskaMcpHealth,
  type HauskaDepHealth,
  type HauskaMcpConfig,
  type HauskaMcpToolResult,
} from "./hauska-client.js";
import { exportFileName, resolveExportFormat, type FormatSpec } from "./export-formats.js";
import { mintFileLink } from "./file-links.js";
import { buildEngineGateHeaders, loadEngineApiConfig } from "./engine-client.js";
import { engineStreamRoutes } from "./export-link-routes.js";
import { sha256OfBody } from "./file-hash.js";
import { checkProposedBuilding, type ProposedBuildingInput } from "./proposed-building-input.js";

/**
 * The kinds export_instrument lists to a customer, in the word list's names
 * (Words C3): Flood and Drainage, Terrain, Feasibility, Site plan.
 */
export const LISTED_EXPORT_KINDS = [
  "flood",
  "terrain",
  "feasibility",
  "siteplan",
] as const;
export type ExportKind = (typeof LISTED_EXPORT_KINDS)[number];

/** Maps any accepted spelling of a kind to the one it behaves as. Null when unknown. */
export function normalizeExportKind(raw: unknown): ExportKind | null {
  if (typeof raw !== "string") return null;
  if ((LISTED_EXPORT_KINDS as readonly string[]).includes(raw)) return raw as ExportKind;
  return null;
}

/** Kinds served by the hauska-mcp-server two-hop contract (the rest call the engine directly). */
export type UpstreamExportKind = Extract<ExportKind, "siteplan" | "terrain">;

/** Maps a connector `kind` to the upstream tool-name segment (snake_case). */
const UPSTREAM_EXPORT_KIND_SEGMENT: Record<UpstreamExportKind, string> = {
  siteplan: "site_plan",
  terrain: "terrain",
};

/**
 * Upstream format values come from export-formats.ts (customer word to upstream name). Live-measured 2026-09-04: `download_
 * parcel_site_plan_export` rejects a call with no `format` (MCP error -32602, "Required"), so every download names one; the
 * default per kind matches hauska-map's own BFF (pdf-site-plan, glb). Site plan refresh takes no format: one job builds the
 * pdf, dxf and ifc together. Terrain refresh builds the one format it is given, synchronously.
 */

export type ExportInstrumentArgs = {
  parcelNodeId: string;
  kind: UpstreamExportKind;
  /** The customer's word for the format (pdf, dxf, ifc, glb, dxf-contour, dxf-surface; terrain pdf is the contour sheet). Absent means the kind's default. */
  format?: string;
  /**
   * Site plan only: the building the person placed on their lot. When present the job is always refreshed with it (a plain
   * ready job is never reused) and the footprintKey the refresh returns rides on every status and download call.
   * Terrain ignores it (it has no building layer); the tool layer refuses it for terrain before any charge.
   */
  proposedBuilding?: ProposedBuildingInput;
};

/** Canonical export-degraded fixture when the export service is down. */
export type ExportHauskaDegradedPayload = {
  status: "degraded";
  tool: "export_instrument";
  reason: "export_unavailable";
  dependency: "export-service";
  message: string;
  exportService: Pick<HauskaDepHealth, "state">;
};

export function buildExportHauskaDegradedPayload(
  hauska: HauskaDepHealth,
): ExportHauskaDegradedPayload {
  return {
    status: "degraded",
    tool: "export_instrument",
    reason: "export_unavailable",
    dependency: "export-service",
    message:
      "PDF export is temporarily unavailable. Everything else still works. Try again in a minute.",
    // The probe's detail names internal hosts and env vars, so it stays out of what a model repeats.
    exportService: { state: hauska.state },
  };
}

export function exportHauskaDegradedResult(hauska: HauskaDepHealth): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(buildExportHauskaDegradedPayload(hauska)),
      },
    ],
    isError: true,
  };
}

export type ExportInstrumentDeps = {
  loadConfig?: () => HauskaMcpConfig | null;
  probeHealth?: (config: HauskaMcpConfig | null) => Promise<HauskaDepHealth>;
  /** Calls one upstream Hauska MCP tool. Defaults to a real MCP round-trip. */
  callTool?: (
    config: HauskaMcpConfig,
    name: string,
    args: Record<string, unknown>,
  ) => Promise<HauskaMcpToolResult>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** SHA-256 of a linked file whose bytes did not come inline; null when it cannot be read. */
  hashLinked?: (spec: FormatSpec, parcelNodeId: string, footprintKey?: string) => Promise<string | null>;
};

/** Reads the file from the same engine route the download link streams. */
async function hashFromEngine(spec: FormatSpec, parcelNodeId: string, footprintKey?: string): Promise<string | null> {
  const config = loadEngineApiConfig();
  const route = engineStreamRoutes().find((r) => r.kind === spec.linkKind);
  if (!config || !route) return null;
  try {
    const res = await fetch(`${config.baseUrl}${route.enginePath(parcelNodeId, footprintKey)}`, {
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
 * Whole-call wall time: every poll and sleep is capped at what is left, so the call ends well inside a host's tool
 * timeout and answers "being prepared" when the file is not done (same budget as flood-drainage-export.ts).
 */
const TOTAL_BUDGET_MS = 40_000;
/** Part of the total spent waiting on the site plan job before it answers "being prepared". */
const POLL_BUDGET_MS = 25_000;
const POLL_MIN_INTERVAL_MS = 2_000;
const POLL_MAX_INTERVAL_MS = 6_000;
/** A ready site plan finished within this window is the one this caller asked for and is served as is (F23). */
const READY_REUSE_WINDOW_MS = 15 * 60_000;

/**
 * Every upstream tool answers a read envelope: { data, atoms, readContract, meta }. The fields live under data.
 * (Bug 2026-12-13, parcel 48053:22871: the file was read from the envelope's top level, so a finished site plan came
 * back as status ok with download {} and was charged.)
 */
export function upstreamData(raw: unknown): Record<string, unknown> {
  const top = rec(raw);
  const inner = rec(top.data);
  return Object.keys(inner).length > 0 ? inner : top;
}

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * Site plan: refresh only starts a job upstream (P-240), so the file is fetched once check_..._status says ready.
 * A ready, recent job is reused without a new refresh. Terrain: refresh builds it synchronously and, given a format,
 * carries the file inline. Either way the answer is the file, "being prepared" (not an error; asking again in the
 * charge window is free and returns it), or a declared failure (given back by the charge wrapper). Never "ok" without a file.
 */
export async function executeExportInstrument(
  args: ExportInstrumentArgs,
  deps: ExportInstrumentDeps = {},
): Promise<ToolResult> {
  const loadConfig = deps.loadConfig ?? loadHauskaMcpConfig;
  const probeHealth = deps.probeHealth ?? probeHauskaMcpHealth;
  const callTool = deps.callTool ?? callHauskaMcpTool;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const started = now();

  const config = loadConfig();
  const hauskaHealth = await probeHealth(config);
  if (!isHauskaMcpReachable(hauskaHealth)) {
    return exportHauskaDegradedResult(hauskaHealth);
  }
  if (!config) {
    return exportHauskaDegradedResult({
      state: "skipped",
      latency_ms: null,
      detail: "HAUSKA_MCP_BASE_URL not configured",
    });
  }

  const upstreamKind = UPSTREAM_EXPORT_KIND_SEGMENT[args.kind];
  const resolved = resolveExportFormat(args.kind, args.format);
  // the caller refuses an unknown format before the charge; this keeps direct callers safe too
  if (!resolved.ok) return resolved.result;
  const spec = resolved.spec;
  const baseArgs: Record<string, unknown> = { parcel_node_id: args.parcelNodeId };
  // Only a site plan draws a building; terrain ignores one. A building that fails the check is refused, never half-sent.
  let building: ProposedBuildingInput | null = null;
  if (args.kind === "siteplan" && args.proposedBuilding !== undefined) {
    const checked = checkProposedBuilding(args.proposedBuilding);
    if (!checked.ok) return exportFailedResult(args.kind, "refresh_refused");
    building = checked.value;
  }
  // set from the refresh reply; every later status and download names it so they read the with-building job
  let footprintKey: string | undefined;
  const scoped = (a: Record<string, unknown>): Record<string, unknown> => (footprintKey ? { ...a, footprint_key: footprintKey } : a);
  const call = async (name: string, a: Record<string, unknown>): Promise<HauskaMcpToolResult | "threw"> => {
    try {
      return await callTool(config, name, a);
    } catch (e) {
      console.warn(`[export] ${name} threw for ${args.parcelNodeId}: ${e instanceof Error ? e.message.slice(0, 300) : "unknown"}`);
      return "threw";
    }
  };
  const download = async (): Promise<ToolResult> => {
    const got = await call(`download_parcel_${upstreamKind}_export`, scoped({ ...baseArgs, format: spec.upstream }));
    if (got === "threw" || got.isError) return exportFailedResult(args.kind, "download_failed");
    const d = upstreamData(got.data);
    if (d.state === "queued" || d.state === "running") return exportInProgress(args.kind, d.state, d.pollAfterMs);
    return withLinkedHash(fileOrFailure(args.kind, spec, args.parcelNodeId, d, footprintKey));
  };
  // a file that came as a link only is read once here for its fingerprint
  const withLinkedHash = async (result: ToolResult): Promise<ToolResult> => {
    if (result.isError) return result;
    const first = result.content[0] as { type: "text"; text: string };
    const body = rec(JSON.parse(first.text));
    const dl = rec(body.download);
    if (dl.expectedSha256 || typeof dl.url !== "string" || !spec.linkKind) return result;
    const hash = await (deps.hashLinked ?? hashFromEngine)(spec, args.parcelNodeId, footprintKey);
    if (!hash) return result;
    return { ...result, content: [{ type: "text", text: JSON.stringify({ ...body, download: { ...dl, expectedSha256: hash } }) }] };
  };

  if (args.kind === "terrain") {
    const refreshed = await call(`refresh_parcel_${upstreamKind}_export`, { ...baseArgs, format: spec.upstream });
    if (refreshed === "threw") return exportFailedResult(args.kind, "service_unreachable");
    if (refreshed.isError) {
      // the server's log only: the customer gets the plain cause
      console.warn(`[export] terrain refresh refused for ${args.parcelNodeId}: ${JSON.stringify(refreshed.data ?? "").slice(0, 400)}`);
      return exportFailedResult(args.kind, terrainFailureReason(refreshed.data));
    }
    const d = upstreamData(refreshed.data);
    // the file (or, past the inline cap, its ref and download path) came with the refresh: no second hop
    const dl = rec(d.download);
    if (dl.base64 || dl.url || dl.ref || dl.downloadPath) return withLinkedHash(fileOrFailure(args.kind, spec, args.parcelNodeId, d));
    return download();
  }

  // ---- site plan: status first, refresh only when there is nothing recent to serve
  const statusOf = async (): Promise<Record<string, unknown> | null> => {
    const st = await call(`check_parcel_${upstreamKind}_export_status`, scoped(baseArgs));
    return st === "threw" || st.isError ? null : upstreamData(st.data);
  };
  const freshReady = (st: Record<string, unknown>) => {
    if (st.state !== "ready") return false;
    const at = typeof st.completedAt === "string" ? Date.parse(st.completedAt) : typeof st.generatedAt === "string" ? Date.parse(st.generatedAt) : NaN;
    return Number.isFinite(at) && now() - at <= READY_REUSE_WINDOW_MS;
  };
  // With a building there is nothing plain to read or reuse: refresh with it first, then follow its footprintKey.
  let st = building ? null : await statusOf();
  if (st && freshReady(st)) return download();
  if (building || !st || !(st.state === "queued" || st.state === "running")) {
    const refreshed = await call(
      `refresh_parcel_${upstreamKind}_export`,
      building ? { ...baseArgs, proposed_footprint: { ring: building.ring, label: building.label } } : baseArgs,
    );
    if (refreshed === "threw") return exportFailedResult(args.kind, "service_unreachable");
    if (refreshed.isError) return exportFailedResult(args.kind, "refresh_refused");
    st = upstreamData(refreshed.data);
    if (building) {
      const key = st.footprintKey;
      if (typeof key !== "string" || !/^[0-9a-f]{16}$/.test(key)) return exportFailedResult(args.kind, "refresh_refused");
      footprintKey = key;
    }
  }
  const pollUntil = started + Math.min(POLL_BUDGET_MS, TOTAL_BUDGET_MS);
  for (;;) {
    if (st && st.state === "ready") return download();
    if (st && st.state === "failed") return exportFailedResult(args.kind, "drawing_failed");
    const left = pollUntil - now();
    if (left <= 0) return exportInProgress(args.kind, st?.state, st?.pollAfterMs);
    const wait = typeof st?.pollAfterMs === "number" && Number.isFinite(st.pollAfterMs) ? st.pollAfterMs : POLL_MIN_INTERVAL_MS;
    await sleep(Math.max(0, Math.min(POLL_MAX_INTERVAL_MS, Math.max(POLL_MIN_INTERVAL_MS, wait), left)));
    const next = await statusOf();
    // a status read that fails mid-wait is not the job failing: keep the last known state and try again
    if (next) st = next;
  }
}

/** Terrain refused: say which of a few plain causes, never the upstream text (hosts, keys, status lines). */
function terrainFailureReason(data: unknown): ExportFailure {
  const text = typeof rec(data).raw === "string" ? String(rec(data).raw) : JSON.stringify(data ?? "");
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
