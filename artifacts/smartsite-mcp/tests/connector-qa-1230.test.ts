/** Connector QA 12-30 (305 Hoffman Rd, 48021:121413, and a compare). Made-up records and stubbed upstreams only. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { REPORT_KIND_ACTION } from "@workspace/db/smartsite-credits";

const charges = vi.hoisted(() => ({ calls: [] as Array<{ tool: string; depth: unknown }> }));
vi.mock("../src/credits.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/credits.js")>();
  return {
    ...actual,
    beginToolCharge: async (input: { tool: string; args: Record<string, unknown> }) => {
      charges.calls.push({ tool: input.tool, depth: input.args.depth });
      return { ok: true, charge: { refs: [], lookupPaid: false, paidParcels: [] } };
    },
    settleToolCharge: async () => undefined,
  };
});

import { buildSmartsiteMcpServer } from "../src/app.js";
import { cardFactsText } from "../src/card-host/facts-text.js";
import type { PublicCard } from "../src/card-host/public-card.js";
import { moreGroups, showsLicensed } from "../src/card-v2/more.js";
import { planToolCharge } from "../src/credits.js";
import { executeFloodDrainageExport } from "../src/flood-drainage-export.js";
import { floodReadingOf } from "../src/flood-reading.js";
import { withExportHandoff } from "../src/naevus-handoff.js";
import { compareAsTable, railWords, rowFromPublic, withCity } from "../src/property-card-v2/list.js";
import { runWithAuth } from "../src/request-context.js";
import { STANDING_VOCAB_CONTENT_PART } from "../src/vocabulary.js";

vi.setConfig({ testTimeout: 20_000 });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  charges.calls.length = 0;
});

/** The engine's shape for a Zone X lot that its concern rule rates High on standing water alone. */
const STUDY = {
  wow: { stormFrames: [{ returnPeriodYears: 10, deepestWaterFeet: 1.4 }, { returnPeriodYears: 100, deepestWaterFeet: 2.0 }] },
  reportExtras: {
    concern: { level: "High", reasons: [] },
    fema: {
      zones: [{ zone: "X", sharePct: 100, sfha: false }],
      zonesRead: true,
      inSfha: false,
      secondPctSharePct: 0,
      nearest: { state: "read", ft: 2272, bearing: "north", zone: "A" },
    },
  },
};

describe("1: a Zone X lot is never High without saying the rating comes from the rain study", () => {
  it("says FEMA, the rain study and the rating's basis apart", () => {
    expect(floodReadingOf(STUDY)).toMatchObject({
      fema: "FEMA: Zone X, outside the mapped high-risk floodplain. The nearest high-risk zone is about 2,272 ft away.",
      rainStudy: "Rain study: up to 2.0 ft of standing water on the lot in a 100-year storm (1.4 ft in a 10-year storm).",
      rating: 'The study\'s "High" flood concern rating comes from the rain study (standing water after heavy rain), not from a FEMA floodplain.',
    });
  });

  it("names the FEMA floodplain when the lot is in it", () => {
    const inside = { ...STUDY, reportExtras: { concern: { level: "High" }, fema: { zones: [{ zone: "AE", sfha: true }], inSfha: true } } };
    const reading = floodReadingOf(inside)!;
    expect(reading.fema).toBe("FEMA: part of the lot is in the mapped high-risk floodplain (Zone AE).");
    expect(reading.rating).toContain("comes from the FEMA high-risk floodplain on the lot");
  });

  it("goes out beside the study file and on the plain-text card", async () => {
    const out = await executeFloodDrainageExport(
      { parcelNodeId: "48021:121413", callerTier: "public-paid" },
      {
        loadConfig: () => ({ baseUrl: "https://engine.test.invalid", gateToken: "t" }),
        fetchImpl: (async (url: string) => {
          if (url.includes("/study")) return Response.json({ data: { study: STUDY } });
          if (url.includes("csv")) return new Response("{}", { status: 404 });
          if (url.includes("/download")) return new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
          return Response.json({ state: "ready", completedAt: new Date().toISOString() });
        }) as unknown as typeof fetch,
      },
    );
    const body = JSON.parse((out.content[0] as { text: string }).text);
    expect(body.floodReading.fema).toContain("Zone X");
    expect(body.floodReading.howToSay).toContain("Never call this lot a High");

    const card = { parcelId: "48021:121413", address: "A", county: "Bastrop", acres: 8.66, zoning: null, floodZone: "X", facts: [], credits: [], canonicalUrl: "u" } as unknown as PublicCard;
    const text = cardFactsText(card, { storms: [], floorFt: null, catchmentAcres: null, reading: floodReadingOf(STUDY) });
    expect(text).toContain("- FEMA: Zone X, outside the mapped high-risk floodplain.");
    expect(text).toContain('"High" flood concern rating comes from the rain study');
  });
});

