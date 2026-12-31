/**
 * What a file or card link carries so the AI can file it in Naevus (import_from_url) without ever handling bytes,
 * and so Naevus can record what it was derived from. The two products have no account link; these fields are the contract.
 *
 * Text here passes the customer-words filter (customer-payload.ts), so it names no tool.
 */

import { FILE_LINK_TTL_MS } from "./file-links.js";
import { exportFileName, formatsFor, type ExportKindName } from "./export-formats.js";
import type { ToolResult } from "./tools-types.js";

export const FILE_FILING_NOTE =
  "To file this in Naevus, give Naevus this link to import, with the file name, type and sha256 shown here. Never download, paste or re-encode the file.";
/** Asking again inside the study's 30 days uses no credits, and hands out a newly signed link. */
export const SHORT_LINK_NOTE = "This link works for 15 minutes. Ask again within 30 days for a new one at no charge.";

function isShortLink(expiresAt: unknown): boolean {
  const at = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
  return Number.isFinite(at) && at - Date.now() <= FILE_LINK_TTL_MS;
}

export const CARD_FILING_NOTE =
  "This link is the live property card. Give the link to Naevus for the property room. Never download, save or paste the page.";

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/** The card page's name and type, for the card share link. */
export function cardFileFields(parcelId: string, linkId: string): { readId: string; fileName: string; contentType: string; filing: string } {
  return {
    readId: linkId,
    fileName: `property-card-${parcelId.replace(/[^0-9A-Za-z_-]/g, "_")}.html`,
    contentType: "text/html",
    filing: CARD_FILING_NOTE,
  };
}

/**
 * get_smart_site's readId: the record's own runId (the same across reads until the record is updated), else when it
 * was read. A list gets one per parcel. A result with neither (a refusal, a short row) is left alone.
 */
export function withReadId<T extends ToolResult>(result: T): T {
  if (result.isError) return result;
  const tag = (body: Record<string, unknown>): Record<string, unknown> => {
    const parcel = str(body.parcelNodeId);
    const at = str(body.readAt) ?? str(body.bakedAt);
    const readId = str(body.runId) ?? (parcel && at ? `read:${parcel}:${at}` : null);
    const parcels = Array.isArray(body.parcels) ? body.parcels.map((p) => (rec(p) ? tag(rec(p)!) : p)) : null;
    return { ...body, ...(readId ? { readId } : {}), ...(parcels ? { parcels } : {}) };
  };
  const content = result.content.map((part) => {
    if (part.type !== "text") return part;
    try {
      const body = rec(JSON.parse(part.text));
      if (!body || !(str(body.parcelNodeId) || Array.isArray(body.parcels))) return part;
      return { ...part, text: JSON.stringify(tag(body)) };
    } catch {
      return part;
    }
  });
  const structured = rec(result.structuredContent);
  return { ...result, content, ...(structured ? { structuredContent: tag(structured) } : {}) };
}

/**
 * A finished export_instrument file gains readId (the run that made it) and any file name it lacked. parcelNodeId,
 * download.contentType, download.expectedSha256, url and expiresAt are already there. Every other result is unchanged.
 */
export function withExportHandoff(result: ToolResult): ToolResult {
  const first = result.content[0];
  if (result.isError || first?.type !== "text") return result;
  let body: Record<string, unknown> | null;
  try {
    body = rec(JSON.parse(first.text));
  } catch {
    return result;
  }
  const download = rec(body?.download);
  const parcelNodeId = str(body?.parcelNodeId);
  const kind = str(body?.kind) as ExportKindName | null;
  if (!body || body.status !== "ok" || !download || !parcelNodeId || !kind) return result;
  const format = str(body.requestedFormat);
  const spec = formatsFor(kind).find((f) => f.word === format) ?? formatsFor(kind)[0]!;
  // The engine's own id for the run first, then when the run finished, then the bytes themselves.
  const sha = str(download.expectedSha256) ?? str(download.sha256);
  const run =
    str(download.exportId) ?? str(body.jobRef) ?? str(body.generatedAt) ?? str(download.generatedAt) ?? (sha ? `sha256-${sha}` : null);
  const csv = rec(body.dataCsv);
  const csvSpec = formatsFor("flood").find((f) => f.word === "csv")!;
  const next = {
    ...body,
    ...(run ? { readId: `${kind}:${parcelNodeId}:${run}` } : {}),
    download: { ...download, fileName: str(download.fileName) ?? exportFileName(spec, parcelNodeId) },
    ...(csv ? { dataCsv: { ...csv, fileName: str(csv.fileName) ?? exportFileName(csvSpec, parcelNodeId) } } : {}),
    ...(str(download.url) && isShortLink(download.expiresAt) ? { linkNote: SHORT_LINK_NOTE } : {}),
    ...(str(download.url) ? { filing: FILE_FILING_NOTE } : {}),
  };
  return { ...result, content: [{ type: "text", text: JSON.stringify(next) }, ...result.content.slice(1)] };
}
