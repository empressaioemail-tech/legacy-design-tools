/**
 * The live backend. Charged work goes through runSmartsiteTool: the same code, charge, 30-day rule and give-back as
 * find_parcel, get_smart_site and export_instrument. study_status and get_report only read (the ledger's activity
 * list, the job status, the finished file) and never call the charge routes.
 */

import { createHash } from "node:crypto";

import type { StudyHeadline } from "../card-host/facts-text.js";
import { publicCardWithin, lotRing, readPublicCard } from "../card-host/public-card.js";
import { GROUND_TILE_URL_TEMPLATE } from "../card/panel-lib.js";
import { cortexFetch, loadCortexClientConfig } from "../cortex-client.js";
import { buildEngineGateHeaders, loadEngineApiConfig } from "../engine-client.js";
import { SMARTSITE_CREDITS_URL } from "../entitlement.js";
import { executeExportInstrument, upstreamData } from "../export-instrument.js";
import { exportFileName, formatsFor } from "../export-formats.js";
import { engineStreamRoutes } from "../export-link-routes.js";
import { FEASIBILITY_PACKAGE_ID } from "../feasibility-export.js";
import { mintFileLink } from "../file-links.js";
import { floodReadingOf } from "../flood-reading.js";
import { FLOOD_DRAINAGE_CREDENTIAL_ID, FLOOD_DRAINAGE_FORMAT, FLOOD_DRAINAGE_PACKAGE_ID } from "../flood-drainage-export.js";
import { floodHeadlineLines } from "../flood-headline.js";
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
import { paidStudies, READ_TIMEOUT_MS, readRoute } from "./paid-studies.js";
import { cardMapTiles } from "./shared-map.js";
import { anchorOf, buildCardPayload, chunkPdf, floodFromValue, fullFacts, rec, study, STUDY_KINDS } from "./shape.js";

export { paidStudies };

type Json = Record<string, unknown>;

const REPORT_CACHE_MS = 5 * 60_000;
const REPORT_CACHE_MAX = 12;

/** The same CSP the existing card declares, plus clipboard write. */
export function liveResourceMeta(): Record<string, unknown> {
  const connect = [...probeCspDomains()];
  const resource = [...resourceCspDomains()];
  return {
    // clipboardWrite: the Share sheet's copy icon; a host may grant it, and the card does not count on it
    ui: { prefersBorder: false, csp: { connectDomains: connect, resourceDomains: resource }, permissions: { clipboardWrite: {} } },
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
  const res = await engineGet(kind, parcelId, false);
  if (res?.ok) body = rec(await res.json().catch(() => null));
  if (kind === "siteplan" && body) body = rec(upstreamData(body));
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
      const found = study(kind, job.state, { paid: true, readyAt: job.readyAt });
      if (kind !== "flood" || job.state !== "ready") return found;
      const headline = await floodHeadlineText(parcelId);
      return headline ? { ...found, headline } : found;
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

/** The paid flood study's headline figures, or null when the study cannot be read. Callers check it is paid for. */
async function floodHeadlineText(parcelId: string): Promise<string | null> {
  const found = await floodStudy(parcelId);
  return found ? (floodHeadlineLines(found)?.join("\n") ?? null) : null;
}

const siteModelCache = new Map<string, { at: number; text: string }>();

/** Terrain builds asked by cards with no paid study (anonymous included): a few a minute, one at a time per lot. */
const BUILDS_PER_MINUTE = 10;
/** A prewarm stops short of the limit, so a person who taps 3D still gets a build. */
const PREWARMS_STOP_AT = 7;
/** How long a site_model call waits on a build before it answers "preparing". */
const BUILD_WAIT_MS = 5_000;
/** After the upstream call gave up waiting, how long the engine is still given before a new build is asked. */
const UPSTREAM_WAIT_MS = 2 * 60_000;
/** A failed build is answered from memory this long, so a card that is polling hears it instead of starting again. */
const FAILED_HOLD_MS = 30_000;
const PREWARM_HOLD_MS = 10 * 60_000;

export const TERRAIN_PREPARING = "Building the 3D model\u2026";
export const TERRAIN_NOT_AVAILABLE = "The 3D model is not available for this lot.";
export const TERRAIN_FAILED = "The 3D model could not be built just now. Try again in a minute.";

type Terrain =
  | { state: "ready"; glb: Buffer }
  | { state: "preparing"; limited?: boolean }
  /** permanent: there is no terrain source for this lot, so asking again will not help. */
  | { state: "failed"; permanent: boolean };

const builds: number[] = [];
const building = new Map<string, Promise<Terrain>>();
const upstreamBusy = new Map<string, number>();
const failures = new Map<string, { at: number; permanent: boolean }>();
const prewarmed = new Map<string, number>();

/**
 * One terrain export. It never charges: executeExportInstrument is called directly, outside the charge wrapper
 * (runSmartsiteTool). It reports a refusal in its result rather than by throwing, so the result is read and logged.
 */
async function buildTerrain(parcelId: string): Promise<Terrain> {
  const started = Date.now();
  let body: Json = {};
  try {
    body = bodyOf(await executeExportInstrument({ kind: "terrain", parcelNodeId: parcelId, format: "glb", callerTier: "public-paid" }));
  } catch (e) {
    body = { cause: e instanceof Error ? e.message.slice(0, 200) : "threw" };
  }
  const glb = await terrainGlb(parcelId);
  if (glb) return { state: "ready", glb };
  // the engine may still be drawing after the call to it gave up
  const stillWorking = body.status === "in_progress" || body.cause === "timed_out";
  const cause = String(body.cause ?? (body.status === "ok" ? "built_but_not_downloadable" : (body.reason ?? body.status ?? "unknown")));
  console.warn(`[card-v2] terrain build without a model ${JSON.stringify({ parcelId, cause, ms: Date.now() - started })}`);
  if (stillWorking) {
    upstreamBusy.set(parcelId, Date.now() + UPSTREAM_WAIT_MS);
    return { state: "preparing" };
  }
  const permanent = cause === "no_elevation_data";
  failures.set(parcelId, { at: Date.now(), permanent });
  if (failures.size > 500) failures.delete(failures.keys().next().value!);
  return { state: "failed", permanent };
}

function within(run: Promise<Terrain>, ms: number): Promise<Terrain> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ state: "preparing" }), ms);
    run.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

