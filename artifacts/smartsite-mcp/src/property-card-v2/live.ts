/**
 * The live backend. Charged work goes through runSmartsiteTool: the same code, charge, 30-day rule and give-back as
 * find_parcel, get_smart_site and export_instrument. study_status and get_report only read (the ledger's activity
 * list, the job status, the finished file) and never call the charge routes.
 */

import { createHash } from "node:crypto";

import type { StudyHeadline } from "../card-host/facts-text.js";
import { lotRing, readPublicCard } from "../card-host/public-card.js";
import { GROUND_TILE_URL_TEMPLATE } from "../card/panel-lib.js";
import { cortexFetch, loadCortexClientConfig } from "../cortex-client.js";
import { REPORT_KIND_ACTION } from "@workspace/db/smartsite-credits";
import { buildEngineGateHeaders, loadEngineApiConfig } from "../engine-client.js";
import { SMARTSITE_CREDITS_URL } from "../entitlement.js";
import { executeExportInstrument, upstreamData } from "../export-instrument.js";
import { exportFileName, formatsFor } from "../export-formats.js";
import { engineStreamRoutes } from "../export-link-routes.js";
import { FEASIBILITY_PACKAGE_ID } from "../feasibility-export.js";
import { mintFileLink } from "../file-links.js";
import { FLOOD_DRAINAGE_CREDENTIAL_ID, FLOOD_DRAINAGE_FORMAT, FLOOD_DRAINAGE_PACKAGE_ID } from "../flood-drainage-export.js";
import { callHauskaMcpTool, loadHauskaMcpConfig } from "../hauska-client.js";
import { probeCspDomains, resourceCspDomains } from "../mcp-app.js";
import { applyCreditRefusalWording } from "../plan-refusal.js";
import { requireAuthContext } from "../request-context.js";
import { runSmartsiteTool } from "../tools.js";
import type {
  CardV2Details,
  CardV2Payload,
  CardV2RunStudy,
  CardV2Study,
  CardV2StudyKind,
  CardV2StudyState,
} from "../property-card-v2-contract.js";
import type { ToolResult } from "../tools-types.js";
import { floodAreasNear } from "./flood-areas.js";
import { climateFacts, demoDataOn, licensedDemo } from "./more-data.js";
import { buildSiteModel, chunkSiteModel, terrainGlb, terrainFileBytes } from "./site-model.js";
import { chunkFloodMap, floodMapLayers } from "./flood-map.js";
import { pickParcel } from "./open-outcome.js";
import { cardResult, type CardV2Backend } from "./register.js";
import { anchorOf, buildCardPayload, chunkPdf, fullFacts, rec, study, STUDY_KINDS } from "./shape.js";

type Json = Record<string, unknown>;

const READ_TIMEOUT_MS = 8_000;
const PAID_WINDOW_MS = 30 * 86_400_000;
const REPORT_CACHE_MS = 5 * 60_000;
const REPORT_CACHE_MAX = 12;

/** The same CSP the existing card declares. */
export function liveResourceMeta(): Record<string, unknown> {
  const connect = [...probeCspDomains()];
  const resource = [...resourceCspDomains()];
  return {
    ui: { prefersBorder: false, csp: { connectDomains: connect, resourceDomains: resource } },
    "openai/widgetCSP": { connect_domains: connect, resource_domains: resource },
  };
}

/** The tool body: the first text part that is a JSON object. */
function bodyOf(result: ToolResult): Json {
  for (const part of result.content) {
    if (part.type !== "text") continue;
    try {
      const v = JSON.parse(part.text) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Json;
    } catch {
      continue;
    }
  }
  return {};
}

async function readRoute(path: string, userId: string): Promise<Json | null> {
  const config = loadCortexClientConfig();
  if (!config) return null;
  try {
    const res = await cortexFetch(config, `/api/property-explorer/v1/${path}`, { userId, timeoutMs: READ_TIMEOUT_MS });
    return res.ok ? rec(await res.json()) : null;
  } catch {
    return null;
  }
}

