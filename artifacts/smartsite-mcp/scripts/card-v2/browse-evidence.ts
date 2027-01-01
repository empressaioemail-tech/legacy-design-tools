/**
 * Evidence for "find a lot" (GET /card/browse, SMARTSITE_CARD_SHARED_MAP): the real card host routes (registerCardHost,
 * browse on) serve the shared-map card in a frame sandboxed to scripts only, under a chat-host CSP with worker-src 'none',
 * screenshotted at 1280 and 390 px: open on Austin at zoom 9, zoomed to the lots, a tapped lot's card, back to browsing
 * (All lots), and the parent page sending smartsite:open for 48021:121413. At 1280 a page on another origin (not on the
 * list) also sends smartsite:open, which the card must ignore. Every host the browser asks for is recorded; the run fails
 * if one is Carto, OpenStreetMap or Esri.
 *
 * Reads: the public parcel page for each lot (readPublicCard, as the live host does), FEMA areas near it, the web app's
 * parcel manifest (smartsite.cloud/tiles.json) and its PMTiles archive, and aerial tiles through THIS process's tile proxy
 * (MAPBOX_CARD_TOKEN or MAPBOX_SERVER_TOKEN from the environment; never printed). No database, no sign-in.
 *
 * The local parent page is on http://127.0.0.1, which no real frame-ancestors list holds, so this script adds it to the
 * page's frame-ancestors and to the card's origins, as SS_CARD_FRAME_ANCESTORS would for a real host.
 *
 *   CHROME_PATH=<chrome.exe> MAPBOX_CARD_TOKEN=<pk...> npx tsx scripts/card-v2/browse-evidence.ts <outDir>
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

const OPEN_PARCEL = process.env.PARCEL || "48021:121413";
/** Lots are tapped around here (Bastrop County, a served county), so the tapped card is a real public card. */
const TAP_AT: [number, number] = [-97.2935, 30.1252];
const SOURCE = (process.env.CARD_SOURCE || "https://smartsite-mcp-v2test-mt5do.ondigitalocean.app").replace(/\/+$/, "");
const BAD_HOST = /(^|\.)(carto\.com|cartocdn\.com|openstreetmap\.org|osm\.org|arcgis\.com|arcgisonline\.com|esri\.com)$/i;

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.resolve(process.argv[2] ?? path.join(pkgRoot, "evidence/browse"));
fs.mkdirSync(outDir, { recursive: true });

const built = spawnSync(process.execPath, ["scripts/card-v2/build.mjs"], { cwd: pkgRoot, encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || built.stdout);
console.log(built.stdout.trim());

const { registerTileProxy } = await import("../../src/tile-proxy.js");
const { registerCardHost } = await import("../../src/card-host/routes.js");
const { readPublicCard } = await import("../../src/card-host/public-card.js");
const { floodAreasNear } = await import("../../src/property-card-v2/flood-areas.js");
const { cardV2Html } = await import("../../src/property-card-v2/resource.js");
const { sharedMapParcelTiles } = await import("../../src/property-card-v2/shared-map.js");

const cardHtml = cardV2Html();
if (!cardHtml.includes("__ssMapLibreWorker") || !cardHtml.includes("smartsite:open")) throw new Error("the flag did not select the shared-map page with browse");
const parcelTiles = await sharedMapParcelTiles();
console.log(JSON.stringify({ parcelTiles }));

const app = express();
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as { port: number }).port;
const origin = `http://127.0.0.1:${port}`;
/** The same server under another origin: allowed to frame the card, NOT on the card's message list. */
const otherOrigin = `http://localhost:${port}`;
const tilesOrigin = parcelTiles ? new URL(parcelTiles).origin : "";
const CSP = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: ${origin} ${otherOrigin} ${tilesOrigin}; font-src data:; connect-src ${origin} ${otherOrigin} ${tilesOrigin}; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'`;

