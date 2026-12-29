/**
 * PREVIEW: the card v2 tools over the committed fixture records, with no database, sign-in, ledger or production
 * call. Local only (binds 127.0.0.1). Refuses to start when DATABASE_URL is set.
 *
 * This module must not import tools.ts, identity or anything that opens the database.
 */

import express, { type Express } from "express";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { SERVER_NAME, SERVER_VERSION } from "../constants.js";
import { freeLookupAllowList } from "../free-lookup-allow-list.js";
import { runWithAuth } from "../request-context.js";
import { registerTileProxy } from "../tile-proxy.js";
import { SMARTSITE_INSTRUCTIONS_ONE_CARD } from "../voice.js";
import type { CardV2RunStudy, CardV2StudyKind } from "../property-card-v2-contract.js";
import { propertyCardV2Autostart } from "./flags.js";
import { pickParcel } from "./open-outcome.js";
import { PREVIEW_HOST_HTML } from "./preview-host.js";
import { cardResult, PROPERTY_CARD_V2_INSTRUCTIONS, registerPropertyCardV2, type CardV2Backend } from "./register.js";
import { packageRoot } from "./resource.js";
import { buildCardPayload, chunkPdf, fullFacts, rec, study, STUDY_KINDS } from "./shape.js";
import { climateFacts, licensedDemo } from "./more-data.js";

export const PREVIEW_STUDY_MS = 8_000;
export const PREVIEW_PARCELS = ["48021:32342", "48021:34049", "48453:445501"] as const;

type Json = Record<string, unknown>;

export class PreviewRefusedError extends Error {
  constructor() {
    super("SMARTSITE_PREVIEW refuses to start while DATABASE_URL is set. Unset it: preview serves fixtures only.");
    this.name = "PreviewRefusedError";
  }
}

export function assertPreviewSafe(env: NodeJS.ProcessEnv = process.env): void {
  if (env.DATABASE_URL !== undefined && env.DATABASE_URL.trim() !== "") throw new PreviewRefusedError();
}

export function loadPreviewRecords(): Map<string, Json> {
  const dir = join(packageRoot(), "scripts", "artifact-html-gate", "records");
  return new Map(
    PREVIEW_PARCELS.map((id) => [id, JSON.parse(readFileSync(join(dir, `${id.replace(":", "-")}.json`), "utf8")) as Json]),
  );
}

function tokens(s: string): string[] {
  return s.toUpperCase().split(/[^A-Z0-9]+/).filter((t) => t && t !== "TX" && !/^\d{5}$/.test(t));
}

function matches(id: string, record: Json, query: string): boolean {
  if (query.trim() === id) return true;
  const q = tokens(query);
  const l = tokens(String(rec(record.draw).label ?? ""));
  if (q.length < 2 || q[0] !== l[0]) return false;
  return q.every((t) => l.includes(t)) || l.every((t) => q.includes(t));
}

/** A record as the free lookup would answer it: identity, outline, rail states and the three display values. */
export function freeBodyFromRecord(id: string, record: Json): Json {
  const sections = (rec(record.brief).sections ?? []) as Json[];
  const section = (sid: string) => rec(sections.find((s) => s.id === sid));
  const rail = (sid: string) => (section(sid).disposition === "present" ? "present" : "unread");
  const data = (sid: string) => rec(section(sid).data);
  const stub = freeLookupAllowList({
    parcelNodeId: id,
    label: rec(record.draw).label,
    situs: "present",
    zoning: rail("zoning"),
    landUse: rail("land-use"),
    flood: rail("flood"),
    drainage: rail("drainage"),
    envelope: rail("setbacks-envelope"),
    values: {
      zoning: data("zoning").district,
      // The free lookup carries the description only, never a name made from a bare county code.
      landUse: data("land-use").landUseLabel,
      flood: data("flood").floodZone ? `Zone ${data("flood").floodZone}` : null,
    },
    draw: record.draw,
    anchor: record.anchor,
    anchorRead: record.anchorRead,
  });
  return {
    ...stub,
    hits: [{ parcelNodeId: id, situsAddress: rec(record.draw).label, countyFips: id.slice(0, 5) }],
  };
}

/**
 * `<parcelId>_<kind>.pdf` in the sample folder. Windows cannot hold the colon of a parcel id in a file name, so
 * `48021-32342_siteplan.pdf` (or `48021_32342_...`) is accepted too.
 */
