/**
 * Mobile card bug fixes (Grok on Android, Pixel 9, Williamson 48491).
 * Each test fails on the code before the fix.
 */
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs fixture module shared with the board renderer
import { jarrell, JARRELL_ADDRESS } from "../scripts/ss-card-mobile-board/fixtures.mjs";
import { attachInlineCard } from "../src/inline-card.js";
import { answerFirstSingleHtml } from "../src/card/answer-first-html.js";
import { parseToolResult } from "../src/card/panel-lib.js";
import { loadCardIife } from "../src/card/load-card-iife.js";
import { buildAppHtml } from "../src/mcp-app.js";

function singleHtml(ring: boolean): string {
  const record = attachInlineCard(jarrell({ ring }), "https://smartsite.cloud/card#t");
  return answerFirstSingleHtml(parseToolResult(JSON.stringify(record)));
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("address appears once", () => {
  it("prints the street address a single time on the single-parcel card", () => {
    const text = singleHtml(true).replace(/<[^>]+>/g, " ");
    expect(occurrences(text, JARRELL_ADDRESS)).toBe(1);
  });
});

describe("served card script", () => {
  const iife = loadCardIife();
  it("keeps the space in 'Rows by completeness'", () => {
    expect(iife).toContain('Rows <span class="sortc"');
    expect(iife).not.toContain('Rows<span class="sortc"');
  });
  it("re-measures when the host resizes the frame and does not floor an inline card at 420px", () => {
    expect(iife).toContain("ResizeObserver");
    expect(iife).toMatch(/fit\?Math\.ceil\(Math\.max\(document\.body\.scrollHeight,rootNow\?rootNow\.scrollHeight:0\)\):Math\.ceil\(Math\.max\(document\.body\.scrollHeight,document\.documentElement\.scrollHeight,420\)\)/);
  });
});

describe("Save property fits at phone width", () => {
  it("lays the four statuses out as one even row under 480px", () => {
    const css = buildAppHtml();
    const phone = css.slice(css.indexOf("@media (max-width:480px){"));
    expect(phone).toContain(".savegrp{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))");
  });
});


describe("an error card never prints the machine code", () => {
  it("paints a sentence for upstream_timeout, not the token", async () => {
    const { declaredLineHtml } = await import("../src/card/panel-lib.js");
    const html = declaredLineHtml({ status: "degraded", reason: "upstream_timeout" } as never);
    expect(html.replace(/<[^>]+>/g, " ")).not.toContain("upstream_timeout");
    expect(html).toContain("took too long");
  });
});
