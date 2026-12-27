/**
 * site-context/1 through export_instrument (kind "sitecontext"; contract 7.9 Ask 3, hauska-engine #698).
 *
 * One call: read the property's site-facts document (the same read as get_site_facts: one lookup, charged by the server route once per
 * property per 30 days), pass ITS referencePoint and parcelPolygon ring to the engine so the frame is the site-facts frame, ask the engine
 * to author site-context/1, and hand each file back by reference: one signed 30-day link per part (document, terrain heights, optional
 * mesh, orthophoto). The links are not inside the hashed document, so the document's sha256 never depends on them. Nothing here
 * invents a value: a refusal from the engine or a not_on_record site-facts frame is returned as it is.
 */
import type { ToolResult } from "./tools-types.js";
import { buildEngineGateHeaders, loadEngineApiConfig, type EngineApiConfig } from "./engine-client.js";
import { exportFileName, formatsFor } from "./export-formats.js";
import { LONG_LINK_TTL_MS, mintFileLink, type FileLinkKind } from "./file-links.js";
import { SITE_CONTEXT_CREDENTIAL_ID, SITE_CONTEXT_PACKAGE_ID } from "./export-link-routes.js";

const TOOL = "export_instrument";
const KIND = "sitecontext";
const REFRESH_TIMEOUT_MS = 55_000;

const PART_KIND: Record<string, FileLinkKind> = {
  document: "site-context-document",
  terrain: "site-context-terrain",
  mesh: "site-context-mesh",
  orthophoto: "site-context-orthophoto",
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
};
export type SiteContextExportDeps = { loadConfig?: () => EngineApiConfig | null; fetchImpl?: typeof fetch };

export async function executeSiteContextExport(args: SiteContextExportArgs, deps: SiteContextExportDeps = {}): Promise<ToolResult> {
  const config = (deps.loadConfig ?? loadEngineApiConfig)();
  if (!config) return declared("degraded", "engine_api_not_configured", "Site context is temporarily unavailable. Everything else still works. Try again in a minute.");
  const fetchImpl = deps.fetchImpl ?? fetch;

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

  let res: Response;
  try {
    res = await fetchImpl(`${config.baseUrl}/v1/property-nodes/${encodeURIComponent(args.parcelNodeId)}/site-context-1/refresh`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        "content-type": "application/json",
        ...buildEngineGateHeaders({ packageId: SITE_CONTEXT_PACKAGE_ID, callerTier: "public-paid", credentialId: SITE_CONTEXT_CREDENTIAL_ID }),
      },
      body: JSON.stringify({ referencePoint: { lon, lat }, lotRing: ring, ...(args.includeMesh ? { includeMesh: true } : {}) }),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
  } catch (err) {
    const aborted = (err as { name?: string } | null)?.name === "TimeoutError" || (err as { name?: string } | null)?.name === "AbortError";
    return declared("error", aborted ? "engine_timeout" : "engine_unreachable", "Site context could not be made just now. Try again in a minute.");
  }
  const body = asRecord(await res.json().catch(() => ({})));
  if (!res.ok) {
    return declared("error", typeof body.error === "string" ? body.error : "site_context_failed", "Site context could not be made for this property. Nothing was added to it.", {
      ...(typeof body.message === "string" ? { engineMessage: body.message } : {}),
    });
  }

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
          documentSha256: document.sha256 ?? null,
          ...(download ? { download } : {}),
        }),
      },
    ],
    isError: false,
  };
}
