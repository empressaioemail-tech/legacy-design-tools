/**
 * Site-to-house lane A (Nick 12-11): the card's "Buildable area" and "Vacant" rows, and the wire policy that lets
 * the modelled width and depth through while area stays denied. Every test fails on origin/main.
 */
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs fixture module shared with the board renderer
import { jarrell, jarrellPublicOwner } from "../scripts/ss-card-mobile-board/fixtures.mjs";
import { attachInlineCard } from "../src/inline-card.js";
import { answerFirstSingleHtml } from "../src/card/answer-first-html.js";
import { parseToolResult } from "../src/card/panel-lib.js";
import { normalizeR1BodyForExternal, sanitizeExternalDraw, MODELLED_ENVELOPE_ALLOWED_FIELDS } from "../src/tool-honesty.js";
import { DERIVED_FIGURES_POLICY } from "../src/vocabulary.js";

type Card = { facts: Array<{ label: string; value: string }> };
function render(record: Record<string, unknown>): { html: string; card: Card } {
  const withCard = attachInlineCard(record, "https://smartsite.cloud/card#t");
  const html = answerFirstSingleHtml(parseToolResult(JSON.stringify(withCard)));
  return { html, card: withCard.inlineCard as Card };
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const row = (card: Card, label: string) => card.facts.find((f) => f.label === label);

/** The shape the api-server draw block serves for a Bastrop-class lot with a ruled table (envelopeDimensions.test.ts). */
const DIMS = {
  maxWidthFt: 80,
  maxDepthFt: 139.9,
  frontEdgeBearingDeg: 90,
  frontFacingBearingDeg: 180,
  polygonFt: [[0, 0], [80, 0], [80, 140], [0, 140]],
  basis: "modelled from setbacks",
  status: "modelled",
};
const withDims = (extra: Record<string, unknown> = {}) => {
  const r = jarrell({ ring: true });
  r.draw = { ...r.draw, envelopeDimensions: DIMS };
  r.facts = { ...(r.facts ?? {}), ...extra };
  return r;
};

describe("MCP card: Buildable area row", () => {
  it("FALSIFIER: prints 'W ft x D ft (modelled, not a survey)' when envelopeDimensions is present, rounded down to whole feet", () => {
    const { card, html } = render(withDims());
    expect(row(card, "Buildable area")?.value).toBe("80 ft x 139 ft (modelled, not a survey)");
    expect(text(html)).toContain("Buildable area");
    expect(text(html)).toContain("80 ft x 139 ft (modelled, not a survey)");
  });
  it("positive-only: nothing is printed when the dimensions are absent (the 12-11 Williamson/Jarrell read has no setback table)", () => {
    const { card, html } = render(jarrell({ ring: true }));
    expect(row(card, "Buildable area")).toBeUndefined();
    expect(text(html)).not.toMatch(/Buildable area|modelled, not a survey/);
  });
  it("a block that is not exactly the modelled shape prints nothing", () => {
    for (const bad of [{ ...DIMS, status: "surveyed" }, { ...DIMS, basis: "x" }, { ...DIMS, maxWidthFt: "80" }, { ...DIMS, maxDepthFt: 0.2 }]) {
      const r = jarrell({ ring: true });
      r.draw = { ...r.draw, envelopeDimensions: bad };
      expect(row(render(r).card, "Buildable area")).toBeUndefined();
    }
  });
  it("a public owner gets NO envelope row even when the draw carries dimensions (ruling 4)", () => {
    const r = jarrellPublicOwner({ ring: true });
    r.draw = { ...r.draw, envelopeDimensions: DIMS };
    const { card, html } = render(r);
    expect(row(card, "Buildable area")).toBeUndefined();
    expect(text(html)).not.toMatch(/Buildable area|vacant/i);
  });
});

describe("MCP card: Vacant row", () => {
  const vacant = (v: boolean) => ({ vacant: { state: "value", value: { vacant: v, basis: "improvement-value-zero" } } });
  it("FALSIFIER: 'Vacant' only when vacant.value is true", () => {
    const { card } = render(withDims(vacant(true)));
    expect(row(card, "Vacant")?.value).toBe("No recorded improvements");
  });
  it("vacant false, or no vacant fact at all, prints nothing", () => {
    expect(row(render(withDims(vacant(false))).card, "Vacant")).toBeUndefined();
    expect(row(render(withDims()).card, "Vacant")).toBeUndefined();
  });
  it("a public owner never reads vacant (ruling 4)", () => {
    const r = jarrellPublicOwner({ ring: true });
    r.facts = { ...r.facts, ...vacant(true) };
    expect(row(render(r).card, "Vacant")).toBeUndefined();
  });
  it("both rows fit the card: lot size, buildable area and vacant all render", () => {
    const r = withDims({ ...vacant(true), lotDimensions: { value: { display: "about 100 x 200 ft" } } });
    const t = text(render(r).html);
    expect(t).toContain("about 100 x 200 ft");
    expect(t).toContain("Buildable area");
    expect(t).toContain("Vacant");
  });
});

describe("wire: derived-figures policy allows ONLY the named modelled fields", () => {
  const draw = (extra: Record<string, unknown> = {}) => ({ node: "48021:34049", kind: "parcel", label: "x", overlays: [], ...extra }) as Record<string, unknown>;
  it("FALSIFIER: a draw with envelopeDimensions serves it, allows exactly maxWidthFt and maxDepthFt, and still denies buildable_area and area", () => {
    const out = sanitizeExternalDraw(draw({ envelopeDimensions: DIMS })) as Record<string, any>;
    expect(out.envelopeDimensions).toEqual(DIMS);
    expect(out.derivedFigures.allows).toEqual(["envelopeDimensions.maxWidthFt", "envelopeDimensions.maxDepthFt"]);
    expect(out.derivedFigures.allows).toEqual([...MODELLED_ENVELOPE_ALLOWED_FIELDS]);
    expect(out.derivedFigures.denies).toEqual(DERIVED_FIGURES_POLICY.denies);
    expect(out.derivedFigures.denies).toContain("buildable_area");
    expect(out.derivedFigures.denies).toContain("area");
  });
  it("a draw without dimensions serves the package policy byte-for-byte (no allowance leaks)", () => {
    const out = sanitizeExternalDraw(draw()) as Record<string, any>;
    expect(JSON.stringify(out.derivedFigures)).toBe(JSON.stringify(DERIVED_FIGURES_POLICY));
    expect(out.envelopeDimensions).toBeUndefined();
  });
  it("an upstream block that is not exactly the modelled shape is dropped, with no allowance", () => {
    const out = sanitizeExternalDraw(draw({ envelopeDimensions: { ...DIMS, basis: "surveyed" } })) as Record<string, any>;
    expect(out.envelopeDimensions).toBeUndefined();
    expect(JSON.stringify(out.derivedFigures)).toBe(JSON.stringify(DERIVED_FIGURES_POLICY));
  });
  it("a public owner's read carries no envelope dimensions and no vacant fact (ruling 4)", () => {
    const body = normalizeR1BodyForExternal({
      brief: { sections: [] },
      draw: draw({ envelopeDimensions: DIMS }),
      facts: { publicOwner: { state: "value", value: {} }, vacant: { state: "value", value: { vacant: true } }, lotArea: { state: "value", value: {} } },
    }) as Record<string, any>;
    expect(body.draw.envelopeDimensions).toBeUndefined();
    expect(body.facts.vacant).toBeUndefined();
    expect(body.facts.lotArea).toBeDefined();
    const private_ = normalizeR1BodyForExternal({
      brief: { sections: [] },
      draw: draw({ envelopeDimensions: DIMS }),
      facts: { vacant: { state: "value", value: { vacant: true } } },
    }) as Record<string, any>;
    expect(private_.draw.envelopeDimensions).toEqual(DIMS);
    expect(private_.facts.vacant.value.vacant).toBe(true);
  });
});
