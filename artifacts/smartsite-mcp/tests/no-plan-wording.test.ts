/**
 * Customer-facing strings never name a plan, a tier or an upgrade (Smart Site
 * is prepaid credits: no plans). Scans the non-test source of smartsite-mcp and
 * api-server with comments removed, so only code and string literals count.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const FORBIDDEN = [/Studio/, /Team plan/i, /Upgrade to/, /See plans/i, /paid tier/i];

/**
 * Internal identifiers and non-customer text, listed by file and reason.
 * brokerage*: the browser extension lane, removed by a separate change.
 */
const ALLOW_FILES: Record<string, string> = {
  "api-server/src/lib/peHelpWidgetPrompt.ts": "instruction telling the model NOT to mention retired plans",
  "api-server/src/lib/ssContactStage.ts": "internal CRM stage label, never shown to a customer",
  "api-server/src/lib/peStripeBillingLifecycle.fixtures.ts": "fixture of a historic Stripe event",
  "api-server/src/routes/canva.ts": "operator dev display name",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "__tests__" || name === "tests") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|html|md)$/.test(name) && !/\.test\.|\.fixtures\./.test(name)) out.push(p);
  }
  return out;
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[\s;,{(])\/\/[^\n]*/g, "$1");
}

const root = fileURLToPath(new URL("../..", import.meta.url));

describe("no plan wording in customer-facing strings", () => {
  const files = [
    ...walk(join(root, "smartsite-mcp/src")),
    ...walk(join(root, "api-server/src")),
  ];

  it("scans a real set of files", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("contains none of Studio, Team plan, Upgrade to, See plans, paid tier", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const rel = relative(root, f).replaceAll("\\", "/");
      if (ALLOW_FILES[rel]) continue;
      if (/^api-server\/src\/(lib|routes)\/brokerage/.test(rel)) continue;
      if (rel === "api-server/src/lib/peTeamSeatsFromStripe.ts") continue;
      const code = stripComments(readFileSync(f, "utf8"));
      for (const re of FORBIDDEN) {
        const m = re.exec(code);
        if (m) offenders.push(`${rel}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("violate to prove it checks: the scanner does see a planted string", () => {
    expect(FORBIDDEN.some((re) => re.test(stripComments('const s = "Upgrade to open this parcel";')))).toBe(true);
    expect(FORBIDDEN.some((re) => re.test(stripComments("// Studio only\nconst a = 1;")))).toBe(false);
  });
});
