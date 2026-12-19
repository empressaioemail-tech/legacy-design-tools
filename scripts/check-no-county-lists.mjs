#!/usr/bin/env node
/**
 * L07 guard: fail CI when a new hand-maintained array of Texas county FIPS (48xxx)
 * appears outside tests and fixtures.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SKIP_DIR = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".turbo",
  ".claude",
  // CI sibling checkout (pr-checks.yml); not LDT routing authority.
  "hauska-engine-checkout",
]);

const SKIP_FILE_SUFFIX = [
  ".test.ts",
  ".test.mjs",
  ".test.mts",
  ".spec.ts",
  "check-no-county-lists.mjs",
];

const ALLOWLIST_PATH_PARTS = [
  `${path.sep}__tests__${path.sep}`,
  `${path.sep}__fixtures__${path.sep}`,
  `${path.sep}fixtures${path.sep}`,
  `${path.sep}corpus${path.sep}`,
  `${path.sep}data${path.sep}`,
  // Clerk portal registry (not parcel serving); pickup: move to data table (L07).
  `p85ClerkPortalRegistry.ts`,
  `_P1-2_cp2_verify.mjs`,
];

const FIPS_IN_ARRAY =
  /\[\s*(?:\/\*[\s\S]*?\*\/)?\s*(?:(?:"|')48\d{3}(?:"|')\s*,\s*){4,}(?:"|')48\d{3}(?:"|')/;

function shouldSkipFile(rel) {
  const norm = rel.split("/").join(path.sep);
  if (ALLOWLIST_PATH_PARTS.some((p) => norm.includes(p))) return true;
  if (SKIP_FILE_SUFFIX.some((s) => norm.endsWith(s))) return true;
  return false;
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (SKIP_DIR.has(name)) continue;
      walk(full, out);
      continue;
    }
    if (!/\.(ts|tsx|mts|mjs|js|jsx)$/.test(name)) continue;
    const rel = path.relative(root, full);
    if (shouldSkipFile(rel)) continue;
    out.push(full);
  }
}

function main() {
  const violations = [];
  const files = [];
  walk(root, files);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (FIPS_IN_ARRAY.test(text)) {
      violations.push(path.relative(root, file));
    }
  }
  if (violations.length) {
    console.error("check-no-county-lists: forbidden Texas county FIPS array literal(s):");
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log("check-no-county-lists: clean");
}

main();