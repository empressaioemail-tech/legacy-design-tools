/**
 * Property card v2: the tools and the resource, over a backend (live.ts, or preview.ts with fixture records).
 * open_property is the model's; the other four are the card's (`_meta.ui.visibility: ["app"]`).
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { APP_MIME } from "../card/panel-lib.js";
import { getAuthContext } from "../request-context.js";
import type { CardV2Payload, CardV2RunStudy, CardV2Study, CardV2StudyKind } from "../property-card-v2-contract.js";
import type { FloodReading } from "../flood-reading.js";
import type { ToolResult } from "../tools-types.js";
import { SMARTSITE_VOICE_LINE } from "../voice.js";
import { cardV2Html, PROPERTY_CARD_V2_URI } from "./resource.js";
import { STUDY_KINDS } from "./shape.js";

export type CardV2Open =
  | { ok: true; payload: CardV2Payload }
  /** Not one property: candidates, a miss, out of credit. Goes to the model as it is, with no card data. */
  | { ok: false; result: ToolResult };

export type CardV2Backend = {
  open(query: string): Promise<CardV2Open>;
  details(parcelId: string): Promise<ToolResult>;
  runStudy(parcelId: string, kind: CardV2StudyKind): Promise<ToolResult>;
  studyStatus(parcelId: string): Promise<ToolResult>;
  /** A paid, ready flood study's figures in words. A free read; absent on the preview backend. */
  floodReading?(parcelId: string): Promise<FloodReading | null>;
  report(parcelId: string, kind: CardV2StudyKind, offset: number): Promise<ToolResult>;
  /** The paid flood study's map layers (the phone's flood drawing), as one JSON string in chunks. Never charges. */
  floodMap(parcelId: string, offset: number): Promise<ToolResult>;
  /** The terrain model package for the 3D view (GLB, water per storm, surroundings), in chunks. Never charges. */
  siteModel(parcelId: string, offset: number): Promise<ToolResult>;
  /** One terrain model file (glb, dxf-surface, dxf-contour, ifc) for the card's download. Never charges. */
  terrainFile(parcelId: string, format: string): Promise<ToolResult>;
  /** One licensed item in the More row (demo values on the test app only). */
  licensedItem(parcelId: string, item: string): Promise<ToolResult>;
  /** Saves the property with the plan where the person left it (save_property). */
  keepPlan(parcelId: string, plan: Record<string, unknown>): Promise<ToolResult>;
  /** The public climate rows in the More row. */
  climateFacts(parcelId: string): Promise<ToolResult>;
};

export const PROPERTY_CARD_V2_TOOLS = ["open_property", "property_details", "run_study", "study_status", "get_report", "flood_map", "site_model", "terrain_file", "licensed_item", "climate_facts", "keep_plan"] as const;

/** open_property's description and the card instructions: placing a building, named in one short line (Nick 01-01). */
export const OPEN_PROPERTY_PLAN_LINE =
  "When the lot could take a building, add one short line that they can place a building on it (the card's Plan button, or tell you a size; place_my_plan does it). Never offer a read that uses credits.";

export const PROPERTY_CARD_V2_INSTRUCTIONS = `

Property card (open_property)
- When the user wants to open, see or look at one property, call open_property with the address or parcel id. Lead with one sentence; the card does the rest (map, facts, Plan, Site plan, Feasibility, Flood, Details). Do not repeat what the card shows, and do not offer a paid read or study.
- ${OPEN_PROPERTY_PLAN_LINE}
- open_property's studies list is what the card shows. When a study is ready, say it is ready on the card; never call it not available, even if a fact row says so (the flood study is the Flood and Drainage study, so it covers drainage).
- open_property's cardPageLink is the same card as a web page. When the user says the card did not show, is stuck on "Opening the property", or asks for a link to it, give them cardPageLink.
- "Make a data room" from the card: the room gets the live card link and the PDF reports of the studies already run, nothing else. Never JSON, GLB, F32, CSV, GeoJSON, DXF or IFC files unless the user asks for that file by name.`;

const CARD_ONLY = "Used by the property card; do not call it yourself.";

