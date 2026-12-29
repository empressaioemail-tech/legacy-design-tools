/**
 * Nick, 12-12 (and QA 12-29): no amount and no "Full read" on the property card, on any host, and no $ or ¢ in server
 * instructions or tool descriptions. The account's own balance, use and cap (my_account) are the user's data, not a price.
 * County dollar values in the full record and the flagged demo records are facts about a property, not our prices.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { creditRequiredResult } from "../src/credits.js";
import { study } from "../src/property-card-v2/shape.js";

const AMOUNT = /\$\s?\d|\d\s?¢|\b\d+\s+cents?\b|\bUSD\s?\d/i;
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

/** SQL placeholders, the account's own numbers, and the made-up property records of the demo walkthrough. */
const EXEMPT = /^(hauska-keys\/|my-account\.ts$|property-card-v2\/more-data\.ts$)|\/vendor\//;
/** Files whose strings a card draws. */
const DRAWN = /^(card\/|card-v2\/|card-host\/(?!key-tools)|property-card-v2\/resource\.ts$|map-reason-words\.ts$|inline-card\.ts$|reading-layout\.ts$)/;

function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.ts$/.test(name) ? [path] : [];
  });
}

/** Every string and template chunk of a file, without code comments inside it or regex replacement groups ($1 $2). */
function strings(path: string): Array<{ text: string; beforeValue: boolean }> {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const out: Array<{ text: string; beforeValue: boolean }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const text = node.text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|\s)\/\/.*$/gm, "")
        .replace(/(["'])(?:[\s,_-]*\$[1-9&])+[\s,_-]*\1/g, "");
      if (!/^(?:[\s,_-]*\$[1-9&])+[\s,_-]*$/.test(text)) {
        out.push({ text, beforeValue: (ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) && /\$$/.test(node.text) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

describe("no price reaches the card, the model or a description", () => {
  const files = sources().map((path) => ({ path, name: relative(SRC, path).replace(/\\/g, "/") })).filter((f) => !EXEMPT.test(f.name));

  it("no source string holds a currency amount", () => {
    const found = files.flatMap((f) => strings(f.path).filter((s) => AMOUNT.test(s.text)).map((s) => `${f.name}: ${s.text.slice(0, 120)}`));
    expect(found).toEqual([]);
  });

  it("only the county record's own values are written after a dollar sign", () => {
    const found = files.filter((f) => strings(f.path).some((s) => s.beforeValue)).map((f) => f.name);
    expect(found).toEqual(["property-card-v2/shape.ts"]);
  });

  it("no card string says Full read", () => {
    const found = files
      .filter((f) => DRAWN.test(f.name))
      .flatMap((f) => strings(f.path).filter((s) => /full read\b/i.test(s.text)).map((s) => `${f.name}: ${s.text.slice(0, 120)}`));
    expect(found).toEqual([]);
  });

  it("a study carries whether it uses credits, never how many", () => {
    for (const kind of ["siteplan", "feasibility", "flood"] as const) {
      for (const paid of [false, true]) {
        const out = study(kind, "not_started", { paid });
        expect(out.usesCredits).toBe(!paid);
        expect(Object.keys(out).sort()).toEqual(["kind", "label", "readyAt", "state", "usesCredits"]);
        expect(JSON.stringify(out)).not.toMatch(AMOUNT);
      }
    }
  });

  it("a credit refusal does not pass on the price it was refused for", () => {
    const result = creditRequiredResult({ error: "add_card", message: "Add a card to keep going.", balanceCredits: 0, neededCredits: 700 });
    expect(JSON.stringify(result)).not.toMatch(/neededCredits|700/);
  });
});