export function findSamplePdf(dir: string | null, id: string, kind: CardV2StudyKind): string | null {
  if (!dir) return null;
  const stems = [id.replace(":", "-"), id.replace(":", "_"), ...(process.platform === "win32" ? [] : [id])];
  return stems.map((stem) => join(dir, `${stem}_${kind}.pdf`)).find((p) => existsSync(p)) ?? null;
}

export function previewBackend(opts: {
  pdfDir: string | null;
  baseUrl: string;
  aerialTemplate?: string;
  now?: () => number;
}): CardV2Backend {
  const records = loadPreviewRecords();
  const now = opts.now ?? Date.now;
  const started = new Map<string, number>();
  const pdfName = (id: string, kind: CardV2StudyKind) => `${id.replace(":", "-")}_${kind}.pdf`;
  const pdfPath = (id: string, kind: CardV2StudyKind) => findSamplePdf(opts.pdfDir, id, kind);

  const stateOf = (id: string, kind: CardV2StudyKind) => {
    const at = started.get(`${id}|${kind}`);
    if (at === undefined) return study(kind, "not_started");
    if (!pdfPath(id, kind)) return study(kind, "failed");
    return now() - at < PREVIEW_STUDY_MS
      ? study(kind, "preparing", { paid: true })
      : study(kind, "ready", { paid: true, readyAt: new Date(at + PREVIEW_STUDY_MS).toISOString() });
  };
  const notHere = (parcelId: string) => cardResult({ parcelId, state: "failed", facts: [], message: "Not in the preview records." }, "Not in the preview records.");

  return {
    async keepPlan(parcelId) {
      const message = "Saved. The plan is kept on this property.";
      return cardResult({ parcelId, kept: true, message, creditsUrl: null }, `PREVIEW: ${message}`);
    },

    async open(query) {
      const found = [...records].find(([id, r]) => matches(id, r, query));
      const body = found ? freeBodyFromRecord(found[0], found[1]) : { missClassDisplayText: `PREVIEW holds only ${PREVIEW_PARCELS.join(", ")}.` };
      const picked = pickParcel(body);
      if (!picked.ok) return picked;
      return {
        ok: true,
        payload: buildCardPayload({
          body,
          hit: picked.hit,
          id: picked.id,
          studies: STUDY_KINDS.map((k) => stateOf(picked.id, k)),
          account: { signedIn: true, canRun: true, creditsUrl: null },
          tiles: { aerial: opts.aerialTemplate ?? `${opts.baseUrl}/tiles/aerial/{z}/{x}/{y}.jpg`, parcels: null, flood: null },
          preview: true,
        }),
      };
    },
    async details(parcelId) {
      const record = records.get(parcelId);
      if (!record) return notHere(parcelId);
      const { facts, acres } = fullFacts(record);
      return cardResult({ parcelId, state: "ok", facts, acres }, JSON.stringify({ status: "ok", parcelId, facts }));
    },
    async runStudy(parcelId, kind) {
      if (!records.has(parcelId)) return notHere(parcelId);
      const key = `${parcelId}|${kind}`;
      if (!started.has(key) || !pdfPath(parcelId, kind)) started.set(key, now());
      const out: CardV2RunStudy = { parcelId, ...stateOf(parcelId, kind) };
      if (out.state === "failed") out.message = "failed: no sample";
      return cardResult(out, `${out.label}: ${out.state}${out.message ? ` (${out.message})` : ""}.`);
    },
    async studyStatus(parcelId) {
      const studies = STUDY_KINDS.map((k) => stateOf(parcelId, k));
      return cardResult({ parcelId, studies }, studies.map((s) => `${s.label}: ${s.state}`).join("; "));
    },
    async floodMap(parcelId) {
      // Preview has no engine: the card shows no study drawing (the harness serves a saved study instead).
      const message = "The flood study map is not available in preview.";
      return cardResult({ parcelId, state: "not_started", message }, message);
    },

    async siteModel(parcelId) {
      const message = "The terrain model is not available in preview.";
      return cardResult({ parcelId, state: "not_started", message }, message);
    },

    async terrainFile(parcelId) {
      return cardResult({ parcelId, message: "Model files are not available in preview." }, "Not available in preview.");
    },

    async licensedItem(parcelId, item) {
      const demo = licensedDemo(item);
      if (!demo) return cardResult({ parcelId, item, message: "Not available." }, "Not available.");
      return cardResult({ parcelId, item, ...demo, demo: true }, "Demo data.");
    },

    async climateFacts(parcelId) {
      return cardResult({ parcelId, ...(await climateFacts(null, true, async () => [])) }, "Climate facts.");
    },

    async report(parcelId, kind, offset) {
      const current = stateOf(parcelId, kind);
      const path = pdfPath(parcelId, kind);
      if (current.state !== "ready" || !path) {
        const message = current.state === "failed" ? "failed: no sample" : "The report is not ready.";
        return cardResult({ parcelId, kind, state: current.state, message }, message);
      }
      const fileName = pdfName(parcelId, kind);
      const chunk = chunkPdf(readFileSync(path), offset, {
        parcelId,
        kind,
        fileName,
        url: `${opts.baseUrl}/preview/pdf/${encodeURIComponent(parcelId)}/${kind}`,
      });
      return cardResult(chunk, `${chunk.fileName}: ${chunk.total} bytes.`);
    },
  };
}

