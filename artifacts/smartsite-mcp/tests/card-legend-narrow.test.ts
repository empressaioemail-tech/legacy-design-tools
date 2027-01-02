/**
 * QA 01-02 (parcel page at 390 px, card about 340 px wide): the map's bottom row held the Mapbox chip and the legend
 * "FEMA Floodway 1% 0.2%" side by side; the legend kept to one line, ran past its own box and "0.2%" was cut off. The
 * flood study legend (Depth / Flow / Exit) clipped the same way at 390 px. Both maps (classic and SMARTSITE_CARD_SHARED_MAP)
 * share this DOM and CSS.
 *
 * The fix sizes the legend by the card's own width (a container query on #stage, not the viewport), moves it to its own
 * row above the Mapbox chip under 460 px, and lets it wrap rather than clip at every width. Checked in Chromium at 320,
 * 340, 390 and 1280 (legend box inside the map box, every key inside the legend, no overlap with the chip); these tests
 * pin the CSS that does it. Each fails on the code before the fix.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { packageRoot } from "../src/property-card-v2/resource.js";

const src = (rel: string) => fs.readFileSync(path.join(packageRoot(), rel), "utf8");
const css = src("src/card-v2/card.css");
const app = src("src/card-v2/app.ts");

/** The body of the first `@container ss-stage (max-width: <px>px) { ... }` block (one level of nested rules). */
function containerBlock(px: number): string {
  const head = `@container ss-stage (max-width: ${px}px) {`;
  const at = css.indexOf(head);
  expect(at, head).toBeGreaterThan(-1);
  let depth = 1;
  let i = at + head.length;
  for (; i < css.length && depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
  return css.slice(at + head.length, i - 1);
}

describe("map legend on a narrow card", () => {
  it("the stage is the size container, so a card narrower than the window reads its own width", () => {
    expect(css).toMatch(/#stage \{ container: ss-stage \/ inline-size; \}/);
  });

  it("no legend rule keys off the viewport width any more", () => {
    const media = css.match(/@media[^{]*\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g) ?? [];
    for (const block of media) expect(block, block).not.toMatch(/v2-legend/);
  });

  it("the legend never keeps to one line by force", () => {
    expect(css).not.toMatch(/\.v2-legend \{[^}]*flex-wrap: nowrap/);
    expect(/\.v2-legend \{([^}]*)\}/.exec(css)![1]).toMatch(/flex-wrap: wrap/);
  });

  it("under 600 px the keys take their short names and the study area's edge is left out", () => {
    const all = css.match(/@container ss-stage \(max-width: 599px\) \{[^\n]*\n?/g)!.join("\n");
    expect(all).toMatch(/\.v2-legend-long \{ display: none; \}/);
    expect(all).toMatch(/\.v2-legend-short \{ display: inline; \}/);
    expect(all).toMatch(/\.v2-legend-i--wide \{ display: none; \}/);
  });

  it("under 460 px the legend moves up to its own row above the Mapbox chip and may use the map's full width", () => {
    const block = containerBlock(459);
    expect(block).toMatch(/\.v2-legend \{ max-width: calc\(100% - 24px\); \}/);
    // 36 px = the chip's 28 px height + an 8 px gap; a transform, so it holds at every bottom (inline, full screen, More row).
    expect(block).toMatch(/\.cs-mapbox:not\(\[hidden\]\) ~ \.v2-legend \{ left: 12px; right: auto; transform: translateY\(-36px\); \}/);
    expect(css).toMatch(/\.cs-mapbox \.pe-btn \{[^}]*height: 28px;/);
  });

  it("the chip comes before the legend in the stage, so the sibling rule can see it", () => {
    const attr = app.indexOf('<div class="cs-mapbox" id="attr"></div>');
    const legend = app.indexOf('<div class="v2-legend" id="legend" hidden></div>');
    expect(attr).toBeGreaterThan(0);
    expect(legend).toBeGreaterThan(attr);
  });
});