// The local origins, added where a real host's list would be (see the header).
app.use("/card", (_req, res, next) => {
  const setHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: string | number | readonly string[]) => {
    if (String(name).toLowerCase() === "content-security-policy" && typeof value === "string" && value.startsWith("frame-ancestors ")) {
      value = `${value} ${origin} ${otherOrigin}; ${CSP}`;
    }
    return setHeader(name, value);
  }) as typeof res.setHeader;
  const send = res.send.bind(res);
  res.send = ((body: unknown) => send(typeof body === "string" && body.startsWith("<!DOCTYPE") ? body.replace('"origins":[', `"origins":[${JSON.stringify(origin)},`) : body)) as typeof res.send;
  next();
});
registerTileProxy(app);
const opened: string[] = [];
registerCardHost(app, {
  publicCard: (id) => {
    opened.push(id);
    return readPublicCard(id);
  },
  floodAreas: floodAreasNear,
  // The 3D model is not part of this run; asked anyway, the v2test app's public card answers it.
  siteModel: async (id, offset) => {
    const up = await fetch(`${SOURCE}/card/p/${encodeURIComponent(id)}/call`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ name: "site_model", arguments: { parcelId: id, offset } }) });
    return (await up.json()) as never;
  },
  studyHeadline: async () => null,
  floodMap: async () => ({ content: [{ type: "text", text: "not_in_evidence" }], isError: true }),
  floodReport: async () => null,
  fullRead: async () => null,
  keys: { insert: async () => {}, listByOwner: async () => [], findByHash: async () => null, revoke: async () => false },
  cardHtml: () => cardHtml,
  aerialTemplate: `${origin}/tiles/aerial/{z}/{x}/{y}.jpg`,
  parcelTiles: async () => parcelTiles,
  permitPlansUrl: "",
  browse: true,
});
// The parent page: /look's role. It answers the card page's host requests and keeps every smartsite:lot it is told.
const parentHtml = `<!DOCTYPE html><html><body style="margin:0;background:#141413">
<iframe id="f" sandbox="allow-scripts" src="/card/browse" style="width:100%;height:760px;border:0;display:block"></iframe>
<script>
const f=document.getElementById("f");window.__modes=[];window.__lots=[];
window.addEventListener("message",(e)=>{if(e.source!==f.contentWindow)return;const d=e.data;
 if(d&&d.type==="smartsite:lot"){window.__lots.push(d);return;}
 if(!d||d.jsonrpc!=="2.0")return;
 if(d.method==="ui/request-display-mode"){window.__modes.push(d.params.mode);f.style.height=(d.params.mode==="fullscreen"?innerHeight:760)+"px";f.contentWindow.postMessage({jsonrpc:"2.0",id:d.id,result:{mode:d.params.mode}},"*");}
 else if(d.id!==undefined){f.contentWindow.postMessage({jsonrpc:"2.0",id:d.id,result:{}},"*");}
 else if(d.method==="ui/notifications/size-changed"&&d.params&&d.params.height&&!window.__modes.includes("fullscreen")){f.style.height=Math.max(500,d.params.height)+"px";}
});
window.openLot=(id)=>f.contentWindow.postMessage({type:"smartsite:open",parcelId:id},"*");
</script></body></html>`;
app.get("/", (_req, res) => void res.type("html").send(parentHtml));

const hosts = new Map<string, number>();
const violations: string[] = [];
const failures: string[] = [];
const checks: Record<string, unknown> = {};
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});

type MapLike = {
  loaded(): boolean; areTilesLoaded(): boolean; getZoom(): number; getCenter(): { lng: number; lat: number };
  jumpTo(o: unknown): void; project(ll: [number, number]): { x: number; y: number };
  queryRenderedFeatures(p: [number, number], o: unknown): Array<{ id?: unknown; properties?: Record<string, unknown> }>;
};

