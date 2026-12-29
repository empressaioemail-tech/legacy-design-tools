import { describe, expect, it, vi } from "vitest";

import type { PublicCard, PublicCardRead } from "../src/card-host/public-card.js";
import { byCounty, createList, lookUpMessage, lotWords, parseList, rowAddress, rowCity, summaryLine, thumbSvg } from "../src/card-v2/list.js";
import { lookupMessage } from "../src/card/panel-lib.js";
import {
  attachListCard,
  buildListCard,
  COUNTY_DOES_NOT_ZONE,
  floodWord,
  LIST_CONTRACT,
  LIST_READ_CAP,
  listSource,
  zoningWord,
} from "../src/property-card-v2/list.js";
import type { CardV2ListRow } from "../src/property-card-v2-contract.js";

const OUTLINE = { type: "Polygon" as const, coordinates: [[[-97.88, 29.98], [-97.879, 29.98], [-97.879, 29.981], [-97.88, 29.981], [-97.88, 29.98]]] };

function card(parcelId: string, over: Partial<PublicCard> = {}, flood: string | null = "Zone X"): PublicCard {
  return {
    parcelId,
    address: "214 GOFORTH RD, KYLE, TX 78640",
    county: "Hays",
    city: "KYLE",
    acres: 2.4,
    zoning: "R-1 Single family",
    floodZone: null,
    center: [-97.88, 29.98],
    outline: OUTLINE,
    facts: flood ? [{ group: "Facts on record", rows: [{ label: "Flood", value: flood, state: "ok" }] }] : [],
    summary: "",
    credits: [],
    canonicalUrl: "https://smartsite.cloud/x",
    ...over,
  };
}
const reader = (cards: Record<string, PublicCard>) =>
  vi.fn(async (id: string): Promise<PublicCardRead> => (cards[id] ? { ok: true, card: cards[id] } : { ok: false, reason: "unavailable" }));
const screen = (rows: unknown[]) => listSource("create_screen", { screen: { name: "Kyle lots", rows } }, false)!;
type Property = Extract<CardV2ListRow, { kind: "property" }>;

describe("row words", () => {
  it("says an unzoned county does not zone, and leaves a zoning value alone", () => {
    expect(zoningWord("No zoning (unincorporated)")).toBe(COUNTY_DOES_NOT_ZONE);
    expect(zoningWord("R-1 Single family")).toBe("R-1 Single family");
    expect(zoningWord(null)).toBeNull();
  });

  it("warns on a risky flood zone and says when it covers part of the lot", () => {
    expect(floodWord("Zone X")).toEqual({ text: "Zone X", warn: false });
    expect(floodWord("Zone AE")).toEqual({ text: "Zone AE", warn: true });
    expect(floodWord("Zone X FLOODWAY")?.warn).toBe(true);
    expect(floodWord("Mostly Zone X; 12% in a special flood hazard area (AE)")).toEqual({ text: "Zone AE, part of lot", warn: true });
    expect(floodWord(null)).toBeNull();
  });

  it("writes addresses, cities and lot sizes plainly", () => {
    expect(rowAddress({ address: "214 GOFORTH RD, KYLE, TX 78640", parcelId: "48209:1" })).toBe("214 Goforth Rd");
    expect(rowAddress({ address: ", TX, TX", parcelId: "48453:280238" })).toBe("Parcel 48453:280238");
    expect(rowCity({ city: "KYLE" })).toBe("Kyle, TX");
    expect(rowCity({ city: null })).toBe("TX");
    expect([lotWords(2.4), lotWords(1), lotWords(0.38)]).toEqual(["2.4 acres", "1.0 acre", "0.38 acre"]);
  });
});

