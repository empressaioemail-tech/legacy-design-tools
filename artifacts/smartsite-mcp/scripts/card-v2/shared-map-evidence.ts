/**
 * Evidence for the SMARTSITE_CARD_SHARED_MAP test: the shared-map card page (dist/card-v2-shared-map) in a frame
 * sandboxed to scripts only, under a chat-host CSP with worker-src 'none' and no blob:, screenshotted at 1280 and 390 px:
 * fitted on the lot at open, zoomed out to the whole state, back on the lot (Locate), and after 3D then Map. Every host
 * the page asks for is recorded; the run fails if one is Carto, OpenStreetMap or Esri.
 *
 * Reads: the public card of the parcel from the v2test app (GET /card/p/<id>, and its /call for the 3D model), the web
 * app's parcel manifest (smartsite.cloud/tiles.json) and its PMTiles archive, and aerial tiles through THIS process's
 * tile proxy (MAPBOX_CARD_TOKEN or MAPBOX_SERVER_TOKEN from the environment; never printed). No database, no sign-in.
 *
 *   CHROME_PATH=<chrome.exe> MAPBOX_SERVER_TOKEN=<pk...> npx tsx scripts/card-v2/shared-map-evidence.ts <outDir>
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { chromium, type Frame, type Page } from "playwright-core";

process.env.SMARTSITE_CARD_SHARED_MAP = "1";
process.env.PARCEL_TILES_ORIGIN ||= "https://hauska-artifacts.nyc3.digitaloceanspaces.com";
delete process.env.DATABASE_URL;

const PARCEL = process.env.PARCEL || "48021:121413";
const SOURCE = (process.env.CARD_SOURCE || "https://smartsite-mcp-v2test-mt5do.ondigitalocean.app").replace(/\/+$/, "");
const TEXAS: [[number, number], [number, number]] = [[-106.65, 25.84], [-93.51, 36.5]];
const BAD_HOST = /(^|\.)(carto\.com|cartocdn\.com|openstreetmap\.org|osm\.org|arcgis\.com|arcgisonline\.com|esri\.com)$/i;

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.resolve(process.argv[2] ?? path.join(pkgRoot, "evidence/shared-map"));
fs.mkdirSync(outDir, { recursive: true });

const built = spawnSync(process.execPath, ["scripts/card-v2/build.mjs"], { cwd: pkgRoot, encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || built.stdout);
console.log(built.stdout.trim());

const { registerTileProxy } = await import("../../src/tile-proxy.js");
const { hostedCardPage } = await import("../../src/card-host/page.js");
const { cardV2Html } = await import("../../src/property-card-v2/resource.js");
const { sharedMapParcelTiles } = await import("../../src/property-card-v2/shared-map.js");

const cardHtml = cardV2Html();
if (!cardHtml.includes("__ssMapLibreWorker")) throw new Error("the flag did not select the shared-map page");

const page0 = await (await fetch(`${SOURCE}/card/p/${encodeURIComponent(PARCEL)}`)).text();
const m = /var payload=(\{.*\}),callUrl=new URL\(/s.exec(page0);
if (!m) throw new Error("no payload in the public card page");
const payload = JSON.parse(m[1]!) as { parcel: { id: string; address: string | null }; map: { tiles: Record<string, string | null> } };
const parcelTiles = await sharedMapParcelTiles();
console.log(JSON.stringify({ parcel: payload.parcel.id, parcelTiles }));

const app = express();
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as { port: number }).port;
const origin = `http://127.0.0.1:${port}`;
payload.map.tiles = { aerial: `${origin}/tiles/aerial/{z}/{x}/{y}.jpg`, parcels: parcelTiles, flood: null };
const tilesOrigin = parcelTiles ? new URL(parcelTiles).origin : "";
// A chat host's CSP for this card: its declared origins only, no worker source, no blob:, no eval.
const CSP = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: ${origin} ${tilesOrigin}; font-src data:; connect-src ${origin} ${tilesOrigin}; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'`;

registerTileProxy(app);
app.get("/card", (_req, res) => {
  const html = hostedCardPage(cardHtml, payload as never, "/call");
  if (!html) return void res.status(503).end();
  res.setHeader("Content-Security-Policy", CSP);
  res.type("html").send(html);
});
// The frame's origin is opaque ("null"), as on the real card pages, so /call allows any origin (routes.ts does the same).
app.options("/call", (_req, res) => void res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "POST" }).status(204).end());
app.post("/call", express.text({ type: "*/*", limit: "1mb" }), async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const body = JSON.parse(String(req.body)) as { name: string };
  if (body.name !== "site_model") return void res.status(403).json({ error: "not_in_evidence" });
  const up = await fetch(`${SOURCE}/card/p/${encodeURIComponent(PARCEL)}/call`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: String(req.body) });
  res.status(up.status).type("application/json").send(await up.text());
});
app.get("/", (_req, res) => {
  res.type("html").send(`<!DOCTYPE html><html><body style="margin:0;background:#141413">
<iframe id="f" sandbox="allow-scripts" src="/card" style="width:100%;height:760px;border:0;display:block"></iframe>
<script>
const f=document.getElementById("f");window.__modes=[];
window.addEventListener("message",(e)=>{if(e.source!==f.contentWindow)return;const d=e.data;if(!d||d.jsonrpc!=="2.0")return;
 if(d.method==="ui/request-display-mode"){window.__modes.push(d.params.mode);f.style.height=(d.params.mode==="fullscreen"?innerHeight:760)+"px";f.contentWindow.postMessage({jsonrpc:"2.0",id:d.id,result:{mode:d.params.mode}},"*");}
 else if(d.id!==undefined){f.contentWindow.postMessage({jsonrpc:"2.0",id:d.id,result:{}},"*");}
 else if(d.method==="ui/notifications/size-changed"&&d.params&&d.params.height&&!window.__modes.includes("fullscreen")){f.style.height=Math.max(500,d.params.height)+"px";}
});
</script></body></html>`);
});

