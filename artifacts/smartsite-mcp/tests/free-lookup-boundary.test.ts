/**
 * Free lookup boundary (Nick 12-12): find_parcel (2c) shows zoning, land use and flood values only.
 * Owner, market / land / improvement values and year built are the $1 get_smart_site read ONLY.
 *
 * Measured in phone QA after #918: with an operator account (devRole => "lookup paid") the find_parcel
 * map wire asked the brief route for NODE depth and merged the whole record into the tool result, so the
 * model read the owner, the values and the year built.
 *
 * FALSIFIER: on main, wireFindParcelForMap(..., canSeeOwner = true) POSTs depth "node" and the result
 * carries the planted owner / value / year-built strings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockCortexFetch = vi.fn();
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => ({ baseUrl: "http://cortex.test", serviceApiKey: "k" }),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));

const { wireFindParcelForMap } = await import("../src/map-tool-wire.js");
const { freeLookupAllowList } = await import("../src/free-lookup-allow-list.js");

const config = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
const ID = "48053:123456";
const findBody = JSON.stringify({
  hits: [{ parcelNodeId: ID, situsAddress: "100 TEST ST", countyFips: "48053", source: "parcel-situs" }],
});

const SECRETS = ["TEST OWNER LLC", "999 FAKE MAIL RD", "7654321", "1987", "yearBuilt", "ownerFact", "marketValue"];

/** What a wide (node-depth or operator) read returns: stub rails plus every gated field. */
function wideRecord(extra: Record<string, unknown> = {}) {
  return {
    parcelNodeId: ID,
    label: "100 TEST ST",
    url: "https://smartsite.cloud/p/48053:123456",
    situs: "present",
    zoning: "present",
    landUse: "present",
    flood: "present",
    drainage: "unread",
    envelope: "unknown",
    values: { zoning: "R-1", landUse: "Single family", flood: "Zone X", owner: "TEST OWNER LLC" },
    ownerFact: { state: "present", data: { ownerName: "TEST OWNER LLC", mailingAddress: "999 FAKE MAIL RD" } },
    valueHistoryFact: { entries: [{ taxYear: 2025, marketValue: 7654321, landValue: 7654321, improvementValue: 7654321 }] },
    structuralFact: { yearBuilt: 1987 },
    onRecord: { yearBuilt: 1987, owner: "TEST OWNER LLC" },
    brief: { sections: [{ id: "owner", data: { name: "TEST OWNER LLC" } }] },
    draw: {
      node: ID,
      kind: "parcel",
      label: "100 TEST ST",
      url: "https://smartsite.cloud/p/48053:123456",
      asOf: null,
      frame: { units: "ft", anchor: { lat: 30.7, lng: -98.2 } },
      ring: [[0, 0], [10, 0], [10, 10], [0, 10]],
      attrs: { owner: "TEST OWNER LLC", yearBuilt: 1987 },
      overlays: [{ id: "x", label: "TEST OWNER LLC" }],
      confidence: "seed",
    },
    ...extra,
  };
}

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  mockCortexFetch.mockReset();
  vi.stubEnv("SMARTSITE_MAP_WIRE", "1");
  mockCortexFetch.mockImplementation(async (_c: unknown, path: string) =>
    path.includes("/facets")
      ? respond({ placement: { source: "reader-parcel-geometry", queryPoint: { latitude: 30.7, longitude: -98.2 } } })
      : respond(wideRecord()),
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("find_parcel result carries no owner, value or year built", () => {
  it.each([true, false])("FALSIFIER: nothing gated anywhere in the JSON (operator/paid = %s)", async (paid) => {
    const text = await wireFindParcelForMap(config as never, "u_test", findBody, paid);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    const body = JSON.parse(text) as Record<string, any>;
    // Kept: identity, rails, the three values, the outline and the anchor.
    expect(body.label).toBe("100 TEST ST");
    expect(body.values).toEqual({ zoning: "R-1", landUse: "Single family", flood: "Zone X" });
    expect(body.draw.ring).toHaveLength(4);
    expect(body.draw.attrs).toEqual({});
    expect(body.draw.overlays).toEqual([]);
    expect(body.anchor).toBeDefined();
  });

  it("FALSIFIER: an operator account still reads the stub depth, never node", async () => {
    await wireFindParcelForMap(config as never, "u_test", findBody, true);
    const briefCall = mockCortexFetch.mock.calls.find((c) => String(c[1]).includes("/research/brief"))!;
    expect(JSON.parse((briefCall[2] as { body: string }).body).depth).toBe("stub");
  });

  it("a multi-hit result projects every row", async () => {
    mockCortexFetch.mockImplementation(async (_c: unknown, path: string) =>
      path.includes("/facets")
        ? respond({})
        : respond({ parcels: [wideRecord(), wideRecord({ parcelNodeId: "48053:2" })], notFound: [] }),
    );
    const two = JSON.stringify({ hits: [{ parcelNodeId: ID }, { parcelNodeId: "48053:2" }] });
    const text = await wireFindParcelForMap(config as never, "u_test", two, true);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect((JSON.parse(text) as { parcels: unknown[] }).parcels).toHaveLength(2);
  });
});

describe("freeLookupAllowList", () => {
  it("drops every field outside identity, rails, values, outline and anchor", () => {
    const out = freeLookupAllowList(wideRecord({ somethingNew: "TEST OWNER LLC" }));
    expect(Object.keys(out).sort()).toEqual(["drainage", "draw", "envelope", "flood", "label", "landUse", "parcelNodeId", "situs", "url", "values", "zoning"]);
    expect(JSON.stringify(out)).not.toContain("TEST OWNER LLC");
  });

  it("values keep only zoning, landUse and flood display strings", () => {
    const out = freeLookupAllowList({ parcelNodeId: ID, values: { zoning: "R-1", owner: "TEST OWNER LLC", flood: 5 } });
    expect(out.values).toEqual({ zoning: "R-1" });
  });
});

describe("the free card keeps Open (item 3 of the 12-12 retest)", () => {
  it("an operator's find_parcel reads as a stub, so the primary action is Open, not Expand map", async () => {
    const { attachInlineCard } = await import("../src/inline-card.js");
    const { parseToolResult } = await import("../src/card/panel-lib.js");
    const { answerFirstSingleHtml } = await import("../src/card/answer-first-html.js");
    const text = await wireFindParcelForMap(config as never, "u_test", findBody, true);
    const withCard = attachInlineCard(JSON.parse(text) as never, "https://smartsite.cloud/c/abc");
    const model = parseToolResult(JSON.stringify(withCard));
    expect(model.stubRead).toBe(true);
    const html = answerFirstSingleHtml(model);
    expect(html).toContain('data-act="open"');
    expect(html).not.toContain('data-act="expand"');
  });
});

describe("the Facts panel does not say the address twice (item 5)", () => {
  it("FALSIFIER: the answer under the address line no longer opens with the address", async () => {
    const { detailHtml, answerWithoutAddress } = await import("../src/card/detail-html.js");
    const model = {
      kind: "parcel",
      rows: [],
      overlays: [],
      label: "100 TEST ST",
      sections: [],
      inlineCard: {
        layout: "single",
        title: "100 TEST ST",
        answer: "100 TEST ST. Zoning: R-1. Flood: Zone X.",
        facts: [],
        expandUrl: null,
        shareUrl: null,
        items: [],
        moreCount: 0,
      },
    };
    const html = detailHtml(model as never, { groundOn: false, floodOn: false, envelopeOn: false, linesOn: true, sheet: "low" });
    expect(html.split("100 TEST ST").length - 1).toBe(1);
    expect(html).toContain("Zoning: R-1. Flood: Zone X.");
    expect(answerWithoutAddress("100 TEST ST.", "100 TEST ST")).toBe("");
    expect(answerWithoutAddress("Zoning: R-1.", "100 TEST ST")).toBe("Zoning: R-1.");
  });
});

describe("ChatGPT aerial: every host the ground loads is declared (item 2)", () => {
  it("each <img> tile host is in resource_domains, and the declared lists carry the tile origin", async () => {
    const { groundPlan, groundLayerHtml, GROUND_TILE_ORIGIN } = await import("../src/card/panel-lib.js");
    const { resourceCspDomains, probeCspDomains } = await import("../src/mcp-app.js");
    vi.stubEnv("MAPBOX_CARD_TOKEN", "pk.test");
    vi.stubEnv("PARCEL_TILES_ORIGIN", "https://tiles.example.test");
    const { parseToolResult } = await import("../src/card/panel-lib.js");
    const m = parseToolResult(JSON.stringify(freeLookupAllowList(wideRecord())));
    const out = groundPlan(m.ring, m.anchor ?? { lat: 30.75, lon: -98.23, precision: "frame", source: "draw.frame" }, m.anchorRead ?? { status: "ok", reason: null });
    expect(out.plan).toBeTruthy();
    const html = groundLayerHtml(out.plan!);
    const hosts = [...html.matchAll(/src="(https:\/\/[^/"]+)/g)].map((m) => m[1]);
    expect(hosts.length).toBeGreaterThan(0);
    const declared = resourceCspDomains();
    for (const host of new Set(hosts)) expect(declared).toContain(host);
    expect(declared).toContain(GROUND_TILE_ORIGIN);
    // Tile redirects are checked against img-src too.
    expect(declared).toContain("https://*.tiles.mapbox.com");
    // Connect list is the probe origins; the wildcard image host is not a connect target.
    expect(probeCspDomains()).not.toContain("https://*.tiles.mapbox.com");
  });
});

describe("the free card's land use matches the full read's words (item 6)", () => {
  it("FALSIFIER: land use present with no description reads Not on record, not a bare On record", async () => {
    const { composeInlineCard } = await import("../src/inline-card.js");
    const host = {
      ...wideRecord(),
      cardContract: "single-parcel",
      hits: [{ parcelNodeId: ID, situsAddress: "100 TEST ST", countyFips: "48053" }],
      ownerFact: undefined,
      valueHistoryFact: undefined,
      structuralFact: undefined,
      onRecord: undefined,
      brief: undefined,
      situs: "present",
      zoning: "present",
      landUse: "present",
      flood: "present",
      values: { zoning: "R-1", flood: "Mostly Zone X; 2% in a special flood hazard area (A, AE)" },
    };
    const card = composeInlineCard(host as never, null, () => null)!;
    const by = Object.fromEntries(card.facts.map((f) => [f.label, f.value]));
    expect(by["Land use"]).toBe("Not on record");
    expect(by.Zoning).toBe("R-1");
    expect(by.Flood).toBe("Mostly Zone X; 2% in a special flood hazard area (A, AE)");
  });
});
