/**
 * Builds the property card v2 into ONE self-contained page, dist/card-v2/index.html: script, the phone app's CSS,
 * Inter and pdf.js inline, nothing fetched but map tiles. Usage: node scripts/card-v2/build.mjs [outDir]
 *
 * src/card-v2/phone-css/ is copied unmodified from the phone app (hauska-map apps/property-explorer):
 * styles/{ss-tokens,ss-base,pe-tokens}.css, browse/{pe-touch,pe-mobile}.css, v2/tokens.css (as v2-tokens.css),
 * v2/{rail,card,opener,watching,reports,reader}, credits/credits.css and the Inter woff2.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import esbuild from "esbuild";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.resolve(process.argv[2] ?? path.join(pkgRoot, "dist/card-v2"));

const result = await esbuild.build({
  entryPoints: [path.join(pkgRoot, "src/card-v2/app.ts")],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  minify: true,
  legalComments: "none",
  write: false,
  loader: { ".css": "text", ".woff2": "base64" },
  // pdf.js reads import.meta.url only to find files the card never loads.
  define: { "import.meta.url": '"about:blank"' },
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
console.log(JSON.stringify({ out: path.join(outDir, "index.html"), htmlBytes: Buffer.byteLength(html) }));