async function cardFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 150; i++) {
    const f = page.frames().find((x) => /\/card\/browse/.test(x.url()));
    if (f && (await f.evaluate(() => !!(document.getElementById("map") as { __ssMap?: unknown } | null)?.__ssMap).catch(() => false))) return f;
    await page.waitForTimeout(200);
  }
  throw new Error("card frame never drew a map");
}
async function settled(f: Frame, ms = 30_000): Promise<void> {
  await f.waitForFunction(() => {
    const map = (document.getElementById("map") as unknown as { __ssMap?: MapLike }).__ssMap;
    return !!map && map.loaded() && map.areTilesLoaded();
  }, undefined, { timeout: ms, polling: 250 }).catch(() => failures.push("tiles did not settle in time"));
  await f.waitForTimeout(700);
}
/** What is on screen: the view, the hint, which buttons show, whether a lot is open. */
const state = (f: Frame) => f.evaluate(() => {
  const el = document.getElementById("map")!;
  const map = (el as unknown as { __ssMap: MapLike }).__ssMap;
  const c = map.getCenter();
  const hint = el.querySelector<HTMLElement>(".m-hint");
  return {
    zoom: +map.getZoom().toFixed(2),
    centre: [+c.lng.toFixed(5), +c.lat.toFixed(5)],
    hint: hint && !hint.hidden ? hint.textContent : null,
    lotOpen: !document.getElementById("rail")!.hidden && !!document.querySelector(".v2-rail-addr"),
    address: document.querySelector(".v2-rail-addr")?.textContent ?? null,
    outline: (el.querySelector(".m-outline")?.getAttribute("d") ?? "").length > 0,
    buttons: Object.fromEntries(["btn-layers", "btn-share", "btn-3d", "btn-house", "btn-expand", "btn-locate", "btn-browse"].map((id) => {
      // No named helpers in here: tsx would wrap them in __name, which the page does not have.
      const b = document.getElementById(id);
      return [id, !!b && !b.hidden && b.offsetParent !== null];
    })),
    actionRow: document.querySelectorAll(".v2-rail-slot").length,
  };
});
const jump = (f: Frame, center: [number, number], zoom: number) =>
  f.evaluate(([c, z]) => (document.getElementById("map") as unknown as { __ssMap: MapLike }).__ssMap.jumpTo({ center: c, zoom: z }), [center, zoom] as const);

function watch(page: Page) {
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
}

