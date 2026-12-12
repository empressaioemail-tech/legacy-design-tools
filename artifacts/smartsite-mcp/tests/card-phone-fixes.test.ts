/**
 * Grok Android retest (Pixel 9, dark mode): phone display bugs on the inline card.
 * Each test fails on the code before the fix.
 */
import { describe, expect, it } from "vitest";

import { answerFirstSingleHtml } from "../src/card/answer-first-html.js";
import { loadCardIife } from "../src/card/load-card-iife.js";
import {
  EMPTY_RESULT_TITLE,
  HELD_PLAIN,
  groundLayerHtml,
  isScreenTool,
  customerSource,
  landUseCustomerName,
  oneDoorLandUseValue,
  parseToolResult,
} from "../src/card/panel-lib.js";
import { composeInlineCard, safeCustomer } from "../src/inline-card.js";
import { buildAppHtml } from "../src/mcp-app.js";
import { buildReadingLayoutText } from "../src/reading-layout.js";

const css = buildAppHtml();

function rulesFor(selector: string): string[] {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const sels = m[1]!.split(",").map((x) => x.trim());
    if (sels.includes(selector)) out.push(m[2]!);
  }
  return out;
}

const TITLES: Record<string, string> = { zoning: "Zoning", "land-use": "Land use", flood: "Flood", "setbacks-envelope": "Setbacks" };

function sectionBody(id: string, data: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  return { id, title: TITLES[id] ?? id, disposition: "present", citations: [], data, ...extra };
}

function host(sections: unknown[], oneDoor = true): Record<string, unknown> {
  return {
    ...(oneDoor ? { oneDoorMode: "on" } : {}),
    parcelNodeId: "48053:R1",
    draw: { label: "1202 S WATER STREET, BURNET, TX 78611", ring: [], edges: [], overlays: [] },
    brief: { sections },
  };
}

describe("bug 1 and 4: the fact grid and the action pills are never clipped", () => {
  it("has no fixed height and no overflow clip on the card, the body, the fact grid or a tile", () => {
    for (const sel of [".card.af-fit", ".af", ".ss-body", ".ss-tiles", ".ss-tile", ".af-acts"]) {
      for (const body of rulesFor(sel)) {
        expect(body, sel).not.toMatch(/(^|;)\s*height\s*:/);
        expect(body, sel).not.toMatch(/overflow(-y)?\s*:\s*(hidden|auto|scroll)/);
        expect(body, sel).not.toMatch(/max-height/);
      }
    }
  });
  it("does not stick the Save row over the grid on an inline card", () => {
    expect(rulesFor(".card.af-fit .acts").join(";")).toContain("position:static");
  });
  it("pills never shrink below their own size", () => {
    expect(rulesFor(".af-acts .btn").join(";")).toContain("flex:0 0 auto");
  });
});

describe("bug 2: a refused tile never shows a broken-image icon", () => {
  const plan = {
    z: 17,
    fit: { w: 100, h: 100 },
    tiles: [{ z: 17, x: 1, y: 2, left: 0, top: 0, size: 50, url: "https://tiles.example.test/17/1/2.jpg" }],
  };
  it("puts an onerror on every tile that hides the tile and the whole ground layer", () => {
    const html = groundLayerHtml(plan as never);
    expect(html).toContain('onerror="');
    expect(html).toMatch(/onerror="[^"]*this\.style\.display='none';/);
    expect(html).toContain("setAttribute('data-ground','off')");
  });
  it("the served script also sweeps tiles that failed before it bound", () => {
    const iife = loadCardIife();
    expect(iife).toContain("naturalWidth===0");
    expect(iife).toContain('setAttribute("data-ground","off")');
  });
});

