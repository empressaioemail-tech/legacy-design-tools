/**
 * Streaming download of a CAD export to disk.
 *
 * CAD websites (WordPress fronted by various WAFs) 403 bare
 * `curl`/undici user agents, and several present certificates that
 * fail Windows schannel revocation checks — so we send a browser UA
 * and stream straight to disk (the drops are tens to hundreds of MB;
 * never buffer them).
 */

import { createWriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * The honest client identity, used for TxGIO's public bucket (data.tnris.org). That origin is open to scripted
 * clients; the CloudFront host data.geographic.texas.gov is not, and a browser UA does not change that, so this
 * code never impersonates a browser against it.
 */
export const HONEST_UA =
  "LegacyDesignTools-cad-ingest/1.0 (+county data pipeline; honest client, no browser impersonation)";

/** True for TxGIO's public bucket, the one host that is read with the honest UA and a byte-count check. */
export function isTxgioBucketUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === "data.tnris.org" || (u.hostname === "s3.amazonaws.com" && u.pathname.startsWith("/data.tnris.org/"));
  } catch {
    return false;
  }
}

export function isUrl(input: string): boolean {
  return /^https?:\/\//i.test(input);
}

/** `gs://<bucket>/<object>` — the Cloud Run job's only input path (P-169);
 *  no laptop path into the database, per the 2026-09-12 no-break-glass
 *  ruling. The job's attached service account already has ADC; no new
 *  secret or credential is required to read a project-owned bucket. */
export function isGcsUri(input: string): boolean {
  return /^gs:\/\/[^/]+\/.+/i.test(input);
}

/**
 * Download a `gs://bucket/object` URI to `destDir` using the ambient
 * Application Default Credentials (Cloud Run's attached service account
 * in production; `gcloud auth application-default login` locally for a
 * dry-run against a public/owned object). Dynamic import so a plain
 * http(s)/local-file run never pays for pulling in the GCS client.
 */
export async function downloadFromGcs(
  gsUri: string,
  destDir: string,
  log: (msg: string) => void = () => {},
): Promise<string> {
  const match = /^gs:\/\/([^/]+)\/(.+)$/i.exec(gsUri);
  if (!match) throw new Error(`not a gs:// URI: ${gsUri}`);
  const [, bucketName, objectName] = match;

  await mkdir(destDir, { recursive: true });
  const dest = join(destDir, basename(objectName));
  await mkdir(dirname(dest), { recursive: true });

  log(`downloading ${gsUri}`);
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  await storage.bucket(bucketName).file(objectName).download({ destination: dest });
  log(`saved ${dest}`);
  return dest;
}

/** Derive a safe local filename from a URL. */
export function filenameFromUrl(url: string): string {
  const path = new URL(url).pathname;
  const base = decodeURIComponent(path.split("/").pop() ?? "download");
  const safe = base.replace(/[^A-Za-z0-9._ -]/g, "_").trim();
  return safe.length > 0 ? safe : "download";
}

/**
 * Derive a `source_vintage` label from the CLI's `--file` argument
 * (local path or URL): strip query/hash and the extension, URL-decode
 * percent escapes, lowercase, collapse whitespace to dashes.
 *
 * The URL-decode matters: deriving straight off a URL used to store
 * labels like `2026%20preliminary%20appraisal%20export%20supp%200_07072026`
 * (Travis) — the encoded form leaked into `cad_property.source_vintage`.
 */
export function deriveVintage(fileArg: string): string {
  const withoutQuery = fileArg.split(/[?#]/)[0];
  let base = withoutQuery.split(/[\\/]/).pop() ?? withoutQuery;
  try {
    base = decodeURIComponent(base);
  } catch {
    // Malformed percent escape — keep the raw basename.
  }
  const withoutExt = base.replace(/\.[^.]+$/, "");
  return withoutExt.toLowerCase().replace(/\s+/g, "-");
}

/**
 * Download `url` into `destDir`, following redirects. Returns the
 * local file path.
 *
 * `filename` overrides the basename derived from the URL. Required for
 * Socrata-style endpoints where every dataset ends in `/rows.csv` —
 * without an override the four WCAD open-fetch downloads collide on
 * the same path and the last one wins.
 */
export async function downloadToFile(
  url: string,
  destDir: string,
  log: (msg: string) => void = () => {},
  filename?: string,
): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const dest = join(destDir, filename ?? filenameFromUrl(url));
  await mkdir(dirname(dest), { recursive: true });

  log(`downloading ${url}`);
  const bucket = isTxgioBucketUrl(url);
  const res = await fetch(url, {
    headers: { "User-Agent": bucket ? HONEST_UA : BROWSER_UA, Accept: "*/*" },
    redirect: "follow",
  });
  if (!res.ok || res.body === null) {
    throw new Error(`download failed: HTTP ${res.status} for ${url}`);
  }
  await pipeline(
    Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
    createWriteStream(dest),
  );
  if (bucket) {
    // The bucket sends an uncompressed Content-Length: a short file is a failed download, never a parse input.
    const want = Number(res.headers.get("content-length"));
    const got = (await stat(dest)).size;
    if (Number.isFinite(want) && want > 0 && got !== want) {
      throw new Error(`download incomplete: ${got} bytes written, the bucket served Content-Length ${want} for ${url}`);
    }
  }
  log(`saved ${dest}`);
  return dest;
}
