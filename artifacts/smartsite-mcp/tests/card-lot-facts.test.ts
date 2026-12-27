/**
 * Site-to-house lane A (Nick 12-11): the card's "Buildable area" and "Vacant" rows, and the wire policy that lets
 * the modelled width and depth through while area stays denied. Every test fails on origin/main.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs fixture module shared with the board renderer
import { jarrell, jarrellPublicOwner } from "../scripts/ss-card-mobile-board/fixtures.mjs";
import { attachInlineCard } from "../src/inline-card.js";
import { answerFirstSingleHtml } from "../src/card/answer-first-html.js";
import { parseToolResult } from "../src/card/panel-lib.js";
import { normalizeR1BodyForExternal, sanitizeExternalDraw, stripOneDoorGatedFactsForCaller, MODELLED_ENVELOPE_ALLOWED_FIELDS } from "../src/tool-honesty.js";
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
  fitRectFt: { x0: 0, y0: 0, x1: 80, y1: 139.9 },
  basis: "modelled from setbacks",
  envelopeBasis: "setbacks",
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
    // control: the SAME draw on a privately owned lot does print the row
    const priv = jarrell({ ring: true });
    priv.draw = { ...priv.draw, envelopeDimensions: DIMS };
    expect(row(render(priv).card, "Buildable area")).toBeDefined();
  });
  it("FALSIFIER (unentitled caller): no publicOwner display fact, only the ungated suppress boolean: still no Buildable area, no Vacant, no Setbacks tile, no map envelope", () => {
    const r = withDims({ publicOwnerSuppress: { state: "value", value: true }, vacant: { state: "value", value: { vacant: true } } });
    const { card, html } = render(r);
    expect(card.facts.some((f) => f.label === "Publicly owned")).toBe(false);
    expect(row(card, "Buildable area")).toBeUndefined();
    expect(row(card, "Vacant")).toBeUndefined();
    expect(row(card, "Setbacks")).toBeUndefined();
    expect(html).not.toContain("data-envelope=\"modelled\"");
    expect(text(html)).not.toMatch(/Buildable area|vacant/i);
  });
  it("suppress false changes nothing", () => {
    const { card } = render(withDims({ publicOwnerSuppress: { state: "value", value: false } }));
    expect(row(card, "Buildable area")).toBeDefined();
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
    }, true) as Record<string, any>;
    expect(private_.draw.envelopeDimensions).toEqual(DIMS);
    expect(private_.facts.vacant.value.vacant).toBe(true);
  });
});

describe("wire: unentitled callers, whitelist, vacant gating", () => {
  const draw = (extra: Record<string, unknown> = {}) => ({ node: "48021:34049", kind: "parcel", label: "x", overlays: [], ...extra }) as Record<string, unknown>;
  it("FALSIFIER: an unentitled caller's read (publicOwnerSuppress true, no publicOwner fact) carries no envelope dimensions and no vacant", () => {
    const body = normalizeR1BodyForExternal(
      {
        brief: { sections: [] },
        draw: draw({ envelopeDimensions: DIMS }),
        facts: { owner: { state: "plan-gated" }, publicOwnerSuppress: { state: "value", value: true }, vacant: { state: "value", value: { vacant: true } } },
      },
      false,
    ) as Record<string, any>;
    expect(body.facts.publicOwner).toBeUndefined();
    expect(body.draw.envelopeDimensions).toBeUndefined();
    expect(JSON.stringify(body.draw.derivedFigures)).toBe(JSON.stringify(DERIVED_FIGURES_POLICY));
    expect(body.facts.vacant).toBeUndefined();
  });
  it("FALSIFIER: facts.vacant is dropped for a caller without owner data, kept for one with it", () => {
    const facts = { vacant: { state: "value", value: { vacant: true } }, lotArea: { state: "value", value: {} } };
    const stripped = stripOneDoorGatedFactsForCaller({ facts }, false) as Record<string, any>;
    expect(stripped.facts.vacant).toBeUndefined();
    expect(stripped.facts.lotArea).toBeDefined();
    const kept = stripOneDoorGatedFactsForCaller({ facts }, true) as Record<string, any>;
    expect(kept.facts.vacant.value.vacant).toBe(true);
    // and so the card has no Vacant row for that caller
    const host = normalizeR1BodyForExternal({ brief: { sections: [] }, draw: draw(), facts }, false);
    expect(row(render({ ...jarrell({ ring: true }), facts: (host as any).facts }).card, "Vacant")).toBeUndefined();
    const entitled = normalizeR1BodyForExternal({ brief: { sections: [] }, draw: draw(), facts }, true);
    expect(row(render({ ...jarrell({ ring: true }), facts: (entitled as any).facts }).card, "Vacant")?.value).toBe("No recorded improvements");
  });
  it("FALSIFIER: the dimensions block is rebuilt from a whitelist; unknown keys never pass through", () => {
    const out = sanitizeExternalDraw(draw({ envelopeDimensions: { ...DIMS, ownerName: "X", secret: 1, nested: { a: 1 } } })) as Record<string, any>;
    expect(Object.keys(out.envelopeDimensions).sort()).toEqual(["basis", "envelopeBasis", "fitRectFt", "frontEdgeBearingDeg", "frontFacingBearingDeg", "maxDepthFt", "maxWidthFt", "polygonFt", "status"]);
    expect(JSON.stringify(out)).not.toMatch(/ownerName|secret|nested/);
  });
  it("a malformed polygon or fit rectangle is left out; the figures stand", () => {
    const out = sanitizeExternalDraw(draw({ envelopeDimensions: { ...DIMS, polygonFt: [[0, "x"]], fitRectFt: { x0: 1 } } })) as Record<string, any>;
    expect(out.envelopeDimensions.maxWidthFt).toBe(80);
    expect(out.envelopeDimensions.polygonFt).toBeUndefined();
    expect(out.envelopeDimensions.fitRectFt).toBeUndefined();
  });
});

describe("card grid at 390px: an odd last tile spans the row", () => {
  it("FALSIFIER: the served stylesheet makes the odd last .ss-tile span both columns, so seven rows leave no empty half-cell", () => {
    const css = readFileSync(new URL("../src/mcp-app.ts", import.meta.url), "utf8");
    expect(css).toContain(".ss-tiles>.ss-tile:last-child:nth-child(odd){grid-column:1/-1}");
  });
});

/** Nick 12-23: with no setbacks on record the envelope is the whole lot. Every test here fails on origin/main. */
describe("whole-lot envelope (no setbacks on record)", () => {
  const WHOLE = {
    ...DIMS,
    basis: "whole lot, no setbacks on record",
    envelopeBasis: "whole_lot_no_setbacks_on_record",
  };
  const SENTENCE = "No setbacks are on record for this parcel; the envelope is the whole lot.";
  const draw = (extra: Record<string, unknown> = {}) => ({ node: "48021:34049", kind: "parcel", label: "x", overlays: [], ...extra }) as Record<string, unknown>;

  it("the wire serves the whole-lot dimensions with envelopeBasis and the plain sentence", () => {
    const out = sanitizeExternalDraw(draw({ envelopeDimensions: WHOLE })) as Record<string, any>;
    expect(out.envelopeDimensions.envelopeBasis).toBe("whole_lot_no_setbacks_on_record");
    expect(out.envelopeDimensions.note).toBe(SENTENCE);
    expect(out.envelopeDimensions.basis).toBe("whole lot, no setbacks on record");
  });
  it("a whole-lot basis string beside the setbacks envelopeBasis is refused (the two never mix)", () => {
    const out = sanitizeExternalDraw(draw({ envelopeDimensions: { ...WHOLE, envelopeBasis: "setbacks" } })) as Record<string, any>;
    expect(out.envelopeDimensions).toBeUndefined();
  });
  it("the envelope summary serves the lot area only for the whole-lot basis, and a public owner gets none", () => {
    const env = { envelopeBasis: "whole_lot_no_setbacks_on_record", note: "x", buildableAreaSqFt: 20000 };
    const out = sanitizeExternalDraw(draw({ envelope: env })) as Record<string, any>;
    expect(out.envelope).toEqual({ envelopeBasis: "whole_lot_no_setbacks_on_record", label: "Whole lot: no setbacks on record", note: SENTENCE, buildableAreaSqFt: 20000 });
    expect(out.derivedFigures.allows).toContain("envelope.buildableAreaSqFt");
    const setbacks = sanitizeExternalDraw(draw({ envelope: { envelopeBasis: "setbacks", buildableAreaSqFt: 9999 } })) as Record<string, any>;
    expect(setbacks.envelope).toEqual({ envelopeBasis: "setbacks" });
    expect(JSON.stringify(setbacks.derivedFigures)).toBe(JSON.stringify(DERIVED_FIGURES_POLICY));
    const pub = sanitizeExternalDraw(draw({ envelope: env }), { publicOwner: true }) as Record<string, any>;
    expect(pub.envelope).toBeUndefined();
  });
  it("the card row says the whole lot and that no setbacks are on record", () => {
    const r = jarrell({ ring: true });
    r.draw = { ...r.draw, envelopeDimensions: WHOLE };
    const { card } = render(r);
    expect(row(card, "Buildable area")?.value).toBe("80 ft x 139 ft (modelled, not a survey)");
    expect(JSON.stringify(card)).toContain("No setbacks are on record for this parcel; the envelope is the whole lot.");
  });
  it("the overlay's display text is the plain sentence, not the machine token", () => {
    const out = sanitizeExternalDraw(
      draw({ overlays: [{ id: "envelope", label: "x", draw: "inset-fill", state: "present", basis: "whole_lot_no_setbacks_on_record", geom: [[0, 0], [1, 0], [1, 1], [0, 0]] }] }),
    ) as Record<string, any>;
    expect(out.overlays[0].basisDisplayText).toBe("Whole lot: no setbacks on record");
  });
  it("the draw envelope summary serves the printed label, with the sentence as the note", () => {
    const out = sanitizeExternalDraw(draw({ envelope: { envelopeBasis: "whole_lot_no_setbacks_on_record", buildableAreaSqFt: 20000 } })) as Record<string, any>;
    expect(out.envelope.label).toBe("Whole lot: no setbacks on record");
    expect(out.envelope.note).toBe(SENTENCE);
  });
  it("a setback check against a whole-lot envelope reads 'not judged', never a pass", () => {
    const r = jarrell({ ring: true });
    const sections = (r.brief.sections as any[]).filter((x) => x.id !== "setbacks-envelope");
    sections.push({ id: "setbacks-envelope", title: "Setbacks", disposition: "present", data: { frontFt: null, sideFt: null, rearFt: null, cornerFt: null, district: null, envelopeBasis: "whole_lot_no_setbacks_on_record", envelopeNote: SENTENCE }, citations: [] });
    const withSec = { ...r, brief: { ...r.brief, sections } };
    const { card } = render(withSec);
    const fact = row(card, "Setbacks") as { value: string; state?: string } | undefined;
    expect(fact?.value).toMatch(/^Not judged/);
    expect(fact?.state).toBe("absent");
  });
});