/** The public card page (no sign-in, no study): what a host that cannot draw the card can still open. */
export function cardPageLink(parcelId: string): string {
  const base = (process.env.SMARTSITE_MCP_PUBLIC_URL?.trim() || "https://mcp.smartsite.cloud").replace(/\/+$/, "");
  return `${base}/card/p/${encodeURIComponent(parcelId).replace(/%3A/gi, ":")}`;
}

/** An app-tool answer: the data for the card in structuredContent, one short line as text. */
export function cardResult(data: object, text: string): ToolResult {
  return {
    content: [{ type: "text", text }],
    structuredContent: data as Record<string, unknown>,
    isError: false,
  };
}

/**
 * The one source of the study states: what this returns goes on the card (structuredContent) and, from there, into the
 * model's text. A live open leaves a paid study "unknown" until study_status is asked, so that free read is made here.
 */
async function readStudies(backend: CardV2Backend, payload: CardV2Payload): Promise<CardV2Study[]> {
  // An unknown study that would not use credits: paid for, state not read yet.
  if (!payload.studies.some((s) => s.state === "unknown" && !s.usesCredits)) return payload.studies;
  try {
    const read = (await backend.studyStatus(payload.parcel.id)).structuredContent as { studies?: CardV2Study[] } | undefined;
    return read?.studies ?? payload.studies;
  } catch {
    return payload.studies; // stays unknown on both; the card asks again
  }
}

/** The study states for the model's text: kind, state, ready date, the study's own headline numbers, never prices or links. */
function studiesForModel(payload: CardV2Payload) {
  return payload.studies.map(({ kind, state, readyAt, headline }) => ({
    kind,
    state: payload.account.signedIn ? state : "sign_in_needed",
    ...(readyAt ? { readyAt } : {}),
    ...(headline && payload.account.signedIn ? { headline } : {}),
  }));
}