const hosts = new Map<string, number>();
const violations: string[] = [];
const failures: string[] = [];
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});

type Report = Record<string, unknown>;
const report: Report = { parcel: PARCEL, csp: CSP, widths: {} };

async function cardFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    const f = page.frames().find((x) => x.url().endsWith("/card"));
    if (f && (await f.evaluate(() => !!(document.getElementById("map") as { __ssMap?: unknown } | null)?.__ssMap).catch(() => false))) return f;
    await page.waitForTimeout(200);
  }
  throw new Error("card frame never drew a map");
}

/** The map has drawn every tile it asked for (or gave up), then a beat for the last frame. */
async function settled(f: Frame, ms = 30_000): Promise<void> {
  await f.waitForFunction(() => {
    const map = (document.getElementById("map") as unknown as { __ssMap?: { loaded(): boolean; areTilesLoaded(): boolean } }).__ssMap;
    return !!map && map.loaded() && map.areTilesLoaded();
  }, undefined, { timeout: ms, polling: 250 }).catch(() => failures.push("tiles did not settle in time"));
  await f.waitForTimeout(600);
}
const view = (f: Frame) => f.evaluate(() => {
  const el = document.getElementById("map")!;
  const map = (el as unknown as { __ssMap: { getZoom(): number; getCenter(): { lng: number; lat: number } } }).__ssMap;
  const c = map.getCenter();
  return { zoom: +map.getZoom().toFixed(2), centre: [+c.lng.toFixed(6), +c.lat.toFixed(6)], shared: el.dataset.map === "shared", outline: (el.querySelector(".m-outline")?.getAttribute("d") ?? "").length > 0 };
});

