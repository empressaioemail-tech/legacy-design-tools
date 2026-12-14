/**
 * Mobile card board renderer. Builds the production card bundle from THIS
 * checkout, loads it into a host-like iframe (honours ui/notifications/size-changed
 * the way an MCP Apps host does) and screenshots it at phone and desktop widths.
 * Fixtures are the committed 48021:32342 record (no owner, no dollar fields)
 * re-labelled to the Jarrell 48491:R543845 shape. Usage:
 *   node render.mjs <outDir> <tag>
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "../..");
const [outDir, tag] = process.argv.slice(2);
/* THEME=light|dark: what the host reports in hostContext.theme, and the colour of the host page behind the card. Default dark. */
const THEME = process.env.THEME === "light" ? "light" : "dark";
const HOST_BG = THEME === "light" ? "#FFFFFF" : "#141413";
if (!outDir || !tag) { console.error("usage: render.mjs <outDir> <tag>"); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

process.env.PARCEL_TILES_ORIGIN ||= "https://hauska-artifacts.nyc3.digitaloceanspaces.com";
process.env.MAPBOX_CARD_TOKEN ||= "pk.gate-mapbox-card-not-a-secret";

const built = spawnSync(process.execPath, ["scripts/prod-bundle-gate/build-prod.mjs"], { cwd: pkgRoot, encoding: "utf8" });
if (built.status !== 0) { console.error(built.stderr || built.stdout); process.exit(1); }
const app = fs.readFileSync(path.join(pkgRoot, "scripts/prod-bundle-gate/app-prod.html"), "utf8");

function bundle(entry, name) {
  const out = path.join(os.tmpdir(), `ssb-${tag}-${name}.mjs`);
  const r = spawnSync(process.execPath, [path.join(pkgRoot, "node_modules/esbuild/bin/esbuild"), path.join(pkgRoot, entry), "--bundle", "--platform=node", "--format=esm", `--outfile=${out}`, "--log-level=error"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  return out;
}
const { attachInlineCard } = await import(pathToFileURL(bundle("src/inline-card.ts", "inline")).href);
const plainPath = fs.existsSync(path.join(pkgRoot, "src/plain-codes.ts")) ? bundle("src/plain-codes.ts", "plain") : null;
const plain = plainPath ? await import(pathToFileURL(plainPath).href) : null;

const { jarrell, jarrellPublicOwner, board, refused, withPlan } = await import(pathToFileURL(path.join(here, "fixtures.mjs")).href);

const share = "https://smartsite.cloud/card#board";
const cases = process.env.PLAN_BOARD ? [
  { id: "plan-confirm", record: attachInlineCard(withPlan("to_confirm"), share) },
  { id: "plan-placed", record: attachInlineCard(withPlan("placed"), share) },
  { id: "plan-job", record: attachInlineCard(withPlan("to_confirm", { job: "MORGAN-ADU", room: "Morgan ADU", access: "shared", role: "editor" }), share) },
] : [
  { id: "single-outline", record: attachInlineCard(jarrell({ ring: true }), share) },
  { id: "single-nooutline", record: attachInlineCard(jarrell({ ring: false }), share) },
  { id: "single-publicowner", record: attachInlineCard(jarrellPublicOwner({ ring: true }), share) },
  { id: "results", record: board },
  { id: "error", record: refused, tool: "find_parcels", toolText: true },
];
const widths = process.env.WIDTHS ? process.env.WIDTHS.split(",").map(Number) : [390, 360, 700];

const ELEMENTS = {
  headline: ".ss-address,.af-answer,.ss-headline",
  map: ".af-aerial,.af-credit",
  facts: ".ss-tiles,.ss-facts",
  legend: ".legend,.ss-legend",
  results: ".ss-board table,.ss-board .req,.search-summary",
  buttons: ".af-acts,.acts",
  error: ".declared,.well",
};

function hostPage(record, width, tool) {
  const result = { content: [{ type: "text", text: JSON.stringify(record) }], structuredContent: record };
  return `<!doctype html><html><body style="margin:0;background:${HOST_BG}">
<iframe id="f" sandbox="allow-scripts allow-same-origin" style="width:${width}px;height:300px;border:0;display:block"></iframe>
<script>
const result=${JSON.stringify(result)};
const f=document.getElementById("f");
window.__sizes=[];
window.addEventListener("message",(e)=>{
  if(e.source!==f.contentWindow) return;
  const m=e.data;
  if(m&&m.method==="ui/initialize"&&m.id!=null){
    f.contentWindow.postMessage({jsonrpc:"2.0",id:m.id,result:{protocolVersion:"2026-01-26",hostInfo:{name:"board",version:"0"},hostCapabilities:{},hostContext:{theme:${JSON.stringify(THEME)},displayMode:"inline",safeAreaInsets:{top:0,right:0,bottom:0,left:0}}}},"*");
  }
  if(m&&m.method==="ui/notifications/size-changed"){ window.__sizes.push(m.params.height); f.style.height=m.params.height+"px"; }
  if(m&&m.method==="ui/notifications/initialized"){
    f.contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-call",params:{toolName:${JSON.stringify(tool)}}},"*");
    f.contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:result},"*");
  }
});
f.srcdoc=${JSON.stringify(app).split("</").join("<\\/")};
</script></body></html>`;
}

function chrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  try { const p = chromium.executablePath(); if (p && fs.existsSync(p)) return p; } catch {}
  const l = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "ms-playwright/chromium-1228/chrome-win64/chrome.exe");
  return l && fs.existsSync(l) ? l : undefined;
}
const browser = await chromium.launch({ executablePath: chrome(), headless: true });
const notes = [];
for (const c of cases) {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: THEME });
    const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (/mapbox|digitaloceanspaces/i.test(url)) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
      return /smartsite\.cloud/i.test(url) ? route.abort() : route.continue();
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
    await page.setContent(hostPage(c.record, width, c.tool ?? "get_smart_site"));
    await page.waitForTimeout(1800);
    const frame = page.frames().find((x) => x !== page.mainFrame());
    const sizes = await page.evaluate(() => window.__sizes);
    const info = await frame.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, clientH: window.innerHeight, scrollW: document.documentElement.scrollWidth, text: document.body.innerText.replace(/\s+/g, " ").trim() }));
    await page.screenshot({ path: path.join(outDir, `${tag}-${c.id}-${width}.png`), fullPage: true });
    const crops = {};
    for (const [name, sel] of Object.entries(ELEMENTS)) {
      const box = await frame.evaluate((s) => {
        const els = [...document.querySelectorAll(s)].filter((e) => e.getBoundingClientRect().height > 0);
        if (!els.length) return null;
        const rs = els.map((e) => e.getBoundingClientRect());
        const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
        return { x: Math.max(0, x - 4), y: Math.max(0, y - 4), width: Math.max(...rs.map((r) => r.right)) - x + 8, height: Math.max(...rs.map((r) => r.bottom)) - y + 8 };
      }, sel);
      if (box && box.height > 4) {
        const file = `${tag}-${c.id}-${width}-${name}.png`;
        await page.screenshot({ path: path.join(outDir, file), fullPage: true, clip: { x: box.x, y: box.y, width: Math.min(box.width, width - box.x), height: box.height } });
        crops[name] = file;
      }
    }
    // assistant-visible text for the error case
    let assistantText = null;
    if (c.toolText) {
      const raw = JSON.stringify(c.record);
      assistantText = plain ? JSON.stringify(plain.plainifyResult({ content: [{ type: "text", text: raw }], isError: true }).content[0].text) : raw;
    }
    notes.push({ case: c.id, width, errors, sizes, iframeScrolls: info.scrollH > info.clientH + 1, hscroll: info.scrollW > width + 1, crops, text: info.text.slice(0, 500), assistantText });
    await page.close();
  }
}
await browser.close();
fs.writeFileSync(path.join(outDir, `${tag}-notes.json`), JSON.stringify(notes, null, 1));
console.log(JSON.stringify(notes.map((n) => ({ c: n.case, w: n.width, err: n.errors.length, sizes: n.sizes.slice(-2), crops: Object.keys(n.crops).join("+") })), null, 0));