/** The lot's terrain model, building it when needed. perMinute null: not rate limited (a paid study). */
async function terrainModel(parcelId: string, perMinute: number | null, waitMs = BUILD_WAIT_MS): Promise<Terrain> {
  const running = building.get(parcelId);
  if (running) return within(running, waitMs);
  const have = await terrainGlb(parcelId);
  if (have) {
    upstreamBusy.delete(parcelId);
    failures.delete(parcelId);
    return { state: "ready", glb: have };
  }
  // another call may have started the build while this one was reading
  const started = building.get(parcelId);
  if (started) return within(started, waitMs);
  if ((upstreamBusy.get(parcelId) ?? 0) > Date.now()) return { state: "preparing" };
  upstreamBusy.delete(parcelId);
  const failed = failures.get(parcelId);
  if (failed && Date.now() - failed.at < FAILED_HOLD_MS) return { state: "failed", permanent: failed.permanent };
  if (perMinute !== null) {
    const now = Date.now();
    while (builds.length && now - builds[0]! > 60_000) builds.shift();
    // over the limit: the card keeps asking, and the build starts when there is room
    if (builds.length >= perMinute) return { state: "preparing", limited: true };
    builds.push(now);
  }
  const run = buildTerrain(parcelId).finally(() => building.delete(parcelId));
  building.set(parcelId, run);
  return within(run, waitMs);
}

/** Starts the terrain build when a card opens, so it is under way before anyone taps 3D. Never waited on, never charges. */
export function prewarmTerrain(parcelId: string): void {
  if (Date.now() - (prewarmed.get(parcelId) ?? -Infinity) < PREWARM_HOLD_MS) return;
  prewarmed.delete(parcelId);
  prewarmed.set(parcelId, Date.now());
  if (prewarmed.size > 500) prewarmed.delete(prewarmed.keys().next().value!);
  void terrainModel(parcelId, PREWARMS_STOP_AT, 0).then(
    (t) => {
      // not started (over the limit): the next open may try again
      if (t.state === "preparing" && t.limited) prewarmed.delete(parcelId);
    },
    () => prewarmed.delete(parcelId),
  );
}

