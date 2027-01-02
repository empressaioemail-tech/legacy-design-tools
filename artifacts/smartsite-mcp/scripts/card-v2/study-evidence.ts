/**
 * Evidence for the flood study drawing and the card's opening view, classic card (dist/card-v2, map.ts) against the
 * shared-map card (dist/card-v2-shared-map, map-shared.ts), through the real card host routes (registerCardHost):
 *
 * 1. Study: a share link carrying the study (/card/k/<key>, includeStudy) on the same lot, in both cards, at 1280 and
 *    390, at the opening fit and two zoom steps in (shared map). The study's layers come from a RECORDED study in the
 *    repo (hauska-map apps/property-explorer/scripts/fixtures/flood-study-48021-32342.json, path in STUDY_FIXTURE),
 *    turned into the card's layers by floodMapLayers and served in chunks by flood_map, as the live host does. No
 *    study is run. Both cards open with the study ON (Nick 01-01). In the classic card the picture is an <img> over the
 *    map; in the shared card it is a MapLibre layer (ss-study) under the lot lines. Measured in both: the study
 *    picture's rectangle against the lot outline's, its opacity and smoothing, and (classic) what is stacked above it;
 *    in the shared card, that the lot lines are drawn with the study on.
 * 3. ?bridge=parent: /card/p/<id>?in=page&bridge=parent under a parent that answers smartsite:session signedIn (and
 *    answers each call with an error), then under one that never answers: a Flood tap asks to sign in only in the second.
 * 2. Opening view: /card/p/<id>?in=page in a frame that starts at 0x0 or 300x150 and grows to 760x560 (and to 390x560)
 *    after the card has drawn. The final view must be fitted to the lot (the outline inside the map and filling a fair
 *    part of it), in the 2D map, never 3D.
 *
 * Reads: the public parcel page (readPublicCard), FEMA areas near it, the parcel tiles manifest and archive, and aerial
 * tiles through THIS process's tile proxy (MAPBOX_CARD_TOKEN from the environment; never printed). No database, no
 * sign-in, no study run.
 *
 *   CHROME_PATH=<chrome.exe> MAPBOX_CARD_TOKEN=<pk...> STUDY_FIXTURE=<json> npx tsx scripts/card-v2/study-evidence.ts <outDir>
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
const STUDY_PARCEL = recorded.parcelNodeId;
const OPEN_PARCEL = process.env.PARCEL || "48021:121413";
const KEY = "ck_" + "e".repeat(43);
const BAD_HOST = /(^|\.)(carto\.com|cartocdn\.com|openstreetmap\.org|osm\.org|arcgis\.com|arcgisonline\.com|esri\.com)$/i;

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.resolve(process.argv[2] ?? path.join(pkgRoot, "evidence/study"));
fs.mkdirSync(outDir, { recursive: true });

if (!process.env.SKIP_BUILD) {
  const built = spawnSync(process.execPath, ["scripts/card-v2/build.mjs"], { cwd: pkgRoot, encoding: "utf8" });
  if (built.status !== 0) throw new Error(built.stderr || built.stdout);
  console.log(built.stdout.trim());
}

const { registerTileProxy } = await import("../../src/tile-proxy.js");
const { registerCardHost } = await import("../../src/card-host/routes.js");
const { readPublicCard } = await import("../../src/card-host/public-card.js");
const { floodAreasNear } = await import("../../src/property-card-v2/flood-areas.js");
const { sharedMapParcelTiles } = await import("../../src/property-card-v2/shared-map.js");
const { floodMapLayers, chunkFloodMap } = await import("../../src/property-card-v2/flood-map.js");

const html = {
  classic: fs.readFileSync(path.join(pkgRoot, "dist/card-v2/index.html"), "utf8"),
  shared: fs.readFileSync(path.join(pkgRoot, "dist/card-v2-shared-map/index.html"), "utf8"),
};
type Variant = keyof typeof html;
let variant: Variant = "classic";
const layers = floodMapLayers({ data: { study: recorded } });
if (!layers?.gradient) throw new Error("the recorded study has no depth picture");
const layersText = JSON.stringify(layers);
const parcelTiles = await sharedMapParcelTiles();

const app = express();
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as { port: number }).port;
const origin = `http://127.0.0.1:${port}`;
const tilesOrigin = parcelTiles ? new URL(parcelTiles).origin : "";
const CSP = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: ${origin} ${tilesOrigin}; font-src data:; connect-src ${origin} ${tilesOrigin}; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'`;
app.use("/card", (_req, res, next) => {
  const setHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: string | number | readonly string[]) => {
    if (String(name).toLowerCase() === "content-security-policy" && typeof value === "string" && value.startsWith("frame-ancestors ")) value = `${value} ${origin}; ${CSP}`;
    return setHeader(name, value);
  }) as typeof res.setHeader;
  // The local parent on the bridge's list too, where a real host's https origin would be (the list takes https only).
  const send = res.send.bind(res);
  res.send = ((body: unknown) => send(typeof body === "string" && body.startsWith("<!DOCTYPE") ? body.replace('var bridge={"origins":[', `var bridge={"origins":[${JSON.stringify(origin)},`) : body)) as typeof res.send;
  next();
});
registerTileProxy(app);
registerCardHost(app, {
  publicCard: readPublicCard,
  floodAreas: floodAreasNear,
  siteModel: async () => ({ content: [{ type: "text", text: "not_in_evidence" }], isError: true }) as never,
  studyHeadline: async () => null,
  floodMap: async (id, offset) => {
    const chunk = chunkFloodMap(id, layersText, offset);
    return { structuredContent: chunk, content: [{ type: "text", text: "Flood study map" }] } as never;
  },
  floodReport: async () => null,
  fullRead: async () => null,
  keys: {
    insert: async () => {}, listByOwner: async () => [], revoke: async () => false,
    findByHash: async (keyHash) => ({ id: "k", ownerUserId: "u", parcelNodeId: STUDY_PARCEL, keyHash, keyPrefix: KEY.slice(0, 9), includeStudy: true, includeFullRead: false, createdAt: new Date(), revokedAt: null }),
  },
  cardHtml: () => html[variant],
  aerialTemplate: `${origin}/tiles/aerial/{z}/{x}/{y}.jpg`,
  // The classic card has no lot-line archive (its server never sends one); the shared map has.
  parcelTiles: async () => (variant === "shared" ? parcelTiles : null),
  permitPlansUrl: "",
});
// The parent: answers the card page's host requests; the frame's size comes from the query (w, h), changed by resize().
app.get("/", (_req, res) => void res.type("html").send(`<!DOCTYPE html><html><body style="margin:0;background:#141413">
<iframe id="f" sandbox="allow-scripts" style="border:0;display:block"></iframe>
<script>
const q=new URLSearchParams(location.search);const f=document.getElementById("f");
f.style.width=(q.get("w")||"100%")+(q.get("w")?"px":"");f.style.height=(q.get("h")||"760")+"px";f.src=q.get("src");
window.resize=(w,h)=>{f.style.width=w+"px";f.style.height=h+"px";};window.__calls=[];
window.addEventListener("message",(e)=>{if(e.source!==f.contentWindow)return;const d=e.data;
 if(q.get("bridge")==="answer"&&d&&d.type==="smartsite:hello"){f.contentWindow.postMessage({type:"smartsite:session",signedIn:true},"*");return;}
 if(q.get("bridge")==="answer"&&d&&d.type==="smartsite:call"){window.__calls.push(d.name);f.contentWindow.postMessage({type:"smartsite:error",id:d.id,message:"Evidence parent: not run."},"*");return;}
 if(!d||d.jsonrpc!=="2.0")return;
 if(d.method==="ui/request-display-mode"){f.contentWindow.postMessage({jsonrpc:"2.0",id:d.id,result:{mode:d.params.mode}},"*");}
 else if(d.id!==undefined){f.contentWindow.postMessage({jsonrpc:"2.0",id:d.id,result:{}},"*");}
});
</script></body></html>`));

const hosts = new Map<string, number>();
const failures: string[] = [];
const checks: Record<string, unknown> = {};
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
/** The aerial tile zooms each card asked for, per run (crispness: the same imagery detail in both cards). */
const aerialZooms: Record<string, Record<string, number>> = {};
let run = "";
function watch(page: Page) {
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.hostname) hosts.set(u.hostname, (hosts.get(u.hostname) ?? 0) + 1);
    const z = /\/tiles\/aerial\/(\d+)\//.exec(u.pathname)?.[1];
    if (z && run) (aerialZooms[run] ??= {})[z] = (aerialZooms[run]![z] ?? 0) + 1;
  });
}
async function cardFrame(page: Page, part: string): Promise<Frame> {
  for (let i = 0; i < 200; i++) {
    const f = page.frames().find((x) => x.url().includes(part));
    if (f && (await f.evaluate(() => !!document.querySelector(".v2-rail-addr")).catch(() => false))) return f;
    await page.waitForTimeout(200);
  }
  throw new Error("the card never drew " + part);
}
type MapLike = { loaded(): boolean; areTilesLoaded(): boolean; getZoom(): number; getCenter(): { lng: number; lat: number }; jumpTo(o: unknown): void };
async function settled(f: Frame, ms = 30_000) {
  await f.waitForFunction(() => {
    const map = (document.getElementById("map") as unknown as { __ssMap?: MapLike }).__ssMap;
    if (map) return map.loaded() && map.areTilesLoaded();
    const imgs = [...document.querySelectorAll<HTMLImageElement>("#map img")].filter((i) => !i.classList.contains("m-study-img"));
    return imgs.length > 0 && imgs.every((i) => i.complete);
  }, undefined, { timeout: ms, polling: 250 }).catch(() => failures.push("tiles did not settle in time"));
  await f.waitForTimeout(800);
}
/** The study picture and the lot outline, as drawn, plus what sits above the picture. */
const studyState = (f: Frame) => f.evaluate(() => {
  const el = document.getElementById("map")!;
  const img = el.querySelector<HTMLImageElement>(".m-study-img");
  const outline = el.querySelector<SVGPathElement>(".m-outline");
  const m = el.getBoundingClientRect();
  // The shared card: the picture is the ss-study map layer; its rectangle is its source's corners, projected.
  type GL = { getLayer(id: string): unknown; getLayoutProperty(id: string, p: string): unknown; getPaintProperty(id: string, p: string): unknown; getSource(id: string): { coordinates?: number[][] } | undefined; project(ll: [number, number]): { x: number; y: number }; queryRenderedFeatures(o: unknown): unknown[] };
  const gl = (el as unknown as { __ssMap?: GL }).__ssMap;
  const layerOn = !!gl && !!gl.getLayer("ss-study") && (gl.getLayoutProperty("ss-study", "visibility") ?? "visible") === "visible";
  let ir: { left: number; top: number; width: number; height: number } | null = null;
  if (gl) {
    const c = layerOn ? gl.getSource("ss-study")?.coordinates : undefined;
    if (c) {
      const nw = gl.project(c[0] as [number, number]);
      const se = gl.project(c[2] as [number, number]);
      ir = { left: m.left + nw.x, top: m.top + nw.y, width: se.x - nw.x, height: se.y - nw.y };
    }
  } else if (img && !img.hidden) ir = img.getBoundingClientRect();
  const or = outline && (outline.getAttribute("d") ?? "").length ? outline.getBoundingClientRect() : null;
  const cs = img ? getComputedStyle(img) : null;
  const lotLines = gl && gl.getLayer("hauska-parcel-tiles-line") ? gl.queryRenderedFeatures({ layers: ["hauska-parcel-tiles-line"] }).length : null;
  const legend = document.getElementById("legend");
  const above: string[] = [];
  if (ir && !gl && img) {
    const cx = ir.left + ir.width / 2, cy = ir.top + ir.height / 2;
    for (const n of document.elementsFromPoint(cx, cy)) { if (n === img) break; above.push((n.tagName + "." + (n.getAttribute("class") ?? "")).slice(0, 60)); }
  }
  return {
    zoom: el.dataset.zoom ?? null,
    map: [Math.round(m.width), Math.round(m.height)],
    picture: ir ? [+(ir.left - m.left).toFixed(1), +(ir.top - m.top).toFixed(1), +ir.width.toFixed(1), +ir.height.toFixed(1)] : null,
    lot: or ? [+(or.left - m.left).toFixed(1), +(or.top - m.top).toFixed(1), +or.width.toFixed(1), +or.height.toFixed(1)] : null,
    opacity: gl ? (layerOn ? String(gl.getPaintProperty("ss-study", "raster-opacity")) : null) : (cs?.opacity ?? null),
    // raster-resampling "linear" is the browser's image-rendering "auto" (smooth).
    rendering: gl ? (layerOn ? (gl.getPaintProperty("ss-study", "raster-resampling") === "linear" ? "auto" : "pixelated") : null) : (cs?.imageRendering ?? null),
    zIndex: gl ? null : (cs?.zIndex ?? null),
    natural: img ? [img.naturalWidth, img.naturalHeight] : null,
    lotLines,
    // The study's vector paint (study-paint.ts): catchment edge, flow paths, exits; zones only when there is no picture.
    vectors: [...el.querySelectorAll(".m-study path")].reduce((n, p) => n + (p.getAttribute("d") ?? "").length, 0),
    flow: [...el.querySelectorAll(".m-s--flow")].reduce((n, p) => n + (p.getAttribute("d") ?? "").length, 0),
    above,
    legend: legend && !legend.hidden ? legend.textContent : null,
    fema: (el.querySelector(".m-floodv path")?.getAttribute("d") ?? "").length + [...el.querySelectorAll(".m-floodv path")].reduce((n, p) => n + (p.getAttribute("d") ?? "").length, 0),
  };
});

