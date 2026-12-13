/**
 * Plan fit button on the card (Nick 12-12, card board Ev1d1eo6, ruled):
 * its own row directly under the main button; gated by the MCP service's
 * plan-list switch; opens sign-in then the What fits tool on smartsite.cloud.
 */
import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs fixture module shared with the board renderer
import { jarrell } from "../scripts/ss-card-mobile-board/fixtures.mjs";
import { attachInlineCard } from "../src/inline-card.js";
import {
  answerFirstSingleHtml,
  PLAN_FIT_LABEL,
  planFitHref,
  setPlanFitButtonEnabled,
} from "../src/card/answer-first-html.js";
import { parseToolResult } from "../src/card/panel-lib.js";

function singleHtml(): string {
  const record = attachInlineCard(jarrell({ ring: true }), "https://smartsite.cloud/card#t");
  return answerFirstSingleHtml(parseToolResult(JSON.stringify(record)));
}

afterEach(() => setPlanFitButtonEnabled(false));

describe("plan fit button", () => {
  it("is absent while the plan-list switch is off (the default)", () => {
    const html = singleHtml();
    expect(html).not.toContain(PLAN_FIT_LABEL);
    expect(html).not.toContain('data-act="plan-fit"');
  });

  it("when on, sits in its own row right after the main buttons row, before the facts", () => {
    setPlanFitButtonEnabled(true);
    const html = singleHtml();
    const top = html.indexOf('class="af-acts af-acts-top"');
    const plan = html.indexOf('class="af-acts af-acts-plan"');
    const facts = html.search(/class="ss-tiles"|class="af-facts"/);
    expect(top).toBeGreaterThan(-1);
    expect(plan).toBeGreaterThan(top);
    if (facts > -1) expect(plan).toBeLessThan(facts);
    expect(html).toContain('data-act="plan-fit"');
    expect(html).toContain(PLAN_FIT_LABEL);
  });

  it("links sign-in then the fits tool for this parcel, through the card's own link handler", () => {
    setPlanFitButtonEnabled(true);
    const html = singleHtml();
    const m = /<a [^>]*data-act="plan-fit"[^>]*>/.exec(html);
    expect(m).not.toBeNull();
    expect(m![0]).toContain("window.__ss.link(this,event)");
    const href = /href="([^"]+)"/.exec(m![0])![1]!.replace(/&amp;/g, "&");
    expect(href.startsWith("https://smartsite.cloud/?signin=1&returnTo=")).toBe(true);
    expect(decodeURIComponent(href.split("returnTo=")[1]!)).toMatch(/^\/map\?parcelNodeId=\d{5}%3A[^&]+&tool=fits&intent=plan-fit$/);
    expect(planFitHref("48053:22885")).toContain("48053%253A22885");
  });

  it("never carries a price", () => {
    setPlanFitButtonEnabled(true);
    expect(singleHtml()).not.toMatch(/\$\d/);
  });
});
