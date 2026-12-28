import { describe, expect, it, vi } from "vitest";

import { proposedBuildingFrom } from "../src/card/panel-lib.js";
import { planBlockHtml } from "../src/card/answer-first-html.js";
import { B1 } from "../src/naevus-b1.js";
import { executePlaceMyPlan, pickPlanFile, PLAN_FIT_NOT_ALLOWED, readPlacedBuilding, type PlaceMyPlanArgs } from "../src/place-my-plan.js";
import { parseRecord, PLACED_BUILDING_FILE } from "../src/placed-building.js";
import { readPaidDraw, within } from "../src/plan-fit.js";
import { checkFootprint, feetInches, type Footprint } from "../src/plan-footprint.js";
import { checkProposedBuilding } from "../src/proposed-building-input.js";

/* Synthetic only. */
const PARCEL = "48485:102346";
const ANCHOR = { lat: 33.9, lon: -98.5 };
const rect = (w: number, d: number): Array<[number, number]> => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
const card = (w: number, d: number) => ({
  parcelNodeId: PARCEL,
  cardContract: "single-parcel",
  draw: { node: PARCEL, frame: { units: "ft", origin: "centroid", anchor: ANCHOR }, ring: rect(w, d), overlays: [] },
});
/** The full read's draw, as an account that has paid for the lookup gets it. */
const paid = (w: number, d: number, extra: Record<string, unknown>[] = []) => ({
  frame: { origin: "centroid", anchor: { lat: ANCHOR.lat, lng: ANCHOR.lon } },
  overlays: [{ id: "envelope", state: "present", envelopeBasis: "setbacks", geom: [...rect(w, d), rect(w, d)[0]] }, ...extra],
});
const ROOMY = { card: card(100, 140), draw: paid(80, 100) };
const NARROW = { card: card(35, 120), draw: paid(25, 80) };

const COTTAGE: Footprint = {
  widthFt: 32,
  depthFt: 28,
  attachments: [
    { label: "front porch", widthFt: 12.667, depthFt: 6, side: "front" },
    { label: "rear patio", widthFt: 14.583, depthFt: 6, side: "back" },
  ],
  source: "image",
};

function fakeB1(rooms: Array<Record<string, unknown>>) {
  const added: string[] = [];
  const calls: string[] = [];
  const bytes: Record<string, string> = {};
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("https://bytes.example/")) return new Response(bytes[url.slice("https://bytes.example/".length)] ?? "");
    const path = url.replace("https://naevus.example", "").split("?")[0]!;
    if (path === "/v1/end-users") return json(200, { id: "eu_" + "a".repeat(32) });
    if (path === "/v1/rooms") return json(200, { rooms: rooms.map((r) => ({ name: "Room", role: "owner", archived: false, ...r })) });
    if (/\/files$/.test(path)) {
      if (init?.method !== "POST") return json(200, { files: added.length ? [{ id: "pb", name: PLACED_BUILDING_FILE }] : [] });
      added.push(new TextDecoder().decode(init.body as Uint8Array));
      bytes.pb = added.at(-1)!;
      return json(201, { id: "pb" });
    }
    if (/download-links$/.test(path)) return json(201, { url: "https://bytes.example/pb" });
    return json(404, {});
  }) as typeof fetch;
  return { b1: new B1({ baseUrl: "https://naevus.example", appKey: "nvs_app_test" }, { fetchImpl, newKey: () => "k" }), added, calls };
}
const ROOM = { id: "room_1", client_ref: `ss1;p=${PARCEL}` };

const run = async (args: Partial<PlaceMyPlanArgs>, lot: { card: unknown; draw: Record<string, unknown> | null }, b1: B1 | null = null) => {
  const r = await executePlaceMyPlan(
    { parcelNodeId: PARCEL, ...args },
    { b1, userId: "u_test", parcelCard: async () => JSON.stringify(lot.card), paidDraw: async () => lot.draw, now: () => new Date(0) },
  );
  return JSON.parse((r.content[0] as { text: string }).text) as Record<string, any>;
};

