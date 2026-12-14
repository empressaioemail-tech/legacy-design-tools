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
  enginePath: (id: string, variant?: string) => string;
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
