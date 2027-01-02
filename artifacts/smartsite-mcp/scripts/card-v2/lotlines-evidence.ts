/**
 * Evidence for the card's lot lines, flood study default, street names and the Plan button, classic card
 * (dist/card-v2, map.ts) against the shared-map card (dist/card-v2-shared-map, map-shared.ts), at 1280 and 390 px.
 *
 * The card runs in a sandboxed frame under a chat host's CSP, and the host page answers it as Claude does
 * (ui/initialize, the open_property result, tools/call). The open_property result is the committed fixture lot
 * (fixture.mjs, 48021:32342, 1305 Fayette St, Bastrop). Tools are answered here: study_status, flood_map (from a
 * RECORDED flood study in STUDY_FIXTURE, turned into the card's layers by floodMapLayers), and place_my_plan (recorded,
 * answered with a plain "not placed" note; nothing runs). No database, no sign-in, no study run, nothing charged.
 *
 * Reads: aerial tiles through THIS process's tile proxy (MAPBOX_SERVER_TOKEN or MAPBOX_CARD_TOKEN from the environment,
 * never printed), the web app's parcel manifest (smartsite.cloud/tiles.json) and its PMTiles archive.
 *
 *   CHROME_PATH=<chrome.exe> MAPBOX_SERVER_TOKEN=... STUDY_FIXTURE=<json> npx tsx scripts/card-v2/lotlines-evidence.ts <outDir>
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

const FIXTURE = process.env.STUDY_FIXTURE;
if (!FIXTURE) throw new Error("STUDY_FIXTURE: the recorded study's JSON");
const recorded = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as { parcelNodeId: string };
const BAD_HOST = /(^|\.)(carto\.com|cartocdn\.com|openstreetmap\.org|osm\.org|arcgis\.com|arcgisonline\.com|esri\.com)$/i;

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.resolve(process.argv[2] ?? path.join(pkgRoot, "evidence/lotlines"));
fs.mkdirSync(outDir, { recursive: true });

if (!process.env.SKIP_BUILD) {
  const built = spawnSync(process.execPath, ["scripts/card-v2/build.mjs"], { cwd: pkgRoot, encoding: "utf8" });
  if (built.status !== 0) throw new Error(built.stderr || built.stdout);
  console.log(built.stdout.trim());
}

// OPEN_FIXTURE=<json>: another open_property result (structuredContent) in place of the committed lot; its flood study
// layers still come from STUDY_FIXTURE (another lot's), so only its lot lines and Plan button are meaningful.
const property = (process.env.OPEN_FIXTURE
  ? JSON.parse(fs.readFileSync(process.env.OPEN_FIXTURE, "utf8"))
  : ((await import("./fixture.mjs")) as { property: unknown }).property) as Record<string, unknown> & { parcel: { id: string } };
if (!process.env.OPEN_FIXTURE && property.parcel.id !== recorded.parcelNodeId) throw new Error("the study fixture is for another lot");
const { registerTileProxy } = await import("../../src/tile-proxy.js");
const { sharedMapParcelTiles } = await import("../../src/property-card-v2/shared-map.js");
const { floodMapLayers, chunkFloodMap } = await import("../../src/property-card-v2/flood-map.js");

const html = {
  classic: fs.readFileSync(path.join(pkgRoot, "dist/card-v2/index.html"), "utf8"),
  shared: fs.readFileSync(path.join(pkgRoot, "dist/card-v2-shared-map/index.html"), "utf8"),
};
type Variant = keyof typeof html;
const layersText = JSON.stringify(floodMapLayers({ data: { study: recorded } }));
const parcelTiles = await sharedMapParcelTiles();
if (!parcelTiles) throw new Error("the parcel manifest could not be read");

const app = express();
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as { port: number }).port;
const origin = `http://127.0.0.1:${port}`;
const tilesOrigin = new URL(parcelTiles).origin;
const CSP = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: ${origin} ${tilesOrigin}; font-src data:; connect-src ${origin} ${tilesOrigin}; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'`;

type Opts = { v: Variant; flood: "ready" | "none"; who: "chat" | "signedout" };
function fixture(o: Opts): Record<string, unknown> {
  const p = structuredClone(property) as Record<string, any>;
  p.preview = false;
  p.map.floodAreas = [];
  p.map.tiles = { aerial: `${origin}/tiles/aerial/{z}/{x}/{y}.jpg`, parcels: o.v === "shared" ? parcelTiles : null, flood: null };
  p.studies = p.studies.map((s: Record<string, unknown>) => (s.kind === "flood" && o.flood === "ready" ? { ...s, state: "ready", readyAt: "2026-12-25T15:00:00Z" } : s));
  if (o.who === "signedout") {
    // Smart Site's own public parcel page, signed out (card-host routes.ts hostPage payload).
    Object.assign(p, { channel: "public", hostPage: true, shareUrl: "https://smartsite.cloud/p/example" });
    p.account = { signedIn: false, canRun: false, creditsUrl: "https://smartsite.cloud/sign-in?next=/p/example" };
    p.studies = p.studies.map((s: Record<string, unknown>) => ({ ...s, state: "not_started" }));
  }
  return p;
}

const calls: [string, unknown][] = [];
app.use(express.json({ limit: "1mb" }));
app.post("/tool", (req, res) => {
  const { name, args, flood } = req.body as { name: string; args: Record<string, unknown>; flood: string };
  calls.push([name, args]);
  const wrap = (structuredContent: unknown) => res.json({ content: [{ type: "text", text: "ok" }], structuredContent });
  const parcelId = String(args.parcelId ?? args.parcelNodeId ?? "");
  if (name === "study_status") return wrap({ parcelId, studies: (fixture({ v: "shared", flood: flood as "ready", who: "chat" }) as any).studies });
  if (name === "flood_map") {
    if (flood !== "ready") return wrap({ parcelId, state: "not_started", message: "This study has not been run for this property." });
    return wrap(chunkFloodMap(parcelId, layersText, Number(args.offset ?? 0)));
  }
  if (name === "place_my_plan") return wrap({ status: "refused", reasonDisplayText: "Evidence host: the building was not placed (nothing runs here)." });
  return wrap({ parcelId, state: "unknown", message: "not in evidence" });
});
app.get("/card", (req, res) => {
  const v = (req.query.v === "classic" ? "classic" : "shared") as Variant;
  res.type("html").send(html[v].replace('<meta charset="utf-8">', () => `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">`));
});
registerTileProxy(app);
app.get("/", (req, res) => {
  const o: Opts = { v: req.query.v === "classic" ? "classic" : "shared", flood: req.query.flood === "ready" ? "ready" : "none", who: req.query.who === "signedout" ? "signedout" : "chat" };
  const w = Number(req.query.w ?? 760);
  res.type("html").send(`<!DOCTYPE html><html><body style="margin:0;background:#141413">
<iframe id="f" sandbox="allow-scripts allow-popups" src="/card?v=${o.v}" style="width:${w}px;height:300px;border:0;display:block"></iframe>
<script>
const f=document.getElementById("f");window.__log={opened:[]};
const send=(m)=>f.contentWindow.postMessage(Object.assign({jsonrpc:"2.0"},m),"*");
window.addEventListener("message",async(e)=>{
  if(e.source!==f.contentWindow)return;const m=e.data;if(!m||m.jsonrpc!=="2.0")return;
  if(m.method==="ui/initialize")send({id:m.id,result:{protocolVersion:"2026-01-26",hostInfo:{name:"evidence",version:"0"},hostCapabilities:{openLinks:{},serverTools:{}},hostContext:{theme:"dark",displayMode:"inline",availableDisplayModes:["inline","fullscreen"]}}});
  else if(m.method==="ui/notifications/initialized")send({method:"ui/notifications/tool-result",params:{content:[{type:"text",text:"ok"}],structuredContent:${JSON.stringify(fixture(o))}}});
  else if(m.method==="ui/notifications/size-changed"){f.style.height=Math.max(300,m.params.height)+"px";}
  else if(m.method==="ui/open-link"){window.__log.opened.push(m.params.url);send({id:m.id,result:{}});}
  else if(m.method==="tools/call"){const r=await fetch("/tool",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:m.params.name,args:m.params.arguments,flood:${JSON.stringify(o.flood)}})});send({id:m.id,result:await r.json()});}
  else if(m.id!==undefined)send({id:m.id,result:{}});
});
</script></body></html>`);
});

const hosts = new Map<string, number>();
const failures: string[] = [];
const checks: Record<string, unknown> = {};
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
function watch(page: Page) {
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.hostname) hosts.set(u.hostname, (hosts.get(u.hostname) ?? 0) + 1);
  });
  page.on("pageerror", (e) => failures.push("page error: " + e.message.slice(0, 200)));
}
async function cardFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 150; i++) {
    const f = page.frames().find((x) => x.url().includes("/card?"));
    if (f && (await f.evaluate(() => !!document.querySelector(".v2-rail-addr")).catch(() => false))) return f;
    await page.waitForTimeout(200);
  }
  throw new Error("the card never drew");
}
type MapLike = { loaded(): boolean; areTilesLoaded(): boolean; getZoom(): number; jumpTo(o: unknown): void; getLayoutProperty(id: string, p: string): unknown; getLayer(id: string): unknown; queryRenderedFeatures(o?: unknown): unknown[] };
async function settled(f: Frame, ms = 30_000) {
  await f.waitForFunction(() => {
    const map = (document.getElementById("map") as unknown as { __ssMap?: MapLike }).__ssMap;
    if (map) return map.loaded() && map.areTilesLoaded();
    const imgs = [...document.querySelectorAll<HTMLImageElement>("#map img")].filter((i) => !i.classList.contains("m-study-img"));
    return imgs.length > 0 && imgs.every((i) => i.complete);
  }, undefined, { timeout: ms, polling: 250 }).catch(() => failures.push("tiles did not settle in time"));
  await f.waitForTimeout(900);
}
/** What is drawn against what the Layers ticks say. */
const drawn = (f: Frame) => f.evaluate(() => {
  const el = document.getElementById("map")!;
  const map = (el as unknown as { __ssMap?: MapLike }).__ssMap;
  const line = "hauska-parcel-tiles-line";
  const lines = map && map.getLayer(line) ? { visibility: map.getLayoutProperty(line, "visibility") ?? "visible", rendered: map.queryRenderedFeatures({ layers: [line] }).length } : null;
  const studyLayer = map && map.getLayer("ss-study") ? map.getLayoutProperty("ss-study", "visibility") ?? "visible" : null;
  const img = el.querySelector<HTMLImageElement>(".m-study-img");
  return {
    zoom: el.dataset.zoom ?? null,
    lines,
    studyPicture: studyLayer ?? (img && !img.hidden && img.getAttribute("src") ? "visible" : "none"),
    studyVectors: [...el.querySelectorAll(".m-study path")].reduce((n, p) => n + (p.getAttribute("d") ?? "").length, 0),
    outline: (el.querySelector(".m-outline")?.getAttribute("d") ?? "").length,
    legend: (document.getElementById("legend") as HTMLElement | null)?.hidden === false ? document.getElementById("legend")!.textContent : null,
  };
});
const ticks = async (f: Frame) => {
  await f.click("#btn-layers");
  await f.waitForTimeout(300);
  const t = await f.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLInputElement>("input[data-layer]")].map((i) => [i.dataset.layer!, i.checked])));
  return t;
};
async function open(page: Page, o: Opts, width: number) {
  await page.goto(`${origin}/?v=${o.v}&flood=${o.flood}&who=${o.who}&w=${width}`);
  const f = await cardFrame(page);
  await settled(f);
  return f;
}
const shot = (page: Page, name: string) => page.locator("#f").screenshot({ path: path.join(outDir, name + ".png") });

