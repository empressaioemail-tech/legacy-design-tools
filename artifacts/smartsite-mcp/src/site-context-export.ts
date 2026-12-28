/**
 * site-context/1 through export_instrument (kind "sitecontext"; contract 7.9 Ask 3, hauska-engine #698).
 *
 * One call: read the property's site-facts document (the same read as get_site_facts: one lookup, charged by the server route once per
 * property per 30 days), pass ITS referencePoint and parcelPolygon ring to the engine so the frame is the site-facts frame, ask the engine
 * to author site-context/1, and hand each file back by reference: one signed 30-day link per part (document, terrain heights, optional
 * mesh, orthophoto, and one ponding grid per design storm when the account has the flood study; building outlines are inside the
 * document). The links are not inside the hashed document, so the document's sha256 never depends on them. Nothing here
 * invents a value: a refusal from the engine or a not_on_record site-facts frame is returned as it is.
 *
 * The engine composes synchronously from live USGS and USDA services and can take longer than a host waits for a tool (66 s
 * measured). So the build is held here: a call that outlasts its budget answers "being prepared", a repeat ask joins the same
 * build and gets the same document. Every part is listed in `parts`, a missing one with the reason.
 */
import type { ToolResult } from "./tools-types.js";
import { buildEngineGateHeaders, loadEngineApiConfig, type EngineApiConfig } from "./engine-client.js";
import { exportFileName, formatsFor } from "./export-formats.js";
import { LONG_LINK_TTL_MS, mintFileLink, type FileLinkKind } from "./file-links.js";
import { SITE_CONTEXT_CREDENTIAL_ID, SITE_CONTEXT_PACKAGE_ID } from "./export-link-routes.js";

const TOOL = "export_instrument";
const KIND = "sitecontext";
/** How long one tool call waits (the site-facts read included) before it answers "being prepared". */
const CALL_BUDGET_MS = 25_000;
const BUILD_TIMEOUT_MS = 5 * 60_000;
const POLL_AFTER_MS = 30_000;
/** A finished build with every part answers repeat asks for this long (same document, same sha256). */
const KEEP_COMPLETE_MS = 30 * 60_000;
/** A build missing a part to a passing failure, or a failed build, waits this long for its caller to come back... */
const KEEP_UNCOLLECTED_MS = 10 * 60_000;
/** ...and once handed over is dropped after this, so a later ask draws it again. */
const KEEP_PARTIAL_MS = 60_000;
/** The engine's words for a read that failed this time and may work next time. */
const PASSING_REASON = /failed this run|HTTP (429|5\d\d)|timed? ?out|still being prepared/i;
/** `ponding` is the one part with several files, one per storm (`ponding-100yr`); `buildings` is in the document itself. */
const PARTS = ["terrain", "mesh", "orthophoto", "buildings", "ponding"] as const;

const PART_KIND: Record<string, FileLinkKind> = {
  document: "site-context-document",
  terrain: "site-context-terrain",
  mesh: "site-context-mesh",
  orthophoto: "site-context-orthophoto",
  "ponding-2yr": "site-context-ponding-2yr",
  "ponding-10yr": "site-context-ponding-10yr",
  "ponding-25yr": "site-context-ponding-25yr",
  "ponding-100yr": "site-context-ponding-100yr",
  "ponding-500yr": "site-context-ponding-500yr",
};

function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function declared(status: "error" | "degraded", reason: string, message: string, extra: Record<string, unknown> = {}): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify({ status, tool: TOOL, kind: KIND, reason, message, ...extra }) }], isError: true };
}

export type SiteFactsBody = { ok: true; text: string } | { ok: false; result: ToolResult };

export type SiteContextExportArgs = {
  parcelNodeId: string;
  /** The site-facts document for this property (the get_site_facts read), as the server route returns it. */
  readSiteFacts: () => Promise<SiteFactsBody>;
  includeMesh?: boolean;
  /**
   * Whether this account may see the property's Flood and Drainage study (the card's own rule). True asks the engine for the
   * ponding part; false records it as not run; null (could not be checked, or no reader given) records that.
   */
  floodStudyPaid?: () => Promise<boolean | null>;
};
export type SiteContextExportDeps = {
  loadConfig?: () => EngineApiConfig | null;
  fetchImpl?: typeof fetch;
  /** Test-only: the call budget and the clock. */
  budgetMs?: number;
  now?: () => number;
};