describe("buildListCard", () => {
  it("fills a row from the free public card", async () => {
    const out = await buildListCard(screen([{ query: "214 Goforth", parcelNodeId: "48209:1" }]), reader({ "48209:1": card("48209:1") }));
    expect(out.title).toBe("Kyle lots");
    expect(out.rows[0]).toMatchObject({
      kind: "property",
      parcelId: "48209:1",
      county: "Hays",
      city: "KYLE",
      zoning: "R-1 Single family",
      flood: { text: "Zone X", warn: false },
      acres: 2.4,
    });
    expect((out.rows[0] as Property).outline?.type).toBe("Polygon");
  });

  const ALL = ["zoning", "flood", "lot"];
  it("marks a failed public read as not read", async () => {
    const out = await buildListCard(screen([{ parcelNodeId: "48209:2" }]), reader({}));
    expect((out.rows[0] as Property).unread).toEqual(ALL);
    const thrown = await buildListCard(screen([{ parcelNodeId: "48209:2" }]), async () => Promise.reject(new Error("down")));
    expect((thrown.rows[0] as Property).unread).toEqual(ALL);
  });

  it("marks rows past the cap as not read", async () => {
    const ids = Array.from({ length: LIST_READ_CAP + 2 }, (_, i) => `48209:${i + 1}`);
    const out = await buildListCard(screen(ids.map((parcelNodeId) => ({ parcelNodeId }))), reader(Object.fromEntries(ids.map((id) => [id, card(id)]))));
    const rows = out.rows as Property[];
    expect(rows[LIST_READ_CAP - 1]!.unread).toEqual([]);
    expect(rows.slice(LIST_READ_CAP).map((r) => [r.zoning, r.unread])).toEqual([[null, ALL], [null, ALL]]);
  });

  it("keeps the paid read's own not-read facts apart from absent ones", async () => {
    const full = { parcelNodeId: "48209:1", brief: { sections: [{ id: "zoning", disposition: "absent" }] } };
    const out = await buildListCard(listSource("compare_parcels", { parcels: [full] }, false)!, reader({}));
    expect((out.rows[0] as Property).unread).toEqual(["flood", "lot"]);
  });

  it("shows the words: not on record when read, not available yet when not", () => {
    const facts = (unread: string[]) => parseList({ listCard: { view: "list", rows: [{ kind: "property", parcelId: "48209:1", unread }] } })!;
    const drawn = (list: ReturnType<typeof facts>) => {
      const el = { innerHTML: "", addEventListener: () => {} } as unknown as HTMLElement;
      createList({ el, call: async () => null, sendMessage: async () => true, openLink: () => {}, show: () => {}, fit: () => {}, brand: "" }).set(list);
      return [...el.innerHTML.matchAll(/<dd class="ssl-none">([^<]+)<\/dd>/g)].map((m) => m[1]);
    };
    expect(drawn(facts([]))).toEqual(Array(3).fill("Not on record"));
    expect(drawn(facts(ALL))).toEqual(Array(3).fill("Not available yet"));
    // A host that hands the card only the result's text.
    expect(drawn(parseList({ screen: { rows: [{ parcelNodeId: "48209:1" }] } })!)).toEqual(Array(3).fill("Not available yet"));
  });

  it("says not on record for a fact a successful read does not hold", async () => {
    const out = await buildListCard(
      screen([{ parcelNodeId: "48209:1" }, { parcelNodeId: "48209:2" }]),
      reader({ "48209:1": card("48209:1", { zoning: null, acres: null, outline: null }, null) }),
    );
    expect(out.rows[0]).toMatchObject({ zoning: null, flood: null, acres: null, outline: null, unread: [] });
    expect(out.rows[1]).toMatchObject({ zoning: null, acres: null, county: "Hays", unread: ALL });
  });

  it("carries unzoned and partial flood words", async () => {
    const out = await buildListCard(
      screen([{ parcelNodeId: "48209:1" }]),
      reader({ "48209:1": card("48209:1", { zoning: "No zoning (unincorporated)" }, "Mostly Zone X; 8% in a special flood hazard area (AE)") }),
    );
    expect(out.rows[0]).toMatchObject({ zoning: COUNTY_DOES_NOT_ZONE, flood: { text: "Zone AE, part of lot", warn: true } });
  });

  it("keeps an address that was not found, and a match with candidates", async () => {
    const out = await buildListCard(
      screen([
        { query: "9 Nowhere Ln", resolution: "unresolved" },
        { query: "Main St", resolution: "ambiguous", candidates: [{ parcelNodeId: "48209:3", label: "1 MAIN ST" }] },
      ]),
      reader({}),
    );
    expect(out.rows).toEqual([
      { kind: "not_found", query: "9 Nowhere Ln" },
      { kind: "choose", query: "Main St", candidates: [{ parcelId: "48209:3", label: "1 MAIN ST" }] },
    ]);
  });

  it("reads no more than the cap, once per parcel", async () => {
    const read = reader({});
    const rows = Array.from({ length: LIST_READ_CAP + 5 }, (_, i) => ({ parcelNodeId: `48209:${i + 1}` }));
    const out = await buildListCard(screen([...rows, rows[0]]), read);
    expect(read).toHaveBeenCalledTimes(LIST_READ_CAP);
    expect(out.rows).toHaveLength(LIST_READ_CAP + 6);
  });

  it("does not hold the list for a slow read", async () => {
    const out = await buildListCard(screen([{ parcelNodeId: "48209:1" }]), () => new Promise<PublicCardRead>(() => {}), 10);
    expect(out.rows[0]).toMatchObject({ zoning: null, unread: ALL });
  });
});

