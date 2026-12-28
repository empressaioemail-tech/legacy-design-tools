/**
 * Download-link routes for the site plan and terrain files, one per format. Each streams from engine-api's own download
 * route, the way the flood and feasibility routes do, under the gate package the upstream (hauska-mcp-server) uses:
 *   site-plan-export  GET /v1/property-nodes/{id}/site-plan-export/download?format=pdf-site-plan|dxf-site-plan|ifc-site-plan
 *   terrain-export    GET /v1/property-nodes/{id}/terrain-export/download?format=glb|ifc|dxf-3dface|dxf-contour
 */
import { exportFileName, formatsFor } from "./export-formats.js";
import type { FileLinkKind } from "./file-links.js";

export const SITE_PLAN_PACKAGE_ID = "site-plan-export";
export const TERRAIN_PACKAGE_ID = "terrain-export";
/** Own credential ids, so gate-front logs tell these links from the feasibility and flood ones. */
export const SITE_PLAN_CREDENTIAL_ID = "smartsite-mcp-site-plan";
export const TERRAIN_CREDENTIAL_ID = "smartsite-mcp-terrain";

export type EngineStreamRoute = {
  kind: FileLinkKind;
  /** variant: the footprintKey of a with-building site plan (terrain never has one). */
  enginePath: (id: string, variant?: string, ref?: string) => string;
  packageId: string;
  credentialId: string | undefined;
  contentType: string;
  filename: (id: string) => string;
};

export function engineStreamRoutes(): EngineStreamRoute[] {
  const out: EngineStreamRoute[] = [];
  for (const [kind, segment, packageId, credentialId] of [
    ["siteplan", "site-plan-export", SITE_PLAN_PACKAGE_ID, SITE_PLAN_CREDENTIAL_ID],
    ["terrain", "terrain-export", TERRAIN_PACKAGE_ID, TERRAIN_CREDENTIAL_ID],
  ] as const) {
    for (const spec of formatsFor(kind)) {
      if (!spec.linkKind) continue;
      out.push({
        kind: spec.linkKind,
        enginePath: (id, variant) =>
          `/v1/property-nodes/${encodeURIComponent(id)}/${segment}/download?format=${encodeURIComponent(spec.upstream)}${kind === "siteplan" && variant ? `&footprint=${encodeURIComponent(variant)}` : ""}`,
        packageId,
        credentialId,
        contentType: spec.contentType,
        // the route hands over an already-sanitised id
        filename: (id) => exportFileName(spec, id),
      });
    }
  }
  return out;
}

export const SITE_CONTEXT_PACKAGE_ID = "site-context-1";
export const SITE_CONTEXT_CREDENTIAL_ID = "smartsite-mcp-site-context";

/**
 * site-context/1 parts (hauska-engine #698): each streams from engine-api's site-context-1 download route. The engine's opaque store
 * `ref` is signed into the link (never typed by a caller), and the engine only serves a ref for its own parcel and part.
 */
export function siteContextRoutes(): EngineStreamRoute[] {
  const parts = [
    ["site-context-document", "document", "application/json", "json"],
    ["site-context-terrain", "terrain", "application/octet-stream", "f32"],
    ["site-context-mesh", "mesh", "model/gltf-binary", "glb"],
    ["site-context-orthophoto", "orthophoto", "image/png", "png"],
    // the flood study's standing water per design storm, on the terrain grid
    ["site-context-ponding-2yr", "ponding-2yr", "application/octet-stream", "f32"],
    ["site-context-ponding-10yr", "ponding-10yr", "application/octet-stream", "f32"],
    ["site-context-ponding-25yr", "ponding-25yr", "application/octet-stream", "f32"],
    ["site-context-ponding-100yr", "ponding-100yr", "application/octet-stream", "f32"],
    ["site-context-ponding-500yr", "ponding-500yr", "application/octet-stream", "f32"],
  ] as const;
  return parts.map(([kind, part, contentType, ext]) => ({
    kind,
    enginePath: (id: string, _variant?: string, ref?: string) =>
      `/v1/property-nodes/${encodeURIComponent(id)}/site-context-1/download?part=${part}&ref=${encodeURIComponent(ref ?? "")}`,
    packageId: SITE_CONTEXT_PACKAGE_ID,
    credentialId: SITE_CONTEXT_CREDENTIAL_ID,
    contentType,
    filename: (id: string) => `site-context-1-${id}.${part}.${ext}`,
  }));
}

export const SITE_FACTS_PACKAGE_ID = "site-facts-1";
export const SITE_FACTS_CREDENTIAL_ID = "smartsite-mcp-site-facts";

/** get_site_facts: the served site-facts/1 bytes, streamed from engine-api's site-facts-1 download route. Ref signed into the link. */
export function siteFactsRoutes(): EngineStreamRoute[] {
  return [
    {
      kind: "site-facts-document",
      enginePath: (id: string, _variant?: string, ref?: string) =>
        `/v1/property-nodes/${encodeURIComponent(id)}/site-facts-1/download?ref=${encodeURIComponent(ref ?? "")}`,
      packageId: SITE_FACTS_PACKAGE_ID,
      credentialId: SITE_FACTS_CREDENTIAL_ID,
      contentType: "application/json",
      filename: (id: string) => `site-facts-1-${id}.json`,
    },
  ];
}