type Built = { ok: true; body: Record<string, unknown>; partial: boolean } | { ok: false; result: ToolResult };
type Held = { run: Promise<Built>; expiresAt: number | null };
/** Builds under way or just finished, per engine, lot and outline. In memory: a restart just draws again. */
const builds = new Map<string, Held>();
/** Test-only: forget every held build. */
export const forgetSiteContextBuilds = () => builds.clear();

/** The parts of an engine answer, each with its own status from the document. */
function partsOf(body: Record<string, unknown>): { part: string; status: "on_record" | "not_on_record"; reason?: string }[] {
  const document = asRecord(body.document);
  const listed = new Set((Array.isArray(body.files) ? body.files : []).map((f) => asRecord(f).part));
  return PARTS.map((part) => {
    const inDocument = asRecord(document[part]);
    const present =
      part === "buildings" ? typeof inDocument.status === "string" && inDocument.status !== "not_on_record"
      : part === "ponding" ? [...listed].some((p) => typeof p === "string" && p.startsWith("ponding-"))
      : listed.has(part);
    if (present) return { part, status: "on_record" as const };
    const reason = typeof inDocument.reason === "string" ? inDocument.reason : "no file came back for this part on this run";
    return { part, status: "not_on_record" as const, reason };
  });
}

/** A part lost to a passing failure (not one the sources simply do not have). */
const lostPart = (body: Record<string, unknown>) => partsOf(body).some((p) => p.status === "not_on_record" && PASSING_REASON.test(p.reason ?? ""));
const onRecordCount = (body: Record<string, unknown>) => partsOf(body).filter((p) => p.status === "on_record").length;

/** One engine compose, asked a second time when it cannot be reached or a part was lost to a passing failure. */
async function compose(url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Built> {
  let best: Record<string, unknown> | null = null;
  let failure: ToolResult | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(BUILD_TIMEOUT_MS) });
    } catch (err) {
      const aborted = (err as { name?: string } | null)?.name === "TimeoutError" || (err as { name?: string } | null)?.name === "AbortError";
      failure = declared("error", aborted ? "engine_timeout" : "engine_unreachable", "Site context could not be made just now. Try again in a minute.");
      if (aborted) break;
      continue;
    }
    const body = asRecord(await res.json().catch(() => ({})));
    if (!res.ok) {
      failure = declared("error", typeof body.error === "string" ? body.error : "site_context_failed", "Site context could not be made for this property. Nothing was added to it.", {
        ...(typeof body.message === "string" ? { engineMessage: body.message } : {}),
      });
      if (res.status >= 500) continue;
      break;
    }
    if (!best || onRecordCount(body) > onRecordCount(best)) best = body;
    if (!lostPart(best)) break;
  }
  return best ? { ok: true, body: best, partial: lostPart(best) } : { ok: false, result: failure! };
}

function inProgress(): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "in_progress",
          tool: TOOL,
          kind: KIND,
          state: "running",
          pollAfterMs: POLL_AFTER_MS,
          message: "Site context is being prepared (terrain, mesh, aerial image, buildings and storm ponding). Ask for it again with the same parcelNodeId in a minute and the finished files will be returned; asking again does not start it over or charge again.",
        }),
      },
    ],
    isError: false,
  };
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