/** The terrain grid for placing a plan: built when it is not there yet (never charges), or null when it is not ready in time. */
export async function terrainGlbForPlan(parcelId: string, waitMs: number): Promise<Buffer | null> {
  if (!loadEngineApiConfig()) return null;
  const t = await terrainModel(parcelId, BUILDS_PER_MINUTE, waitMs);
  return t.state === "ready" ? t.glb : null;
}

/**
 * The 3D model package (site-model.ts). With the study: the water, flow and floor. Bare: ground and surroundings
 * only, lined up on the public card's outline. The two are cached apart, so a bare read can never return water.
 */
type SiteModelText = { text: string } | { message: string; preparing?: boolean; retry?: boolean };

async function siteModelText(parcelId: string, offset: number, bare: boolean): Promise<SiteModelText> {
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
    if (!ring) return { message: TERRAIN_NOT_AVAILABLE };
  }
  const terrain = await terrainModel(parcelId, bare ? BUILDS_PER_MINUTE : null);
  if (terrain.state === "preparing") return { message: TERRAIN_PREPARING, preparing: true };
  if (terrain.state === "failed") {
    return terrain.permanent ? { message: TERRAIN_NOT_AVAILABLE, retry: false } : { message: TERRAIN_FAILED, retry: true };
  }
  const glb = terrain.glb;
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
  // no study to draw: the bare ground. A build in flight is the same build either way, so it is not asked twice.
  if (overlay && "message" in got && !got.preparing) got = await siteModelText(parcelId, offset, true);
  if ("message" in got) {
    const state = got.preparing ? "preparing" : "unknown";
    return cardResult({ parcelId, state, message: got.message, ...(got.retry === false ? { retry: false } : {}) }, got.message);
  }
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
    reading: floodReadingOf(study),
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

/** One chunk of the flood study's map, for a share link that carries the study. Never charges. */
export async function sharedFloodMapChunk(parcelId: string, offset: number): Promise<ToolResult> {
  const text = await floodMapText(parcelId, offset);
  if (!text) return cardResult({ parcelId, state: "unknown", message: "The flood study map is not ready yet." }, "The flood study map is not ready yet.");
  const chunk = chunkFloodMap(parcelId, text, offset);
  return cardResult(chunk, `Flood study map: ${chunk.total} characters.`);
}

/** The flood study's PDF as already made (a read, never a run), for a share link that carries the study. */
export function sharedFloodReport(parcelId: string): Promise<Buffer | null> {
  // A positive offset takes the five-minute cache, so repeated downloads of one link do not each read the engine.
  return reportBytes("card-link", "flood", parcelId, 1);
}

/** The card for one parcel from a free lookup already read: what open_property draws, and place_my_plan too. */
async function payloadFor(body: Json, id: string, hit: Json): Promise<CardV2Payload> {
  const auth = requireAuthContext();
  prewarmTerrain(id);
  const [paid, acct, floodAreas, tiles] = await Promise.all([
    paidStudies(auth.userId, auth.devRole === true, id),
    account(auth.userId, auth.devRole === true),
    floodAreasNear(((a) => (a ? ([a.lon, a.lat] as [number, number]) : null))(anchorOf(body))),
    // SMARTSITE_CARD_SHARED_MAP (v2test only) swaps in the shared map's tiles; off, exactly the classic ones.
    cardMapTiles(GROUND_TILE_URL_TEMPLATE),
  ]);
  return buildCardPayload({
    body,
    hit,
    id,
    // Not paid for: not started for this account. Paid: study_status says where it stands.
    studies: STUDY_KINDS.map((k) => (!paid ? study(k, "unknown") : paid.has(k) ? study(k, "unknown", { paid: true }) : study(k, "not_started"))),
    account: acct,
    tiles,
    floodAreas,
    preview: false,
  });
}

/**
 * The free lookup carries no acreage (find_parcel and open_property add the public card's to the hit), so the plan card
 * takes it from the same public card, with its zoning and flood zone where the lookup has none.
 */
