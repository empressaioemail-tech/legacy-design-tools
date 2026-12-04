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

/**
 * The kinds export_instrument lists to a customer, in the word list's names
 * (Words C3): X-ray, Flood and Drainage, Terrain, Feasibility, Site plan.
 */
export const LISTED_EXPORT_KINDS = [
  "xray",
  "flood",
  "terrain",
  "feasibility",
  "siteplan",
] as const;
export type ExportKind = (typeof LISTED_EXPORT_KINDS)[number];

/**
 * Retired names that are accepted forever but never listed in a schema, a
 * description or a card (Words C6). "dossier" is the X-ray's old name and
 * old chats and saved prompts still send it; it behaves exactly like "xray".
 * Nothing else is an alias: any other unknown kind is refused.
 */
const HIDDEN_KIND_ALIASES: Record<string, ExportKind> = {
  dossier: "xray",
};

/** Maps any accepted spelling of a kind to the one it behaves as. Null when unknown. */
export function normalizeExportKind(raw: unknown): ExportKind | null {
  if (typeof raw !== "string") return null;
  if ((LISTED_EXPORT_KINDS as readonly string[]).includes(raw)) return raw as ExportKind;
  return HIDDEN_KIND_ALIASES[raw] ?? null;
}

/** Kinds served by the hauska-mcp-server two-hop contract (the rest call the engine directly). */
export type UpstreamExportKind = Extract<ExportKind, "siteplan" | "terrain" | "xray">;

/** Maps a connector `kind` to the upstream tool-name segment (snake_case). */
const UPSTREAM_EXPORT_KIND_SEGMENT: Record<UpstreamExportKind, string> = {
  siteplan: "site_plan",
  terrain: "terrain",
  xray: "dossier",
};

/**
 * Live-measured 2026-09-04 against the real server: `download_parcel_site_
 * plan_export` rejects a call with no `format` (MCP error -32602, "Required"
 * at path ["format"]) — refresh succeeded without it, only download failed.
 * The connector's export_instrument tool takes no format argument at all
 * (a calling agent has no way to discover the upstream format enum), so we
 * default per kind exactly the way hauska-map's own proven BFF does
 * (apps/property-explorer/api/pe-site-plan-export.ts:
 * `parseSitePlanFormat(body?.format) ?? 'pdf-site-plan'`; pe-terrain-
 * export.ts: `?? 'glb'`; dossier's refresh hardcodes 'pdf-dossier').
 *
 * `includeOnDownload` mirrors an upstream asymmetry, not a guess: site plan
 * and terrain each have several possible artifact formats, so their
 * download tools require `format` to disambiguate which one to fetch (the
 * same value used at refresh). Dossier has exactly one shape, and
 * hauska-map's own dossier download call
 * (`callMcpTool('download_parcel_dossier_export', { parcel_node_id })`)
 * omits `format` entirely — so we do too, rather than sending a field nothing
 * downstream has verified is accepted there.
 */
const UPSTREAM_EXPORT_FORMAT: Record<
  UpstreamExportKind,
  { value: string; includeOnDownload: boolean }
> = {
  siteplan: { value: "pdf-site-plan", includeOnDownload: true },
  terrain: { value: "glb", includeOnDownload: true },
  xray: { value: "pdf-dossier", includeOnDownload: false },
};

export type ExportInstrumentArgs = {
  parcelNodeId: string;
  kind: UpstreamExportKind;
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
};

/**
 * Real two-hop export: refresh (generates the artifact upstream, one SDK
 * meter charged here) then download (fetches the bytes; not separately
 * metered — mirrors hauska-map's already-live BFF, e.g.
 * apps/property-explorer/api/pe-terrain-export.ts, "One SDK meter is
 * consumed at refresh, not here"). No poll/retry loop: the proven
 * reference implementation treats refresh as synchronous, not an async job
 * to poll — see the same file. Both hops always run; we do not attempt to
 * detect an inline artifact on the refresh response and skip the download,
 * since download costs nothing extra and guessing at an inline-payload
 * shape we have not verified live risks silently dropping the artifact.
 */
export async function executeExportInstrument(
  args: ExportInstrumentArgs,
  deps: ExportInstrumentDeps = {},
): Promise<ToolResult> {
  const loadConfig = deps.loadConfig ?? loadHauskaMcpConfig;
  const probeHealth = deps.probeHealth ?? probeHauskaMcpHealth;
  const callTool = deps.callTool ?? callHauskaMcpTool;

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
  const format = UPSTREAM_EXPORT_FORMAT[args.kind];
  const baseArgs: Record<string, unknown> = { parcel_node_id: args.parcelNodeId };
  const refreshArgs: Record<string, unknown> = { ...baseArgs, format: format.value };
  const downloadArgs: Record<string, unknown> = format.includeOnDownload
    ? { ...baseArgs, format: format.value }
    : baseArgs;

  let refreshed: HauskaMcpToolResult;
  try {
    refreshed = await callTool(
      config,
      `refresh_parcel_${upstreamKind}_export`,
      refreshArgs,
    );
  } catch (err) {
    return upstreamThrewResult(err, args.kind);
  }
  if (refreshed.isError) {
    return exportFailedResult(args.kind);
  }

  let downloaded: HauskaMcpToolResult;
  try {
    downloaded = await callTool(
      config,
      `download_parcel_${upstreamKind}_export`,
      downloadArgs,
    );
  } catch (err) {
    return upstreamThrewResult(err, args.kind);
  }
  if (downloaded.isError) return exportFailedResult(args.kind);
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(shapeExportSuccess(args.kind, args.parcelNodeId, downloaded.data)),
      },
    ],
    isError: false,
  };
}

const KIND_NAMES: Record<ExportKind, string> = {
  xray: "X-ray",
  flood: "Flood and Drainage study",
  terrain: "Terrain export",
  feasibility: "Feasibility study",
  siteplan: "Site plan",
};

/** A plain, declared failure. Upstream bodies, hosts and status text never reach the customer. */
export function exportFailedResult(kind: ExportKind): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "error",
          tool: "export_instrument",
          kind,
          reason: "export_failed",
          message: `The ${KIND_NAMES[kind]} could not be produced just now. Try again in a minute.`,
        }),
      },
    ],
    isError: true,
  };
}

/** Customer words for a stored format name. */
function customerFormat(format: string): string {
  return format.replace(/dossier/gi, "xray");
}

function scrub(value: string): string {
  return value.replace(/dossier/gi, "xray");
}

const SCALAR_KEYS = ["base64", "url", "expiresAt", "generatedAt", "exportId", "byteCount"] as const;

/**
 * Whitelist what an export success returns: the file (base64 or link), its type,
 * size and time, and nothing else. Unknown upstream fields (hosts, ids, retired
 * names, internal notes) are dropped, and the retired name is scrubbed from what
 * is kept.
 */
export function shapeExportSuccess(kind: ExportKind, parcelNodeId: string, data: unknown): Record<string, unknown> {
  const rec = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const top = rec(data);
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

/** A thrown transport error becomes the same plain declared failure as an upstream error. */
function upstreamThrewResult(_err: unknown, kind: ExportKind): ToolResult {
  // The thrown text can carry hosts and status lines; none of it is for the customer.
  return exportFailedResult(kind);
}