for (const width of [1280, 390]) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: 1, hasTouch: width === 390 });
  const page = await context.newPage();
  page.on("response", (r) => {
    if (r.status() >= 400) failures.push(`http ${r.status()}: ${r.url().slice(0, 160)}`);
  });
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol === "data:" || u.protocol === "about:" || u.protocol === "blob:") return;
    hosts.set(u.host, (hosts.get(u.host) ?? 0) + 1);
  });
  page.on("console", (msg) => {
    const t = msg.text();
    if (/Content Security Policy|Refused to/i.test(t)) violations.push(t);
    if (msg.type() === "error") failures.push(`console: ${t.slice(0, 300)}`);
  });
  page.on("pageerror", (e) => failures.push(`pageerror: ${e.message}`));
  const shots: Record<string, unknown> = {};
  const shot = async (f: Frame, name: string) => {
    const file = path.join(outDir, `${width}-${name}.png`);
    await page.screenshot({ path: file });
    shots[name] = { file, ...(await view(f)) };
  };

  await page.goto(origin + "/");
  const f = await cardFrame(page);
  await settled(f);
  await shot(f, "1-lot-on-open");

  // Gestures inline: a plain wheel is the chat's; ctrl+wheel zooms; a mouse drag pans.
  const box = (await (await f.$("#map"))!.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const gestures: Record<string, unknown> = {};
  if (width === 1280) {
    const z0 = (await view(f)).zoom;
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(400);
    gestures.plainWheelZoomChange = +((await view(f)).zoom - z0).toFixed(2);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -200);
    await page.keyboard.up("Control");
    await page.waitForTimeout(600);
    gestures.ctrlWheelZoomChange = +((await view(f)).zoom - z0).toFixed(2);
    const c0 = (await view(f)).centre;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 120, cy + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    gestures.mouseDragMoved = JSON.stringify((await view(f)).centre) !== JSON.stringify(c0);
  } else {
    const cdp = await context.newCDPSession(page);
    const touch = async (points: [number, number][][]) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points[0]!.map(([x, y], id) => ({ x, y, id })) });
      for (const step of points.slice(1)) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: step.map(([x, y], id) => ({ x, y, id })) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(400);
    };
    const steps = (n: number, fingers: number) => Array.from({ length: n + 1 }, (_, i) => Array.from({ length: fingers }, (_, k) => [cx - 40 + k * 80, cy + 60 - i * 12] as [number, number]));
    const c0 = (await view(f)).centre;
    await touch(steps(8, 1));
    gestures.oneFingerMovedMap = JSON.stringify((await view(f)).centre) !== JSON.stringify(c0);
    const c1 = (await view(f)).centre;
    await touch(steps(8, 2));
    gestures.twoFingersMovedMap = JSON.stringify((await view(f)).centre) !== JSON.stringify(c1);
  }

  // Zoomed out to the whole state, the way a person does it (ctrl+wheel out over the lot), then centred on Texas.
  const zoomOutTo = async (target: number) => {
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 80 && (await view(f)).zoom > target + 0.05; i++) {
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, 250);
      await page.keyboard.up("Control");
      await page.waitForTimeout(120);
    }
  };
  await zoomOutTo(6);
  await f.evaluate((b) => (document.getElementById("map") as unknown as { __ssMap: { fitBounds(b: unknown, o: unknown): void } }).__ssMap.fitBounds(b, { animate: false, padding: 10 }), TEXAS);
  await settled(f);
  await shot(f, "2-whole-state");
  // All the way out: the world.
  await zoomOutTo(0);
  await settled(f);
  gestures.minZoomReached = (await view(f)).zoom;
  await shot(f, "3-world");

  // Lot lines by zoom: how many parcel features the archive gives around the lot at each zoom (1280 only).
  if (width === 1280) {
    const byZoom: Record<string, number> = {};
    for (const z of [4, 6, 8, 10, 11, 12, 13, 14, 16]) {
      await f.evaluate((zz) => (document.getElementById("map") as unknown as { __ssMap: { jumpTo(o: unknown): void } }).__ssMap.jumpTo({ center: [-97.2935, 30.1252], zoom: zz }), z);
      await settled(f, 20_000);
      byZoom[String(z)] = await f.evaluate(() => (document.getElementById("map") as unknown as { __ssMap: { querySourceFeatures(s: string, o: unknown): unknown[] } }).__ssMap.querySourceFeatures("hauska-parcel-tiles", { sourceLayer: "parcels" }).length);
      if (z === 12) await shot(f, "3b-zoom-12-lot-lines");
    }
    gestures.parcelFeaturesByZoom = byZoom;
  }

  // Locate: the card's own button recentres on the lot.
  await f.click("#btn-locate");
  await settled(f);
  await shot(f, "4-locate-on-lot");
  // Zoomed all the way in (ctrl+wheel in until the map stops).
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 40; i++) {
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -250);
    await page.keyboard.up("Control");
    await page.waitForTimeout(100);
  }
  await settled(f);
  gestures.maxZoomReached = (await view(f)).zoom;
  await shot(f, "5-zoom-max");
  await f.click("#btn-locate");
  await settled(f);

  // Layers: FEMA flood zone and zoning / land use on.
  await f.click("#btn-layers");
  await f.waitForTimeout(300);
  for (const id of ["flood", "zoning"]) {
    const input = await f.$(`input[data-layer="${id}"], input[name="${id}"], input[value="${id}"]`);
    if (input) await input.check().catch(() => {});
  }
  await f.waitForTimeout(400);
  await shot(f, "6-layers-flood-zoning");
  await f.click("#btn-layers").catch(() => {});
  await f.waitForTimeout(300);

  // 3D, then Map.
  await f.click("#btn-3d");
  await f.waitForFunction(() => !!document.querySelector("#v3d canvas") || /not|fail|unavailable/i.test(document.querySelector("#v3d .v3d-msg")?.textContent ?? ""), undefined, { timeout: 90_000 }).catch(() => failures.push("3D did not open in time"));
  await f.waitForTimeout(2500);
  await shot(f, "7-3d");
  shots.threeD = { canvas: await f.evaluate(() => !!document.querySelector("#v3d canvas")), message: await f.evaluate(() => document.querySelector("#v3d .v3d-msg")?.textContent ?? null) };
  await f.click("#btn-3d");
  await settled(f);
  await shot(f, "8-map-after-3d");

  // Full screen: the card's button; one finger (or any drag) moves the map there.
  await f.click("#btn-expand");
  await f.waitForTimeout(800);
  const fullView = await view(f);
  if (width === 390) {
    const cdp = await context.newCDPSession(page);
    const b2 = (await (await f.$("#map"))!.boundingBox())!;
    const x = b2.x + b2.width / 2;
    const y = b2.y + b2.height / 3;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 0 }] });
    for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + i * 10, y: y + i * 6, id: 0 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
    gestures.fullscreenOneFingerMovedMap = JSON.stringify((await view(f)).centre) !== JSON.stringify(fullView.centre);
  } else {
    const z0 = (await view(f)).zoom;
    const b2 = (await (await f.$("#map"))!.boundingBox())!;
    await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 3);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(600);
    gestures.fullscreenPlainWheelZoomChange = +((await view(f)).zoom - z0).toFixed(2);
  }
  await settled(f);
  await shot(f, "9-fullscreen");
  (report.widths as Report)[String(width)] = { shots, gestures };
  await context.close();
}

// For comparison: today's card (dist/card-v2, map.ts) on the same lot, same frame and CSP.
const classic = fs.readFileSync(path.join(pkgRoot, "dist/card-v2/index.html"), "utf8");
app.get("/classic", (_req, res) => {
  const html = hostedCardPage(classic, payload as never, "/call");
  res.setHeader("Content-Security-Policy", CSP);
  res.type("html").send(html!);
});
for (const width of [1280, 390]) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(origin + "/");
  await page.evaluate(() => { (document.getElementById("f") as HTMLIFrameElement).src = "/classic"; });
  await page.waitForTimeout(6000);
  await page.screenshot({ path: path.join(outDir, `${width}-0-classic-card-today.png`) });
  await context.close();
}

await browser.close();
server.close();
const hostList = [...hosts.entries()].sort((a, b) => b[1] - a[1]).map(([host, requests]) => ({ host, requests }));
const bad = hostList.filter((h) => BAD_HOST.test(h.host.replace(/:\d+$/, "")));
Object.assign(report, { hosts: hostList, forbiddenHosts: bad, cspViolations: violations, failures });
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (bad.length) {
  console.error("FORBIDDEN HOSTS REQUESTED: " + bad.map((h) => h.host).join(", "));
  process.exit(1);
}