export async function planCardPayload(lookup: Record<string, unknown>, parcelId: string): Promise<CardV2Payload> {
  const auth = requireAuthContext();
  const picked = pickParcel(lookup);
  const hit: Json = picked.ok && picked.id === parcelId ? picked.hit : { parcelNodeId: parcelId };
  const known = [rec(lookup.acreage).value, lookup.acres, hit.acres].find((v) => typeof v === "number");
  const values = rec(lookup.values);
  const needsPublic = known === undefined || !values.zoning || !values.flood;
  const pub = needsPublic ? await publicCardWithin(parcelId) : null;
  const acres = typeof known === "number" ? known : (pub?.acres ?? null);
  const payload = await payloadFor(lookup, parcelId, acres === null ? hit : { ...hit, acres });
  const zoning = payload.parcel.zoning ?? pub?.zoning ?? null;
  const flood = payload.flood.zone ? payload.flood : pub?.floodZone ? floodFromValue(`Zone ${pub.floodZone}`) : payload.flood;
  const summary = [zoning, flood.zone ? `Flood zone ${flood.zone}` : null, acres !== null ? `${acres.toFixed(2)} acres` : null]
    .filter(Boolean)
    .join(" \u00b7 ");
  return {
    ...payload,
    parcel: { ...payload.parcel, zoning },
    flood,
    summary: summary || payload.summary,
    // The card's study states are read now, as open_property's are.
    studies: await statuses(auth.userId, auth.devRole === true, parcelId),
  };
}

export function liveBackend(): CardV2Backend {
  return {
    async open(query) {
      const auth = requireAuthContext();
      const result = applyCreditRefusalWording(await runSmartsiteTool("find_parcel", { query }, { webFree: true }));
      const body = bodyOf(result);
      if (result.isError || body.status === "credit_required") {
        return { ok: false, result: { content: result.content, isError: true } };
      }
      const picked = pickParcel(body);
      if (!picked.ok) return picked;
      return { ok: true, payload: await payloadFor(body, picked.id, picked.hit) };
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
      if (kind === "flood") studyCache.delete(parcelId);
      const result = applyCreditRefusalWording(
        await runSmartsiteTool("export_instrument", { parcelNodeId: parcelId, kind, format: "pdf" }),
      );
      const body = bodyOf(result);
      let out: CardV2RunStudy;
      if (body.status === "ok") {
        out = { parcelId, ...study(kind, "ready", { paid: true, readyAt: String(body.generatedAt ?? rec(body.download).generatedAt ?? rec(body.studyRun).ranAt ?? new Date().toISOString()) }) };
        if (typeof body.headline === "string") out.headline = body.headline;
      } else if (body.status === "in_progress") {
        out = { parcelId, ...study(kind, "preparing", { paid: true }), message: String(body.message ?? "") };
      } else if (body.status === "credit_required") {
        out = { parcelId, ...study(kind, "not_started"), message: String(body.reasonDisplayText ?? body.message ?? ""), creditsUrl: SMARTSITE_CREDITS_URL };
      } else {
        out = { parcelId, ...study(kind, "failed"), message: String(body.message ?? "The study could not be produced just now.") };
      }
      return cardResult(out, [`${out.label}: ${out.state}.`, out.headline].filter(Boolean).join("\n"));
    },

    async floodReading(parcelId) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((done) => {
        timer = setTimeout(done, READ_TIMEOUT_MS, null);
      });
      const found = await Promise.race([floodStudy(parcelId), late]);
      clearTimeout(timer);
      return found ? floodReadingOf(found) : null;
    },

    async studyStatus(parcelId) {
      const auth = requireAuthContext();
      const studies = await statuses(auth.userId, auth.devRole === true, parcelId);
      const states = studies.map((s) => `${s.label}: ${s.state}`).join("; ");
      return cardResult({ parcelId, studies }, [states, ...studies.map((s) => s.headline)].filter(Boolean).join("\n"));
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
      const headline = kind === "flood" && offset === 0 ? await floodHeadlineText(parcelId) : null;
      return cardResult(chunk, [`${chunk.fileName}: ${chunk.total} bytes.`, headline].filter(Boolean).join("\n"));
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

    async keepPlan(parcelId, plan) {
      const result = applyCreditRefusalWording(await runSmartsiteTool("save_property", { parcelNodeId: parcelId, plan }, { webFree: true }));
      const body = bodyOf(result);
      const credit = body.status === "credit_required";
      const kept = !result.isError && !credit && body.status !== "refused";
      const message = kept ? "Saved. The plan is kept on this property." : String(body.reasonDisplayText ?? body.message ?? "That could not be saved just now.");
      return cardResult({ parcelId, kept, message, creditsUrl: credit ? SMARTSITE_CREDITS_URL : null }, message);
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
