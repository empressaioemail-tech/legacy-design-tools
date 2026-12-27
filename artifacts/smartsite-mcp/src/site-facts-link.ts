/**
 * The download link for a get_site_facts answer. A document copied through a chat can change on the way, so the answer also carries a
 * link to the exact bytes it returned, with their sha256. Cortex keeps no copy and `retrievedAt` is inside the document, so the bytes
 * are kept by engine-api (site-facts-1/store) and the link serves those, never a rebuild.
 *
 * Two hashes, the same split as flood-study: `documentSha256` is the document's own `sha256` field (canonical JSON without that key);
 * `sha256` = `expectedSha256` = the file's bytes. No charge: the lookup was charged when the document was read.
 */
import { buildEngineGateHeaders, loadEngineApiConfig, type EngineApiConfig } from "./engine-client.js";
import { SITE_FACTS_CREDENTIAL_ID, SITE_FACTS_PACKAGE_ID } from "./export-link-routes.js";
import { sha256Hex } from "./file-hash.js";
import { fileLinksConfigured, LONG_LINK_TTL_MS, mintFileLink } from "./file-links.js";

/** The document is already in hand; a slow store must not hold it back. */
const STORE_TIMEOUT_MS = 8_000;

export type SiteFactsDownload = {
  format: "json-site-facts-1";
  contentType: "application/json";
  fileName: string;
  byteCount: number;
  byteLength: number;
  sha256: string;
  documentSha256: string | null;
  url: string;
  expiresAt: string;
  expectedSha256: string;
};

/** The second content item: the link, or in one line why there is none. */
export type SiteFactsLinkResult = { download: SiteFactsDownload } | { linkUnavailable: string };

export type SiteFactsLinkDeps = {
  loadConfig?: () => EngineApiConfig | null;
  fetchImpl?: typeof fetch;
};

const NOT_STORED = "The download link could not be made just now. The document above is complete.";

export async function siteFactsDownloadLink(documentText: string, deps: SiteFactsLinkDeps = {}): Promise<SiteFactsLinkResult> {
  let doc: { schema?: unknown; parcelId?: unknown; sha256?: unknown } | null;
  try {
    doc = JSON.parse(documentText) as typeof doc;
  } catch {
    return { linkUnavailable: NOT_STORED };
  }
  if (doc?.schema !== "site-facts/1" || typeof doc.parcelId !== "string") return { linkUnavailable: NOT_STORED };
  if (!fileLinksConfigured()) return { linkUnavailable: "Download links are not configured on this server. The document above is complete." };
  const config = (deps.loadConfig ?? loadEngineApiConfig)();
  if (!config) return { linkUnavailable: NOT_STORED };

  const parcelId = doc.parcelId;
  const bytes = Buffer.from(documentText, "utf8");
  const sha256 = sha256Hex(bytes);
  let ref: string;
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${config.baseUrl}/v1/property-nodes/${encodeURIComponent(parcelId)}/site-facts-1/store`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        "content-type": "application/json",
        ...buildEngineGateHeaders({ packageId: SITE_FACTS_PACKAGE_ID, callerTier: "public-paid", credentialId: SITE_FACTS_CREDENTIAL_ID }),
      },
      body: bytes,
      signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
    });
    const stored = res.ok ? ((await res.json()) as { ref?: unknown; sha256?: unknown }) : null;
    // A store that kept other bytes than these gets no link.
    if (!stored || typeof stored.ref !== "string" || stored.sha256 !== sha256) {
      console.warn(JSON.stringify({ level: "warn", event: "site_facts_link.not_stored", status: res.status }));
      return { linkUnavailable: NOT_STORED };
    }
    ref = stored.ref;
  } catch (err) {
    console.warn(JSON.stringify({ level: "warn", event: "site_facts_link.not_stored", error: (err as { name?: string } | null)?.name ?? "error" }));
    return { linkUnavailable: NOT_STORED };
  }
  const link = mintFileLink("site-facts-document", parcelId, undefined, undefined, { ttlMs: LONG_LINK_TTL_MS, ref, sha256 });
  if (!link) return { linkUnavailable: NOT_STORED };
  return {
    download: {
      format: "json-site-facts-1",
      contentType: "application/json",
      fileName: siteFactsDownloadName(parcelId),
      byteCount: bytes.length,
      byteLength: bytes.length,
      sha256,
      documentSha256: typeof doc.sha256 === "string" ? doc.sha256 : null,
      url: link.url,
      expiresAt: link.expiresAt,
      expectedSha256: sha256,
    },
  };
}

/** The name the download answers with (the route's own Content-Disposition). */
export function siteFactsDownloadName(parcelId: string): string {
  return `site-facts-1-${parcelId.replace(/[^0-9A-Za-z_-]/g, "_")}.json`;
}