describe("2: no licensed section on a public card, a share link or an envelope", () => {
  it("draws Ownership (title, tax) only on a signed-in card of the person's own", () => {
    const signedIn = { account: { signedIn: true }, channel: "chat" };
    expect(showsLicensed(signedIn)).toBe(true);
    for (const m of [{ ...signedIn, hostPage: true }, { ...signedIn, channel: "public" }, { ...signedIn, channel: "envelope" }, { account: { signedIn: false }, channel: "public" }]) {
      expect(moreGroups(showsLicensed(m))).toEqual(["Record", "Climate"]);
    }
  });
});

const PARCEL = "48021:121413";
const ANCHOR = { lat: 30.125, lon: -97.2935 };
const publicPage = (id: string, address: string, slugCity: string, acres: string) =>
  `<script id="parcel-page-data" type="application/json">${JSON.stringify({
    parcelNodeId: id,
    canonicalUrl: `https://site.test.invalid/tx/travis/${slugCity}/x-${id.replace(":", "_")}`,
    card: { address, countyName: "Bastrop County", tiles: [{ label: "Lot", value: acres }, { label: "Flood", value: "Zone X" }, { label: "Zoning", value: "No zoning (unincorporated)" }] },
  })}</script>`;

function upstream(route: (url: URL, init?: RequestInit) => Response | null) {
  vi.stubEnv("SMARTSITE_PROPERTY_CARD_V2", "1");
  vi.stubEnv("SMARTSITE_PUBLIC_SITE_URL", "https://site.test.invalid");
  vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
  vi.stubEnv("SERVICE_API_KEY", "k");
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => route(new URL(String(url)), init) ?? new Response("{}", { status: 404 }));
}

async function call(name: string, args: Record<string, unknown>) {
  return runWithAuth({ userId: "u1", email: null, devRole: false, hostSession: { clientName: "claude-ai", uiCapable: true } }, async () => {
    const server = buildSmartsiteMcpServer();
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const out = await client.callTool({ name, arguments: args });
    return { content: out.content as Array<{ type: string; text?: string }>, sc: out.structuredContent as Record<string, any> };
  });
}

describe("3: the text and the card data carry one study status", () => {
  it("open_property: paid studies read ready in both", async () => {
    upstream((u) => {
      if (u.host === "engine.test.invalid") return Response.json({ state: "ready", completedAt: new Date().toISOString() });
      if (u.pathname.endsWith("situs-search")) return Response.json({ hits: [{ parcelNodeId: PARCEL, situsAddress: "305 HOFFMAN RD, BASTROP, TX 78602", acres: 8.66 }] });
      if (u.pathname.endsWith("credits/activity")) {
        const at = new Date().toISOString();
        return Response.json({ entries: (["flood", "feasibility"] as const).map((k) => ({ parcelNodeId: PARCEL, action: REPORT_KIND_ACTION[k], credits: -1, at })) });
      }
      return null;
    });
    vi.stubEnv("ENGINE_API_URL", "https://engine.test.invalid");
    vi.stubEnv("ENGINE_API_GATE_TOKEN", "t");
    const out = await call("open_property", { query: PARCEL });
    const model = JSON.parse(out.content[0]!.text!);
    const states = (list: Array<{ kind: string; state: string }>) => list.map((s) => `${s.kind}:${s.state}`);
    expect(states(model.studies)).toEqual(states(out.sc.studies));
    expect(states(out.sc.studies)).toEqual(["siteplan:not_started", "feasibility:ready", "flood:ready"]);
  });
});

describe("4: the plan-fit card carries acres, zoning and flood", () => {
  it("takes them from the free public card when the lookup has none, with no paid read", async () => {
    const paid: string[] = [];
    const ring = [[-50, -100], [50, -100], [50, 100], [-50, 100]];
    upstream((u) => {
      if (/research\/(brief|site-facts)/.test(u.pathname)) paid.push(u.pathname);
      if (u.host === "site.test.invalid") return new Response(publicPage(PARCEL, "305 HOFFMAN RD, BASTROP, TX 78602", "bastrop", "8.66 acres"));
      if (u.pathname.endsWith("situs-search")) {
        return Response.json({ hits: [{ parcelNodeId: PARCEL }], parcelNodeId: PARCEL, anchor: ANCHOR, draw: { node: PARCEL, frame: { units: "ft", origin: "centroid", anchor: ANCHOR }, ring, overlays: [] } });
      }
      return null;
    });
    const out = await call("place_my_plan", { parcelNodeId: PARCEL, footprint: { widthFt: 30, depthFt: 30 } });
    expect(JSON.parse(out.content[0]!.text!).property).toMatchObject({ acres: 8.66, zoning: "No zoning (unincorporated)", floodZone: "X" });
    expect(out.sc.parcel.acres).toBe(8.66);
    expect(out.sc.summary).toBe("No zoning (unincorporated) \u00b7 Flood zone X \u00b7 8.66 acres");
    expect(paid).toEqual([]);
  });
});

describe("5: compare_parcels", () => {
  const ids = [PARCEL, "48453:999001"];
  const stubRow = (id: string, label: string) => ({ parcelNodeId: id, label, zoning: "absent-verified", flood: "refused", landUse: "unread" });

  it("defaults to the short read and answers with address, acres and flood zone only", async () => {
    const briefs: Array<{ depth?: string }> = [];
    upstream((u, init) => {
      if (u.host === "site.test.invalid") {
        return u.pathname.includes("121413")
          ? new Response(publicPage(PARCEL, "305 HOFFMAN RD, BASTROP, TX 78602", "bastrop", "8.66 acres"))
          : new Response(publicPage(ids[1]!, "20501 POST OAK DR, TX 78645", "lago-vista", "0.24 acres"));
      }
      if (u.pathname.endsWith("research/brief")) {
        briefs.push(JSON.parse(String(init?.body)));
        return Response.json({ parcels: [stubRow(PARCEL, "305 HOFFMAN RD, BASTROP, TX 78602"), stubRow(ids[1]!, "20501 POST OAK DR, TX 78645")] });
      }
      return null;
    });
    const out = await call("compare_parcels", { parcelNodeIds: ids });
    expect(briefs).toEqual([{ parcelNodeId: ids, depth: "stub" }]);
    expect(charges.calls).toEqual([{ tool: "get_smart_site", depth: "stub" }]);
    expect(planToolCharge("get_smart_site", { parcelNodeId: ids, depth: "stub" }).kind).not.toBe("lookup");
    expect(out.content.filter((p) => p.type === "text")).toHaveLength(1);
    const text = out.content[0]!.text!;
    expect(text.split("\n").slice(0, 4)).toEqual([
      "| Address | Acres | Flood zone |",
      "| --- | --- | --- |",
      "| 305 HOFFMAN RD, BASTROP, TX 78602 | 8.66 | Zone X |",
      "| 20501 POST OAK DR, Lago Vista, TX 78645 | 0.24 | Zone X |",
    ]);
    expect(text).not.toMatch(/absent-verified|refused|unread|vocabulary/i);
    expect(text.length).toBeLessThan(500);
  });

  it("says a state code in plain words where the public card has nothing", () => {
    expect([railWords("absent-verified"), railWords("refused"), railWords("unread"), railWords("present")]).toEqual([
      "not on record",
      "not available for this property yet",
      "not read yet",
      null,
    ]);
    const row = { ...rowFromPublic(PARCEL, "1 A ST", null) };
    const result = { content: [STANDING_VOCAB_CONTENT_PART], isError: false, structuredContent: { listCard: { rows: [row] }, parcels: [stubRow(PARCEL, "1 A ST")] } };
    const text = (compareAsTable(result).content[0] as { text: string }).text;
    expect(text).toContain("| 1 A ST | not read yet | not available for this property yet |");
    expect(text).not.toContain(STANDING_VOCAB_CONTENT_PART.text);
  });

  it("adds a city only to a line that names none", () => {
    expect(withCity("20501 POST OAK DR, TX 78645", "Lago Vista")).toBe("20501 POST OAK DR, Lago Vista, TX 78645");
    expect(withCity("305 HOFFMAN RD, BASTROP, TX 78602", "Bastrop")).toBe("305 HOFFMAN RD, BASTROP, TX 78602");
    expect(withCity("20501 POST OAK DR, TX 78645", null)).toBe("20501 POST OAK DR, TX 78645");
  });
});

describe("6: a short download link says so", () => {
  const exported = (ms: number) =>
    withExportHandoff({
      content: [{ type: "text", text: JSON.stringify({ status: "ok", kind: "flood", parcelNodeId: PARCEL, download: { url: "https://x.test.invalid/f", expiresAt: new Date(Date.now() + ms).toISOString() } }) }],
      isError: false,
    });
  it("adds the sentence to a 15-minute link and not to a 30-day one", () => {
    expect(JSON.parse((exported(15 * 60_000).content[0] as { text: string }).text).linkNote).toBe("This link works for 15 minutes. Ask again within 30 days for a new one at no charge.");
    expect(JSON.parse((exported(30 * 86_400_000).content[0] as { text: string }).text)).not.toHaveProperty("linkNote");
  });
});
