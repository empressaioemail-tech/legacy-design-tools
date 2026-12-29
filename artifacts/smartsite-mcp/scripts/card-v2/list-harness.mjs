/**
 * Card v2 harness for the multi-property list: the built card in a sandboxed iframe, given a 5 row list (3 counties,
 * 1 not found). Open answers with the open_property fixture, "Try another address" records the message sent.
 *
 *   node scripts/card-v2/list-harness.mjs <outDir>
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

import { property } from "./fixture.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = process.argv[2];
if (!outDir) {
  console.error("usage: node list-harness.mjs <outDir>");
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
const built = spawnSync(process.execPath, ["scripts/card-v2/build.mjs"], { cwd: pkgRoot, encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || built.stdout);

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https://mcp.smartsite.cloud https://tiles.test.invalid; connect-src 'none'; worker-src 'none'";
const card = fs.readFileSync(path.join(pkgRoot, "dist/card-v2/index.html"), "utf8").replace('<meta charset="utf-8">', () => `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">`);

/** A closed ring of corners given in metres from a point. */
const lot = (lon, lat, corners) => ({
  type: "Polygon",
  coordinates: [[...corners, corners[0]].map(([x, y]) => [lon + x / 96400, lat + y / 110900])],
});
const row = (parcelId, address, city, county, zoning, flood, acres, outline) => ({ kind: "property", parcelId, address, city, county, zoning, flood, acres, outline });
const rows = [
  row("48209:1", "214 GOFORTH ROAD, KYLE, TX 78640", "KYLE", "Hays", "County does not zone", { text: "Zone X", warn: false }, 2.4, lot(-97.877, 29.989, [[0, 0], [95, -8], [88, 100], [4, 105]])),
  row("48209:2", "1180 OLD STAGECOACH ROAD, KYLE, TX 78640", "KYLE", "Hays", null, { text: "Zone AE, part of lot", warn: true }, 5.1, lot(-97.87, 29.99, [[0, 120], [90, 145], [175, -10], [70, -35]])),
  row("48453:3", "9406 ELROY ROAD, DEL VALLE, TX 78617", "DEL VALLE", "Travis", "County does not zone", { text: "Zone X", warn: false }, 1, lot(-97.62, 30.16, [[0, 0], [50, 0], [48, 82], [3, 82]])),
  { kind: "not_found", query: "812 Kaukonahua Lane, Bastrop" },
  row("48491:4", "1502 LEANDER ROAD, GEORGETOWN, TX 78628", "GEORGETOWN", "Williamson", "Single-family (RS)", { text: "Zone X", warn: false }, 0.38, lot(-97.69, 30.64, [[0, 0], [42, 4], [39, 40], [-2, 36]])),
];
const listCard = (over = {}) => ({ listCard: { v: 2, view: "list", title: "Land listings", rows, lists: null, note: null, tiles: { aerial: "https://mcp.smartsite.cloud/tiles/aerial/{z}/{x}/{y}.jpg" }, ...over } });
const misses = ["812 Kaukonahua Lane, Bastrop", "44 Lark Meadow Run, Buda", "7 Quarry Bend, Hutto"].map((query) => ({ kind: "not_found", query }));

const tileSvg = (url) => {
  const m = /\/(aerial|parcels|flood)\/(\d+)\/(\d+)\/(\d+)\./.exec(url);
  if (!m) return null;
  const body = m[1] === "aerial"
    ? `<rect width="256" height="256" fill="${(Number(m[3]) + Number(m[4])) % 2 ? "#4f6343" : "#60754d"}"/><path d="M0 200L256 180" stroke="#b3a98c" stroke-width="10"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">${body}</svg>`;
};

