/**
 * Guard (Nick, 2027-01-01: no 6-digit codes, ever, for sign-in or access).
 * Nothing a person reads may ask for a typed code: no code-entry wording,
 * no one-time-code field. Scans every person-facing source file of
 * cortex-api (lib, routes) and smartsite-mcp, comments stripped, and the
 * rendered sign-in email, confirm page and help prompt themselves.
 *
 * The ONE allowed file is peLegacyCodeEmail.ts: the pre-link BFF's email,
 * reachable only by a start without an `asker`, kept so the two repos can
 * deploy in either order. Delete it, and its entry here, once the link-era
 * hauska-map BFF is live.
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSignInLinkEmail } from "../lib/peMagicLinkEmail";
import { PE_HELP_WIDGET_SYSTEM_PROMPT } from "../lib/peHelpWidgetPrompt";
import { renderEmailLinkConfirmPage } from "../routes/peMagicLink";

const here = dirname(fileURLToPath(import.meta.url));
const apiSrc = join(here, "..");
const mcpSrc = join(here, "../../../smartsite-mcp/src");

const CODE_ENTRY_WORDING: readonly RegExp[] = [
  /one-time-code/i,
  /6-digit code/i,
  /six-digit code/i,
  /enter (the|your|a) code/i,
  /send (me )?a (new )?code/i,
  /email(ed)? (you |me )?a code/i,
  /type (this|the) code/i,
  /code from the email/i,
  /is your Smart Site sign-in code/i,
  /sign-in code/i,
];

const ALLOWED = new Set(["lib/peLegacyCodeEmail.ts"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js|html|css)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

/** Comments are for developers; the wording rule is about what a person reads. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

function hits(text: string): string[] {
  return CODE_ENTRY_WORDING.filter((re) => re.test(text)).map(String);
}

describe("no code-entry wording anywhere a person reads", () => {
  it("cortex-api lib and routes, and smartsite-mcp, carry none", () => {
    const files = [
      ...walk(join(apiSrc, "lib")),
      ...walk(join(apiSrc, "routes")),
      ...walk(mcpSrc),
    ];
    expect(files.length).toBeGreaterThan(50);
    const found: string[] = [];
    for (const f of files) {
      const rel = relative(apiSrc, f).replace(/\\/g, "/");
      if (ALLOWED.has(rel)) continue;
      const h = hits(stripComments(readFileSync(f, "utf8")));
      if (h.length) found.push(`${rel}: ${h.join(", ")}`);
    }
    expect(found).toEqual([]);
  });

  it("the sign-in email is one button and names no code", () => {
    const mail = buildSignInLinkEmail({
      rawToken: "tok",
      seal: "v1.e30.mac",
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
    for (const part of [mail.subject, mail.text, mail.html]) {
      expect(hits(part)).toEqual([]);
      expect(part).not.toMatch(/\bcode\b/i);
    }
    expect(mail.html.match(/<a /g)).toHaveLength(1);
  });

  it("the confirm page and the help assistant name no code", () => {
    expect(hits(renderEmailLinkConfirmPage("tok"))).toEqual([]);
    expect(hits(PE_HELP_WIDGET_SYSTEM_PROMPT)).toEqual([]);
  });

  it("the guard catches the old wording (it is not vacuous)", () => {
    expect(hits('<input autocomplete="one-time-code">')).not.toEqual([]);
    expect(hits("We sent a 6-digit code to you")).not.toEqual([]);
    expect(hits("123456 is your Smart Site sign-in code")).not.toEqual([]);
  });
});