describe("footprint by dimensions", () => {
  it("show: no file and no room needed; the outline and each attachment come back in feet and inches", async () => {
    const f = fakeB1([ROOM]);
    const b = await run({ footprint: COTTAGE }, ROOMY, f.b1);
    expect(b.proposedBuilding).toMatchObject({ status: "to_confirm", format: "dimensions", widthFt: 32, depthFt: 28, areaSqFt: 896, sizeText: `32'-0" × 28'-0"` });
    expect(b.proposedBuilding.attachments.map((a: { label: string }) => a.label)).toEqual([`front porch 12'-8" × 6'-0"`, `rear patio 14'-7" × 6'-0"`]);
    expect(b.answerGuidance).toMatch(/until they say yes/);
    expect(b.planFitNote).toBe(PLAN_FIT_NOT_ALLOWED);
    expect(f.calls).toHaveLength(0);
    const html = planBlockHtml(proposedBuildingFrom({ ...b.proposedBuilding, fitWords: b.fit.words })!);
    expect(html).toContain("From your dimensions");
    expect(html).toContain("front porch 12");
    expect(html).toContain("It fits inside");
    expect(html).toContain('data-act="place-plan"');
  });

  it("place on a roomy lot fits, and keeps a dimensions record that move and with_building read", async () => {
    const f = fakeB1([ROOM]);
    const b = await run({ footprint: COTTAGE, action: "place" }, ROOMY, f.b1);
    expect(b.fit).toMatchObject({ fits: true, checkedAgainst: "setbacks", outside: [] });
    expect(b.placed).toBe(true);
    const stored = parseRecord(f.added[0]!, PARCEL)!;
    expect(stored.source).toMatchObject({ format: "dimensions", widthFt: 32, depthFt: 28, from: "image", attachments: COTTAGE.attachments });
    const moved = await run({ action: "move", eastFt: 60 }, ROOMY, f.b1);
    expect(moved.fit.fits).toBe(false);
    expect(moved.proposedBuilding.attachments).toHaveLength(2);
    const read = await readPlacedBuilding(f.b1, "u_test", PARCEL);
    const rec = read.ok ? read.record! : null;
    expect(rec?.source).toMatchObject({ format: "dimensions" });
    expect(checkProposedBuilding({ ring: rec!.ringLngLat, label: rec!.label }).ok).toBe(true);
  });

  it("place on a narrow infill lot does not fit and names what crosses", async () => {
    const b = await run({ footprint: COTTAGE, action: "place" }, NARROW, fakeB1([ROOM]).b1);
    expect(b.fit).toMatchObject({ fits: false, outside: ["building"] });
    expect(b.fit.words).toContain("does not fit");
    expect(b.planFitNote).toBe(PLAN_FIT_NOT_ALLOWED);
  });

  it("without the paid read it checks the lot lines and says setbacks were not checked", async () => {
    const b = await run({ footprint: COTTAGE }, { card: ROOMY.card, draw: null });
    expect(b.fit).toMatchObject({ fits: true, checkedAgainst: "lot_lines" });
    expect(b.fit.words).toContain("Setbacks were not checked.");
  });

  it("says when the record shows flood hazard on the lot", async () => {
    const b = await run({ footprint: COTTAGE }, { card: ROOMY.card, draw: paid(80, 100, [{ id: "flood", sfha: true, label: "Zone AE" }]) });
    expect(b.fit.words).toContain("flood hazard on this lot (Zone AE)");
  });

  it("no room, or rooms off: the placement and fit come back, not kept", async () => {
    for (const b1 of [null, fakeB1([]).b1]) {
      const b = await run({ footprint: COTTAGE, action: "place" }, ROOMY, b1);
      expect(b.fit.fits).toBe(true);
      expect(b).toMatchObject({ placed: false, kept: false, notKeptReason: "This placement was not kept, because the lot has no Smart Site room." });
      expect(planBlockHtml(proposedBuildingFrom(b.proposedBuilding)!)).not.toContain("data-act=");
    }
  });

  it("refuses a bad size, a mismatched or crossing outline and a bad attachment in plain words", async () => {
    const bad = async (footprint: Footprint) => (await run({ footprint }, ROOMY)).reason;
    expect(await bad({ widthFt: 0, depthFt: 28 })).toBe("plan_footprint_size");
    expect(await bad({ widthFt: 32, depthFt: -1 })).toBe("plan_footprint_size");
    expect(await bad({ widthFt: 32, depthFt: 28, outline: [[0, 0], [20, 0], [20, 28], [0, 28]] })).toBe("plan_footprint_outline_size");
    expect(await bad({ widthFt: 32, depthFt: 28, outline: [[0, 0], [32, 28], [32, 0], [0, 28]] })).toBe("plan_footprint_outline");
    expect(await bad({ widthFt: 32, depthFt: 28, attachments: [{ label: "porch", widthFt: 0, depthFt: 6, side: "front" }] })).toBe("plan_footprint_attachment");
    expect(checkFootprint({ widthFt: 32, depthFt: 28, outline: [[0, 0], [32, 0], [32, 28], [16, 28], [16, 14], [0, 14]] }).ok).toBe(true);
  });

  it("feet and inches, and a notched area is not mistaken for open ground", () => {
    expect([feetInches(12.667), feetInches(14.583), feetInches(5.999)]).toEqual([`12'-8"`, `14'-7"`, `6'-0"`]);
    const notched: Array<[number, number]> = [[0, 0], [10, 0], [10, 10], [6, 10], [6, 4], [4, 4], [4, 10], [0, 10]];
    expect(within([[1, 1], [9, 1], [9, 3], [1, 3]], notched)).toBe(true);
    expect(within([[1, 5], [9, 5], [9, 8], [1, 8]], notched)).toBe(false);
  });

  it("image or PDF only in the room: ask for the image or the dimensions", () => {
    for (const name of ["plan.png", "plan.JPG", "plan.webp", "plan.pdf"]) {
      const r = pickPlanFile([{ id: "f", name } as never], undefined);
      expect(!r.ok && JSON.parse((r.result.content[0] as { text: string }).text).message).toContain("Share the plan image in this chat");
    }
  });
});

