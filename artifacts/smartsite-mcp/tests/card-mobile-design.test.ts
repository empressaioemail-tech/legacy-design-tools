/**
 * Mobile card design changes (need a design yes before they ship).
 * Each test fails on the code before the change.
 */
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs fixture module shared with the board renderer
import { jarrell, jarrellPublicOwner, JARRELL_ADDRESS } from "../scripts/ss-card-mobile-board/fixtures.mjs";
import { attachInlineCard } from "../src/inline-card.js";
import { answerFirstSingleHtml } from "../src/card/answer-first-html.js";
import { parseToolResult } from "../src/card/panel-lib.js";
import { loadCardIife } from "../src/card/load-card-iife.js";

const STATE_WORDS = /Refused|refused|Not named|not named|absent, verified|unread|Not read\b|Not on this result/;

function render(record: Record<string, unknown>): { html: string; card: { title: string; answer: string; facts: Array<{ label: string; value: string }> } } {
  const withCard = attachInlineCard(record, "https://smartsite.cloud/card#t");
  const html = answerFirstSingleHtml(parseToolResult(JSON.stringify(withCard)));
  return { html, card: withCard.inlineCard as never };
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const headlineOf = (html: string) => /<h2 class="ss-headline"[^>]*>([^<]*)<\/h2>/.exec(html)?.[1] ?? "";

describe("headline", () => {
  it("is the address alone, with no state words", () => {
    const { html } = render(jarrell({ ring: true }));
    expect(headlineOf(html)).toBe(JARRELL_ADDRESS);
    expect(headlineOf(html)).not.toMatch(STATE_WORDS);
    expect(headlineOf(html)).not.toMatch(/Zoning|Flood|Land use/);
  });
  it("falls back to Parcel <id> when there is no street", () => {
    const rec = jarrell({ ring: true });
    rec.draw.label = "";
    const { html } = render(rec);
    expect(headlineOf(html)).toBe("Parcel 48491:R543845");
  });
  it("prints the address once and states facts in labelled rows with plain words", () => {
    const { html, card } = render(jarrell({ ring: true }));
    expect(text(html).split(JARRELL_ADDRESS).length - 1).toBe(1);
    expect(card.answer).not.toMatch(STATE_WORDS);
    const rows = html.match(/<button type="button" class="ss-tile"[\s\S]*?<\/button>/g) ?? [];
    const zoning = rows.find((r) => r.includes("ss-tile-k\">Zoning"))!;
    expect(zoning).toContain("Not available yet");
    expect(text(html)).not.toMatch(STATE_WORDS);
  });
});

describe("outline map", () => {
  it("draws the parcel outline as inline SVG when the result carries one", () => {
    const { html } = render(jarrell({ ring: true }));
    expect(html).toContain('<svg class="ring"');
    expect(html).toContain('class="ring-fill"');
  });
  it("shows nothing at all when there is no outline: no box, no apology", () => {
    const { html } = render(jarrell({ ring: false }));
    expect(html).not.toContain("<svg class=\"ring\"");
    expect(html).not.toContain("af-aerial");
    expect(html).not.toMatch(/outline not on this read|No aerial/i);
  });
});

describe("results legend", () => {
  it("is printed above the list, with plain words and the same glyphs", () => {
    const iife = loadCardIife();
    const legend = iife.indexOf("railLegendHtml()");
    const rows = iife.indexOf("<table data-sort");
    expect(legend).toBeGreaterThan(0);
    expect(legend).toBeLessThan(rows);
    expect(iife).not.toContain("absent, verified</span>");
  });
});

describe("public owner and lot size (fixture only)", () => {
  it("shows the public-owner line and the lot size, and never a buildable lot", () => {
    const { html } = render(jarrellPublicOwner({ ring: true }));
    const t = text(html);
    expect(t).toContain("A city government (public body)");
    expect(t).toContain("about 44 × 467 ft");
    expect(t).not.toMatch(/vacant|buildable|envelope|Setbacks/i);
    expect(html).not.toContain('class="envelope"');
  });
  it("is silent about owner type when the fact is absent", () => {
    const { html } = render(jarrell({ ring: true }));
    expect(text(html)).not.toContain("Publicly owned");
  });
});
