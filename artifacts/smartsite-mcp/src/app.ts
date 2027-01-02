import express, { type Express } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { Readable } from "node:stream";

import { buildEngineGateHeaders, loadEngineApiConfig } from "./engine-client.js";
import { FEASIBILITY_PACKAGE_ID } from "./feasibility-export.js";
import { buildFloodZonesGeoJson, FLOOD_DRAINAGE_CREDENTIAL_ID, FLOOD_DRAINAGE_CSV_FORMAT, FLOOD_DRAINAGE_FORMAT, FLOOD_DRAINAGE_PACKAGE_ID, readFloodStudy } from "./flood-drainage-export.js";
import { engineStreamRoutes, siteContextRoutes, siteFactsRoutes } from "./export-link-routes.js";
import { verifyFileLink } from "./file-links.js";
import { sha256Hex } from "./file-hash.js";
import { mountHauskaKeys, type HauskaKeysOptions } from "./hauska-keys/index.js";
import { registerTileProxy } from "./tile-proxy.js";
import { SMARTSITE_INSTRUCTIONS, SMARTSITE_INSTRUCTIONS_ONE_CARD } from "./voice.js";

import {
  buildMcpAuthMiddleware,
  isAuthConfigured,
  loadAuthConfig,
  type AuthConfig,
} from "./auth.js";
import {
  SERVER_ICONS,
  SERVER_NAME,
  SERVER_VERSION,
  SERVER_WEBSITE_URL,
} from "./constants.js";
import {
  buildDependenciesHealthReport,
  buildHealthReport,
  renderLlmsTxt,
} from "./health.js";
import {
  authkitIssuer,
  mcpResourceUrl,
  oauthProtectedResourceMetadata,
} from "./oauth-metadata.js";
import { registerRegistryAuth } from "./registry-auth.js";
import { registerTools } from "./tools.js";
import { cardHostEnabled, propertyCardV2Autostart, propertyCardV2Enabled } from "./property-card-v2/flags.js";
import { registerCardKeyTools } from "./card-host/key-tools.js";
import { liveCardHostDeps, liveCardKeyToolDeps } from "./card-host/live-deps.js";
import { registerCardHost, type CardHostDeps } from "./card-host/routes.js";
import { liveBackend, liveResourceMeta, planCardPayload } from "./property-card-v2/live.js";
import { PROPERTY_CARD_V2_INSTRUCTIONS, registerPropertyCardV2 } from "./property-card-v2/register.js";
import {
  recordMapRenderCardReport,
  snapshotMapRenderMetrics,
} from "./render-metrics.js";
import {
  requireSeatMetricsKey,
  requireSeatMetricsOrReportToken,
} from "./seat-metrics-auth.js";

/**
 * The Implementation every /mcp session announces on initialize. Exported so a
 * test can read it through a real client's initialize result, which is what a
 * host paints on the connector card (P-91 QA 2026-08-30: the card showed a
 * fallback icon because this carried no icons).
 */
export function serverImplementation(): {
  name: string;
  version: string;
  websiteUrl: string;
  icons: Array<{ src: string; mimeType: string; sizes: string[] }>;
} {
  return {
    name: SERVER_NAME,
    version: SERVER_VERSION,
    websiteUrl: SERVER_WEBSITE_URL,
    icons: SERVER_ICONS.map((icon) => ({ ...icon, sizes: [...icon.sizes] })),
  };
}

/** One session's server. The property card v2 is added only when its flag is on. */
export function buildSmartsiteMcpServer(): McpServer {
  const cardV2 = propertyCardV2Enabled();
  const mcpServer = new McpServer(serverImplementation(), {
    instructions: cardV2 ? SMARTSITE_INSTRUCTIONS_ONE_CARD + PROPERTY_CARD_V2_INSTRUCTIONS : SMARTSITE_INSTRUCTIONS,
  });
  registerTools(mcpServer, cardV2 ? { planCardPayload } : {});
  if (cardV2) {
    registerPropertyCardV2(mcpServer, liveBackend(), { resourceMeta: liveResourceMeta(), autoStart: propertyCardV2Autostart() });
  }
  if (cardHostEnabled()) registerCardKeyTools(mcpServer, liveCardKeyToolDeps());
  return mcpServer;
}

async function buildPerRequestMcp(): Promise<{
  transport: StreamableHTTPServerTransport;
  close: () => Promise<void>;
}> {
  const mcpServer = buildSmartsiteMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await mcpServer.connect(transport);
  return {
    transport,
    close: async () => {
      await transport.close();
      await mcpServer.close();
    },
  };
}

