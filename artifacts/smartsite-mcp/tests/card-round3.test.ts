/* Round 3 (12-12 phone QA after #920): items 2, 4, 6 and 7. Fixtures are fakes. */
import { describe, expect, it } from "vitest";

import { answerFirstSingleHtml, OPEN_PROPERTY_LABEL } from "../src/card/answer-first-html.js";
import { parseToolResult } from "../src/card/panel-lib.js";
import { LISTED_TOOLS } from "../src/constants.js";
import { attachInlineCard } from "../src/inline-card.js";
import { SMARTSITE_INSTRUCTIONS, SMARTSITE_VOICE_LINE } from "../src/voice.js";
import { freeLookupAllowList } from "../src/free-lookup-allow-list.js";

const flat = {
  parcelNodeId: "48491:R000001",
  label: "100 EXAMPLE ST",
  url: "https://smartsite.cloud/p/48491:R000001",
  situs: "present",
  zoning: "present",
  landUse: "absent",
  flood: "present",
  drainage: "unread",
  envelope: "unread",
  values: { zoning: "R-1", flood: "Zone X" },
};

function modelFor(data: Record<string, unknown>) {
  return parseToolResult(JSON.stringify(attachInlineCard(data, "https://smartsite.cloud/c/abc")));
}

describe("item 6: a one-parcel result with no outline is the single card, not the Screening board", () => {
  it("a flat stub on the top level", () => {
    const m = modelFor(flat);
    expect(m.kind).toBe("parcel");
    expect(m.parcelNodeId).toBe("48491:R000001");
    expect(m.inlineCard?.layout).toBe("single");
    expect(m.stubRead).toBe(true);
  });
  it("a flat stub as the only member of parcels[]", () => {
    const m = modelFor({ parcels: [flat] });
    expect(m.kind).toBe("parcel");
    expect(m.inlineCard?.layout).toBe("single");
  });
  it("controls: two parcels stay a carousel/board, a notFound id keeps the board", () => {
    const two = modelFor({ parcels: [flat, { ...flat, parcelNodeId: "48491:R000002" }] });
    expect(two.kind).toBe("board");
    const three = modelFor({ parcels: [flat, { ...flat, parcelNodeId: "48491:R000002" }, { ...flat, parcelNodeId: "48491:R000003" }] });
    expect(three.inlineCard?.layout).toBe("carousel");
    const withMiss = modelFor({ parcels: [flat], notFound: ["48491:R000009"] });
    expect(withMiss.kind).toBe("board");
  });
  it("the single card has no board chrome", () => {
    const html = answerFirstSingleHtml(modelFor(flat));
    expect(html).toContain('data-layout="single"');
    expect(html).not.toMatch(/Open board|Screening board/);
  });
});

describe("item 2: actions are above the fold, right after the headline", () => {
  it("the actions row precedes the fact tiles and the headline precedes the actions", () => {
    const html = answerFirstSingleHtml(modelFor(flat));
    const head = html.indexOf('class="ss-headline"');
    const acts = html.indexOf('class="af-acts af-acts-top"');
    const tiles = html.indexOf('class="ss-tiles"');
    expect(head).toBeGreaterThanOrEqual(0);
    expect(acts).toBeGreaterThan(head);
    expect(tiles).toBeGreaterThan(acts);
    expect(html.match(/class="af-acts/g)?.length).toBe(1);
  });
  it("the Save / listing row still follows the body", () => {
    const html = answerFirstSingleHtml(modelFor(flat));
    expect(html.indexOf('data-parcel-actions="1"')).toBeGreaterThan(html.indexOf('class="ss-tiles"'));
  });
});

describe("item 4: the Open action says what it shows, with no dollar amount", () => {
  it("the stub's primary action says See zoning, flood & setbacks and carries no price or 'Full read'", () => {
    expect(OPEN_PROPERTY_LABEL).toBe("See zoning, flood & setbacks");
    const html = answerFirstSingleHtml(modelFor(flat));
    expect(html).toMatch(/data-act="open"[^>]*>See zoning, flood &amp; setbacks<\/button>/);
    expect(html).not.toMatch(/\$\d|Full read/);
    expect(html).not.toMatch(/data-act="listing"[^>]*class="btn primary"|class="btn primary" data-act="listing"/);
    expect(html).not.toMatch(/data-act="open"[^>]*>Open<\/button>/);
  });
});

describe("item 7: nothing invites the full read", () => {
  it("the free result carries no price or upgrade wording for the model", () => {
    const text = JSON.stringify(attachInlineCard(freeLookupAllowList({ ...flat, owner: "FAKE OWNER" }), null));
    expect(text).not.toMatch(/\$\s?1\b|full read|upgrade|unlock/i);
  });
  it("the server instructions and the voice line forbid the offer", () => {
    expect(SMARTSITE_INSTRUCTIONS).toMatch(/Never end a reply by offering/);
    expect(SMARTSITE_VOICE_LINE).toMatch(/Never offer, suggest or ask about the full read or any other read that uses credits/);
    expect(SMARTSITE_INSTRUCTIONS).toMatch(/When the user asks for the full read/);
  });
  it("find_parcel's description no longer tells the model to go on to get_smart_site by itself", () => {
    const fp = LISTED_TOOLS.find((t) => t.name === "find_parcel");
    expect(fp?.description).not.toMatch(/then call get_smart_site on the chosen id/);
    expect(fp?.description).toMatch(/Never offer or suggest the full read/);
  });
});
