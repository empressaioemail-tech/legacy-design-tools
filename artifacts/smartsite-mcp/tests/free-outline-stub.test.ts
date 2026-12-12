import { describe, expect, it } from "vitest";
import { attachInlineCard } from "../src/inline-card.js";
import { RAIL_STATE_WORDS, HELD_PLAIN, parseToolResult } from "../src/card/panel-lib.js";
import { buildAppHtml } from "../src/mcp-app.js";
import { answerFirstSingleHtml } from "../src/card/answer-first-html.js";

/* Nick 12-12: "yes include the outline in the free lookup". The live flat-stub shape plus the free outline (ring + frame only). */
const stubWithOutline = {
  hits: [{ parcelNodeId: "48053:49296", situsAddress: "1202 S WATER STREET , BURNET, TX 78611", countyFips: "48053" }],
  parcelNodeId: "48053:49296",
  label: "1202 S WATER STREET",
  url: "https://smartsite.cloud/p/48053:49296",
  situs: "present",
  zoning: "refused",
  landUse: "present",
  flood: "present",
  drainage: "unread",
  envelope: "unread",
  anchor: null,
  anchorRead: { status: "unavailable" },
  cardContract: "single-parcel",
  draw: {
    node: "48053:49296",
    kind: "parcel",
    label: "1202 S WATER STREET",
    url: "https://smartsite.cloud/p/48053:49296",
    asOf: null,
    frame: { units: "ft", origin: "centroid", yAxis: "true-north", convertedFrom: "local-enu-m", factor: "us-survey-foot", quality: "gis-approximate", anchor: { lat: 30.75, lng: -98.23 } },
    ring: [[-60, -70], [60, -70], [60, 70], [-60, 70]],
    ringOrder: "ccw",
    attrs: {},
    overlays: [],
    confidence: "seed",
  },
};

function modelOf(body: Record<string, unknown>) {
  const withCard = attachInlineCard(body, "https://smartsite.cloud/c/abc");
  return parseToolResult(JSON.stringify(withCard));
}

describe("free single-parcel lookup with the outline", () => {
  it("paints the single-parcel card with the ring, not a screening board", () => {
    const m = modelOf(stubWithOutline);
    expect(m.kind).toBe("parcel");
    expect(m.ring.length).toBe(4);
    expect(m.stubRead).toBe(true);
    expect(m.inlineCard?.layout).toBe("single");
    const html = answerFirstSingleHtml(m);
    expect(html).toContain('aria-label="parcel ring"');
    expect(html).not.toContain("Screening board");
    expect(html).not.toContain("by completeness");
    expect(html).not.toContain("data-legend");
    expect(html).toContain('data-act="open"');
    expect(html).toContain('data-node="48053:49296"');
  });

  it("states the rails' own facts: held zoning reads 'Not confirmed yet', never 'Could not be read'", () => {
    const m = modelOf(stubWithOutline);
    const facts = m.inlineCard!.facts;
    expect(facts.find((f) => f.label === "Zoning")).toMatchObject({ value: HELD_PLAIN, state: "refused" });
    expect(facts.find((f) => f.label === "Land use")).toMatchObject({ value: "In the full read", state: "present" });
    expect(facts.find((f) => f.label === "Flood")).toMatchObject({ value: "In the full read", state: "present" });
    expect(JSON.stringify(m.inlineCard)).not.toContain("Could not be read");
  });

  it("the glyph word for a refused rail is the held wording", () => {
    expect(HELD_PLAIN).toBe("Not confirmed yet");
    expect(RAIL_STATE_WORDS.refused).toBe(HELD_PLAIN);
  });

  it("a stub without the outline stays the one-row stub (no map invented)", () => {
    const { draw: _d, ...noDraw } = stubWithOutline;
    const m = parseToolResult(JSON.stringify(noDraw));
    expect(m.rows).toHaveLength(1);
    expect(m.ring).toEqual([]);
  });

  it("a stub tile with no source shows no detail line and never \"Source not on record.\"", () => {
    const html = answerFirstSingleHtml(modelOf(stubWithOutline));
    expect(html).not.toContain("Source not on record");
    expect(html).not.toContain("ss-tile-detail");
    expect(html).toContain("Not confirmed yet");
  });

  it("a tile with no source is not interactive: default cursor", () => {
    expect(buildAppHtml()).toMatch(/div\.ss-tile\{cursor:default\}/);
  });
});
