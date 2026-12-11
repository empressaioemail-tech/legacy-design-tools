/**
 * 48339 integration dry batch (2026-12-11): txgio-ingest got HTTP 403 from data.geographic.texas.gov (TxGIO's
 * CloudFront front door) while hauska-factory's acquire-stratmap-roll read the same zip from TxGIO's public bucket
 * (data.tnris.org) with an honest user agent (factory #439). The LDT downloader must use the same source path.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_UA, HONEST_UA, downloadToFile } from "../download";
import { resolveTxgioCounty, txgioDownloadUrl } from "../txgio/counties";

const BUCKET_48339 =
  "https://s3.amazonaws.com/data.tnris.org/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels_48339_lp.zip";

describe("TxGIO county zip source path", () => {
  let dir: string;
  const seen: { url: string; ua: string | null }[] = [];
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "txgio-src-"));
    seen.length = 0;
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });
  const stubFetch = (body: string, headers: Record<string, string> = {}) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
        seen.push({ url, ua: init?.headers?.["User-Agent"] ?? null });
        return new Response(body, { status: 200, headers });
      }),
    );

  it("resolves 48339 to the public bucket, never the CloudFront host", () => {
    expect(txgioDownloadUrl("48339")).toBe(BUCKET_48339);
    expect(resolveTxgioCounty("48339")?.downloadUrl).toBe(BUCKET_48339);
    expect(resolveTxgioCounty("Montgomery")?.downloadUrl).not.toContain("data.geographic.texas.gov");
  });

  it("downloads the bucket URL with the HONEST user agent, not a browser one", async () => {
    stubFetch("zipbytes");
    const path = await downloadToFile(txgioDownloadUrl("48339"), dir);
    expect(seen).toEqual([{ url: BUCKET_48339, ua: HONEST_UA }]);
    expect(HONEST_UA).not.toMatch(/Mozilla|Chrome|Safari/);
    expect((await readFile(path)).toString()).toBe("zipbytes");
  });

  it("keeps the size check: a short file against the bucket's Content-Length is a failed download", async () => {
    stubFetch("12345", { "content-length": "10" });
    await expect(downloadToFile(txgioDownloadUrl("48339"), dir)).rejects.toThrow(/download incomplete: 5 bytes.*Content-Length 10/);
  });

  it("a matching Content-Length passes", async () => {
    stubFetch("12345", { "content-length": "5" });
    await expect(downloadToFile(txgioDownloadUrl("48339"), dir)).resolves.toContain("stratmap25-landparcels_48339_lp.zip");
  });

  it("other hosts keep their existing identity (this change is scoped to the TxGIO bucket)", async () => {
    stubFetch("x");
    await downloadToFile("https://example.org/roll.zip", dir);
    expect(seen[0].ua).toBe(BROWSER_UA);
  });
});