export function registerPropertyCardV2(
  server: McpServer,
  backend: CardV2Backend,
  opts: { resourceMeta: Record<string, unknown>; autoStart: boolean },
): void {
  server.registerResource("Smart Site property", PROPERTY_CARD_V2_URI, { mimeType: APP_MIME }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: APP_MIME, text: cardV2Html(), _meta: opts.resourceMeta }],
  }));

  server.registerTool(
    "open_property",
    {
      title: "Open a property",
      description:
        `${SMARTSITE_VOICE_LINE} Open one Texas property as a card with a map. Give query: an address or a parcel id. ` +
        "Lead with one sentence; the card does the rest. When more than one parcel matches, the result lists them and no card is filled; ask which one and call again with its parcel id. " +
        `${OPEN_PROPERTY_PLAN_LINE}`,
      inputSchema: z.object({ query: z.string().min(1).max(300) }).strict(),
      // Charges what find_parcel charges, and carries the same annotation.
      annotations: { readOnlyHint: !opts.autoStart, destructiveHint: false },
      // widgetAccessible: the list view's Open button calls this from inside ChatGPT.
      _meta: { ui: { resourceUri: PROPERTY_CARD_V2_URI }, "openai/outputTemplate": PROPERTY_CARD_V2_URI, "openai/widgetAccessible": true },
    },
    async ({ query }) => {
      const opened = await backend.open(query);
      if (!opened.ok) return opened.result;
      const payload = opened.payload;
      // On the web, opening is free and a study starts only when the person asks for it.
      if (opts.autoStart && payload.account.canRun && getAuthContext()?.authVia !== "web-assertion") {
        payload.studies = await Promise.all(
          STUDY_KINDS.map(async (kind) => {
            const ran = (await backend.runStudy(payload.parcel.id, kind)).structuredContent as CardV2RunStudy;
            const { parcelId: _p, message: _m, creditsUrl: _c, ...state } = ran;
            return state;
          }),
        );
      }
      payload.studies = await readStudies(backend, payload);
      const floodReady = payload.account.signedIn && payload.studies.some((s) => s.kind === "flood" && s.state === "ready");
      const floodReading = floodReady ? ((await backend.floodReading?.(payload.parcel.id).catch(() => null)) ?? null) : null;
      const forModel = {
        status: "ok",
        parcelId: payload.parcel.id,
        address: payload.parcel.address,
        summary: payload.summary,
        facts: payload.facts,
        studies: studiesForModel(payload),
        ...(floodReading ? { floodReading } : {}),
        answerGuidance: SMARTSITE_VOICE_LINE,
        ...(payload.preview
          ? { preview: "PREVIEW: fixture data, not a live read." }
          : { cardPageLink: cardPageLink(payload.parcel.id) }),
      };
      return cardResult(payload, JSON.stringify(forModel));
    },
  );

  const appMeta = {
    ui: { visibility: ["app"] },
    "openai/widgetAccessible": true,
    "openai/visibility": "private",
  };
  const parcelId = z.string().min(3).max(128).regex(/^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/);
  const kind = z.enum(["siteplan", "feasibility", "flood"]);

  server.registerTool(
    "property_details",
    {
      title: "Property details",
      description: `${CARD_ONLY} The full read of one property (the same charge as get_smart_site: once per property per 30 days).`,
      inputSchema: z.object({ parcelId }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.details(a.parcelId),
  );
  server.registerTool(
    "run_study",
    {
      title: "Run a study",
      description: `${CARD_ONLY} Starts one study PDF (the same charge as export_instrument for that kind).`,
      inputSchema: z.object({ parcelId, kind }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: appMeta,
    },
    async (a) => backend.runStudy(a.parcelId, a.kind),
  );
  server.registerTool(
    "study_status",
    {
      title: "Study status",
      description: `${CARD_ONLY} The state of the three studies. Never charges.`,
      inputSchema: z.object({ parcelId }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.studyStatus(a.parcelId),
  );
  server.registerTool(
    "get_report",
    {
      title: "Get a report",
      description: `${CARD_ONLY} The PDF of a study already paid for, in base64 chunks. Never charges.`,
      inputSchema: z.object({ parcelId, kind, offset: z.number().int().min(0).optional() }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.report(a.parcelId, a.kind, a.offset ?? 0),
  );
  server.registerTool(
    "flood_map",
    {
      title: "Flood study map",
      description: `${CARD_ONLY} The map layers of a Flood and Drainage study already paid for, in chunks. Never charges.`,
      inputSchema: z.object({ parcelId, offset: z.number().int().min(0).optional() }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.floodMap(a.parcelId, a.offset ?? 0),
  );
  server.registerTool(
    "site_model",
    {
      title: "Terrain model",
      description: `${CARD_ONLY} The lot's terrain model and the surrounding ground, in chunks; with the flood study's water, flow and floor when it has been paid for. Never charges.`,
      inputSchema: z.object({ parcelId, offset: z.number().int().min(0).optional() }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.siteModel(a.parcelId, a.offset ?? 0),
  );
  server.registerTool(
    "terrain_file",
    {
      title: "Terrain model file",
      description: `${CARD_ONLY} One terrain model file for download. Never charges.`,
      inputSchema: z.object({ parcelId, format: z.enum(["glb", "dxf-surface", "dxf-contour", "ifc"]) }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.terrainFile(a.parcelId, a.format),
  );
  server.registerTool(
    "licensed_item",
    {
      title: "More: one item",
      description: `${CARD_ONLY} One item of the card's More row.`,
      inputSchema: z.object({ parcelId, item: z.string().min(2).max(32).regex(/^[a-z]+$/) }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.licensedItem(a.parcelId, a.item),
  );
  server.registerTool(
    "climate_facts",
    {
      title: "More: climate",
      description: `${CARD_ONLY} The public climate rows of the card's More row.`,
      inputSchema: z.object({ parcelId }).strict(),
      annotations: { readOnlyHint: true },
      _meta: appMeta,
    },
    async (a) => backend.climateFacts(a.parcelId),
  );
  server.registerTool(
    "keep_plan",
    {
      title: "Keep this plan",
      description: `${CARD_ONLY} Saves the property with the plan where the person left it (the same save as save_property).`,
      inputSchema: z.object({ parcelId, plan: z.record(z.string(), z.unknown()) }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: appMeta,
    },
    async (a) => backend.keepPlan(a.parcelId, a.plan),
  );
}