const PROBE_MAX_PER_MINUTE = 120;
const PROBE_KEYS = [
  "v",
  "kind",
  "tool",
  "hasContent",
  "contentTypes",
  "firstTextIsJson",
  "hasStructured",
  "structuredKeyCount",
  "hasMeta",
  "hasOpenai",
  "openaiHasToolOutput",
  "messagesSeen",
] as const;
/** v2 adds the structuredContent key NAMES (our own schema words, never values) and what the JSON text part parses to. */
const PROBE_V2_KEYS = [...PROBE_KEYS, "structuredKeys", "textKind"] as const;
const PROBE_CONTENT_TYPES = ["text", "resource", "resource_link", "image"];

type MapRenderProbe = {
  v: 1 | 2;
  kind: "empty" | "unreadable";
  tool: string | null;
  hasContent: boolean;
  contentTypes: string[];
  firstTextIsJson: boolean;
  hasStructured: boolean;
  structuredKeyCount: number;
  hasMeta: boolean;
  hasOpenai: boolean;
  openaiHasToolOutput: boolean;
  messagesSeen: number;
  structuredKeys?: string[];
  textKind?: string | null;
};

/** Strict: exactly the probe's keys, each of exactly its type. Anything else is null. */
export function parseMapRenderProbe(body: unknown): MapRenderProbe | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b);
  const want = b.v === 2 ? PROBE_V2_KEYS : PROBE_KEYS;
  if (keys.length !== want.length) return null;
  for (const k of want) if (!(k in b)) return null;
  const smallInt = (x: unknown): x is number =>
    typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 50;
  const types = b.contentTypes;
  if (
    (b.v !== 1 && b.v !== 2) ||
    (b.kind !== "empty" && b.kind !== "unreadable") ||
    !(b.tool === null || (typeof b.tool === "string" && /^[a-z_]{1,40}$/.test(b.tool))) ||
    typeof b.hasContent !== "boolean" ||
    !Array.isArray(types) ||
    types.length > 4 ||
    !types.every((t) => typeof t === "string" && PROBE_CONTENT_TYPES.includes(t)) ||
    new Set(types).size !== types.length ||
    typeof b.firstTextIsJson !== "boolean" ||
    typeof b.hasStructured !== "boolean" ||
    !smallInt(b.structuredKeyCount) ||
    typeof b.hasMeta !== "boolean" ||
    typeof b.hasOpenai !== "boolean" ||
    typeof b.openaiHasToolOutput !== "boolean" ||
    !smallInt(b.messagesSeen)
  ) {
    return null;
  }
  let v2: { structuredKeys: string[]; textKind: string | null } | null = null;
  if (b.v === 2) {
    const sk = b.structuredKeys;
    if (
      !Array.isArray(sk) ||
      sk.length > 40 ||
      !sk.every((k) => typeof k === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(k)) ||
      new Set(sk).size !== sk.length ||
      !(b.textKind === null || (typeof b.textKind === "string" && /^[a-z_-]{1,24}$/.test(b.textKind)))
    ) {
      return null;
    }
    v2 = { structuredKeys: [...(sk as string[])], textKind: b.textKind as string | null };
  }
  return {
    v: b.v as 1 | 2,
    kind: b.kind,
    tool: b.tool as string | null,
    hasContent: b.hasContent,
    contentTypes: [...(types as string[])],
    firstTextIsJson: b.firstTextIsJson,
    hasStructured: b.hasStructured,
    structuredKeyCount: b.structuredKeyCount,
    hasMeta: b.hasMeta,
    hasOpenai: b.hasOpenai,
    openaiHasToolOutput: b.openaiHasToolOutput,
    messagesSeen: b.messagesSeen,
    ...(v2 ?? {}),
  };
}

/**
 * The card posts its reports as text/plain (a CORS simple request; no preflight is answered here).
 * Parse that text as JSON into req.body. A JSON body already parsed passes through untouched.
 */
function textJsonBody(limit: string): express.RequestHandler[] {
  return [
    express.text({ type: "text/plain", limit }),
    (req, res, next) => {
      if (typeof req.body !== "string") return next();
      try {
        req.body = JSON.parse(req.body);
      } catch {
        res.status(400).json({ ok: false });
        return;
      }
      next();
    },
  ];
}

export type CreateSmartsiteMcpAppOptions = {
  authConfig?: AuthConfig;
  /** Test seam: the card host over fakes. Absent: live, and only with SMARTSITE_CARD_HOST on. */
  cardHost?: CardHostDeps;
  /** Test seam for the retired hauska-mcp-server key routes. */
  hauskaKeys?: HauskaKeysOptions;
};

