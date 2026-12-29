import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const charges = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../src/credits.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/credits.js")>()),
  beginToolCharge: async (input: { tool: string }) => {
    charges.calls.push(input.tool);
    return { ok: true, charge: { refs: [], lookupPaid: true, paidParcels: [] } };
  },
  settleToolCharge: async () => undefined,
}));

import { liveBackend } from "../src/property-card-v2/live.js";
import { previewBackend } from "../src/property-card-v2/preview.js";
import { registerPropertyCardV2, type CardV2Backend } from "../src/property-card-v2/register.js";
import { runWithAuth, type SmartsiteAuthContext } from "../src/request-context.js";

const PARCEL = "48021:32342";
const authKit: SmartsiteAuthContext = { userId: "u1", email: null, devRole: false };
const web: SmartsiteAuthContext = { ...authKit, authVia: "web-assertion" };

afterEach(() => {
  vi.unstubAllGlobals();
  charges.calls.length = 0;
});

/** The tools one card action asked to be charged for. Every outside read fails: only the charge is under test. */
async function chargedBy(auth: SmartsiteAuthContext, act: (b: CardV2Backend) => Promise<unknown>): Promise<string[]> {
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  charges.calls.length = 0;
  await runWithAuth(auth, () => act(liveBackend()));
  return [...charges.calls];
}

describe("web card: browsing is free, studies are paid", () => {
  it("open_property and keep_plan are not charged on the web", async () => {
    expect(await chargedBy(web, (b) => b.open("1305 Fayette St, Bastrop"))).toEqual([]);
    expect(await chargedBy(web, (b) => b.keepPlan(PARCEL, {}))).toEqual([]);
  });

  it("property_details and run_study still charge on the web", async () => {
    expect(await chargedBy(web, (b) => b.details(PARCEL))).toEqual(["get_smart_site"]);
    expect(await chargedBy(web, (b) => b.runStudy(PARCEL, "flood"))).toEqual(["export_instrument"]);
  });

  it("an AuthKit caller is charged as before", async () => {
    expect(await chargedBy(authKit, (b) => b.open("1305 Fayette St, Bastrop"))).toEqual(["find_parcel"]);
    expect(await chargedBy(authKit, (b) => b.keepPlan(PARCEL, {}))).toEqual(["save_property"]);
  });

  async function studiesStartedByOpen(auth: SmartsiteAuthContext): Promise<number> {
    const preview = previewBackend({ pdfDir: null, baseUrl: "http://localhost:1" });
    const opened = await preview.open("1305 Fayette St, Bastrop");
    if (!opened.ok) throw new Error("fixture did not open");
    opened.payload.account.canRun = true;
    const runStudy = vi.fn(preview.runStudy);
    const server = new McpServer({ name: "t", version: "0" });
    registerPropertyCardV2(server, { ...preview, open: async () => opened, runStudy }, { resourceMeta: {}, autoStart: true });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    await runWithAuth(auth, () => client.callTool({ name: "open_property", arguments: { query: "1305 Fayette St" } }));
    return runStudy.mock.calls.length;
  }

  it("opening on the web never starts a study, even with autostart on", async () => {
    expect(await studiesStartedByOpen(web)).toBe(0);
    expect(await studiesStartedByOpen(authKit)).toBe(3);
  });
});