/**
 * Which studies of this parcel are paid for now, from the ledger's own list (spends and reversals, newest 200).
 * Null when it cannot be read. An operator account is never charged, so everything counts as paid.
 * The list carries no run reference, so a with-building run counts as that kind paid.
 */
export async function paidStudies(userId: string, devRole: boolean, parcelId: string): Promise<Set<CardV2StudyKind> | null> {
  if (devRole) return new Set(STUDY_KINDS);
  const body = await readRoute("credits/activity", userId);
  if (!body || !Array.isArray(body.entries)) return null;
  const net = new Map<string, number>();
  for (const raw of body.entries) {
    const e = rec(raw);
    if (e.parcelNodeId !== parcelId || typeof e.action !== "string" || typeof e.credits !== "number") continue;
    const at = Date.parse(String(e.at));
    if (!Number.isFinite(at) || Date.now() - at > PAID_WINDOW_MS) continue;
    net.set(e.action, (net.get(e.action) ?? 0) + e.credits);
  }
  return new Set(STUDY_KINDS.filter((k) => (net.get(REPORT_KIND_ACTION[k]!) ?? 0) < 0));
}

async function account(userId: string, devRole: boolean): Promise<CardV2Payload["account"]> {
  const c = devRole ? null : await readRoute("credits", userId);
  const canRun =
    !c ||
    (c.paused !== true && (Number(c.balanceCredits) > 0 || c.hasPaidFirstTenDollars === true || c.hasCard === true));
  return { signedIn: true, canRun, creditsUrl: SMARTSITE_CREDITS_URL };
}

function engineRead(kind: CardV2StudyKind, parcelId: string): { path: string; packageId: string; credentialId?: string } {
  const id = encodeURIComponent(parcelId);
  if (kind === "feasibility") {
    return { path: `/v1/property-nodes/${id}/feasibility-export`, packageId: FEASIBILITY_PACKAGE_ID };
  }
  if (kind === "flood") {
    return { path: `/v1/property-nodes/${id}/flood-drainage`, packageId: FLOOD_DRAINAGE_PACKAGE_ID, credentialId: FLOOD_DRAINAGE_CREDENTIAL_ID };
  }
  const route = engineStreamRoutes().find((r) => r.kind === "siteplan-pdf")!;
  return { path: `/v1/property-nodes/${id}/site-plan-export`, packageId: route.packageId, credentialId: route.credentialId };
}

