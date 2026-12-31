/** place_my_plan on the one property card: the real tool, the free setbacks read, no paid read and no charge. Synthetic only. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { buildSmartsiteMcpServer } from "../src/app.js";
import { parseProperty } from "../src/card-v2/contract.js";
import { frameToLngLat } from "../src/placed-building.js";
import { PROPERTY_CARD_V2_URI } from "../src/property-card-v2/resource.js";
import { runWithAuth } from "../src/request-context.js";

const PARCEL = "48021:90001";
const ANCHOR = { lat: 30.11, lon: -97.32 };
const rect = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const ll = (r: Array<[number, number]>) => frameToLngLat(ANCHOR, r);

const lookup = {
  hits: [{ parcelNodeId: PARCEL, situsAddress: "100 EXAMPLE ST, BASTROP, TX" }],
  parcelNodeId: PARCEL,
  anchor: ANCHOR,
  draw: { node: PARCEL, frame: { units: "ft", origin: "centroid", anchor: ANCHOR }, ring: rect(-50, -100, 50, 100), overlays: [] },
};
const planContext = {
  schema: "plan-context/1",
  parcelNodeId: PARCEL,
  lot: ll(rect(-50, -100, 50, 100)),
  envelope: { state: "setbacks", ring: ll(rect(-42.5, -75, 42.5, 90)) },
  frontEdges: [ll([[-50, -100], [50, -100]])],
  buildings: [{ id: "primary", ring: ll(rect(-20, -60, 22, -10)) }],
  buildingsState: "present",
  propertySaved: false,
  savedPlan: null,
};
const FOOTPRINT = { widthFt: 32, depthFt: 28, attachments: [{ label: "front porch", widthFt: 12.667, depthFt: 6, side: "front" }] };

function stub(context: unknown = planContext) {
  const calls: Array<{ path: string; method: string; body: string }> = [];
  vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
  vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
  vi.stubEnv("SERVICE_API_KEY", "k");
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname, method: init?.method ?? "GET", body: String(init?.body ?? "") });
    if (u.pathname.endsWith("situs-search")) return Response.json(lookup);
    if (u.pathname.endsWith("research/plan-context")) return context ? Response.json(context) : new Response("{}", { status: 503 });
    if (u.pathname.endsWith("/save")) return Response.json({ parcelNodeId: PARCEL, status: "New" });
    return new Response("{}", { status: 404 });
  });
  return calls;
}

async function call(name: string, args: Record<string, unknown>) {
  return runWithAuth({ userId: "u1", email: null, devRole: false, hostSession: { clientName: "claude-ai", uiCapable: true } }, async () => {
    const server = buildSmartsiteMcpServer();
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const tools = (await client.listTools()).tools;
    const out = await client.callTool({ name, arguments: args });
    return { tools, out, text: (out.content as Array<{ text: string }>)[0]!.text, sc: out.structuredContent as Record<string, any> };
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("place_my_plan on the property card", () => {
  it("falsifier: setbacks are used without a paid read, nothing is charged, and the card gets the plan behind the house", async () => {
    const calls = stub();
    const r = await call("place_my_plan", { parcelNodeId: PARCEL, footprint: FOOTPRINT });
    expect(r.tools.find((t) => t.name === "place_my_plan")!._meta).toMatchObject({ "openai/outputTemplate": PROPERTY_CARD_V2_URI });
    const model = JSON.parse(r.text) as Record<string, any>;
    expect(model.fit).toMatchObject({ fits: true, checkedAgainst: "setbacks" });
    expect(model.fit.words).toContain("Easements were not checked.");
    expect(model.spot.northFt).toBeGreaterThan(-10);
    expect(model).not.toHaveProperty("draw");
    const card = parseProperty(r.sc)!;
    expect(card.plan).toMatchObject({ status: "to_confirm", parcelId: PARCEL, kept: false, site: { basis: "setbacks" } });
    expect(card.plan!.site.buildings).toHaveLength(1);
    // neither a paid read nor a charge: the only writes-shaped calls are the free plan-context read
    expect(calls.filter((c) => c.method !== "GET").map((c) => c.path)).toEqual(["/api/property-explorer/v1/research/plan-context"]);
    expect(calls.some((c) => /research\/(brief|site-facts)/.test(c.path))).toBe(false);
  });

  it("falsifier: not kept is an offer to save, and nothing anywhere speaks of a room", async () => {
    for (const context of [planContext, null]) {
      stub(context);
      const r = await call("place_my_plan", { parcelNodeId: PARCEL, footprint: FOOTPRINT, action: "place" });
      expect(r.text).toContain("Save this property to keep the plan here.");
      expect(r.text + JSON.stringify(r.sc.plan)).not.toMatch(/Not kept|Smart Site room|has no .*room/i);
    }
  });

  it("save_property keeps the placement; the card's Save does the same", async () => {
    const calls = stub();
    const placed = await call("place_my_plan", { parcelNodeId: PARCEL, footprint: FOOTPRINT, action: "place" });
    const keepPlan = (JSON.parse(placed.text) as { keepPlan: Record<string, unknown> }).keepPlan;
    await call("save_property", { parcelNodeId: PARCEL, plan: keepPlan });
    const card = await call("keep_plan", { parcelId: PARCEL, plan: keepPlan });
    expect(card.sc).toMatchObject({ kept: true });
    const saves = calls.filter((c) => c.path.endsWith("/save")).map((c) => JSON.parse(c.body) as { planPlacement: Record<string, unknown> });
    expect(saves).toHaveLength(2);
    for (const s of saves) expect(s.planPlacement).toMatchObject({ widthFt: 32, eastFt: (keepPlan as any).eastFt, turnDeg: 0 });
  });

  it("an already saved property keeps a placed plan at once, and shows it again later", async () => {
    const calls = stub({ ...planContext, propertySaved: true });
    const r = await call("place_my_plan", { parcelNodeId: PARCEL, footprint: FOOTPRINT, action: "place" });
    expect(JSON.parse(r.text)).toMatchObject({ kept: true, placed: true });
    const sent = JSON.parse(calls.find((c) => c.path.endsWith("/save"))!.body) as { planPlacement: Record<string, unknown> };
    stub({ ...planContext, propertySaved: true, savedPlan: sent.planPlacement });
    const again = await call("place_my_plan", { parcelNodeId: PARCEL });
    expect(JSON.parse(again.text)).toMatchObject({ kept: true, proposedBuilding: { status: "placed", widthFt: 32 } });
  });
});

describe("what the answer carries (QA 2026-12-29)", () => {
  const two = {
    ...planContext,
    buildings: [...planContext.buildings, { id: "accessory-1", ring: ll(rect(25, 40, 45, 60)) }],
    buildingsSource: "building-footprint-writer",
    buildingsVintage: "2025",
    easements: { state: "unknown", count: 0 },
    pipeline: { state: "none", nearestFt: null, searchFt: 500 },
    setbacks: { frontFt: 25, sideFt: 7.5, rearFt: 10, streetSideFt: null },
  };

  it("falsifier: outlines, count, distances, ranked spots and the four checks come back with no paid read", async () => {
    const calls = stub(two);
    const r = await call("place_my_plan", { parcelNodeId: PARCEL, footprint: FOOTPRINT, intent: "behind the house" });
    const model = JSON.parse(r.text) as Record<string, any>;
    expect(model.buildingCount).toBe(2);
    expect(model.existingBuildings).toHaveLength(2);
    expect(model.existingBuildings[0].ringFt).toHaveLength(4);
    expect(model.existingBuildings[0].distanceFt).toBeGreaterThanOrEqual(5);
    expect(model.nearestBuildingFt).toBeGreaterThanOrEqual(5);
    expect(model.nearestLotLineFt).toBeGreaterThanOrEqual(0);
    expect(model.candidates[0]).toMatchObject({ rank: 1, eastFt: model.spot.eastFt, northFt: model.spot.northFt });
    expect(model.buildingsFrom).toEqual({ source: "building-footprint-writer", vintage: "2025" });
    expect(model.fit.checks.map((c: any) => c.name)).toEqual(["setbacks", "easements", "pipeline", "slope"]);
    expect(model.fit.words).toContain("Setbacks checked: front 25 ft, side 7.5 ft, rear 10 ft.");
    expect(model.fit.words).toContain("Pipeline checked: no recorded pipeline within 500 ft of the lot.");
    expect(model.fit.words).toContain("Slope was not checked.");
    expect(model.fit.words).toContain("clear of the existing buildings");
    expect(parseProperty(r.sc)!.plan!.candidates!.length).toBe(model.candidates.length);
    expect(calls.some((c) => /research\/(brief|site-facts)/.test(c.path))).toBe(false);
  });
});

describe("where the street side came from", () => {
  const NOTE = "The street side is taken from the road map; no front is on record for this lot.";
  const asked = [
    { footprint: FOOTPRINT },
    { footprint: FOOTPRINT, action: "place" },
    { footprint: FOOTPRINT, turnDeg: 90 },
    { ideas: [{ label: "cabin", widthFt: 20, depthFt: 24 }] },
  ];
  const notesOf = (text: string): string[] => {
    const m = JSON.parse(text) as Record<string, any>;
    return (m.proposedBuilding ?? m.planIdeas).notes ?? [];
  };

  it("falsifier: a front read from the road map is said so, on every answer", async () => {
    for (const args of asked) {
      stub({ ...planContext, frontEdgesSource: "osm_road" });
      const r = await call("place_my_plan", { parcelNodeId: PARCEL, ...args });
      expect(notesOf(r.text)).toEqual([NOTE]);
    }
  });

  it("a front on record, no front, or a cortex that does not say, carries no such note", async () => {
    for (const context of [
      { ...planContext, frontEdgesSource: "record" },
      { ...planContext, frontEdges: [], frontEdgesSource: "osm_road" },
      planContext,
    ]) {
      for (const args of asked) {
        stub(context);
        const r = await call("place_my_plan", { parcelNodeId: PARCEL, ...args });
        expect(r.text).not.toContain("road map");
      }
    }
  });
});