describe("ideas", () => {
  const ideas = [
    { label: "Pinterest #1 wide ranch", widthFt: 60, depthFt: 30 },
    { label: "Pinterest #2 narrow cottage", widthFt: 22, depthFt: 40 },
    { label: "Pinterest #3 modern farmhouse", widthFt: 32, depthFt: 29 },
  ];

  it("three on the narrow lot: the one that fits is first, the others say why; nothing is read from rooms or saved", async () => {
    const f = fakeB1([ROOM]);
    const b = await run({ ideas }, NARROW, f.b1);
    const got = b.planIdeas.ideas;
    expect(got.map((i: { fits: boolean }) => i.fits)).toEqual([true, false, false]);
    expect(got[0].label).toBe("Pinterest #2 narrow cottage");
    expect(got[1].reason).toBe("too wide by 5 ft for the buildable area");
    expect(got[2].reason).toBe("too wide by 4 ft for the buildable area");
    expect(b.planFitNote).toBe(PLAN_FIT_NOT_ALLOWED);
    expect(JSON.stringify(b).split(PLAN_FIT_NOT_ALLOWED)).toHaveLength(2);
    expect(b.proposedBuilding).toBeUndefined();
    expect(JSON.stringify(b)).not.toMatch(/\$|credit/i);
    expect(f.calls).toHaveLength(0);
    // the picked one, shown with the spot the list gave, still fits
    const { eastFt, northFt, turnDeg } = got[0];
    expect((await run({ footprint: ideas[1], eastFt, northFt, turnDeg }, NARROW)).fit.fits).toBe(true);
  });

  it("an unreadable size is reported on its own; a list is never placed; at most 20", async () => {
    const b = await run({ ideas: [{ label: "blurry", widthFt: 0, depthFt: 0 }, ideas[1]!] }, NARROW);
    expect(b.planIdeas.ideas.map((i: { fits: boolean | null }) => i.fits)).toEqual([true, null]);
    expect((await run({ ideas, action: "place" }, NARROW)).reason).toBe("plan_ideas_show_only");
    expect((await run({ ideas: Array(21).fill(ideas[0]) }, NARROW)).reason).toBe("plan_ideas_count");
  });
});

describe("paid draw for the fit check", () => {
  const config = { baseUrl: "https://cortex.test", serviceApiKey: "k" } as never;
  const NOW = Date.parse("2026-12-28T00:00:00Z");
  const spend = (o: Record<string, unknown> = {}) => ({ kind: "spend", action: "lookup", parcelNodeId: PARCEL, at: "2026-12-20T00:00:00Z", ...o });
  const read = async (entries: unknown[]) => {
    const fetchImpl = vi.fn(async (_c: unknown, path: string) => new Response(JSON.stringify(path.endsWith("/activity") ? { entries } : { draw: { overlays: [] } })));
    const draw = await readPaidDraw(config, { userId: "u_test", devRole: false }, PARCEL, { fetchImpl: fetchImpl as never, now: () => NOW });
    return { draw, paths: fetchImpl.mock.calls.map((c) => c[1]) };
  };

  it("never calls the brief (which charges) unless the lookup is already paid", async () => {
    for (const entries of [[], [spend({ parcelNodeId: "48485:9" })], [spend({ at: "2026-11-01T00:00:00Z" })], [spend({ action: "ai_action" })], [spend(), spend({ kind: "reversal" })]]) {
      const r = await read(entries);
      expect(r.draw).toBeNull();
      expect(r.paths.some((p) => p.endsWith("/brief"))).toBe(false);
    }
    const ok = await read([spend()]);
    expect(ok.draw).toEqual({ overlays: [] });
    expect(ok.paths.at(-1)).toMatch(/research\/brief$/);
  });
});
