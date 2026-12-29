/**
 * Card v2 harness: a host page iframes the built card (sandboxed, with a CSP like a chat host's), sends the
 * open_property result and answers tools/call from the fixture, get_report serving a real PDF from disk.
 * Map tiles are drawn stand-ins (labelled z/x/y); nothing leaves the machine.
 *
 *   PDF=<a report pdf> node scripts/card-v2/harness.mjs <outDir>
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

import { facts, property, studies } from "./fixture.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = process.argv[2];
const pdfPath = process.env.PDF;
if (!outDir || !pdfPath) {
  console.error("usage: PDF=<file.pdf> node harness.mjs <outDir>");
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
const built = spawnSync(process.execPath, ["scripts/card-v2/build.mjs"], { cwd: pkgRoot, encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || built.stdout);
console.log(built.stdout.trim());

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https://mcp.smartsite.cloud https://tiles.test.invalid; connect-src 'none'; worker-src 'none'";
const card = fs.readFileSync(path.join(pkgRoot, "dist/card-v2/index.html"), "utf8").replace('<meta charset="utf-8">', () => `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">`);
const pdf = fs.readFileSync(pdfPath);
const CHUNK = 255 * 1024;

function tile(url) {
  const m = /\/(aerial|parcels|flood)\/(\d+)\/(\d+)\/(\d+)\./.exec(url);
  if (!m) return null;
  const [, kind, z, x, y] = m;
  const body = {
    aerial: `<rect width="256" height="256" fill="${(Number(x) + Number(y)) % 2 ? "#566b4a" : "#60764f"}"/><path d="M0 0H256M0 0V256" stroke="#8a9a7c" stroke-width="2"/><text x="8" y="20" font-size="12" fill="#dde3d8">stand-in ${z}/${x}/${y}</text>`,
    parcels: `<path d="M0 60H256M80 0V256" stroke="#d8c9a0" stroke-width="1" fill="none"/>`,
    flood: `<path d="M0 180C80 120 160 240 256 160V256H0Z" fill="#3b7de0"/>`,
  }[kind];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">${body}</svg>`;
}

function hostPage(width, theme, fixture) {
  return `<!DOCTYPE html><html><body style="margin:0;background:${theme === "light" ? "#fff" : "#141413"}">
<iframe id="f" sandbox="allow-scripts allow-popups" style="width:${width}px;height:300px;border:0;display:block"></iframe>
<script>
const f=document.getElementById("f");
window.__log={calls:[],opened:[],modes:[],sizes:[],downloads:[]};
const send=(m)=>f.contentWindow.postMessage(Object.assign({jsonrpc:"2.0"},m),"*");
let inline=300;
window.addEventListener("message",async(e)=>{
  if(e.source!==f.contentWindow) return;
  const m=e.data; if(!m||m.jsonrpc!=="2.0") return;
  if(m.method==="ui/initialize") send({id:m.id,result:{protocolVersion:"2026-01-26",hostInfo:{name:"harness",version:"0"},hostCapabilities:{openLinks:{},serverTools:{},downloadFile:{}},hostContext:{theme:${JSON.stringify(theme)},displayMode:"inline",availableDisplayModes:["inline","fullscreen"]}}});
  else if(m.method==="ui/notifications/initialized") send({method:"ui/notifications/tool-result",params:{content:[{type:"text",text:"ok"}],structuredContent:${JSON.stringify(fixture)}}});
  else if(m.method==="ui/notifications/size-changed"){ inline=m.params.height; window.__log.sizes.push(inline); if(!window.__full) f.style.height=inline+"px"; }
  else if(m.method==="ui/open-link"){ window.__log.opened.push(m.params.url); send({id:m.id,result:{}}); }
  else if(m.method==="ui/download-file"){ window.__log.downloads.push(m.params.contents[0].resource.uri); send({id:m.id,result:{}}); }
  else if(m.method==="ui/request-display-mode"){ const mode=m.params.mode; window.__log.modes.push(mode); window.__full=mode==="fullscreen"; f.style.height=(window.__full?innerHeight:inline)+"px"; send({id:m.id,result:{mode}}); send({method:"ui/notifications/host-context-changed",params:{displayMode:mode}}); }
  else if(m.method==="tools/call"){ const out=await window.__tool(m.params.name,m.params.arguments); window.__log.calls.push([m.params.name,m.params.arguments]); send({id:m.id,result:out}); }
});
</script></body></html>`;
}

function toolServer(mode) {
  const state = structuredClone(studies);
  const wrap = (structuredContent) => ({ content: [{ type: "text", text: "ok" }], structuredContent });
  const creditsUrl = "https://smartsite.cloud/account/credits";
  const message = `Add credit to keep going. ${creditsUrl}`;
  // The server's tool schemas are strict: an argument it does not take fails the call.
  const takes = { property_details: ["parcelId"], run_study: ["parcelId", "kind"], study_status: ["parcelId"], get_report: ["parcelId", "kind", "offset"], flood_map: ["parcelId", "offset"] };
  // FLOOD_MAP=<layers json>: the flood study's map layers (built from a saved engine study); without it, no drawing.
  const floodMapText = process.env.FLOOD_MAP ? fs.readFileSync(process.env.FLOOD_MAP, "utf8") : null;
  return async (name, args) => {
    const bad = Object.keys(args).filter((k) => !takes[name]?.includes(k));
    if (!takes[name] || bad.length || !args.parcelId) throw new Error(`bad call ${name} ${JSON.stringify(args)}`);
    const parcelId = args.parcelId;
    if (name === "property_details")
      return mode === "credit" ? wrap({ parcelId, state: "credit_required", facts: [], message, creditsUrl }) : wrap({ parcelId, state: "ok", facts });
    if (name === "flood_map") {
      const ready = state.find((x) => x.kind === "flood").state === "ready";
      if (!floodMapText || !ready) return wrap({ parcelId, state: "not_started", message: "no study map" });
      const start = args.offset ?? 0;
      const end = Math.min(start + 240 * 1024, floodMapText.length);
      return wrap({ parcelId, state: "ready", chunk: floodMapText.slice(start, end), offset: start, total: floodMapText.length, next: end < floodMapText.length ? end : null });
    }
    const s = state.find((x) => x.kind === args.kind);
    if (name === "run_study") {
      if (mode === "credit") return wrap({ parcelId, ...s, state: "not_started", message, creditsUrl });
      Object.assign(s, { state: "preparing", usesCredits: false });
      return wrap({ parcelId, ...s });
    }
    if (name === "study_status") {
      for (const x of state) if (x.state === "preparing") Object.assign(x, { state: "ready", readyAt: "2026-12-25T15:00:00Z" });
      return wrap({ parcelId, studies: state });
    }
    const file = mode === "badpdf" ? Buffer.from("not a pdf at all") : pdf;
    const part = file.subarray(args.offset, args.offset + CHUNK);
    const end = args.offset + part.length;
    return wrap({ parcelId, kind: args.kind, mime: "application/pdf", base64: part.toString("base64"), offset: args.offset, total: file.length, next: end < file.length ? end : null, fileName: "flood-and-drainage.pdf", url: "https://mcp.smartsite.cloud/files/signed-example" });
  };
}

const chromePath = () => {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch {}
  return undefined;
};

const report = { errors: [], outside: [], overflow: [], checks: {} };
const browser = await chromium.launch({ executablePath: chromePath(), headless: true });

async function open(width, theme, mode = "ok", fixture = property) {
  const ctx = await browser.newContext({ viewport: { width, height: Number(process.env.VH || 800) }, colorScheme: theme, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    const svg = tile(url);
    if (svg && /^https:\/\/(mcp\.smartsite\.cloud|tiles\.test\.invalid)\//.test(url)) return route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg });
    if (!/^(data|blob|about):/.test(url)) report.outside.push(url);
    return route.abort();
  });
  page.on("pageerror", (e) => report.errors.push(String(e.message)));
  page.on("console", (m) => m.type() === "error" && report.errors.push("console: " + m.text().slice(0, 300)));
  await page.exposeFunction("__tool", toolServer(mode));
  await page.setContent(hostPage(width, theme, fixture));
  await page.evaluate((html) => (document.getElementById("f").srcdoc = html), card);
  const frame = await (await page.$("#f")).contentFrame();
  await frame.waitForSelector("#rail button", { timeout: 15000 });
  await page.waitForTimeout(500);
  const shot = async (name) => {
    await page.waitForTimeout(250);
    const wide = await frame.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) report.overflow.push(`${name} ${width} ${theme}: ${wide}px`);
    await page.locator("#f").screenshot({ path: path.join(outDir, `${name}-${width}-${theme}.png`) });
  };
  const tap = (sel) => frame.locator(sel).first().click();
  return { ctx, page, frame, shot, tap };
}

const zoomOf = (frame) => frame.locator("#map").getAttribute("data-zoom");

for (const width of [390, 700]) {
  for (const theme of ["dark", "light"]) {
    const { ctx, page, frame, shot, tap } = await open(width, theme);
    const c = (report.checks[`${width}-${theme}`] = {});
    c.height = await page.evaluate(() => window.__log.sizes.at(-1));
    await shot("map");

    const box = await frame.locator("#map").boundingBox();
    const before = await zoomOf(frame);
    await page.mouse.move(box.x + 150, box.y + 250);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(200);
    c.plainWheelInlineKeptZoom = (await zoomOf(frame)) === before;
    c.locateHiddenBeforeMove = !(await frame.locator("#btn-locate").isVisible());
    const centre = await frame.locator("#map").getAttribute("data-centre");
    await page.mouse.down();
    await page.mouse.move(box.x + 230, box.y + 300, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -90);
    await page.keyboard.up("Control");
    await page.waitForTimeout(400);
    c.dragMoved = (await frame.locator("#map").getAttribute("data-centre")) !== centre;
    c.ctrlWheelZoomed = [before, await zoomOf(frame)];
    await shot("map-moved");
    // "Center on the lot" shows now: it must not sit on another map control.
    c.locateOverlaps = await frame.evaluate(() => {
      const a = document.getElementById("btn-locate").getBoundingClientRect();
      return [...document.querySelectorAll("#controls button")]
        .filter((b) => b.id !== "btn-locate" && !b.hidden)
        .filter((b) => { const r = b.getBoundingClientRect(); return r.width && a.left < r.right && r.left < a.right && a.top < r.bottom && r.top < a.bottom; })
        .map((b) => b.id);
    });
    await tap("#btn-locate");
    await page.waitForTimeout(400);
    c.locateRefit = (await zoomOf(frame)) === before;
    c.locateHiddenAfterRefit = !(await frame.locator("#btn-locate").isVisible());

    await tap("#btn-layers");
    await frame.locator('input[data-layer="zoning"]').check();
    await frame.locator('input[data-layer="flood"]').check();
    await shot("layers");
    await frame.locator('input[data-layer="flood"]').uncheck();
    await frame.locator('input[data-layer="zoning"]').uncheck();
    await tap('[data-act="close"]');

    for (const kind of ["siteplan", "feasibility", "flood"]) {
      await tap(`#rail [data-kind="${kind}"]`);
      await shot(`${kind}-question`);
      await tap('[data-act="run"]');
      await frame.waitForSelector(".ssr-spin");
      await shot(`${kind}-preparing`);
      await frame.waitForSelector('[data-act="view"]', { timeout: 20000 });
      await shot(`${kind}-ready`);
      if (kind !== "flood") await tap('[data-act="close"]');
    }
    await tap('[data-act="tab"]');
    await page.waitForTimeout(500);
    await tap('[data-act="view"]');
    await frame.waitForSelector('.v2-page[data-rendered="1"]', { timeout: 30000 });
    await page.waitForTimeout(1200);
    c.pages = await frame.locator("#reader-count").textContent();
    await shot("viewer");
    await tap('[data-act="zoom-in"]');
    await page.waitForTimeout(1200);
    c.zoom = await frame.locator("#reader-zoom").textContent();
    await shot("viewer-zoomed");
    await tap('[data-act="reader-tab"]');
    await tap('[data-act="download"]');
    await tap('[data-act="reader-close"]');
    await page.waitForTimeout(400);
    await tap('[data-act="close"]');

    await tap('#rail .v2-rail-slot[data-act="details"]');
    await shot("details-question");
    await tap('[data-act="details-yes"]');
    await frame.waitForSelector(".cs-details .v2c-sec");
    await frame.locator(".cs-details h4", { hasText: "Drainage" }).waitFor();
    await shot("details");
    // In the chat the whole record is shown under the bar (no section chips); this is the full card, top to bottom.
    c.detailsChipsHiddenInline = !(await frame.locator('.cs-details [data-act="section"]').first().isVisible());

    const log = await page.evaluate(() => window.__log);
    c.modes = log.modes;
    c.opened = log.opened.length;
    c.downloads = log.downloads;
    c.getReportCalls = log.calls.filter((x) => x[0] === "get_report").map((x) => x[1].offset);
    await ctx.close();

    const credit = await open(width, theme, "credit");
    await credit.tap('#rail [data-kind="siteplan"]');
    await credit.tap('[data-act="run"]');
    await credit.frame.waitForSelector('[data-act="credits"]');
    await credit.shot("credit-required");
    await credit.tap('[data-act="credits"]');
    await credit.page.waitForTimeout(200);
    c.creditOpened = (await credit.page.evaluate(() => window.__log.opened))[0];
    await credit.tap('[data-act="close"]');
    await credit.tap('#rail .v2-rail-slot[data-act="details"]');
    await credit.tap('[data-act="details-yes"]');
    await credit.frame.waitForSelector('[data-act="credits"]');
    await credit.shot("credit-required-details");
    await credit.ctx.close();
  }
}

const readyFixture = { ...property, studies: studies.map((s) => ({ ...s, state: "ready", readyAt: "2026-12-25T15:00:00Z" })) };
const bad = await open(390, "dark", "badpdf", readyFixture);
await bad.tap('#rail [data-kind="flood"]');
await bad.tap('[data-act="view"]');
await bad.frame.locator(".v2-reader-msg", { hasText: "cannot be shown" }).waitFor({ timeout: 20000 });
await bad.shot("viewer-fallback");
// pdf.js warns about the deliberately broken file; that is not a page error of the card.
report.errors = report.errors.filter((e) => !/Invalid PDF/.test(e));
await bad.ctx.close();

await browser.close();
report.outside = [...new Set(report.outside)];
fs.writeFileSync(path.join(outDir, "checks.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