describe("bug 3: the frame is re-measured after the map, fonts and images settle", () => {
  it("observes the root and the body, listens for image load and error, fonts and a final notify", () => {
    const iife = loadCardIife();
    expect(iife.split("new ResizeObserver").length - 1).toBeGreaterThanOrEqual(2);
    expect(iife).toContain("document.fonts.ready");
    expect(iife).toMatch(/addEventListener\("load",function\(ev\)\{if\(ev\.target&&ev\.target\.tagName==="IMG"\)/);
    expect(iife).toContain("fitHost(true)");
    expect(iife).toContain("ui/notifications/size-changed");
  });
  it("shows no scrollbar on an inline card document", () => {
    expect(css).toContain("html:has(.af-fit){scrollbar-width:none}");
  });
});

describe("bug 5: find_parcel can never paint the screening board", () => {
  it("a result with no screen in it is not a screen result", () => {
    const model = parseToolResult(JSON.stringify({ truncated: false, cap: 8, received: 0, note: "nothing" }));
    expect(model.kind).toBe("empty");
    expect(model.screenResult).not.toBe(true);
  });
  it("a screen result is", () => {
    const model = parseToolResult(JSON.stringify({ screen: { id: "s1", name: "A" }, rows: [] }));
    expect(model.kind === "empty" ? model.screenResult : true).toBe(true);
  });
  it("the board copy is bound to screen tools only, and the empty card is as tall as its words", () => {
    expect(isScreenTool("find_parcel")).toBe(false);
    expect(isScreenTool("create_screen")).toBe(true);
    expect(EMPTY_RESULT_TITLE).not.toMatch(/screen/i);
    const iife = loadCardIife();
    expect(iife).toContain("model.screenResult||");
    expect(iife).toMatch(/\+EMPTY_RESULT_BODY\+"<\/p>",true\)/);
  });
});

describe("bug 6: no internal words on the card", () => {
  const SOURCE = { adapter: "@empressaio/setback-corpus", asOf: "2026-10-15" };
  it("held is a plain sentence, never the internal one", () => {
    const card = composeInlineCard(
      host([
        sectionBody("zoning", null, {
          oneDoor: { state: "held", words: "Held while we verify this source", source: SOURCE },
        }),
      ]) as never,
      null,
      () => null,
    )!;
    const z = card.facts.find((f) => f.label === "Zoning")!;
    expect(z.value).toBe(HELD_PLAIN);
    expect(JSON.stringify(card)).not.toMatch(/held while we verify|verify this source/i);
  });
  it("a bare county code (Burnet FC) is Not on record, never the code", () => {
    const card = composeInlineCard(
      host([
        sectionBody("land-use", { landUseCode: "FC" }, { oneDoor: { state: "value", words: "", source: SOURCE } }),
      ]) as never,
      null,
      () => null,
    )!;
    expect(card.facts.find((f) => f.label === "Land use")!.value).toBe("Not on record");
    expect(landUseCustomerName({ landUseCode: "FC" })).toBeNull();
    expect(oneDoorLandUseValue({ landUseCode: "FC" })).toBeNull();
  });
  it("an internal package id is dropped or named, in every detail line and in safeCustomer", () => {
    expect(customerSource("@empressaio/setback-corpus")).toBe("City setback table");
    expect(customerSource("@empressaio/anything-else")).toBeNull();
    expect(safeCustomer("@empressaio/setback-corpus. Oct 15, 2026", "x")).toBe("x");
    const card = composeInlineCard(
      host([
        sectionBody("setbacks-envelope", { frontFt: 25 }, { asOf: "2026-10-15", oneDoor: { state: "value", words: "", source: SOURCE } }),
      ]) as never,
      null,
      () => null,
    )!;
    expect(JSON.stringify(card)).not.toContain("@empressaio/");
    const html = answerFirstSingleHtml({ ...parseToolResult(JSON.stringify(host([]))), inlineCard: card });
    expect(html).not.toContain("@empressaio/");
  });
  it("cad-roll-address-join is the county appraisal roll, not 'Source not on record'", () => {
    expect(customerSource("cad-roll-address-join")).toBe("County appraisal roll");
    const card = composeInlineCard(
      host([
        sectionBody("land-use", { landUseDescription: "Single-family residential" }, {
          asOf: "2026-10-15",
          oneDoor: { state: "value", words: "", source: { adapter: "cad-roll-address-join" } },
        }),
      ]) as never,
      null,
      () => null,
    )!;
    const lu = card.facts.find((f) => f.label === "Land use")!;
    expect(lu.detail).toContain("County appraisal roll");
    expect(lu.detail).not.toContain("Source not on record");
    /* the same source on the legacy (not one-door) path */
    const legacy = composeInlineCard(
      host([sectionBody("land-use", { landUseDescription: "x", description: "Single-family residential", sourceAdapter: "cad-roll-address-join" })], false) as never,
      null,
      () => null,
    )!;
    expect(legacy.facts.find((f) => f.label === "Land use")!.detail).toBe("County appraisal roll");
  });
  it("the text table prints the same land use as the card, and never '?'", () => {
    for (const data of [
      { landUseCode: "A1" },
      { code: "A1" },
      { description: "Single-family residential" },
      { landUseLabel: "Single-family residential", landUseCode: "A1" },
      { landUseCode: "FC" },
    ]) {
      const h = host([sectionBody("land-use", data)], false);
      const card = composeInlineCard(h as never, null, () => null)!;
      const cardValue = card.facts.find((f) => f.label === "Land use")!.value;
      const text = buildReadingLayoutText(
        { ...h, inlineCard: undefined },
        { url: "https://smartsite.cloud/card#t", expiresAt: "2026-12-31", expiryReason: "x" },
      );
      expect(text, JSON.stringify(data)).toContain(`Land use: ${cardValue}`);
      expect(text).not.toContain("Land use: ?");
    }
  });
});
