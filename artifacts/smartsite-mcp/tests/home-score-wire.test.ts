/**
 * SS_HOME_SCORE on the wire: get_smart_site carries the Austin HOME score only with the switch on. Uses only modules
 * that predate the score, so the "switch on" cases fail by assertion without it. Made-up records only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { SERVER_NAME } from "../src/constants.js";
import { fullFacts } from "../src/property-card-v2/shape.js";
import { registerTools } from "../src/tools.js";

const mockCortexFetch = vi.fn();
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => ({ baseUrl: "http://cortex.test", serviceApiKey: "test-key" }),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));
vi.mock("../src/property-unlock.js", () => ({ hasPropertyUnlock: async () => false }));
vi.mock("../src/request-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/request-context.js")>();
  return {
    ...actual,
    requireAuthContext: () => ({ userId: "user-test-1", email: null, devRole: false, hostSession: { clientName: "vitest", uiCapable: true } }),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  mockCortexFetch.mockReset();
});

const typed = (id: string) => ({
  parcelNodeId: id,
  onRecord: { countyName: "Travis" },
  brief: { sections: [{ id: "zoning", disposition: "present", data: { district: "SF-3", jurisdictionKey: "austin-tx" } }], disclosure: [] },
  cityLimitsFact: { status: "incorporated", cityName: "Austin" },
  parcelAreaSqFtFact: { state: "present", sqFt: 8000 },
  draw: { label: "100 SAMPLE ST, AUSTIN, TX" },
});

const oneDoor = (id: string) => ({
  parcelNodeId: id,
  oneDoorMode: "on",
  facts: {
    cityLimits: { state: "value", value: "Austin" },
    zoningDistrict: { state: "value", value: "SF-3" },
    zoningJurisdictionKey: { state: "value", value: "austin-tx" },
    parcelAreaSqFt: { state: "value", value: 4000 },
  },
  brief: { sections: [], disclosure: [] },
});

type Out = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> };

async function read(body: unknown, parcelNodeId: string | string[]): Promise<Out> {
  mockCortexFetch.mockImplementation(async (_config: unknown, path: string) =>
    path.includes("research/brief") ? new Response(JSON.stringify(body), { status: 200 }) : new Response("{}", { status: 404 }),
  );
  const server = new McpServer({ name: SERVER_NAME, version: "0.0.1" });
  registerTools(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await server.connect(b);
  await client.connect(a);
  const out = (await client.callTool({ name: "get_smart_site", arguments: { parcelNodeId, depth: "node" } })) as Out;
  await client.close();
  await server.close();
  return out;
}

const words = (out: Out) => out.content.map((p) => p.text ?? "").join("\n");

describe("SS_HOME_SCORE on get_smart_site", () => {
  it("on: the full read carries the score, its headline and the check-with-the-city line", async () => {
    vi.stubEnv("SS_HOME_SCORE", "1");
    const out = await read(typed("48453:1"), "48453:1");
    const home = out.structuredContent!.homeScore as Record<string, unknown>;
    expect(home).toMatchObject({
      status: "on_record",
      units: 3,
      headline: "This lot could hold 3 homes",
      disclaimer: "Under Austin's HOME rules. Check with the City of Austin before you build.",
    });
    // The words survive the customer text filter on their way out.
    expect((home.reasons as string[]).length).toBe(3);
    expect((home.citations as unknown[]).length).toBeGreaterThan(0);
    expect(words(out)).toContain("This lot could hold 3 homes. Under Austin's HOME rules.");

    const group = fullFacts(out.structuredContent!).facts.find((g) => g.group === "Austin HOME")!;
    expect(group.rows.map((r) => r.value)).toContain("This lot could hold 3 homes");
    expect(group.rows.map((r) => r.value)).toContain(home.disclaimer);
  });

  it("on: a one-door record is read from its facts map", async () => {
    vi.stubEnv("SS_HOME_SCORE", "1");
    const out = await read(oneDoor("48453:2"), "48453:2");
    expect(out.structuredContent!.homeScore).toMatchObject({ units: 1, smallLot: { qualifies: true } });
  });

  it("on: each parcel of a list carries its own score", async () => {
    vi.stubEnv("SS_HOME_SCORE", "1");
    const out = await read({ parcels: [typed("48453:1"), oneDoor("48453:2")] }, ["48453:1", "48453:2"]);
    const body = JSON.parse(out.content[0]!.text!) as { parcels: Array<{ homeScore: { units: number } }> };
    expect(body.parcels.map((p) => p.homeScore.units)).toEqual([3, 1]);
  });

  it.each([undefined, "", "0", "false"])("off (%j): the result carries nothing of the score", async (flag) => {
    if (flag !== undefined) vi.stubEnv("SS_HOME_SCORE", flag);
    const out = await read(typed("48453:1"), "48453:1");
    expect(out.structuredContent).not.toHaveProperty("homeScore");
    expect(words(out)).not.toMatch(/HOME rules|homeScore/);
    expect(fullFacts(out.structuredContent!).facts.map((g) => g.group)).not.toContain("Austin HOME");
  });
});