async function engineGet(kind: CardV2StudyKind, parcelId: string, download: boolean): Promise<Response | null> {
  const config = loadEngineApiConfig();
  if (!config) return null;
  const r = engineRead(kind, parcelId);
  const format =
    kind === "flood" ? `?format=${FLOOD_DRAINAGE_FORMAT}` : kind === "siteplan" ? `?format=${formatsFor("siteplan")[0]!.upstream}` : "";
  try {
    return await fetch(`${config.baseUrl}${r.path}${download ? `/download${format}` : ""}`, {
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        ...buildEngineGateHeaders({ packageId: r.packageId, callerTier: "public-paid", credentialId: r.credentialId }),
      },
      signal: AbortSignal.timeout(download ? 30_000 : READ_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
}

/** The job's own status: a read, never a refresh. */
async function jobState(kind: CardV2StudyKind, parcelId: string): Promise<{ state: CardV2StudyState; readyAt: string | null }> {
  let body: Json | null = null;
  if (kind === "siteplan") {
    const config = loadHauskaMcpConfig();
    if (config) {
      try {
        const st = await callHauskaMcpTool(config, "check_parcel_site_plan_export_status", { parcel_node_id: parcelId });
        if (!st.isError) body = rec(upstreamData(st.data));
      } catch {
        body = null;
      }
    }
  } else {
    const res = await engineGet(kind, parcelId, false);
    if (res?.ok) body = rec(await res.json().catch(() => null));
  }
  const word = body?.state;
  const state: CardV2StudyState =
    word === "ready" ? "ready"
    : word === "queued" || word === "running" ? "preparing"
    : word === "failed" ? "failed"
    : word === "never-requested" ? "not_started"
    : "unknown";
  const at = body?.completedAt ?? body?.generatedAt;
  return { state, readyAt: typeof at === "string" ? at : null };
}

async function statuses(userId: string, devRole: boolean, parcelId: string): Promise<CardV2Study[]> {
  const paid = await paidStudies(userId, devRole, parcelId);
  return Promise.all(
    STUDY_KINDS.map(async (kind) => {
      if (!paid) return study(kind, "unknown");
      if (!paid.has(kind)) return study(kind, "not_started");
      const job = await jobState(kind, parcelId);
      return study(kind, job.state, { paid: true, readyAt: job.readyAt });
    }),
  );
}

const reportCache = new Map<string, { at: number; bytes: Buffer }>();

async function reportBytes(userId: string, kind: CardV2StudyKind, parcelId: string, offset: number): Promise<Buffer | null> {
  const key = `${userId}|${kind}|${parcelId}`;
  const hit = reportCache.get(key);
  // Offset 0 starts a new download, so it reads the current file; later chunks come from the same bytes.
  if (offset > 0 && hit && Date.now() - hit.at < REPORT_CACHE_MS) return hit.bytes;
  const res = await engineGet(kind, parcelId, true);
  if (!res?.ok) return null;
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return null;
  reportCache.delete(key);
  reportCache.set(key, { at: Date.now(), bytes });
  if (reportCache.size > REPORT_CACHE_MAX) reportCache.delete(reportCache.keys().next().value!);
  return bytes;
}

const floodMapCache = new Map<string, { at: number; text: string }>();
const FLOOD_MAP_CACHE_MS = 10 * 60_000;
const studyCache = new Map<string, { at: number; study: unknown }>();

/** The engine's flood study payload as it is (read-only), cached ten minutes. Null when there is none to give. */
async function floodStudy(parcelId: string): Promise<unknown | null> {
  const hit = studyCache.get(parcelId);
  if (hit && Date.now() - hit.at < FLOOD_MAP_CACHE_MS) return hit.study;
  const config = loadEngineApiConfig();
  if (!config) return null;
  const r = engineRead("flood", parcelId);
  try {
    const res = await fetch(`${config.baseUrl}${r.path}/study`, {
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        Accept: "application/json",
        ...buildEngineGateHeaders({ packageId: r.packageId, callerTier: "public-paid", credentialId: r.credentialId }),
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const study = await res.json().catch(() => null);
    if (!study) return null;
    studyCache.delete(parcelId);
    studyCache.set(parcelId, { at: Date.now(), study });
    if (studyCache.size > 20) studyCache.delete(studyCache.keys().next().value!);
    return study;
  } catch {
    return null;
  }
}

const siteModelCache = new Map<string, { at: number; text: string }>();

/** Terrain builds asked by cards with no paid study (anonymous included): a few a minute, one at a time per lot. */
const BUILDS_PER_MINUTE = 10;
const builds: number[] = [];
const building = new Map<string, Promise<Buffer | null>>();

async function terrainModel(parcelId: string, limited: boolean): Promise<Buffer | null> {
  const have = await terrainGlb(parcelId);
  if (have) return have;
  const running = building.get(parcelId);
  if (running) return running;
  if (limited) {
    const now = Date.now();
    while (builds.length && now - builds[0]! > 60_000) builds.shift();
    if (builds.length >= BUILDS_PER_MINUTE) return null;
    builds.push(now);
  }
  // not built yet: the terrain export builds synchronously (pricing for terrain is decided at the end; not charged here)
  const run = (async () => {
    await executeExportInstrument({ kind: "terrain", parcelNodeId: parcelId, format: "glb" }).catch(() => null);
    return terrainGlb(parcelId);
  })().finally(() => building.delete(parcelId));
  building.set(parcelId, run);
  return run;
}

/**
 * The 3D model package (site-model.ts). With the study: the water, flow and floor. Bare: ground and surroundings
 * only, lined up on the public card's outline. The two are cached apart, so a bare read can never return water.
 */
async function siteModelText(parcelId: string, offset: number, bare: boolean): Promise<{ text: string } | { message: string }> {
  const key = `${bare ? "bare" : "study"}:${parcelId}`;
  const hit = siteModelCache.get(key);
  if (hit && (offset > 0 || Date.now() - hit.at < FLOOD_MAP_CACHE_MS)) return { text: hit.text };
  const study = await floodStudy(parcelId);
  if (!study && !bare) return { message: "The flood study for this lot could not be read just now." };
  let ring: [number, number][] | null = null;
  let address = "";
  if (bare) {
    const read = await readPublicCard(parcelId);
    if (read.ok) {
      ring = lotRing(read.card.outline);
      address = read.card.address ?? "";
    }
    if (!ring) return { message: "The terrain model is not available for this lot." };
  }
  const glb = await terrainModel(parcelId, bare);
  if (!glb) return { message: "The terrain model is not ready for this lot yet." };
  const anchor = rec(rec(rec(study).data).study ?? study);
  if (!bare && typeof anchor.address === "string") address = anchor.address;
  const built = await buildSiteModel(parcelId, address, study, glb, { bare, ring });
  if (!built.ok) return { message: built.message };
  siteModelCache.delete(key);
  siteModelCache.set(key, { at: Date.now(), text: built.json });
  if (siteModelCache.size > 16) siteModelCache.delete(siteModelCache.keys().next().value!);
  return { text: built.json };
}

/** One chunk of the model. overlay false: bare. An overlay with no study to read falls back to bare. Never charges. */
export async function siteModelChunk(parcelId: string, offset: number, overlay: boolean): Promise<ToolResult> {
  let got = await siteModelText(parcelId, offset, !overlay);
  if (overlay && "message" in got) got = await siteModelText(parcelId, offset, true);
  if ("message" in got) return cardResult({ parcelId, state: "unknown", message: got.message }, got.message);
  const chunk = chunkSiteModel(parcelId, got.text, offset);
  return cardResult(chunk, `Terrain model: ${chunk.total} characters.`);
}

/** The study's headline figures for the plain-text card. Null when there is no study to read. */
export async function studyHeadline(parcelId: string): Promise<StudyHeadline | null> {
  const study = await floodStudy(parcelId);
  if (!study) return null;
  const s = rec(rec(rec(study).data).study ?? study);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const frames = rec(s.wow).stormFrames;
  const area = n(rec(s.stats).catchmentAreaSqFt);
  return {
    storms: (Array.isArray(frames) ? frames : []).map(rec).map((f) => ({
      years: n(f.returnPeriodYears) ?? 0,
      inches: n(f.depthInches) ?? 0,
      deepestFt: Math.round((n(f.deepestWaterFeet) ?? 0) * 10) / 10,
      pondedSqFt: Math.round(n(f.pondedAreaSqFt) ?? 0),
    })),
    floorFt: n(rec(rec(s.reportExtras).floor).suggestedFt),
    catchmentAcres: area === null ? null : Math.round((area / 43560) * 10) / 10,
  };
}

/** The study's drawable layers as one JSON string; null when the engine has no study to give. */
async function floodMapText(parcelId: string, offset: number): Promise<string | null> {
  const hit = floodMapCache.get(parcelId);
  if (hit && (offset > 0 || Date.now() - hit.at < FLOOD_MAP_CACHE_MS)) return hit.text;
  const study = await floodStudy(parcelId);
  if (!study) return null;
  const layers = floodMapLayers(study);
  if (!layers) return null;
  const text = JSON.stringify(layers);
  floodMapCache.delete(parcelId);
  floodMapCache.set(parcelId, { at: Date.now(), text });
  if (floodMapCache.size > 50) floodMapCache.delete(floodMapCache.keys().next().value!);
  return text;
}

export function liveBackend(): CardV2Backend {
  return {
    async open(query) {
      const auth = requireAuthContext();
      const result = applyCreditRefusalWording(await runSmartsiteTool("find_parcel", { query }));
      const body = bodyOf(result);
      if (result.isError || body.status === "credit_required") {
        return { ok: false, result: { content: result.content, isError: true } };
      }
      const picked = pickParcel(body);
      if (!picked.ok) return picked;
      const [paid, acct, floodAreas] = await Promise.all([
        paidStudies(auth.userId, auth.devRole === true, picked.id),
        account(auth.userId, auth.devRole === true),
        floodAreasNear(((a) => (a ? ([a.lon, a.lat] as [number, number]) : null))(anchorOf(body))),
      ]);
      return {
        ok: true,
        payload: buildCardPayload({
          body,
          hit: picked.hit,
          id: picked.id,
          // Not paid for: not started for this account. Paid: study_status says where it stands.
          studies: STUDY_KINDS.map((k) =>
            !paid ? study(k, "unknown") : paid.has(k) ? study(k, "unknown", { paid: true }) : study(k, "not_started"),
          ),
          account: acct,
          tiles: { aerial: GROUND_TILE_URL_TEMPLATE, parcels: null, flood: null },
          floodAreas,
          preview: false,
        }),
      };
    },

    async details(parcelId) {
      const result = applyCreditRefusalWording(await runSmartsiteTool("get_smart_site", { parcelNodeId: parcelId, depth: "node" }));
      const data = result.structuredContent ?? bodyOf(result);
      const text = bodyOf(result);
      if (result.isError || text.status === "credit_required" || !data.brief) {
        const credit = text.status === "credit_required";
        const out: CardV2Details = {
          parcelId,
          state: credit ? "credit_required" : "failed",
          facts: [],
          message: String(text.reasonDisplayText ?? text.message ?? "The details could not be read just now."),
          creditsUrl: credit ? SMARTSITE_CREDITS_URL : null,
        };
        return cardResult(out, out.message!);
      }
      const { facts, acres } = fullFacts(data);
      const out: CardV2Details = { parcelId, state: "ok", facts, acres };
      return cardResult(out, JSON.stringify({ status: "ok", parcelId, facts }));
    },

    async runStudy(parcelId, kind) {
      const auth = requireAuthContext();
      reportCache.delete(`${auth.userId}|${kind}|${parcelId}`);
      const result = applyCreditRefusalWording(
        await runSmartsiteTool("export_instrument", { parcelNodeId: parcelId, kind, format: "pdf" }),
      );
      const body = bodyOf(result);
      let out: CardV2RunStudy;
      if (body.status === "ok") {
        out = { parcelId, ...study(kind, "ready", { paid: true, readyAt: String(rec(body.download).generatedAt ?? new Date().toISOString()) }) };
      } else if (body.status === "in_progress") {
        out = { parcelId, ...study(kind, "preparing", { paid: true }), message: String(body.message ?? "") };
      } else if (body.status === "credit_required") {
        out = { parcelId, ...study(kind, "not_started"), message: String(body.reasonDisplayText ?? body.message ?? ""), creditsUrl: SMARTSITE_CREDITS_URL };
      } else {
        out = { parcelId, ...study(kind, "failed"), message: String(body.message ?? "The study could not be produced just now.") };
      }
      return cardResult(out, `${out.label}: ${out.state}.`);
    },

    async studyStatus(parcelId) {
      const auth = requireAuthContext();
      const studies = await statuses(auth.userId, auth.devRole === true, parcelId);
      return cardResult({ parcelId, studies }, studies.map((s) => `${s.label}: ${s.state}`).join("; "));
    },

    async report(parcelId, kind, offset) {
      const auth = requireAuthContext();
      const state = (s: CardV2StudyState, message: string) => cardResult({ parcelId, kind, state: s, message }, message);
      const paid = await paidStudies(auth.userId, auth.devRole === true, parcelId);
      if (!paid) return state("unknown", "The report could not be checked just now. Try again in a minute.");
      if (!paid.has(kind)) return state("not_started", "This study has not been run for this property.");
      const bytes = await reportBytes(auth.userId, kind, parcelId, offset);
      if (!bytes) {
        const job = await jobState(kind, parcelId);
        return state(job.state === "ready" ? "unknown" : job.state, "The report is not ready to view yet.");
      }
      const spec = formatsFor(kind)[0]!;
      const chunk = chunkPdf(bytes, offset, {
        parcelId,
        kind,
        fileName: exportFileName(spec, parcelId),
        url: spec.linkKind ? (mintFileLink(spec.linkKind, parcelId)?.url ?? null) : null,
        expectedSha256: createHash("sha256").update(bytes).digest("hex"),
      });
      return cardResult(chunk, `${chunk.fileName}: ${chunk.total} bytes.`);
    },

    async floodMap(parcelId, offset) {
      const auth = requireAuthContext();
      const state = (s: CardV2StudyState, message: string) => cardResult({ parcelId, state: s, message }, message);
      const paid = await paidStudies(auth.userId, auth.devRole === true, parcelId);
      if (!paid) return state("unknown", "The flood study could not be checked just now.");
      if (!paid.has("flood")) return state("not_started", "The flood study has not been run for this property.");
      const text = await floodMapText(parcelId, offset);
      if (!text) {
        const job = await jobState("flood", parcelId);
        return state(job.state === "ready" ? "unknown" : job.state, "The flood study map is not ready yet.");
      }
      const chunk = chunkFloodMap(parcelId, text, offset);
      return cardResult(chunk, `Flood study map: ${chunk.total} characters.`);
    },

    async siteModel(parcelId, offset) {
      const auth = requireAuthContext();
      const paid = await paidStudies(auth.userId, auth.devRole === true, parcelId);
      // Not paid for (or not checkable): the bare ground, never the water.
      return siteModelChunk(parcelId, offset, paid?.has("flood") === true);
    },

    async terrainFile(parcelId, format) {
      const auth = requireAuthContext();
      const paid = await paidStudies(auth.userId, auth.devRole === true, parcelId);
      if (!paid?.has("flood")) return cardResult({ parcelId, message: "Run the flood study first; the model files come with it in this test." }, "Not available.");
      const spec = formatsFor("terrain").find((f) => f.word === format);
      if (!spec || spec.word === "pdf") return cardResult({ parcelId, message: "That file type is not offered here." }, "Not offered.");
      const bytes = await terrainFileBytes(parcelId, spec.upstream);
      const fileName = exportFileName(spec, parcelId);
      const url = spec.linkKind ? (mintFileLink(spec.linkKind, parcelId)?.url ?? null) : null;
      if (!bytes) return cardResult({ parcelId, message: "The file is not ready yet. Try again in a minute." }, "Not ready.");
      // past about 6 MB a chat host may refuse the message: hand the link instead
      const expectedSha256 = createHash("sha256").update(bytes).digest("hex");
      if (bytes.length > 6 * 1024 * 1024) return cardResult({ parcelId, fileName, url, expectedSha256, mime: spec.contentType, message: url ? null : "The file is too large to send here." }, fileName);
      return cardResult({ parcelId, format, fileName, mime: spec.contentType, base64: bytes.toString("base64"), url, expectedSha256 }, `${fileName}: ${bytes.length} bytes.`);
    },

    async licensedItem(parcelId, item) {
      requireAuthContext();
      const demo = demoDataOn() ? licensedDemo(item) : null;
      if (!demo) return cardResult({ parcelId, item, message: "Not available yet." }, "Not available yet.");
      return cardResult({ parcelId, item, ...demo, demo: true }, "Demo data, made up for the walkthrough.");
    },

    async climateFacts(parcelId) {
      const auth = requireAuthContext();
      const paid = await paidStudies(auth.userId, auth.devRole === true, parcelId);
      const study = paid?.has("flood") ? await floodStudy(parcelId) : null;
      const out = await climateFacts(study, demoDataOn(), (center) => floodAreasNear(center));
      return cardResult({ parcelId, ...out }, "Climate facts.");
    },
  };
}
