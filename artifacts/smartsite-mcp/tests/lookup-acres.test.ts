/** The free lookup carries no acreage; find_parcel and open_property take the public card's (Hauska 12-27, 305 Hoffman Rd). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("../src/credits.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/credits.js")>();
  return {
    ...actual,
    beginToolCharge: async () => ({ ok: true, charge: { refs: [], lookupPaid: true, paidParcels: [] } }),
    settleToolCharge: async () => undefined,
  };
});

import { buildSmartsiteMcpServer } from "../src/app.js";
import { publicAcres } from "../src/card-host/public-card.js";
import { runWithAuth } from "../src/request-context.js";

vi.setConfig({ testTimeout: 20_000 });

const page = (parcelId: string, lot: string | null) =>
  `<script id="parcel-page-data" type="application/json">${JSON.stringify({
    parcelNodeId: parcelId,
    canonicalUrl: "https://site.test.invalid/p",
    card: { address: "305 HOFFMAN RD, BASTROP, TX 78602", countyName: "Bastrop County", tiles: lot ? [{ label: "Lot", value: lot }] : [] },
  })}</script>`;

/** Situs search answers with these ids and no acreage; the public page answers with `lot`. */
function upstream(ids: string[], lot: string | null) {
  const pageReads: string[] = [];
  vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
  vi.stubEnv("SMARTSITE_PUBLIC_SITE_URL", "https://site.test.invalid");
  vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
  vi.stubEnv("SERVICE_API_KEY", "k");
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const u = String(url);
    if (u.startsWith("https://site.test.invalid")) {
      pageReads.push(u);
      return new Response(page(ids[0]!, lot));
    }
    if (u.includes("situs-search")) return Response.json({ hits: ids.map((parcelNodeId) => ({ parcelNodeId, situsAddress: "305 HOFFMAN RD, BASTROP, TX 78602" })) });
    return new Response("{}", { status: 404 });
  });
  return pageReads;
}

async function call(name: string) {
  const server = buildSmartsiteMcpServer();
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return runWithAuth({ userId: "u1", email: null, devRole: false }, async () => {
    const res = await client.callTool({ name, arguments: { query: "305 Hoffman Rd, Bastrop" } });
    return { text: (res.content as Array<{ text: string }>)[0]!.text, structured: res.structuredContent as any };
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("lookup acreage", () => {
  it("find_parcel carries the public card's acreage on the hit", async () => {
    upstream(["48021:121413"], "8.66 acres");
    const out = await call("find_parcel");
    expect(JSON.parse(out.text).hits[0].acres).toBe(8.66);
  });

  it("open_property carries it in the parcel, the summary and the facts the card shows", async () => {
    upstream(["48021:72821"], "6.48 acres");
    const card = (await call("open_property")).structured;
    expect(card.parcel.acres).toBe(6.48);
    expect(card.summary).toBe("6.48 acres");
    expect(card.facts.find((g: any) => g.group === "Land").rows[0]).toEqual({ label: "Acreage", value: "6.48 acres", state: "ok" });
  });

  it("is null, with no acreage row, when the public card has none", async () => {
    upstream(["48021:9001"], null);
    const card = (await call("open_property")).structured;
    expect(card.parcel.acres).toBeNull();
    expect(JSON.stringify(card.facts)).not.toContain("Acreage");
    expect(JSON.parse((await call("find_parcel")).text).hits[0]).not.toHaveProperty("acres");
  });

  it("several matches read no public page", async () => {
    const pageReads = upstream(["48021:9002", "48021:9003"], "1 acres");
    await call("find_parcel");
    expect(pageReads).toEqual([]);
  });

  it("a public card that does not answer in time does not hold the lookup", async () => {
    vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
    expect(await publicAcres("48021:9004", 10)).toBeNull();
  });
});
