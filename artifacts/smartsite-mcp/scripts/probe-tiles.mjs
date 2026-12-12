#!/usr/bin/env node
/**
 * Post-deploy probe (NOT CI). Fetches one REAL Texas aerial tile through the deployed proxy and asserts 200 and
 * image/jpeg with a real body. The CI harness stubs the route, so only this proves the proxy reaches Mapbox.
 *
 *   node scripts/probe-tiles.mjs https://mcp.smartsite.cloud
 *
 * Exit 0 on success, 1 on failure. Prints status, content-type and size only (never a token).
 */
const base = (process.argv[2] || process.env.SMARTSITE_MCP_BASE_URL || "https://mcp.smartsite.cloud").replace(/\/+$/, "");
// Burnet, level 16
const path = "/tiles/aerial/16/15067/26935.jpg";
try {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(15000) });
  const type = res.headers.get("content-type") || "";
  const body = Buffer.from(await res.arrayBuffer());
  const isJpeg = body.length > 1000 && body[0] === 0xff && body[1] === 0xd8;
  const ok = res.status === 200 && /^image\/jpeg/.test(type) && isJpeg;
  console.log(JSON.stringify({ base, path, status: res.status, contentType: type, bytes: body.length, jpegMagic: isJpeg, ok }));
  process.exit(ok ? 0 : 1);
} catch (err) {
  console.error(JSON.stringify({ base, path, ok: false, error: err instanceof Error ? err.name : "unknown" }));
  process.exit(1);
}