export function createPreviewApp(opts: { pdfDir: string | null; baseUrl: string; aerialTemplate?: string }): Express {
  assertPreviewSafe();
  const backend = previewBackend(opts);
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  // Only a request addressed to this machine by name (a page on another origin cannot rebind to it).
  app.use((req, res, next) => {
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "")) {
      res.status(403).json({ error: "preview_is_local_only" });
      return;
    }
    next();
  });
  registerTileProxy(app);
  const resourceMeta = {
    ui: { prefersBorder: false, csp: { connectDomains: [opts.baseUrl], resourceDomains: [opts.baseUrl] } },
  };

  app.post("/mcp", (req, res) => {
    void runWithAuth({ userId: "preview-user", email: null, devRole: false }, async () => {
      const server = new McpServer(
        { name: `${SERVER_NAME} PREVIEW`, version: SERVER_VERSION },
        { instructions: `PREVIEW: fixture data.\n\n${SMARTSITE_INSTRUCTIONS_ONE_CARD}${PROPERTY_CARD_V2_INSTRUCTIONS}` },
      );
      registerPropertyCardV2(server, backend, { resourceMeta, autoStart: propertyCardV2Autostart() });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });
  });

  app.get("/preview", (_req, res) => {
    res.type("html").send(PREVIEW_HOST_HTML);
  });
  app.get("/preview/pdf/:parcelId/:kind", async (req, res) => {
    const { parcelId, kind } = req.params;
    const known = (PREVIEW_PARCELS as readonly string[]).includes(parcelId ?? "") && (STUDY_KINDS as readonly string[]).includes(kind ?? "");
    const path = known ? findSamplePdf(opts.pdfDir, parcelId!, kind as CardV2StudyKind) : null;
    if (!path) {
      res.status(404).json({ error: "no_sample" });
      return;
    }
    res.type("application/pdf").send(readFileSync(path));
  });
  app.get("/health", (_req, res) => {
    res.json({ preview: true, data: "fixtures" });
  });
  return app;
}

export async function startPreview(port: number): Promise<void> {
  assertPreviewSafe();
  const baseUrl = `http://localhost:${port}`;
  const pdfDir = process.env.SMARTSITE_PREVIEW_PDF_DIR?.trim() || null;
  const app = createPreviewApp({ pdfDir, baseUrl, aerialTemplate: process.env.SMARTSITE_PREVIEW_AERIAL_TEMPLATE?.trim() || undefined });
  app.listen(port, "127.0.0.1", () => {
    console.log(`PREVIEW — fixture data. No database, no sign-in, no charges. Card: ${baseUrl}/preview  MCP: ${baseUrl}/mcp`);
    console.log(`PREVIEW — sample PDFs from ${pdfDir ?? "(SMARTSITE_PREVIEW_PDF_DIR not set: every study fails)"}`);
    if (!process.env.MAPBOX_CARD_TOKEN && !process.env.MAPBOX_SERVER_TOKEN && !process.env.SMARTSITE_PREVIEW_AERIAL_TEMPLATE) {
      console.log("PREVIEW — no MAPBOX_CARD_TOKEN: aerial tiles answer 503 and the map has no imagery.");
    }
  });
}