const hostPage = (width, theme, fixture) => `<!DOCTYPE html><html><body style="margin:0;background:${theme === "light" ? "#fff" : "#141413"}">
<iframe id="f" sandbox="allow-scripts allow-popups" style="width:${width}px;height:300px;border:0;display:block"></iframe>
<script>
const f=document.getElementById("f");
window.__log={calls:[],messages:[]};
const send=(m)=>f.contentWindow.postMessage(Object.assign({jsonrpc:"2.0"},m),"*");
window.addEventListener("message",async(e)=>{
  if(e.source!==f.contentWindow) return;
  const m=e.data; if(!m||m.jsonrpc!=="2.0") return;
  if(m.method==="ui/initialize") send({id:m.id,result:{protocolVersion:"2026-01-26",hostInfo:{name:"harness",version:"0"},hostCapabilities:{openLinks:{},serverTools:{}},hostContext:{theme:${JSON.stringify(theme)},displayMode:"inline",availableDisplayModes:["inline","fullscreen"]}}});
  else if(m.method==="ui/notifications/initialized") send({method:"ui/notifications/tool-result",params:{content:[{type:"text",text:"ok"}],structuredContent:${JSON.stringify(fixture)}}});
  else if(m.method==="ui/notifications/size-changed") f.style.height=m.params.height+"px";
  else if(m.method==="ui/message"){ window.__log.messages.push(m.params.content[0].text); send({id:m.id,result:{}}); }
  else if(m.method==="tools/call"){ window.__log.calls.push([m.params.name,m.params.arguments]); send({id:m.id,result:{content:[{type:"text",text:"ok"}],structuredContent:${JSON.stringify(property)}}}); }
});
</script></body></html>`;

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

async function open(width, theme, fixture) {
  const ctx = await browser.newContext({ viewport: { width, height: 1600 }, colorScheme: theme });
  const page = await ctx.newPage();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    const svg = tileSvg(url);
    if (svg && /^https:\/\/(mcp\.smartsite\.cloud|tiles\.test\.invalid)\//.test(url)) return route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg });
    if (!/^(data|blob|about):/.test(url)) report.outside.push(url);
    return route.abort();
  });
  page.on("pageerror", (e) => report.errors.push(String(e.message)));
  page.on("console", (m) => m.type() === "error" && report.errors.push("console: " + m.text().slice(0, 300)));
  await page.setContent(hostPage(width, theme, fixture));
  await page.evaluate((html) => (document.getElementById("f").srcdoc = html), card);
  const frame = await (await page.$("#f")).contentFrame();
  await frame.waitForSelector("#list .ssl-title", { timeout: 15000 });
  await page.waitForTimeout(500);
  const shot = async (name) => {
    await page.waitForTimeout(300);
    const wide = await frame.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) report.overflow.push(`${name} ${width} ${theme}: ${wide}px`);
    await page.locator("#f").screenshot({ path: path.join(outDir, `${name}-${width}-${theme}.png`) });
  };
  return { ctx, page, frame, shot };
}

for (const width of [390, 700]) {
  for (const theme of ["light", "dark"]) {
    const c = (report.checks[`${width}-${theme}`] = {});
    const { ctx, page, frame, shot } = await open(width, theme, listCard());
    await shot("list");
    c.buttonHeights = await frame.$$eval("#list button", (b) => b.map((x) => Math.round(x.getBoundingClientRect().height)));
    await frame.locator('[data-act="list-again"]').click();
    await shot("try-another");
    await frame.locator("#list input").fill("812 Kaukonahua Ln, Bastrop");
    await frame.locator("#list input").press("Enter");
    await page.waitForTimeout(300);
    await shot("sent");
    await frame.locator('[data-act="list-open"]').first().click();
    await frame.waitForSelector("#rail button");
    await page.waitForTimeout(600);
    c.cardShown = await frame.locator("#back").isVisible();
    await shot("opened");
    await frame.locator('[data-act="back"]').click();
    await frame.waitForSelector("#list .ssl-row");
    c.backToList = !(await frame.locator("#ui").isVisible());
    await shot("back");
    Object.assign(c, await page.evaluate(() => window.__log));
    await ctx.close();

    for (const [name, over] of [["none-found", { title: "Creek lots", rows: misses }], ["empty", { title: "New list", rows: [] }], ["lists", { title: "Your lists", rows: [], lists: [{ screenId: "s1", name: "Land listings", count: 5 }, { screenId: "s2", name: "Creek lots", count: 3 }] }]]) {
      const other = await open(width, theme, listCard(over));
      await other.shot(name);
      await other.ctx.close();
    }
  }
}

await browser.close();
report.outside = [...new Set(report.outside)];
fs.writeFileSync(path.join(outDir, "checks.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
