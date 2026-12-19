/**
 * GIS layer URLs on code hosts the factory never fetches (#458 / Nick 2026-12-07).
 * Zoning polygon layers must not be registered on these hosts; refuse at read time.
 */
export const ZONING_LAYER_RULED_OFF_HOSTS = Object.freeze([
  Object.freeze({
    id: "municode",
    match: /(^|\.)municode\.com$/i,
    ruling: "Nick 2026-12-07: hand-collected values only",
  }),
  Object.freeze({
    id: "ecode360",
    match: /(^|\.)(ecode360|generalcode)\.com$/i,
    ruling: "Nick 2026-12-07: hand-collected values only",
  }),
]);

export function ruledOffZoningLayerHost(
  url: string,
): { id: string; ruling: string } | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
  const hit = ZONING_LAYER_RULED_OFF_HOSTS.find((h) => h.match.test(host));
  return hit ? { id: hit.id, ruling: hit.ruling } : null;
}

export class ZoningLayerHostRefusedError extends Error {
  readonly code = "ZONING_LAYER_HOST_RULED_OFF";
  readonly hostId: string;

  constructor(hostId: string, layerUrl: string) {
    super(
      `ZONING_LAYER_HOST_RULED_OFF: ${hostId} — layer URL refused (${layerUrl})`,
    );
    this.name = "ZoningLayerHostRefusedError";
    this.hostId = hostId;
  }
}