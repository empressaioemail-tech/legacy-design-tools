/**
 * Builds the property card v2 into ONE self-contained page, dist/card-v2/index.html: script, the phone app's CSS,
 * Inter and pdf.js inline, nothing fetched but map tiles. Usage: node scripts/card-v2/build.mjs [outDir] [--shared-map]
 *
 * With no outDir it also builds the SHARED-MAP TEST variant into dist/card-v2-shared-map/index.html: the same card with
 * app.ts's "./map.js" resolved to map-shared.ts (MapLibre, the web app's map engine). The server serves that page only
 * when SMARTSITE_CARD_SHARED_MAP is on (the v2test app); the classic page is built exactly as before and carries no
 * MapLibre. With an outDir, only the classic page is built, or only the shared-map page with --shared-map.
 *
 * src/card-v2/phone-css/ is copied unmodified from the phone app (hauska-map apps/property-explorer):
 * styles/{ss-tokens,ss-base,pe-tokens}.css, browse/{pe-touch,pe-mobile}.css, v2/tokens.css (as v2-tokens.css),
 * v2/{rail,card,opener,watching,reports,reader}, credits/credits.css and the Inter woff2.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import esbuild from "esbuild";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const sharedOnly = args.includes("--shared-map");
const outArg = args.find((a) => !a.startsWith("--"));

const builds = outArg
  ? [{ variant: sharedOnly ? "shared-map" : "classic", outDir: path.resolve(outArg) }]
  : [
      { variant: "classic", outDir: path.join(pkgRoot, "dist/card-v2") },
      { variant: "shared-map", outDir: path.join(pkgRoot, "dist/card-v2-shared-map") },
    ];

/**
 * The shared-map variant's resolution rules. MapLibre's CSP build is used (its worker is a separate file, inlined here
 * as a function: src/card-v2/maplibre-main-thread.ts says why), and @empressaio/smartsite-map is read from its
 * React-free chunk (the one its ./host entry imports), so the card does not pull React.
 */
function sharedMapPlugin() {
  const require = createRequire(path.join(pkgRoot, "package.json"));
  const maplibreDir = path.dirname(require.resolve("maplibre-gl/package.json"));
  const maplibreMain = path.join(maplibreDir, "dist/maplibre-gl-csp.js");
  const maplibreWorker = path.join(maplibreDir, "dist/maplibre-gl-csp-worker.js");
  const mapPkgDir = path.dirname(fs.realpathSync(path.join(pkgRoot, "node_modules/@empressaio/smartsite-map/package.json")));
  const hostJs = fs.readFileSync(path.join(mapPkgDir, "dist/host.js"), "utf8");
  const chunk = /from\s+"\.\/(chunk-[A-Za-z0-9_-]+\.js)"/.exec(hostJs)?.[1];
  if (!chunk) throw new Error("@empressaio/smartsite-map: dist/host.js no longer names its shared chunk");
  const mapCore = path.join(mapPkgDir, "dist", chunk);
  const mapSharedTs = path.join(pkgRoot, "src/card-v2/map-shared.ts");
  const appTs = path.join(pkgRoot, "src/card-v2/app.ts");
  return {
    name: "card-v2-shared-map",
    setup(build) {
      build.onResolve({ filter: /^\.\/map\.js$/ }, (a) => (path.resolve(a.importer) === appTs ? { path: mapSharedTs } : undefined));
      build.onResolve({ filter: /^maplibre-gl$/ }, () => ({ path: maplibreMain }));
      build.onResolve({ filter: /^maplibre-gl\/dist\/maplibre-gl\.css$/ }, () => ({ path: path.join(maplibreDir, "dist/maplibre-gl.css") }));
      build.onResolve({ filter: /^@empressaio\/smartsite-map$/ }, () => ({ path: mapCore }));
      build.onResolve({ filter: /^ss:maplibre-worker$/ }, () => ({ path: maplibreWorker, namespace: "ss-maplibre-worker" }));
      build.onLoad({ filter: /.*/, namespace: "ss-maplibre-worker" }, () => {
        const src = fs.readFileSync(maplibreWorker, "utf8").replace(/\/\/# sourceMappingURL=.*$/m, "");
        if (!/^var maplibregl=function\(\)\{/m.test(src)) throw new Error("maplibre-gl-csp-worker.js changed shape");
        // `self` and `WorkerGlobalScope` are the bundle's only ties to a worker global; here they are arguments.
        return { contents: `export default function startMapLibreWorker(self, WorkerGlobalScope) {\n${src}\n}\n`, loader: "js", resolveDir: maplibreDir };
      });
      build.onLoad({ filter: /maplibre-gl-csp\.js$/ }, (a) => {
        if (a.path !== maplibreMain) return undefined;
        const src = fs.readFileSync(maplibreMain, "utf8");
        const hits = src.match(/new Worker\(/g)?.length ?? 0;
        if (hits !== 1) throw new Error(`maplibre-gl-csp.js: expected one "new Worker(", found ${hits}`);
        return { contents: src.replace("new Worker(", "new (globalThis.__ssMapLibreWorker||Worker)("), loader: "js" };
      });
    },
  };
}

for (const { variant, outDir } of builds) {
  const shared = variant === "shared-map";
  const result = await esbuild.build({
    entryPoints: [path.join(pkgRoot, "src/card-v2/app.ts")],
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    minify: true,
    // MapLibre (BSD-3) and pmtiles (BSD-3) keep their notices in the test page.
    legalComments: shared ? "eof" : "none",
    write: false,
    loader: { ".css": "text", ".woff2": "base64" },
    // pdf.js reads import.meta.url only to find files the card never loads.
    // __SS_BROWSE__: find a lot (GET /card/browse) exists in the shared-map page only; false drops it from the classic one.
    define: { "import.meta.url": '"about:blank"', __SS_BROWSE__: shared ? "true" : "false" },
    plugins: shared ? [sharedMapPlugin()] : [],
    logLevel: "warning",
  });

  const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "\\x3C!--");
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Smart Site property</title>
</head>
<body>
<script>${js}</script>
</body>
</html>
`;

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "index.html"), html);
  console.log(JSON.stringify({ variant, out: path.join(outDir, "index.html"), htmlBytes: Buffer.byteLength(html) }));
}
