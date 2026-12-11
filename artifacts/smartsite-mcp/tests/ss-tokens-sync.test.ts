/**
 * One look everywhere: the card's tokens are the web app's, vendored by scripts/sync-ss-tokens.mjs.
 * Offline checks only (CI has no hauska-map checkout); `node scripts/sync-ss-tokens.mjs --check --latest`
 * adds the source and staleness checks wherever a checkout or gh is available.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { offlineProblems, renderModule, vendorCss } from "../scripts/sync-ss-tokens.mjs";
import { SS_TOKENS_CSS, SS_TOKENS_SOURCE } from "../src/card/ss-tokens.generated.js";
import { DARK_TOKENS, LIGHT_TOKENS, buildThemeCss } from "../src/card-theme.js";
import { buildAppHtml } from "../src/mcp-app.js";

describe("vendored web tokens", () => {
  it("the generated file is internally consistent and cut from the pin", async () => {
    expect(await offlineProblems()).toEqual([]);
    expect(SS_TOKENS_SOURCE.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("FALSIFIER: a hand edit of the vendored CSS is caught", () => {
    const pin = { repo: SS_TOKENS_SOURCE.repo, path: SS_TOKENS_SOURCE.path, sha: SS_TOKENS_SOURCE.sha };
    const real = renderModule(pin, SS_TOKENS_SOURCE.sourceSha256, SS_TOKENS_CSS);
    const edited = renderModule(pin, SS_TOKENS_SOURCE.sourceSha256, SS_TOKENS_CSS.replace("#0B57D0", "#0000FF"));
    expect(edited).not.toBe(real);
  });

  it("carries no @font-face (the sandboxed card cannot fetch the font) and strips it from a source that has one", () => {
    expect(SS_TOKENS_CSS).not.toContain("@font-face");
    expect(vendorCss('/* Inter, variable weight 100-900 */\n@font-face {\n  font-family: "Inter";\n}\n:root{--a:1}')).toBe(":root{--a:1}");
  });

  it("the card's palette is the app's: blue accent, Inter, the app's corners", () => {
    expect(DARK_TOKENS["--ss-accent"]).toBe("#A8C7FA");
    expect(LIGHT_TOKENS["--ss-accent"]).toBe("#0B57D0");
    expect(DARK_TOKENS["--color-background-primary"]).toBe(DARK_TOKENS["--ss-panel"]);
    expect(LIGHT_TOKENS["--color-text-primary"]).toBe(LIGHT_TOKENS["--ss-text"]);
    expect(buildThemeCss()).toContain(SS_TOKENS_CSS.trimEnd());
    expect(buildAppHtml()).toContain("--ss-font: Inter");
  });

  it("gold appears only in the logo: no card rule paints with the logo dot or a gold literal", () => {
    const html = buildAppHtml();
    const css = html.slice(html.indexOf("<style>"), html.indexOf("</style>")).split(buildThemeCss()).join("");
    expect(css).not.toMatch(/ss-logo-dot|ss-logo-tile|E8963B/i);
    expect(css).not.toMatch(/--ss-brand-site/);
  });
});
