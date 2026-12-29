/**
 * QA 12-29 (v2test) items 6, 8, 10 and 12.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { buildSmartsiteMcpServer } from "../src/app.js";
import type { SmartsiteAuthContext } from "../src/request-context.js";
import { shapeSmartSiteNodeResult } from "../src/tools.js";

const mockCortexFetch = vi.fn();
vi.mock("../src/cortex-client.js", () => ({
  loadCortexClientConfig: () => ({ baseUrl: "http://cortex.test", serviceApiKey: "test-key" }),
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));

vi.mock("../src/credits.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/credits.js")>()),
  beginToolCharge: async () => ({ ok: true, charge: { refs: ["ref-1"], lookupPaid: true, paidParcels: [] } }),
  settleToolCharge: async () => undefined,
}));

let mockAuth: SmartsiteAuthContext;
vi.mock("../src/request-context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/request-context.js")>()),
  requireAuthContext: () => mockAuth,
  getAuthContext: () => mockAuth,
}));

beforeEach(() => {
  mockAuth = { userId: "user-test-1", email: "test@example.com", devRole: false, hostSession: { clientName: "vitest", uiCapable: true } };
  mockCortexFetch.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

async function withClient(fn: (client: Client) => Promise<void>): Promise<void> {
  const server = buildSmartsiteMcpServer();
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

function answer(body: unknown) {
  mockCortexFetch.mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));
}

const ID = "48021:34137";
const ARGS: Record<string, Record<string, unknown>> = {
  find_parcel: { query: "908 pine" },
  find_parcels: { countyFips: "48021" },
  find_nearest_parcels: { parcelNodeId: ID },
  get_smart_site: { parcelNodeId: ID, depth: "node" },
  get_site_facts: { parcelNodeId: ID },
  compare_parcels: { parcelNodeIds: [ID, "48021:34138"] },
  list_my_properties: {},
  my_account: {},
  export_instrument: { parcelNodeId: ID, kind: "flood" },
  create_screen: { queries: ["908 pine"], source: "pasted" },
  add_to_screen: { screenId: "s1", parcelNodeId: ID, source: "walk" },
  list_screens: {},
  save_property: { parcelNodeId: ID },
  set_property_status: { parcelNodeId: ID, status: "Watching" },
  place_my_plan: { parcelNodeId: ID },
  open_property: { query: "908 pine" },
  property_details: { parcelId: ID },
  run_study: { parcelId: ID, kind: "flood" },
  study_status: { parcelId: ID },
  get_report: { parcelId: ID, kind: "flood" },
};

describe("item 6: every tool result carries structuredContent as a plain object", () => {
  for (const cardV2 of ["0", "1"]) {
    for (const [shape, body] of [["a JSON list", [{ id: "a", parcelNodeId: ID, label: "1 Pine St" }]], ["a JSON object", { hits: [] }]] as const) {
      it(`card v2 ${cardV2}, upstream answers ${shape}`, async () => {
        vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", cardV2);
        answer(body);
        await withClient(async (client) => {
          const { tools } = await client.listTools();
          let checked = 0;
          for (const tool of tools) {
            // No tool declares an outputSchema; one that starts to is validated by callTool itself.
            const args = ARGS[tool.name];
            if (!args) continue;
            const result = await client.callTool({ name: tool.name, arguments: args });
            const text = JSON.stringify(result.content);
            expect(text, tool.name).not.toContain("Input validation error");
            const sc = result.structuredContent;
            // Leaving the field out is valid MCP (open_property's "no parcel matched"); a non-object is not.
            if (sc === undefined) continue;
            expect(Object.prototype.toString.call(sc), tool.name).toBe("[object Object]");
            checked += 1;
          }
          expect(checked).toBeGreaterThan(8);
        });
      });
    }
  }

  it("list_my_properties returns { properties, count }", async () => {
    answer([{ id: "a", parcelNodeId: ID, label: "1 Pine St", updatedAt: "2026-12-29T00:00:00Z" }]);
    await withClient(async (client) => {
      const result = await client.callTool({ name: "list_my_properties", arguments: {} });
      expect(result.structuredContent).toMatchObject({ count: 1, properties: [{ parcelNodeId: ID, label: "1 Pine St" }] });
    });
  });
});

describe("item 8: save_property names the lot and confirms the plan", () => {
  const PLAN = { label: "House", widthFt: 32, depthFt: 28, eastFt: -93, northFt: 435, turnDeg: 174 };

  it("sends the address as labelIfUnset and echoes the label and the kept plan", async () => {
    mockCortexFetch.mockImplementation(async (_config: unknown, path: string, init: { body?: string }) => {
      if (path.includes("situs-search")) {
        return new Response(JSON.stringify({ hits: [{ parcelNodeId: ID, situsAddress: "305 Hoffman Rd , Bastrop" }] }), { status: 200 });
      }
      const sent = JSON.parse(init.body!) as { labelIfUnset?: string };
      return new Response(JSON.stringify({ parcelNodeId: ID, status: "Watching", note: null, label: sent.labelIfUnset ?? null }), { status: 200 });
    });
    await withClient(async (client) => {
      const result = await client.callTool({ name: "save_property", arguments: { parcelNodeId: ID, status: "Watching", plan: PLAN } });
      expect(result.structuredContent).toMatchObject({ label: "305 Hoffman Rd, Bastrop", planKept: true, plan: PLAN });
    });
  });

  it("still saves when the address lookup fails, and claims no plan when none was sent", async () => {
    mockCortexFetch.mockImplementation(async (_config: unknown, path: string) => {
      if (path.includes("situs-search")) throw new Error("down");
      return new Response(JSON.stringify({ parcelNodeId: ID, status: "New", note: null, label: null }), { status: 200 });
    });
    await withClient(async (client) => {
      const result = await client.callTool({ name: "save_property", arguments: { parcelNodeId: ID } });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).not.toHaveProperty("planKept");
    });
  });
});

describe("item 10: no mis-encoded punctuation", () => {
  it("get_smart_site's table prints an empty cell as a dash", () => {
    const result = shapeSmartSiteNodeResult(JSON.stringify({ brief: { sections: [{ id: "flood", title: "Flood", disposition: "not-read" }] } }));
    const text = result.content[0]!.type === "text" ? result.content[0]!.text : "";
    expect(text).toContain("| Flood | \u2014 |");
    expect(text).not.toContain("\u0393");
  });

  it("no source file holds UTF-8 punctuation saved as CP437", () => {
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|css)$/.test(name) && /\u0393[\u00c7\u00e5\u00fb]/.test(readFileSync(path, "utf8"))) bad.push(path);
      }
    };
    walk(join(dirname(fileURLToPath(import.meta.url)), "..", "src"));
    expect(bad).toEqual([]);
  });
});

describe("item 12: my_account names the signed-in account", () => {
  it("uses the account's email when the token carries none", async () => {
    mockAuth = { ...mockAuth, email: null, accountEmail: "owner@example.com" };
    answer({});
    await withClient(async (client) => {
      const result = await client.callTool({ name: "my_account", arguments: {} });
      expect(result.structuredContent).toMatchObject({ account: { email: "owner@example.com" } });
    });
  });
});
