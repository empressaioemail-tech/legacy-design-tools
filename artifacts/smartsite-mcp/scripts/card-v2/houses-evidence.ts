/**
 * Screenshots of "Place a house": the built card in a sandboxed frame, a host that says it has no AI, and the real
 * place_my_plan tool in this process under a web assertion. Synthetic lot; every outside read is a stub; no database.
 *
 *   npx tsx scripts/card-v2/houses-evidence.ts evidence/sample-houses
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

process.env.SMARTSITE_PROPERTY_CARD_V2 = "1";
process.env.CORTEX_API_BASE_URL = "https://cortex.test.invalid";
process.env.SERVICE_API_KEY = "k";
process.env.DATABASE_URL = "postgres://smartsite_mcp_test:test@127.0.0.1:5432/smartsite_mcp_test";
process.env.PARCEL_TILES_ORIGIN = "https://tiles.test.invalid";
process.env.MAPBOX_CARD_TOKEN = "pk.test-mapbox-card-not-a-secret";
process.env.SMARTSITE_MAP_WIRE = "0";

const PARCEL = "48021:90001";
const ANCHOR = { lat: 30.11, lon: -97.32 };
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.resolve(pkgRoot, process.argv[2] ?? "evidence/sample-houses");

const { buildSmartsiteMcpServer } = await import("../../src/app.js");
const { runWithAuth } = await import("../../src/request-context.js");
const { frameToLngLat } = await import("../../src/placed-building.js");
const { buildCardPayload, study, STUDY_KINDS } = await import("../../src/property-card-v2/shape.js");
const { registerCardHost } = await import("../../src/card-host/routes.js");
const { buildSiteModel, chunkSiteModel } = await import("../../src/property-card-v2/site-model.js");

type Pt = [number, number];
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const ll = (r: Pt[]) => frameToLngLat(ANCHOR, r);
const LOT = rect(-60, -110, 60, 110);
const HOUSE = rect(-22, -75, 22, -30);

const lookup = {
  hits: [{ parcelNodeId: PARCEL, situsAddress: "100 EXAMPLE ST, BASTROP, TX" }],
  parcelNodeId: PARCEL,
  anchor: ANCHOR,
  draw: { node: PARCEL, frame: { units: "ft", origin: "centroid", anchor: ANCHOR }, ring: LOT, overlays: [] },
};
let improved = true;
const context = () => ({
  schema: "plan-context/1",
  parcelNodeId: PARCEL,
  lot: ll(LOT),
  envelope: { state: "setbacks", ring: ll(rect(-52, -85, 52, 100)) },
  frontEdges: [ll([[-60, -110], [60, -110]])],
  buildings: improved ? [{ id: "primary", ring: ll(HOUSE) }] : [],
  buildingsState: improved ? "present" : "none",
  propertySaved: false,
  savedPlan: null,
});
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL) => {
  const u = new URL(String(url));
  if (u.pathname.endsWith("situs-search")) return Response.json(lookup);
  if (u.pathname.endsWith("research/plan-context")) return Response.json(context());
  return new Response("{}", { status: 404 });
}) as typeof fetch;

/** A gently sloping 1 m ground grid over the lot, as the terrain export's GLB. */
function terrainGlb(): Buffer {
  const nx = 38;
  const ny = 68;
  const pos = new Float32Array(nx * ny * 3);
  for (let r = 0; r < ny; r++)
    for (let c = 0; c < nx; c++) pos.set([c, ny - 1 - r, 150 + ((ny - 1 - r) * 1.2) / ny + Math.sin(c / 9) * 0.2], (r * nx + c) * 3);
  const idx: number[] = [];
  for (let r = 0; r < ny - 1; r++)
    for (let c = 0; c < nx - 1; c++) {
      const a = r * nx + c;
      idx.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
    }
  const pb = Buffer.from(pos.buffer);
  const ib = Buffer.from(new Uint32Array(idx).buffer);
  let jb = Buffer.from(
    JSON.stringify({
      asset: { version: "2.0" },
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      buffers: [{ byteLength: pb.length + ib.length }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pb.length, byteStride: 12 }, { buffer: 0, byteOffset: pb.length, byteLength: ib.length }],
      accessors: [{ bufferView: 0, componentType: 5126, count: nx * ny, type: "VEC3" }, { bufferView: 1, componentType: 5125, count: idx.length, type: "SCALAR" }],
    }),
  );
  if (jb.length % 4) jb = Buffer.concat([jb, Buffer.alloc(4 - (jb.length % 4), 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + jb.length + pb.length + ib.length, 8);
  head.writeUInt32LE(jb.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(pb.length + ib.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jb, bh, pb, ib]);
}
const ring = [...ll(LOT), ll(LOT)[0]!] as Pt[];
const built = await buildSiteModel(PARCEL, "100 Example St", null, terrainGlb(), { bare: true, ring });
if (!built.ok) throw new Error(built.message);
const model = JSON.parse(built.json) as { buildings: Pt[][]; frame: { lon0: number; lat0: number; mLon: number; mLat: number; ox: number; oy: number; sx: number; sy: number } };
const f = model.frame;
const local = ([lo, la]: Pt): Pt => [((lo - f.lon0) * f.mLon - f.ox) * f.sx, ((la - f.lat0) * f.mLat - f.oy) * f.sy];
const siteModelText = () => JSON.stringify({ ...model, buildings: improved ? [ll(HOUSE).map(local)] : [] });

const web = { userId: "u1", email: null, devRole: false, authVia: "web-assertion" as const, hostSession: { clientName: "smartsite-web", uiCapable: true } };
async function place(args: Record<string, unknown>) {
  return runWithAuth(web, async () => {
    const server = buildSmartsiteMcpServer();
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    return client.callTool({ name: "place_my_plan", arguments: args });
  });
}
const wrap = (structuredContent: unknown) => ({ content: [{ type: "text", text: "ok" }], structuredContent });
async function tool(name: string, args: Record<string, unknown>) {
  if (name === "place_my_plan") return place(args);
  if (name === "site_model") return wrap(chunkSiteModel(PARCEL, siteModelText(), Number(args.offset ?? 0)));
  if (name === "keep_plan") return wrap({ parcelId: PARCEL, kept: true, message: "Saved. The plan is kept on this property." });
  if (name === "study_status") return wrap({ parcelId: PARCEL, studies: STUDY_KINDS.map((k) => study(k, "not_started")) });
  return wrap({ parcelId: PARCEL, state: "not_started", message: "Not available." });
}

const property = {
  ...buildCardPayload({
    body: lookup,
    hit: lookup.hits[0]!,
    id: PARCEL,
    studies: STUDY_KINDS.map((k) => study(k, "not_started")),
    account: { signedIn: true, canRun: true, creditsUrl: "https://smartsite.cloud/account/credits" },
    tiles: { aerial: "https://mcp.smartsite.cloud/tiles/aerial/{z}/{x}/{y}.jpg", parcels: null, flood: null },
    preview: true,
  }),
  ai: "none",
};

fs.mkdirSync(outDir, { recursive: true });
const build = spawnSync(process.execPath, ["scripts/card-v2/build.mjs"], { cwd: pkgRoot, encoding: "utf8" });
if (build.status !== 0) throw new Error(build.stderr || build.stdout);
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https://mcp.smartsite.cloud; connect-src 'none'; worker-src 'none'";
const card = fs.readFileSync(path.join(pkgRoot, "dist/card-v2/index.html"), "utf8").replace('<meta charset="utf-8">', () => `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">`);

const hostPage = (width: number) => `<!DOCTYPE html><html><body style="margin:0;background:#fff">
<iframe id="f" sandbox="allow-scripts allow-popups" style="width:${width}px;height:600px;border:0;display:block"></iframe>
<script>
const f=document.getElementById("f");
const send=(m)=>f.contentWindow.postMessage(Object.assign({jsonrpc:"2.0"},m),"*");
let inline=600;
window.addEventListener("message",async(e)=>{
  if(e.source!==f.contentWindow) return;
  const m=e.data; if(!m||m.jsonrpc!=="2.0") return;
  if(m.method==="ui/initialize") send({id:m.id,result:{protocolVersion:"2026-01-26",hostInfo:{name:"smartsite-web",version:"1"},hostCapabilities:{openLinks:{},serverTools:{},downloadFile:{}},hostContext:{theme:"light",displayMode:"inline",availableDisplayModes:["inline","fullscreen"],ai:"none"}}});
  else if(m.method==="ui/notifications/initialized") send({method:"ui/notifications/tool-result",params:{content:[{type:"text",text:"ok"}],structuredContent:${JSON.stringify(property)}}});
  else if(m.method==="ui/notifications/size-changed"){ inline=m.params.height; if(!window.__full) f.style.height=inline+"px"; }
  else if(m.method==="ui/request-display-mode"){ const mode=m.params.mode; window.__full=mode==="fullscreen"; f.style.height=(window.__full?innerHeight:inline)+"px"; send({id:m.id,result:{mode}}); send({method:"ui/notifications/host-context-changed",params:{displayMode:mode}}); }
  else if(m.method==="tools/call"){ const out=await window.__tool(m.params.name,m.params.arguments); send({id:m.id,result:out}); }
  else if(m.id!==undefined) send({id:m.id,result:{}});
});
</script></body></html>`;

const report: { errors: string[]; overflow: string[]; checks: Record<string, unknown> } = { errors: [], overflow: [], checks: {} };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

async function open(width: number) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await ctx.newPage();
  await page.route("**/*", (route) => {
    const m = /\/aerial\/(\d+)\/(\d+)\/(\d+)\./.exec(route.request().url());
    if (!m) return route.abort();
    const fill = (Number(m[2]) + Number(m[3])) % 2 ? "#566b4a" : "#60764f";
    return route.fulfill({ status: 200, contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="${fill}"/></svg>` });
  });
  page.on("pageerror", (e) => report.errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && report.errors.push(m.text().slice(0, 300)));
  await page.exposeFunction("__tool", tool);
  await page.setContent(hostPage(width));
  await page.evaluate((html) => ((document.getElementById("f") as HTMLIFrameElement).srcdoc = html), card);
  const frame = await (await page.$("#f"))!.contentFrame();
  if (!frame) throw new Error("no frame");
  await frame.waitForSelector('#housebar [data-act="houses"]', { timeout: 20_000 });
  const shot = async (name: string) => {
    await page.waitForTimeout(700);
    const wide = await frame.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) report.overflow.push(`${name} ${width}: ${wide}px`);
    await page.locator("#f").screenshot({ path: path.join(outDir, `${name}-${width}.png`) });
  };
  const tap = (sel: string) => frame.locator(sel).first().click();
  return { ctx, page, frame, shot, tap };
}

for (const width of [390, 1280, 320]) {
  for (const [name, isImproved, index] of [["adu", true, 0], ["home", false, 4]] as const) {
    if (width === 320 && name === "home") continue;
    improved = isImproved;
    const { ctx, frame, shot, tap } = await open(width);
    if (name === "adu") await shot("entry");
    await tap('#housebar [data-act="houses"]');
    if (name === "adu") await shot("picker");
    await tap(`[data-act="house-pick"][data-i="${index}"]`);
    await frame.waitForSelector(".pl-fit", { timeout: 30_000 });
    report.checks[`${name}-${width}`] = await frame.locator(".pl-fit").textContent();
    await shot(`${name}-2d`);
    if (width !== 320) {
      await tap("#btn-3d");
      await frame.waitForSelector(".v3d-canvas", { timeout: 30_000 });
      await shot(`${name}-3d`);
    }
    await ctx.close();
  }
}

// Esc closes the picker; in full screen the entry is a map button and the sheet keeps its exit button.
{
  improved = true;
  const { ctx, frame, page, shot, tap } = await open(390);
  await tap('#housebar [data-act="houses"]');
  await frame.locator('[data-act="house-pick"]').first().focus();
  await page.keyboard.press("Escape");
  report.checks.escClosesPicker = (await frame.locator('[data-sheet="houses"]').count()) === 0;
  await tap("#btn-expand");
  await tap("#btn-house");
  report.checks.fullscreenHasExit = await frame.locator('[data-sheet="houses"] .cs-exit').count();
  await shot("picker-fullscreen");
  await page.keyboard.press("Escape");
  report.checks.escClosesPickerFullscreen = (await frame.locator('[data-sheet="houses"]').count()) === 0;
  await ctx.close();
}
// The signed-out public card: the real /card/p?in=page route, framed sandboxed as smartsite.cloud frames it. Picking a
// house must send the page the same ui/open-link a study's "Sign in to run" sends.
{
  const app = express();
  registerCardHost(app, {
    publicCard: async () => ({
      ok: true,
      card: {
        parcelId: PARCEL,
        address: "100 EXAMPLE ST, BASTROP, TX 78602",
        county: "Bastrop",
        city: "BASTROP",
        acres: 0.6,
        zoning: null,
        floodZone: "X",
        center: [ANCHOR.lon, ANCHOR.lat],
        outline: { type: "Polygon", coordinates: [ring] },
        facts: [],
        summary: "A made-up lot.",
        credits: [],
        canonicalUrl: "https://smartsite.cloud/tx/bastrop/bastrop/100-example-st-48021_90001",
      },
    }),
    floodAreas: async () => [],
    cardHtml: () => fs.readFileSync(path.join(pkgRoot, "dist/card-v2/index.html"), "utf8"),
    aerialTemplate: "https://mcp.smartsite.cloud/tiles/aerial/{z}/{x}/{y}.jpg",
  } as unknown as Parameters<typeof registerCardHost>[1]);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const local = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      const tile = /\/aerial\/(\d+)\/(\d+)\/(\d+)\./.exec(u.pathname);
      if (tile) {
        const fill = (Number(tile[2]) + Number(tile[3])) % 2 ? "#566b4a" : "#60764f";
        return route.fulfill({ status: 200, contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="${fill}"/></svg>` });
      }
      if (u.host === "smartsite.cloud") {
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!DOCTYPE html><body style="margin:0;background:#fff"><iframe id="f" sandbox="allow-scripts" style="width:${width}px;height:600px;border:0;display:block" src="https://mcp.smartsite.cloud/card/p/${PARCEL}?in=page"></iframe>
<script>window.__opened=[];const f=document.getElementById("f");addEventListener("message",(e)=>{if(e.source!==f.contentWindow)return;const m=e.data;if(!m||m.jsonrpc!=="2.0")return;
if(m.method==="ui/notifications/size-changed")f.style.height=m.params.height+"px";else if(m.id!==undefined){if(m.method==="ui/open-link")window.__opened.push(m.params.url);f.contentWindow.postMessage({jsonrpc:"2.0",id:m.id,result:{}},"*");}});</script>`,
        });
      }
      if (u.host === "mcp.smartsite.cloud") {
        const res = await realFetch(local + u.pathname + u.search);
        return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
      }
      return route.abort();
    });
    page.on("pageerror", (e) => report.errors.push(e.message));
    await page.goto("https://smartsite.cloud/look-stand-in");
    const frame = await (await page.$("#f"))!.contentFrame();
    if (!frame) throw new Error("no frame");
    await frame.waitForSelector('#housebar [data-act="houses"]', { timeout: 20_000 });
    const shot = async (name: string) => {
      await page.waitForTimeout(700);
      await page.locator("#f").screenshot({ path: path.join(outDir, `${name}-${width}.png`) });
    };
    await shot("public-entry");
    await frame.locator('#housebar [data-act="houses"]').click();
    await shot("public-sheet");
    await frame.locator('[data-sheet="houses"] .cr-confirm').screenshot({ path: path.join(outDir, `public-signin-prompt-${width}.png`) });
    await frame.locator('[data-act="house-pick"]').first().click();
    await frame.locator('[data-sheet="houses"] [data-act="credits"]').click();
    await page.waitForTimeout(500);
    const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
    report.checks[`public-${width}-opened`] = opened;
    await context.close();
  }
  server.close();
}
await browser.close();
console.log(JSON.stringify(report, null, 1));
process.exit(0);