// 1. The study, side by side.
const study: Record<string, unknown> = {};
for (const width of [1280, 390]) {
  for (const v of ["classic", "shared"] as Variant[]) {
    variant = v;
    run = `${width}-${v}`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: width === 390 ? 2 : 1, hasTouch: width === 390 });
    const page = await context.newPage();
    watch(page);
    await page.goto(`${origin}/?w=${width === 390 ? 390 : 760}&h=760&src=${encodeURIComponent(`/card/k/${KEY}`)}`);
    const f = await cardFrame(page, "/card/k/");
    await settled(f);
    await f.waitForFunction(() => {
      const gl = (document.getElementById("map") as unknown as { __ssMap?: { getLayer(id: string): unknown } }).__ssMap;
      return gl ? !!gl.getLayer("ss-study") : !!document.querySelector<HTMLImageElement>(".m-study-img")?.getAttribute("src");
    }, undefined, { timeout: 20_000 }).catch(() => failures.push(`${v} ${width}: the study layers never arrived`));
    await f.waitForTimeout(800);
    // Both cards open with the study on (no Layers tap).
    const on = await studyState(f);
    const rec: Record<string, unknown> = {};
    if (v === "shared" && !on.lotLines) failures.push(`shared ${width}: no lot lines with the study on`);
    rec.on = on;
    if (!on.picture || !on.vectors || !on.flow) failures.push(`${v} ${width}: the study is not drawn when on`);
    if (!String(on.legend ?? "").includes("FLOOD STUDY")) failures.push(`${v} ${width}: the legend does not follow the study`);
    if (on.fema) failures.push(`${v} ${width}: FEMA is drawn under the study`);
    await page.screenshot({ path: path.join(outDir, `${width}-${v}-study-fit.png`) });
    if (v === "shared") {
      const z0 = await f.evaluate(() => (document.getElementById("map") as unknown as { __ssMap: MapLike }).__ssMap.getZoom());
      for (const dz of [1, 2]) {
        await f.evaluate((z) => (document.getElementById("map") as unknown as { __ssMap: MapLike }).__ssMap.jumpTo({ zoom: z }), z0 + dz);
        await settled(f);
        rec[`zoom+${dz}`] = await studyState(f);
        await page.screenshot({ path: path.join(outDir, `${width}-${v}-study-zoom+${dz}.png`) });
      }
    }
    study[`${width}-${v}`] = rec;
    await context.close();
  }
}
checks.study = study;
checks.aerialZooms = aerialZooms;
// Same place: the picture's rectangle measured in lot widths from the lot's corner, classic against shared.
for (const width of [1280, 390]) {
  const rel = (s: { picture: number[] | null; lot: number[] | null }) => s.picture && s.lot
    ? [(s.picture[0]! - s.lot[0]!) / s.lot[2]!, (s.picture[1]! - s.lot[1]!) / s.lot[3]!, s.picture[2]! / s.lot[2]!, s.picture[3]! / s.lot[3]!]
    : null;
  const a = rel((study[`${width}-classic`] as { on: never }).on);
  const b = rel((study[`${width}-shared`] as { on: never }).on);
  const off = a && b ? Math.max(...a.map((x, i) => Math.abs(x - b[i]!))) : null;
  checks[`placement-${width}`] = { classic: a, shared: b, maxDiffLotWidths: off };
  if (off === null || off > 0.03) failures.push(`${width}: the study picture is not where classic puts it (${off})`);
  const c = (study[`${width}-classic`] as { on: { opacity: string; rendering: string } }).on;
  const s = (study[`${width}-shared`] as { on: { opacity: string; rendering: string } }).on;
  if (c.opacity !== s.opacity || c.rendering !== s.rendering) failures.push(`${width}: the picture's opacity or smoothing differs`);
}

