/**
 * Short-lived download links for export files (PDF, CSV, GeoJSON, DXF, IFC, GLB) (QA 2026-09-29, fix register
 * B3/C3: the feasibility PDF came back as ~17 MB of inline base64, which
 * overflows most agent contexts).
 *
 * A link is minted only after the export's paid gate has passed. It names the
 * parcel and the kind, expires after FILE_LINK_TTL_MS, and is signed with
 * SMARTSITE_FILE_LINK_SECRET. With that secret unset no link is minted and the
 * export keeps returning the bytes inline, so turning this on is a config step.
 * Anyone holding an unexpired link can download that one PDF, the same model as
 * a presigned storage URL.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const FILE_LINK_TTL_MS = 15 * 60 * 1000;
export type FileLinkKind =
  | "feasibility"
  | "flood"
  | "flood-data"
  | "flood-zones"
  | "siteplan-pdf"
  | "siteplan-dxf"
  | "siteplan-ifc"
  | "terrain-glb"
  | "terrain-dxf-contour"
  | "terrain-dxf-surface"
  | "terrain-ifc"
  | "terrain-pdf"
  // flood-study/1 (contract 7.9): the document and the waterSurface values file named inside it.
  | "flood-study"
  | "flood-study-grid"
  // site-context/1 (contract 7.9 Ask 3): the document and its parts.
  | "site-context-document"
  | "site-context-terrain"
  | "site-context-mesh"
  | "site-context-orthophoto"
  | "site-context-ponding-2yr"
  | "site-context-ponding-10yr"
  | "site-context-ponding-25yr"
  | "site-context-ponding-100yr"
  | "site-context-ponding-500yr"
  // get_site_facts: the served site-facts/1 bytes, kept by engine-api.
  | "site-facts-document";

/** Files Hauska reads later, outside a chat turn: signed for 30 days instead of the 15-minute default. */
export const LONG_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function secret(): string | null {
  return process.env.SMARTSITE_FILE_LINK_SECRET?.trim() || null;
}

/** True when a link secret is set, so there is something to sign with. */
export function fileLinksConfigured(): boolean {
  return secret() !== null;
}

function publicBase(): string {
  return (process.env.SMARTSITE_MCP_PUBLIC_URL?.trim() || "https://mcp.smartsite.cloud").replace(/\/+$/, "");
}

function sign(key: string, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function mintFileLink(
  kind: FileLinkKind,
  parcelNodeId: string,
  nowMs: number = Date.now(),
  /** A with-building run: its 16-hex footprintKey (site plan) or scenarioKey (flood). Absent = the plain file, link bytes unchanged. */
  variant?: string,
  /**
   * ttlMs: how long the link lives (default 15 minutes). ref: an opaque engine store reference (site-context parts, a kept
   * flood-study file), signed into the link. sha256: the hash handed out with the link; the route serves those bytes or nothing.
   */
  extra: { ttlMs?: number; ref?: string; sha256?: string } = {},
): { url: string; expiresAt: string } | null {
  const key = secret();
  if (!key) return null;
  const exp = nowMs + (extra.ttlMs ?? FILE_LINK_TTL_MS);
  const body: Record<string, unknown> = { k: kind, p: parcelNodeId, e: exp };
  if (variant) body.v = variant;
  if (extra.ref) body.r = extra.ref;
  if (extra.sha256) body.h = extra.sha256;
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  return {
    url: `${publicBase()}/files/${kind}/${payload}.${sign(key, payload)}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyFileLink(
  kind: FileLinkKind,
  token: string,
  nowMs: number = Date.now(),
): { parcelNodeId: string; variant?: string; ref?: string; sha256?: string } | { refused: "unsigned" | "expired" | "invalid" } {
  const key = secret();
  if (!key) return { refused: "unsigned" };
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return { refused: "invalid" };
  const expected = Buffer.from(sign(key, payload));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return { refused: "invalid" };
  let body: { k?: unknown; p?: unknown; e?: unknown; v?: unknown; r?: unknown; h?: unknown };
  try {
    body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { refused: "invalid" };
  }
  if (body.k !== kind || typeof body.p !== "string" || typeof body.e !== "number") return { refused: "invalid" };
  if (body.e < nowMs) return { refused: "expired" };
  if (body.v !== undefined && (typeof body.v !== "string" || !/^[0-9a-f]{16}$/.test(body.v))) return { refused: "invalid" };
  if (body.r !== undefined && (typeof body.r !== "string" || body.r.length === 0 || body.r.length > 1000)) return { refused: "invalid" };
  if (body.h !== undefined && (typeof body.h !== "string" || !/^[0-9a-f]{64}$/.test(body.h))) return { refused: "invalid" };
  return {
    parcelNodeId: body.p,
    ...(typeof body.v === "string" ? { variant: body.v } : {}),
    ...(typeof body.r === "string" ? { ref: body.r } : {}),
    ...(typeof body.h === "string" ? { sha256: body.h } : {}),
  };
}