export async function executeSiteContextExport(args: SiteContextExportArgs, deps: SiteContextExportDeps = {}): Promise<ToolResult> {
  const config = (deps.loadConfig ?? loadEngineApiConfig)();
  if (!config) return declared("degraded", "engine_api_not_configured", "Site context is temporarily unavailable. Everything else still works. Try again in a minute.");
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const started = now();

  const facts = await args.readSiteFacts();
  if (!facts.ok) return facts.result;
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(facts.text) as Record<string, unknown>;
  } catch {
    return declared("error", "site_facts_unreadable", "The property's site facts could not be read just now. Try again in a minute.");
  }
  const f = asRecord(doc.facts);
  const refField = asRecord(f.referencePoint);
  const ref = asRecord(refField.value);
  const poly = asRecord(asRecord(f.parcelPolygon).value);
  const ring = poly.ring;
  const lon = ref.lon;
  const lat = ref.lat;
  if (refField.status === "not_on_record" || typeof lon !== "number" || typeof lat !== "number" || !Array.isArray(ring) || ring.length < 3) {
    return declared(
      "error",
      "site_context_needs_outline",
      "Site context needs the property's outline and placement point, and this property's record does not carry them. Nothing was made.",
    );
  }

  const url = `${config.baseUrl}/v1/property-nodes/${encodeURIComponent(args.parcelNodeId)}/site-context-1/refresh`;
  const paid = args.floodStudyPaid ? await args.floodStudyPaid().catch(() => null) : null;
  const payload = JSON.stringify({
    referencePoint: { lon, lat },
    lotRing: ring,
    ...(args.includeMesh ? { includeMesh: true } : {}),
    includeBuildings: true,
    ponding: paid === true ? "include" : paid === false ? "not_run" : "unchecked",
  });
  const key = `${url}|${payload}`;
  for (const [k, held] of builds) if (held.expiresAt !== null && held.expiresAt <= now()) builds.delete(k);
  let held = builds.get(key);
  if (!held) {
    const init: RequestInit = {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        "content-type": "application/json",
        ...buildEngineGateHeaders({ packageId: SITE_CONTEXT_PACKAGE_ID, callerTier: "public-paid", credentialId: SITE_CONTEXT_CREDENTIAL_ID }),
      },
      body: payload,
    };
    const fresh: Held = { run: compose(url, init, fetchImpl), expiresAt: null };
    void fresh.run.then(
      (built) => (fresh.expiresAt = now() + (built.ok && !built.partial ? KEEP_COMPLETE_MS : KEEP_UNCOLLECTED_MS)),
      () => builds.delete(key),
    );
    builds.set(key, fresh);
    if (builds.size > 200) builds.delete(builds.keys().next().value!);
    held = fresh;
  }
  const built = await within(held.run, Math.max(0, (deps.budgetMs ?? CALL_BUDGET_MS) - (now() - started)));
  if (!built) return inProgress();
  // A failure is told once; a result with a lost part answers briefly, then a new ask draws it again.
  if (!built.ok) {
    builds.delete(key);
    return built.result;
  }
  if (built.partial) held.expiresAt = Math.min(held.expiresAt ?? Infinity, now() + KEEP_PARTIAL_MS);
  const body = built.body;

  const document = asRecord(body.document);
  const specName = formatsFor("sitecontext")[0]!;
  // The engine lists the document both as documentFile and inside files[] (hauska-engine #698): one entry per part.
  const listed = [asRecord(body.documentFile), ...(Array.isArray(body.files) ? body.files.map(asRecord) : [])];
  const parts = listed.filter((p, i) => listed.findIndex((q) => q.part === p.part) === i);
  const files = parts.map((p) => {
    const part = typeof p.part === "string" ? p.part : "";
    const kind = PART_KIND[part];
    const link =
      kind && typeof p.ref === "string"
        ? mintFileLink(kind, args.parcelNodeId, undefined, undefined, { ttlMs: LONG_LINK_TTL_MS, ref: p.ref })
        : null;
    return {
      part,
      fileName: typeof p.fileName === "string" ? p.fileName : exportFileName(specName, args.parcelNodeId),
      contentType: p.contentType,
      byteCount: typeof p.byteLength === "number" ? p.byteLength : p.byteCount,
      byteLength: typeof p.byteLength === "number" ? p.byteLength : p.byteCount,
      sha256: p.sha256,
      ...(link ? { url: link.url, expiresAt: link.expiresAt } : { linkUnavailable: "links are not configured on this server" }),
    };
  });
  // The file handoff every export carries (naevus-handoff.ts) names one file: the document. files[] is unchanged.
  const main = files.find((x) => x.part === "document") as Record<string, unknown> | undefined;
  const download =
    main && typeof main.url === "string"
      ? {
          contentType: main.contentType,
          fileName: main.fileName,
          byteCount: main.byteCount,
          url: main.url,
          expiresAt: main.expiresAt,
          expectedSha256: main.sha256,
        }
      : null;
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "ok",
          tool: TOOL,
          kind: KIND,
          parcelNodeId: args.parcelNodeId,
          format: specName.upstream,
          requestedFormat: specName.word,
          siteContext: { schema: document.schema ?? null, parcelId: document.parcelId ?? null, sha256: document.sha256 ?? null },
          // One link per part, valid 30 days. They are not part of the document, so its sha256 does not depend on them.
          files,
          // Every part the document can carry, with its status: a part with no file says why.
          parts: partsOf(body),
          documentSha256: document.sha256 ?? null,
          ...(download ? { download } : {}),
        }),
      },
    ],
    isError: false,
  };
}