// 2. The opening view in a frame that lays out late.
const opening: Record<string, unknown> = {};
for (const v of ["shared", "classic"] as Variant[]) {
  for (const [start, end] of [[[0, 0], [760, 560]], [[300, 150], [760, 560]], [[0, 0], [390, 560]], [[300, 150], [390, 560]]] as const) {
    variant = v;
    const context = await browser.newContext({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    watch(page);
    await page.goto(`${origin}/?w=${start[0]}&h=${start[1]}&src=${encodeURIComponent(`/card/p/${OPEN_PARCEL}?in=page`)}`);
    run = "";
    // The card boots in the small frame, then the host lays it out.
    await page.waitForTimeout(4000);
    await page.evaluate(([w, h]) => (window as unknown as { resize(w: number, h: number): void }).resize(w, h), end);
    const f = await cardFrame(page, "/card/p/");
    await settled(f);
    const s = await f.evaluate(() => {
      const el = document.getElementById("map")!;
      const m = el.getBoundingClientRect();
      const o = el.querySelector<SVGPathElement>(".m-outline")!.getBoundingClientRect();
      return {
        map: [Math.round(m.width), Math.round(m.height)],
        lot: [Math.round(o.left - m.left), Math.round(o.top - m.top), Math.round(o.width), Math.round(o.height)],
        zoom: el.dataset.zoom,
        in3d: !!document.querySelector("#card.is-3d, #v3d:not([hidden])"),
      };
    });
    const [lx, ly, lw, lh] = s.lot;
    const inside = lx! >= 0 && ly! >= 0 && lx! + lw! <= s.map[0]! && ly! + lh! <= s.map[1]!;
    const fills = Math.max(lw! / s.map[0]!, lh! / s.map[1]!);
    const key = `${v} ${start.join("x")}->${end.join("x")}`;
    opening[key] = { ...s, inside, fills: +fills.toFixed(2) };
    if (!inside || fills < 0.3 || s.in3d || Math.abs(s.map[0]! - end[0]) > 4) failures.push(`${key}: not fitted to the lot in 2D (${JSON.stringify(opening[key])})`);
    await page.screenshot({ path: path.join(outDir, `open-${v}-${start.join("x")}-to-${end.join("x")}.png`) });
    await context.close();
  }
}
checks.opening = opening;

// 3. ?bridge=parent: a parent that answers (signed in) gets the signed-in card, no sign-in prompt, and the card's calls;
//    a parent that never answers leaves the card signed out (a Flood tap asks to sign in), after the public fallback.
const bridged: Record<string, unknown> = {};
for (const v of ["shared", "classic"] as Variant[]) {
  for (const mode of ["answer", "silent"]) {
    variant = v;
    const context = await browser.newContext({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    watch(page);
    await page.goto(`${origin}/?w=760&h=760&bridge=${mode}&src=${encodeURIComponent(`/card/p/${OPEN_PARCEL}?in=page&bridge=parent`)}`);
    const f = await cardFrame(page, "/card/p/");
    await settled(f);
    await f.click('[data-act="study"][data-kind="flood"]');
    await page.waitForTimeout(mode === "silent" ? 3500 : 1500);
    const s = await f.evaluate(() => ({
      signInPrompt: /sign in/i.test(document.getElementById("card")!.innerText),
      sheet: (document.querySelector(".cs-sheet, .v2-sheet, #sheet") as HTMLElement | null)?.innerText?.slice(0, 200) ?? null,
    }));
    // Signed in, the card asks to confirm the run; Continue sends it to the parent (this parent runs nothing: it answers
    // every call with an error, which the card shows).
    let afterRun: string | null = null;
    if (mode === "answer" && (await f.$('[data-act="run"][data-kind="flood"]'))) {
      await f.click('[data-act="run"][data-kind="flood"]');
      await page.waitForTimeout(1500);
      afterRun = await f.evaluate(() => /Evidence parent: not run\./.test(document.getElementById("card")!.innerText) ? "the parent's error is shown" : "no parent error shown");
    }
    const calls = await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls);
    const key = `${v} ${mode}`;
    bridged[key] = { ...s, afterRun, parentCalls: calls };
    if (mode === "answer" && (s.signInPrompt || calls.length === 0)) failures.push(`${key}: signed-in parent, but the card asks to sign in or never called the parent`);
    if (mode === "silent" && (!s.signInPrompt || calls.length > 0)) failures.push(`${key}: no parent answered, but the card did not ask to sign in`);
    await page.screenshot({ path: path.join(outDir, `bridge-${v}-${mode}-flood-tap.png`) });
    await context.close();
  }
}
checks.bridge = bridged;

await browser.close();
server.close();
const bad = [...hosts.keys()].filter((h) => BAD_HOST.test(h));
if (bad.length) failures.push("forbidden hosts: " + bad.join(", "));
const report = { studyFixture: path.basename(FIXTURE), studyParcel: STUDY_PARCEL, hosts: Object.fromEntries(hosts), checks, failures };
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ failures, aerialZooms, placement: [checks["placement-1280"], checks["placement-390"]] }, null, 2));
process.exit(failures.length ? 1 : 0);