describe("attachListCard", () => {
  it("adds the list beside what the tool returned and changes only the words about the card", async () => {
    const body = { cardContract: "parcel-set", cardContractText: "old words", screens: [{ id: "s1", name: "Kyle", rowCount: 2 }] };
    const out = await attachListCard(
      "list_screens",
      { content: [{ type: "text" as const, text: JSON.stringify(body) }, { type: "resource_link" as const, uri: "ui://old", name: "card" }] },
      "ui://new",
    );
    expect(JSON.parse((out.content[0] as { text: string }).text)).toEqual({ ...body, cardContractText: LIST_CONTRACT });
    expect((out.content[1] as { uri: string }).uri).toBe("ui://new");
    expect((out as { structuredContent: { listCard: unknown } }).structuredContent.listCard).toMatchObject({
      view: "list",
      lists: [{ screenId: "s1", name: "Kyle", count: 2 }],
    });
  });

  it("shows a credit notice and no rows", () => {
    const source = listSource("find_parcels", { status: "credit_required", message: "Add a card. https://smartsite.cloud/credits" }, true)!;
    expect(source.note?.message).toBe("Add a card.");
    expect(listSource("find_parcels", { error: "upstream" }, true)).toBeNull();
  });
});

describe("the card side", () => {
  const rows: CardV2ListRow[] = [
    { kind: "property", parcelId: "a", address: null, city: null, county: "Hays", zoning: null, flood: null, acres: null, outline: null, unread: [] },
    { kind: "property", parcelId: "b", address: null, city: null, county: "Travis", zoning: null, flood: null, acres: null, outline: null, unread: [] },
    { kind: "property", parcelId: "c", address: null, city: null, county: "HAYS COUNTY", zoning: null, flood: null, acres: null, outline: null, unread: [] },
    { kind: "not_found", query: "9 Nowhere Ln" },
  ];

  it("counts and groups by county", () => {
    expect(summaryLine(rows)).toBe("4 properties · 3 found · 1 needs a better address");
    expect(summaryLine([])).toBe("No properties yet");
    expect(byCounty(rows).map(([name, r]) => [name, r.length])).toEqual([["Hays County", 2], ["Travis County", 1]]);
  });

  it("looks an address up with the words the list already used", () => {
    expect(lookUpMessage("12 Oak")).toBe(lookupMessage("12 Oak"));
  });

  it("draws the lot, or says it has no picture of it", () => {
    expect(thumbSvg(OUTLINE, "https://tiles.test.invalid/{z}/{x}/{y}.png", "1 Main")).toContain("<polygon");
    expect(thumbSvg(null, "", "1 Main")).toContain("No map of the lot at 1 Main");
  });

  it("reads structuredContent, and falls back to the text's rows", () => {
    expect(parseList({ v: 2 })).toBeNull();
    expect(parseList({ screen: { rows: [{ parcelNodeId: "48209:1", resolution: "resolved" }] } })?.rows[0]).toMatchObject({ zoning: null });
    expect(parseList({ listCard: { view: "list", title: "T", rows: [{ kind: "not_found", query: "x" }] } })?.rows).toHaveLength(1);
  });
});
