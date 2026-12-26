/**
 * The live backend. Charged work goes through runSmartsiteTool: the same code, charge, 30-day rule and give-back as
 * find_parcel, get_smart_site and export_instrument. study_status and get_report only read (the ledger's activity
 * list, the job status, the finished file) and never call the charge routes.
 */

import { GROUND_TILE_URL_TEMPLATE } from "../card/panel-lib.js";
import { cortexFetch, loadCortexClientConfig } from "../cortex-client.js";
import { REPORT_KIND_ACTION } from "@workspace/db/smartsite-credits";
import { buildEngineGateHeaders, loadEngineApiConfig } from "../engine-client.js";
import { SMARTSITE_CREDITS_URL } from "../entitlement.js";
import { upstreamData } from "../export-instrument.js";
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

/** The study's drawable layers as one JSON string; null when the engine has no study to give. */
async function floodMapText(parcelId: string, offset: number): Promise<string | null> {
  const hit = floodMapCache.get(parcelId);
  if (hit && (offset > 0 || Date.now() - hit.at < FLOOD_MAP_CACHE_MS)) return hit.text;
  const config = loadEngineApiConfig();
  if (!config) return null;
  const r = engineRead("flood", parcelId);
  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}${r.path}/study`, {
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        Accept: "application/json",
        ...buildEngineGateHeaders({ packageId: r.packageId, callerTier: "public-paid", credentialId: r.credentialId }),
      },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const layers = floodMapLayers(await res.json().catch(() => null));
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
  };
}