export function createSmartsiteMcpApp(
  options: CreateSmartsiteMcpAppOptions = {},
): Express {
  const app = express();
  const PROBE_PATH = "/internal/map-render-probe";
  const bigJson = express.json({ limit: "4mb" });
  // The probe route carries its own 2kb parser; every other route keeps 4mb.
  app.use((req, res, next) => (req.path === PROBE_PATH ? next() : bigJson(req, res, next)));
  app.set("trust proxy", 1);

  const authConfig = options.authConfig ?? loadAuthConfig();
  const mcpAuth = buildMcpAuthMiddleware(authConfig);
  const authkit = authkitIssuer();

  // The MCP host has no page of its own. A browser or a host probing for a
  // site icon lands on the product, never on "Cannot GET /".
  app.get("/", (_req, res) => {
    res.redirect(302, SERVER_WEBSITE_URL);
  });
  app.get("/favicon.ico", (_req, res) => {
    res.redirect(302, `${SERVER_WEBSITE_URL}/favicon.ico`);
  });

  // B3/C3: signed, short-lived export download links (file-links.ts).
  // One download route per export kind; each only serves a link signed for its own kind.
  const FILE_ROUTES = [
    {
      kind: "feasibility",
      enginePath: (id: string, _variant?: string) => `/v1/property-nodes/${encodeURIComponent(id)}/feasibility-export/download`,
      packageId: FEASIBILITY_PACKAGE_ID,
      credentialId: undefined as string | undefined,
      contentType: "application/pdf",
      filename: (id: string) => `feasibility-${id}.pdf`,
    },
    {
      kind: "flood",
      enginePath: (id: string, variant?: string) =>
        `/v1/property-nodes/${encodeURIComponent(id)}/flood-drainage/download?format=${FLOOD_DRAINAGE_FORMAT}${variant ? `&scenario=${variant}` : ""}`,
      packageId: FLOOD_DRAINAGE_PACKAGE_ID,
      credentialId: FLOOD_DRAINAGE_CREDENTIAL_ID as string | undefined,
      contentType: "application/pdf",
      filename: (id: string) => `flood-and-drainage-${id}.pdf`,
    },
    {
      // The data table behind the Flood and Drainage report (every figure, its source and state).
      kind: "flood-data",
      enginePath: (id: string, variant?: string) =>
        `/v1/property-nodes/${encodeURIComponent(id)}/flood-drainage/download?format=${FLOOD_DRAINAGE_CSV_FORMAT}${variant ? `&scenario=${variant}` : ""}`,
      packageId: FLOOD_DRAINAGE_PACKAGE_ID,
      credentialId: FLOOD_DRAINAGE_CREDENTIAL_ID as string | undefined,
      contentType: "text/csv; charset=utf-8",
      filename: (id: string) => `flood-and-drainage-data-${id}.csv`,
    },
    {
      // flood-study/1 (contract 7.9): the document, and the waterSurface values file it names. Same gate package as the rest of the flood study.
      kind: "flood-study",
      enginePath: (id: string, _variant?: string, ref?: string) =>
        `/v1/property-nodes/${encodeURIComponent(id)}/flood-drainage/download?format=json-flood-study-1${ref ? `&ref=${encodeURIComponent(ref)}` : ""}`,
      packageId: FLOOD_DRAINAGE_PACKAGE_ID,
      credentialId: FLOOD_DRAINAGE_CREDENTIAL_ID as string | undefined,
      contentType: "application/json",
      filename: (id: string) => `flood-study-1-${id}.json`,
    },
    {
      kind: "flood-study-grid",
      enginePath: (id: string, _variant?: string, ref?: string) =>
        `/v1/property-nodes/${encodeURIComponent(id)}/flood-drainage/download?format=bin-flood-study-1-grid${ref ? `&ref=${encodeURIComponent(ref)}` : ""}`,
      packageId: FLOOD_DRAINAGE_PACKAGE_ID,
      credentialId: FLOOD_DRAINAGE_CREDENTIAL_ID as string | undefined,
      contentType: "application/octet-stream",
      filename: (id: string) => `flood-study-1-${id}.waterSurface.f32`,
    },
    // Site plan and terrain files, one route per format: streamed from the engine's own download route.
    ...engineStreamRoutes(),
    // site-context/1 parts (hauska-engine #698).
    ...siteContextRoutes(),
    // get_site_facts: the served site-facts/1 document.
    ...siteFactsRoutes(),
  ] as const;
  for (const route of FILE_ROUTES) {
    app.get(`/files/${route.kind}/:token`, async (req, res) => {
      const verified = verifyFileLink(route.kind, req.params.token ?? "");
      if ("refused" in verified) {
        res.status(verified.refused === "expired" ? 410 : 403).json({ error: "file_link_" + verified.refused });
        return;
      }
      // A site-context part is named by its engine store ref, which only a signed link carries; a site-facts link also carries the hash.
      if (
        (route.kind.startsWith("site-context-") && !verified.ref) ||
        (route.kind === "site-facts-document" && (!verified.ref || !verified.sha256))
      ) {
        res.status(403).json({ error: "file_link_invalid" });
        return;
      }
      const config = loadEngineApiConfig();
      if (!config) {
        res.status(503).json({ error: "engine_not_configured" });
        return;
      }
      try {
        const upstream = await fetch(`${config.baseUrl}${route.enginePath(verified.parcelNodeId, verified.variant, verified.ref)}`, {
          headers: {
            Authorization: `Bearer ${config.gateToken}`,
            // The link was minted only after the paid gate passed.
            ...buildEngineGateHeaders({ packageId: route.packageId, callerTier: "public-paid", credentialId: route.credentialId }),
          },
        });
        if (!upstream.ok || !upstream.body) {
          res.status(upstream.status === 410 ? 410 : 502).json({ error: "file_unavailable", upstreamStatus: upstream.status });
          return;
        }
        // A link handed out with a hash (flood-study/1) serves those bytes or nothing: the file is read whole and checked first.
        const checked = verified.sha256 ? Buffer.from(await upstream.arrayBuffer()) : null;
        if (checked && sha256Hex(checked) !== verified.sha256) {
          res.status(409).json({ error: "file_unavailable", message: "This file has been remade since the link was made. Ask for the export again." });
          return;
        }
        res.setHeader("Content-Type", route.contentType);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${route.filename(verified.parcelNodeId.replace(/[^0-9A-Za-z_-]/g, "_"))}"`,
        );
        if (checked) {
          res.setHeader("Content-Length", String(checked.length));
          res.end(checked);
          return;
        }
        const len = upstream.headers.get("content-length");
        if (len) res.setHeader("Content-Length", len);
        const body = Readable.fromWeb(upstream.body as never);
        // a PDF link serves a PDF or nothing: look at the first bytes before any header goes out
        if (route.contentType === "application/pdf") {
          const first = await new Promise<Buffer | null>((resolve, reject) => {
            body.once("data", (c: Buffer) => (body.pause(), resolve(Buffer.from(c))));
            body.once("end", () => resolve(null));
            body.once("error", reject);
          });
          if (!first || !"%PDF".startsWith(first.subarray(0, 4).toString("latin1"))) {
            body.destroy();
            res.removeHeader("Content-Length");
            res.removeHeader("Content-Disposition");
            res.removeHeader("Content-Type");
            res.status(502).json({ error: "file_unavailable" });
            return;
          }
          res.write(first);
        }
        body.pipe(res);
      } catch {
        res.status(502).json({ error: "file_unavailable" });
      }
    });
  }

  // Flood and Drainage zones (GeoJSON): built from the engine's study payload, not a stored file.
  app.get("/files/flood-zones/:token", async (req, res) => {
    const verified = verifyFileLink("flood-zones", req.params.token ?? "");
    if ("refused" in verified) {
      res.status(verified.refused === "expired" ? 410 : 403).json({ error: "file_link_" + verified.refused });
      return;
    }
    const config = loadEngineApiConfig();
    if (!config) {
      res.status(503).json({ error: "engine_not_configured" });
      return;
    }
    const read = await readFloodStudy(
      config,
      verified.parcelNodeId,
      {
        Authorization: `Bearer ${config.gateToken}`,
        // The link was minted only after the paid gate passed.
        ...buildEngineGateHeaders({ packageId: FLOOD_DRAINAGE_PACKAGE_ID, callerTier: "public-paid", credentialId: FLOOD_DRAINAGE_CREDENTIAL_ID }),
      },
      fetch,
      30_000,
      verified.variant,
    );
    if (!read.ok) {
      res.status(read.status === 404 || read.status === 410 ? read.status : 502).json({ error: "file_unavailable" });
      return;
    }
    res.setHeader("Content-Type", "application/geo+json");
    res.setHeader("Content-Disposition", `attachment; filename="flood-and-drainage-zones-${verified.parcelNodeId.replace(/[^0-9A-Za-z_-]/g, "_")}.geojson"`);
    // bytes, so the media type goes out as written (no charset added)
    res.send(Buffer.from(JSON.stringify(buildFloodZonesGeoJson(read.study)), "utf8"));
  });

  // The dedicated card host: public and share-key property cards (card-host/routes.ts).
  const cardHost = options.cardHost ?? (cardHostEnabled() ? liveCardHostDeps() : null);
  if (cardHost) registerCardHost(app, cardHost);

  // hauska-mcp-server retirement: /auth/whoami (tenant-key resolution for smartcity-dashboards)
  // and /admin/keys (key mint). Same api_keys table and hash; dormant (503) until
  // HAUSKA_MCP_DATABASE_URL / HAUSKA_ADMIN_BOOTSTRAP_KEY are set.
  mountHauskaKeys(app, options.hauskaKeys);

  // Round 3: aerial tiles from our own origin (the token stays on the server).
  registerTileProxy(app);

  app.get("/health", (_req, res) => {
    // Same AuthConfig object the /mcp gate was built from, so /health and
    // /mcp cannot disagree about authConfigured (P-91 deep dive 4.1 row 5).
    res.json(buildHealthReport(authConfig));
  });

  app.get("/health/dependencies", async (_req, res) => {
    res.json(await buildDependenciesHealthReport());
  });

  /** P-456b: card-reported draw counts; seat key required. */
  app.get("/internal/map-render-metrics", requireSeatMetricsKey, (_req, res) => {
    res.json({ hosts: snapshotMapRenderMetrics() });
  });

  app.post(
    "/internal/map-render-report",
    textJsonBody("16kb"),
    requireSeatMetricsOrReportToken,
    (req: express.Request, res: express.Response) => {
      const body = req.body as Record<string, unknown>;
      const outcome = body?.outcome;
      if (
        outcome !== "drawn" &&
        outcome !== "fallback" &&
        outcome !== "failed"
      ) {
        res.status(400).json({ ok: false, error: "invalid_outcome" });
        return;
      }
      const result = recordMapRenderCardReport({
        correlationId: String(body?.correlationId ?? ""),
        outcome,
        reasonCode: String(body?.reasonCode ?? ""),
        tool: body?.tool != null ? String(body.tool) : undefined,
      });
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.status(204).end();
    },
  );

  /**
   * Card no-data probe: the widget got a result with nothing drawable and
   * waited 5s. Fixed shape of enums, booleans and small ints, no auth (the
   * widget has no token when it has no result), strict validation, global rate
   * cap, one log line with only the validated fields.
   */
  const probeAccepted: number[] = [];
  app.post(PROBE_PATH, express.json({ limit: "2kb" }), textJsonBody("2kb"), (req: express.Request, res: express.Response) => {
    const probe = parseMapRenderProbe(req.body);
    if (!probe) {
      res.status(400).json({ ok: false });
      return;
    }
    const now = Date.now();
    while (probeAccepted.length > 0 && now - (probeAccepted[0] as number) > 60_000) {
      probeAccepted.shift();
    }
    if (probeAccepted.length >= PROBE_MAX_PER_MINUTE) {
      res.status(429).json({ ok: false });
      return;
    }
    probeAccepted.push(now);
    console.log(JSON.stringify({ event: "map_render.probe", ...probe }));
    res.status(204).end();
  }, (_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    // Oversized or malformed JSON on the probe route is a plain 400.
    res.status(400).json({ ok: false });
  });

  app.get("/llms.txt", (_req, res) => {
    res
      .type("text/plain")
      .send(renderLlmsTxt(mcpResourceUrl().replace(/\/mcp$/, "")));
  });

  // The official MCP Registry's HTTP domain proof (src/registry-auth.ts). 404 until SMARTSITE_MCP_REGISTRY_PUBKEY holds the public key.
  registerRegistryAuth(app);

  app.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.json(oauthProtectedResourceMetadata());
  });

  app.get("/.well-known/oauth-authorization-server", async (_req, res) => {
    try {
      const upstream = await fetch(
        `${authkit}/.well-known/oauth-authorization-server`,
      );
      const metadata = await upstream.json();
      res.status(upstream.status).json(metadata);
    } catch {
      res.status(503).json({ error: "authkit_metadata_unavailable" });
    }
  });

  app.post(
    "/mcp",
    (req, res, next) => {
      if (!isAuthConfigured(authConfig)) {
        res.status(503).json({
          error: "auth_not_configured",
          message: "WorkOS AuthKit is not configured for Smart Site MCP.",
        });
        return;
      }
      mcpAuth(req, res, next);
    },
    async (req, res) => {
      const { transport, close } = await buildPerRequestMcp();
      res.on("close", () => {
        void close();
      });
      await transport.handleRequest(req, res, req.body);
    },
  );

  return app;
}
