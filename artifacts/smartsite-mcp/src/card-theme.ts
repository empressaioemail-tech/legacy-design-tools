/**
 * Card colour system. ONE token set drives every surface of the MCP App card, and it is the
 * Smart Site web app's token set: ss-tokens.css from hauska-map, vendored (never hand-copied)
 * into ./card/ss-tokens.generated.ts by scripts/sync-ss-tokens.mjs, which also checks for drift.
 * One look everywhere: blue accent, gold only in the logo, Inter type, the app's corners and heights.
 *
 * What hosts send (primary docs, read 2026-11):
 *  - MCP Apps (SEP-1865, spec 2026-01-26): the host answers `ui/initialize` with
 *    `hostContext.theme` ("light" | "dark") and optional `hostContext.styles.variables`, and later
 *    sends `ui/notifications/host-context-changed` with a partial context.
 *    https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
 *  - ChatGPT Apps SDK: `window.openai.theme` ("light" | "dark") with the `openai:set_globals` event.
 *    https://developers.openai.com/apps-sdk/reference
 *
 * The card follows the host's LIGHT/DARK MODE only. It does not take the host's colours: the values
 * are the app's, in both modes. The mode is written to <html data-theme>, the same attribute the app
 * uses, so the vendored CSS applies unchanged; with no flag the device's prefers-color-scheme decides,
 * and with neither the app's default (dark) applies.
 */
import { SS_TOKENS_CSS } from "./card/ss-tokens.generated.js";

export type ThemeTokens = Record<string, string>;

/** The two palettes, read out of the vendored CSS (the :root block is dark, the forced-light block is light). */
function propsOf(css: string, selector: RegExp): ThemeTokens {
  const m = selector.exec(css);
  if (!m) throw new Error("ss-tokens: palette block not found: " + selector);
  const body = css.slice(m.index + m[0].length, css.indexOf("}", m.index));
  const out: ThemeTokens = {};
  for (const d of body.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[d[1]!] = d[2]!.trim();
  return out;
}

/**
 * Names the card's stylesheet already used, now aliases of the app's tokens. Left side is the card's
 * name, right side the app token it reads. Nothing here restates a value.
 */
export const CARD_ALIASES: Record<string, string> = {
  "--color-background-primary": "--ss-panel",
  "--color-background-secondary": "--ss-sunken",
  "--color-background-tertiary": "--ss-bg",
  "--color-text-primary": "--ss-text",
  "--color-text-secondary": "--ss-text-2",
  "--color-text-tertiary": "--ss-text-3",
  "--color-border-primary": "--ss-outline",
  "--color-border-secondary": "--ss-line",
  "--color-border-tertiary": "--ss-line",
  "--color-background-inverse": "--ss-text",
  "--color-text-inverse": "--ss-panel",
  "--ss-ink": "--ss-panel",
  "--ss-void": "--ss-sunken",
  "--ss-t3": "--ss-text",
  "--ss-t5": "--ss-text-2",
  "--ss-t6": "--ss-text-3",
  "--ss-line-06": "--ss-line",
  "--ss-line-14": "--ss-line",
  "--bg": "--ss-panel",
  /* The accent is blue; the card's old gold/teal status colours map to the app's warn/ok. Gold is the logo only. */
  "--ss-blue": "--ss-accent-ink",
  "--ss-gold": "--ss-warn",
  "--ss-amber": "--ss-warn",
  "--ss-atom": "--ss-ok",
  "--ss-record": "--ss-ok",
  "--ss-atom-wash": "--ss-ok-bg",
  "--ss-slate": "--ss-text-3",
  "--ss-ui": "--ss-font",
  "--ss-fs-meta": "--ss-fs-12",
  "--ss-fs-body": "--ss-fs-14",
  "--ss-r-tip": "--ss-r-12",
};

const DARK_BASE = propsOf(SS_TOKENS_CSS, /^:root \{/m);
const LIGHT_BASE = propsOf(SS_TOKENS_CSS, /^:root\[data-theme="light"\] \{/m);

function resolved(base: ThemeTokens): ThemeTokens {
  const out: ThemeTokens = { ...base };
  for (const [name, target] of Object.entries(CARD_ALIASES)) out[name] = base[target] ?? DARK_BASE[target] ?? "";
  return out;
}

/** Every token the card reads, resolved to a value, per mode (for contrast checks and the board). */
export const DARK_TOKENS: ThemeTokens = resolved(DARK_BASE);
export const LIGHT_TOKENS: ThemeTokens = resolved({ ...DARK_BASE, ...LIGHT_BASE });

const ALIAS_BLOCK =
  ":root{" +
  Object.entries(CARD_ALIASES)
    .map(([k, v]) => `${k}:var(${v})`)
    .join(";") +
  "}";

/** The vendored app tokens (dark default, light by prefers-color-scheme or data-theme="light") plus the card's aliases. */
export function buildThemeCss(): string {
  return SS_TOKENS_CSS.replace(/\s+$/, "") + "\n" + ALIAS_BLOCK;
}

/**
 * Applies the host's light/dark mode, and nothing else of the host's. Runs after the card script so
 * the card's own message guard stays the first one in the page. No network, no eval.
 */
export const THEME_SCRIPT = `(function(){
  var root=document.documentElement;
  var ctx={};
  function lum(c){
    var m=/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c||"");var r,g,b;
    if(m){var h=m[1];if(h.length===3)h=h[0]+h[0]+h[1]+h[1]+h[2]+h[2];r=parseInt(h.slice(0,2),16);g=parseInt(h.slice(2,4),16);b=parseInt(h.slice(4,6),16);}
    else{m=/^rgba?\\(\\s*(\\d+)[ ,]+(\\d+)[ ,]+(\\d+)/.exec(c||"");if(!m)return null;r=+m[1];g=+m[2];b=+m[3];}
    return (0.2126*r+0.7152*g+0.0722*b)/255;
  }
  function setScheme(t){
    if(t!=="light"&&t!=="dark")return;
    root.setAttribute("data-theme",t);
    root.style.colorScheme=t;
  }
  function take(c){
    if(!c||typeof c!=="object")return;
    if(c.theme){ctx.theme=c.theme;setScheme(c.theme);return;}
    var v=c.styles&&c.styles.variables;
    if(!ctx.theme&&v&&typeof v==="object"){var l=lum(v["--color-background-primary"]);if(l!==null)setScheme(l>0.5?"light":"dark");}
  }
  window.addEventListener("message",function(ev){
    if(ev.source!==window.parent)return;
    var m=ev.data;
    if(!m||typeof m!=="object")return;
    if(m.result&&m.result.hostContext)take(m.result.hostContext);
    else if(m.method==="ui/notifications/host-context-changed")take(m.params);
  });
  try{
    if(window.openai&&window.openai.theme)setScheme(window.openai.theme);
    window.addEventListener("openai:set_globals",function(e){
      var g=e&&e.detail&&e.detail.globals;
      if(g&&g.theme)setScheme(g.theme);
    });
  }catch(e2){}
})();`;
