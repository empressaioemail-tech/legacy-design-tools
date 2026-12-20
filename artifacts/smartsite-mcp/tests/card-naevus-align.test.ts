/**
 * Request 03 (Nick, 2026-12-19): MCP cards follow the Naevus app controls.
 * Buttons 8px / 40px / 14px, warn amber, headline 20px, no --ss-gold in the bundle.
 */
import { describe, expect, it } from "vitest";
import { CARD_ALIASES, DARK_TOKENS, LIGHT_TOKENS, buildThemeCss } from "../src/card-theme.js";
import { buildAppHtml } from "../src/mcp-app.js";

const html = buildAppHtml();
const css = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));

describe("MCP cards aligned to Naevus (request 03)", () => {
  it("card buttons are 8px corners, 40px tall, 14px label", () => {
    expect(css).toMatch(/\.btn\{[^}]*border-radius:var\(--ss-r-8\)/);
    expect(css).toMatch(/\.btn\{[^}]*height:var\(--ss-h-button\)/);
    expect(css).toMatch(/\.btn\{[^}]*min-height:var\(--ss-h-button\)/);
    expect(css).toMatch(/\.btn\{[^}]*font:var\(--ss-fw-medium\) var\(--ss-fs-14\)/);
    expect(css).toMatch(/\.ss-v2 \.btn,[^{]*\{[^}]*height:var\(--ss-h-button\)/);
    expect(css).toMatch(/\.ss-v2 \.btn,[^{]*\{[^}]*border-radius:var\(--ss-r-8\)/);
    expect(css).not.toMatch(/\.btn\{[^}]*border-radius:var\(--ss-r-full\)/);
    expect(css).not.toMatch(/\.ss-v2 \.btn,[^{]*\{[^}]*border-radius:var\(--ss-r-full\)/);
    expect(DARK_TOKENS["--ss-h-button"]).toBe("2.5rem");
    expect(DARK_TOKENS["--ss-r-8"]).toBe("0.5rem");
  });

  it("coarse pointers keep a 44px touch target without making 44px the visual height", () => {
    expect(css).toMatch(/@media \(pointer:coarse\)\{[^}]*\.btn[^}]*min-height:44px/);
    expect(css).toMatch(/\.btn\{[^}]*height:var\(--ss-h-button\)/);
  });

  it("warn and unknown use Naevus amber, not Smart Site orange", () => {
    expect(LIGHT_TOKENS["--ss-warn"]).toBe("#8A5A00");
    expect(DARK_TOKENS["--ss-warn"]).toBe("#E8C26B");
    expect(css).toContain("color:var(--ss-warn)");
    expect(html).not.toContain("#9A4B00");
    expect(html).not.toContain("#F0A24A");
    expect(buildThemeCss()).toContain("--ss-warn: #8A5A00");
    expect(buildThemeCss()).toContain("--ss-warn: #E8C26B");
  });

  it("the card headline is 20px", () => {
    expect(css).toMatch(/\.ss-headline\{[^}]*font-size:var\(--ss-fs-20\)/);
    expect(css).toMatch(/\.ss-v2 \.af-answer\{[^}]*font-size:var\(--ss-fs-20\)/);
    expect(css).not.toMatch(/\.ss-headline\{[^}]*font-size:var\(--ss-fs-22\)/);
    expect(DARK_TOKENS["--ss-fs-20"]).toBe("1.25rem");
  });

  it("the card root is 16px so rem tokens land on the Naevus sizes", () => {
    expect(css).toMatch(/html\{font-size:16px/);
    expect(css).not.toMatch(/html,body\{[^}]*font:/);
    expect(css).toMatch(/body\{font:var\(--ss-fs-14\)/);
  });

  it("the card bundle has no --ss-gold", () => {
    expect(html).not.toContain("--ss-gold");
    expect(css).not.toContain("--ss-gold");
    expect(CARD_ALIASES).not.toHaveProperty("--ss-gold");
    expect(buildThemeCss()).not.toContain("--ss-gold");
  });

  it("leftover aliases still point at the current tokens", () => {
    expect(CARD_ALIASES["--ss-t3"]).toBe("--ss-text");
    expect(CARD_ALIASES["--ss-ui"]).toBe("--ss-font");
    expect(CARD_ALIASES["--ss-r-tip"]).toBe("--ss-r-12");
    expect(CARD_ALIASES["--ss-fs-body"]).toBe("--ss-fs-14");
    expect(html).toContain("--ss-t3:var(--ss-text)");
    expect(html).toContain("--ss-ui:var(--ss-font)");
    expect(html).toContain("--ss-r-tip:var(--ss-r-12)");
    expect(html).toContain("--ss-fs-body:var(--ss-fs-14)");
  });

  it("citation chips use 8px corners and map control chips are 32px tall", () => {
    expect(css).toMatch(/\.cite\{[^}]*border-radius:var\(--ss-r-8\)/);
    expect(css).toMatch(/\.ask\{[^}]*border-radius:var\(--ss-r-8\)/);
    expect(css).toMatch(/\.ss-layers \.btn\{[^}]*height:var\(--ss-h-chip\)/);
    expect(DARK_TOKENS["--ss-h-chip"]).toBe("2rem");
  });
});
