/** "Place a house": the sample houses a host with no AI gets on the card, placed by the real tool under a web assertion, free. Synthetic only. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const charges = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../src/credits.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/credits.js")>()),
  beginToolCharge: async (input: { tool: string }) => {
    charges.calls.push(input.tool);
    return { ok: true, charge: { refs: [], lookupPaid: false, paidParcels: [] } };
  },
  settleToolCharge: async () => undefined,
}));

import { buildSmartsiteMcpServer } from "../src/app.js";
import { parseProperty } from "../src/card-v2/contract.js";
import { houseArgs, housesBody, SAMPLE_HOUSES, storiesOf } from "../src/card-v2/houses.js";
import { checkState, parsePlanView, planState } from "../src/card-v2/plan.js";
import { frameToLngLat } from "../src/placed-building.js";
import { runWithAuth, type SmartsiteAuthContext } from "../src/request-context.js";
import { webAssertionAllows } from "../src/web-assertion.js";

const PARCEL = "48021:90001";
const ANCHOR = { lat: 30.11, lon: -97.32 };
const rect = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const ll = (r: Array<[number, number]>) => frameToLngLat(ANCHOR, r);

const lookup = {
  hits: [{ parcelNodeId: PARCEL, situsAddress: "100 EXAMPLE ST, BASTROP, TX" }],
  parcelNodeId: PARCEL,
  anchor: ANCHOR,
  draw: { node: PARCEL, frame: { units: "ft", origin: "centroid", anchor: ANCHOR }, ring: rect(-60, -110, 60, 110), overlays: [] },
};
const house = [{ id: "primary", ring: ll(rect(-22, -75, 22, -30)) }];
const context = (buildings: unknown[]) => ({
  schema: "plan-context/1",
  parcelNodeId: PARCEL,
  lot: ll(rect(-60, -110, 60, 110)),
  envelope: { state: "setbacks", ring: ll(rect(-52, -85, 52, 100)) },
  frontEdges: [ll([[-60, -110], [60, -110]])],
  buildings,
  buildingsState: buildings.length ? "present" : "none",
  propertySaved: false,
  savedPlan: null,
});

const web: SmartsiteAuthContext = { userId: "u1", email: null, devRole: false, authVia: "web-assertion", hostSession: { clientName: "smartsite-web", uiCapable: true } };

function stub(buildings: unknown[]) {
  vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
  vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
  vi.stubEnv("SERVICE_API_KEY", "k");
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("research/plan-context")) return Response.json(context(buildings));
    if ((init?.method ?? "GET") !== "GET") writes.push(u.pathname);
    if (u.pathname.endsWith("situs-search")) return Response.json(lookup);
    return new Response("{}", { status: 404 });
  });
  return writes;
}

async function place(args: Record<string, unknown>, auth: SmartsiteAuthContext = web) {
  return runWithAuth(auth, async () => {
    const server = buildSmartsiteMcpServer();
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const out = await client.callTool({ name: "place_my_plan", arguments: args });
    return out.structuredContent as Record<string, unknown>;
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  charges.calls.length = 0;
});

describe("web assertion and charge", () => {
  it("allows place_my_plan", () => {
    expect(webAssertionAllows({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "place_my_plan" } })).toBe(true);
  });

  it("is not charged on the web, writes nothing, and an AI host is charged as before", async () => {
    const writes = stub(house);
    await place(houseArgs(PARCEL, SAMPLE_HOUSES[0]!));
    expect(charges.calls).toEqual([]);
    expect(writes).toEqual([]);
    await place(houseArgs(PARCEL, SAMPLE_HOUSES[0]!), { userId: "u1", email: null, devRole: false, hostSession: { clientName: "claude-ai", uiCapable: true } });
    expect(charges.calls).toEqual(["place_my_plan"]);
  });
});

describe("sample houses on a lot", () => {
  it("has the five sizes", () => {
    expect(SAMPLE_HOUSES.map((h) => [h.label, h.widthFt * h.depthFt * h.stories])).toEqual([
      ["ADU, 1,000 sq ft", 1024],
      ["Cottage, 1,400 sq ft", 1400],
      ["Home, 1,800 sq ft", 1800],
      ["Home, 2,400 sq ft", 2400],
      ["Two-story home, 3,200 sq ft", 3200],
    ]);
    expect(storiesOf("Two-story home, 3,200 sq ft")).toBe(2);
    expect(storiesOf("Your building")).toBe(1);
  });

  it("falsifier: the ADU lands behind the existing house and fits", async () => {
    stub(house);
    const sc = await place(houseArgs(PARCEL, SAMPLE_HOUSES[0]!));
    const state = planState(parsePlanView(sc.plan)!)!;
    expect(state.plan.label).toBe("ADU, 1,000 sq ft");
    // behind: its front edge is past the back of the house (north of -30 ft)
    expect(state.spot.northFt - 16).toBeGreaterThanOrEqual(-30);
    expect(checkState(state).fits).toBe(true);
  });

  it("every house can be placed on a bare lot", async () => {
    for (const h of SAMPLE_HOUSES) {
      stub([]);
      const sc = await place(houseArgs(PARCEL, h));
      const state = planState(parsePlanView(sc.plan)!)!;
      expect(state.plan).toMatchObject({ label: h.label, widthFt: h.widthFt, depthFt: h.depthFt });
      expect(checkState(state).fits, h.label).toBe(true);
    }
  });
});

describe("the sheet", () => {
  it("lists one button per house, with no amounts", () => {
    const html = housesBody(null, null);
    expect(html.match(/data-act="house-pick"/g)).toHaveLength(5);
    expect(html).not.toMatch(/\$|credit|price|agent/i);
    expect(html).not.toContain("disabled");
  });

  it("says which is being placed, and shows why one could not be", () => {
    expect(housesBody(1, null).match(/ disabled/g)).toHaveLength(5);
    expect(housesBody(1, null)).toContain("Placing…");
    expect(housesBody(null, "Not on record <yet>")).toContain('role="alert">Not on record &#60;yet&#62;');
  });

  it("is offered only where the host says it has no AI", () => {
    const base = { v: 2, parcel: { id: PARCEL } };
    expect(parseProperty(base)!.noAi).toBe(false);
    expect(parseProperty({ ...base, ai: "none" })!.noAi).toBe(true);
    const app = readFileSync(new URL("../src/card-v2/app.ts", import.meta.url), "utf8");
    expect(app).toContain("return hostNoAi && m.account.signedIn");
    const host = readFileSync(new URL("../src/card-v2/host.ts", import.meta.url), "utf8");
    expect(host).toContain('if (c.ai === "none") events.noAi();');
  });
});