for (const width of [1280, 390]) {
  const frameW = width === 390 ? 390 : 760;
  for (const v of ["shared", "classic"] as Variant[]) {
    for (const flood of ["none", "ready"] as const) {
      const key = `${width}-${v}-flood-${flood}`;
      const context = await browser.newContext({ viewport: { width, height: 1100 }, deviceScaleFactor: width === 390 ? 2 : 1, hasTouch: width === 390 });
      const page = await context.newPage();
      watch(page);
      const f = await open(page, { v, flood, who: "chat" }, frameW);
      if (flood === "ready") await f.waitForTimeout(2500); // the study's layers come in chunks after the card opens
      await settled(f);
      const opened = await drawn(f);
      await shot(page, `${key}-open`);
      const t = await ticks(f);
      await shot(page, `${key}-layers`);
      const rec: Record<string, unknown> = { opened, ticks: t };
      if (v === "shared") {
        if (!opened.lines || opened.lines.visibility !== "visible" || opened.lines.rendered === 0) failures.push(`${key}: no lot lines on open (${JSON.stringify(opened.lines)})`);
        if (t.lot !== (opened.lines?.visibility === "visible")) failures.push(`${key}: GIS Parcel Boundary tick does not match the lines`);
      }
      if (flood === "ready") {
        if (t.study !== true) failures.push(`${key}: the flood study is not on by default`);
        if (opened.studyPicture !== "visible") failures.push(`${key}: the study picture is not drawn on open`);
      } else {
        if (t.study) failures.push(`${key}: a Flood study tick with no study`);
        if (opened.studyPicture === "visible") failures.push(`${key}: a study drawn with no study on record`);
      }
      if (v === "shared") {
        // Untick and tick GIS Parcel Boundary: the lines follow the box.
        await f.click('input[data-layer="lot"]');
        await f.waitForTimeout(400);
        const off = await drawn(f);
        await f.click('input[data-layer="lot"]');
        await f.waitForTimeout(600);
        const on = await drawn(f);
        rec.lotOff = off;
        rec.lotOn = on;
        if (off.lines?.visibility !== "none" || off.outline) failures.push(`${key}: unticked, the lines still show`);
        if (on.lines?.visibility !== "visible" || !on.outline) failures.push(`${key}: ticked again, no lines`);
        if (flood === "ready") {
          // Study off then on again: the lines stay.
          await f.click('input[data-layer="study"]');
          await f.waitForTimeout(400);
          const sOff = await drawn(f);
          await f.click('input[data-layer="study"]');
          await f.waitForTimeout(600);
          const sOn = await drawn(f);
          rec.studyOff = sOff;
          rec.studyOn = sOn;
          if (sOff.studyPicture === "visible") failures.push(`${key}: study unticked but drawn`);
          if (sOn.lines?.visibility !== "visible" || sOn.lines.rendered === 0) failures.push(`${key}: study on hides the lot lines`);
        }
      }
      checks[key] = rec;
      await context.close();
    }
  }
  // Street names at z12 and z17 (shared map, study off).
  {
    const context = await browser.newContext({ viewport: { width, height: 1100 }, deviceScaleFactor: width === 390 ? 2 : 1, hasTouch: width === 390 });
    const page = await context.newPage();
    watch(page);
    const f = await open(page, { v: "shared", flood: "none", who: "chat" }, frameW);
    for (const z of [12, 17]) {
      await f.evaluate((zz) => (document.getElementById("map") as unknown as { __ssMap: MapLike }).__ssMap.jumpTo({ zoom: zz }), z);
      await settled(f);
      const d = await drawn(f);
      checks[`${width}-shared-streets-z${z}`] = d;
      // z12: clean streets and satellite, no neighbours' lines (they start at 14); the open lot's outline at every zoom.
      if (z === 12 && d.lines && d.lines.rendered > 0) failures.push(`${width} z12: neighbours' lot lines drawn below zoom 14`);
      if (z === 17 && (!d.lines || d.lines.rendered === 0)) failures.push(`${width} z17: no lot lines`);
      if (!d.outline) failures.push(`${width} z${z}: the open lot's outline is missing`);
      await shot(page, `${width}-shared-streets-z${z}`);
    }
    await context.close();
  }
  // The Plan button: in Claude (chat) and signed out (the public parcel page), both cards.
  for (const v of ["shared", "classic"] as Variant[]) {
    for (const who of ["chat", "signedout"] as const) {
      const key = `${width}-${v}-plan-${who}`;
      const context = await browser.newContext({ viewport: { width, height: 1100 }, deviceScaleFactor: width === 390 ? 2 : 1, hasTouch: width === 390 });
      const page = await context.newPage();
      watch(page);
      const f = await open(page, { v, flood: "none", who }, frameW);
      const rail = await f.evaluate(() => [...document.querySelectorAll("#rail .v2-rail-slot")].map((b) => (b as HTMLElement).innerText.trim()));
      await shot(page, `${key}-rail`);
      const before = calls.length;
      if (rail[0] !== "Plan") failures.push(`${key}: Plan is not first in the row (${rail.join(", ")})`);
      else {
        await f.click('#rail [data-act="houses"]');
        await page.waitForTimeout(500);
        const sheet = await f.evaluate(() => document.getElementById("sheet")!.innerText);
        await shot(page, `${key}-sheet`);
        await f.click('[data-act="house-pick"][data-i="0"]');
        await page.waitForTimeout(1200);
        const after = await f.evaluate(() => document.getElementById("sheet")!.innerText);
        const opened = await page.evaluate(() => (window as unknown as { __log: { opened: string[] } }).__log.opened);
        const placed = calls.slice(before).filter(([n]) => n === "place_my_plan");
        await shot(page, `${key}-picked`);
        checks[key] = { rail, sheet: sheet.slice(0, 300), after: after.slice(0, 300), placeCalls: placed, opened };
        if (who === "chat" && placed.length !== 1) failures.push(`${key}: picking a house did not call place_my_plan`);
        if (who === "signedout" && (placed.length || !opened.some((u) => u.includes("sign-in")))) failures.push(`${key}: signed out, picking did not ask to sign in`);
        if (/\$\s?\d|agent/i.test(sheet + after)) failures.push(`${key}: a price or "agent" on the card`);
      }
      await context.close();
    }
  }
}

await browser.close();
server.close();
const bad = [...hosts.keys()].filter((h) => BAD_HOST.test(h));
if (bad.length) failures.push("forbidden hosts: " + bad.join(", "));
const report = { studyFixture: path.basename(FIXTURE), hosts: Object.fromEntries(hosts), checks, failures };
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ failures, hosts: Object.fromEntries(hosts) }, null, 2));
process.exit(failures.length ? 1 : 0);