const widths: Record<string, unknown> = {};
for (const width of [1280, 390]) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: 1, hasTouch: width === 390 });
  const page = await context.newPage();
  watch(page);
  const shots: Record<string, unknown> = {};
  const shot = async (f: Frame, name: string) => {
    const file = path.join(outDir, `${width}-${name}.png`);
    await page.screenshot({ path: file });
    shots[name] = { file, ...(await state(f)) };
  };

  // 1. Opens on Austin at zoom 9: no lot, Layers and Full screen only, "Zoom in to see the lots".
  await page.goto(origin + "/");
  const f = await cardFrame(page);
  await settled(f);
  await shot(f, "1-open-austin-z9");

  // 2. Zoomed to the lots (ctrl+wheel in over the map, as a person does, then placed on a served county).
  const box = (await (await f.$("#map"))!.boundingBox())!;
  if (width === 1280) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 30 && (await state(f)).zoom < 11; i++) {
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -200);
      await page.keyboard.up("Control");
      await page.waitForTimeout(120);
    }
    checks.ctrlWheelReachedZoom = (await state(f)).zoom;
  }
  await jump(f, TAP_AT, 11.5);
  await settled(f);
  await shot(f, "2-zoom-to-lots");
  await jump(f, TAP_AT, 17);
  await settled(f);
  await shot(f, "2b-lots-close");

  // 3. Tap a lot (not the one the parent opens later): it becomes the card, in the same map.
  const pick = await f.evaluate((skip) => {
    const el = document.getElementById("map")!;
    const map = (el as unknown as { __ssMap: MapLike }).__ssMap;
    for (let r = 0; r < 12; r++) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * 2 * Math.PI;
        const x = el.clientWidth / 2 + Math.cos(a) * r * 18;
        const y = el.clientHeight / 2 + Math.sin(a) * r * 18;
        const hit = map.queryRenderedFeatures([x, y], { layers: ["ss-browse-hit"] })[0];
        const id = (hit?.properties?.parcel_node_id ?? hit?.id) as string | undefined;
        if (id && id !== skip) return { x, y, id };
      }
    }
    return null;
  }, OPEN_PARCEL);
  if (!pick) throw new Error("no lot under the map to tap");
  const mapNode = f.locator("#map");
  // The map instance before the tap; the same one must draw the lot (no reload of the map).
  await f.evaluate(() => { (window as unknown as { __mapRef?: unknown }).__mapRef = (document.getElementById("map") as unknown as { __ssMap: unknown }).__ssMap; });
  if (width === 390) await mapNode.tap({ position: { x: pick.x, y: pick.y } });
  else await mapNode.click({ position: { x: pick.x, y: pick.y } });
  await f.waitForFunction(() => !document.getElementById("rail")!.hidden && !!document.querySelector(".v2-rail-addr"), undefined, { timeout: 45_000 }).catch(() => failures.push("the tapped lot did not open"));
  await settled(f);
  await shot(f, "3-tap-lot-card");
  const sameMap = (await f.evaluate(() => (window as unknown as { __mapRef?: unknown }).__mapRef === (document.getElementById("map") as unknown as { __ssMap: unknown }).__ssMap));
  const lotsAfterTap = await page.evaluate(() => (window as unknown as { __lots: unknown[] }).__lots.slice());

  // 4. All lots: back to browsing where the map is, the lot's buttons gone.
  await f.click("#btn-browse");
  await f.waitForTimeout(500);
  await settled(f);
  await shot(f, "4-back-to-browse");

  // 5. The parent page (after its address search) hands the card a lot.
  await page.evaluate((id) => (window as unknown as { openLot(id: string): void }).openLot(id), OPEN_PARCEL);
  await page.waitForFunction((id) => (window as unknown as { __lots: Array<{ parcelId: string }> }).__lots.some((l) => l.parcelId === id), OPEN_PARCEL, { timeout: 45_000 }).catch(() => failures.push("smartsite:open did not open the lot"));
  await settled(f);
  await shot(f, "5-parent-open-48021-121413");
  const lots = await page.evaluate(() => (window as unknown as { __lots: unknown[] }).__lots.slice());

  // Signed out, a study tap asks to sign in (as /card/p?in=page).
  await f.click('[data-act="study"][data-kind="flood"]').catch(() => failures.push("no Flood slot on the lot card"));
  await f.waitForTimeout(400);
  const signIn = await f.evaluate(() => document.querySelector("#below .cr-confirm, #sheet .cr-confirm")?.textContent?.trim() ?? null);
  await f.click('[data-act="close"]').catch(() => {});

  widths[String(width)] = { shots, tapped: pick, sameMapInstance: sameMap, lotMessagesAfterTap: lotsAfterTap, lotMessages: lots, studySignedOut: signIn };
  await context.close();
}

// A page on an origin that may frame the card but is not on its message list: smartsite:open is ignored, no smartsite:lot.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  watch(page);
  await page.goto(otherOrigin + "/");
  const f = await cardFrame(page);
  await settled(f);
  await page.evaluate((id) => (window as unknown as { openLot(id: string): void }).openLot(id), OPEN_PARCEL);
  await page.waitForTimeout(5000);
  const s = await state(f);
  checks.otherOriginIgnored = { lotOpen: s.lotOpen, hint: s.hint, lotMessages: await page.evaluate(() => (window as unknown as { __lots: unknown[] }).__lots.length) };
  if (s.lotOpen) failures.push("a page off the list opened a lot");
  await page.screenshot({ path: path.join(outDir, "1280-6-other-origin-ignored.png") });
  await context.close();
}

await browser.close();
server.close();
const hostList = [...hosts.entries()].sort((a, b) => b[1] - a[1]).map(([host, requests]) => ({ host, requests }));
const bad = hostList.filter((h) => BAD_HOST.test(h.host.replace(/:\d+$/, "")));
const report = { openParcel: OPEN_PARCEL, csp: CSP, parcelTiles, publicCardsRead: opened, widths, checks, hosts: hostList, forbiddenHosts: bad, cspViolations: violations, failures };
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (bad.length) {
  console.error("FORBIDDEN HOSTS REQUESTED: " + bad.map((h) => h.host).join(", "));
  process.exit(1);
}
