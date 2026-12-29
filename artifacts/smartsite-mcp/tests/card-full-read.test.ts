/** The full read on a share-key card: who gets it, what it carries, and what it never carries. Made-up records only. */

import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CARD_TEXT_MAX_BYTES, cardFactsText } from "../src/card-host/facts-text.js";
import { CARRIED, carriedFacts, fullReadPaid, sharedFullRead, withFullRead } from "../src/card-host/full-read.js";
import { registerCardKeyTools } from "../src/card-host/key-tools.js";
import { mintCardKey, type CardKeyStore, type CardShareKey } from "../src/card-host/keys.js";
import type { PublicCard } from "../src/card-host/public-card.js";
import { registerCardHost, type CardHostDeps } from "../src/card-host/routes.js";
import { runWithAuth } from "../src/request-context.js";
import { withHttpServer } from "./http-helper.js";

vi.setConfig({ testTimeout: 20_000 });

const PARCEL = "48021:11111";
const present = (id: string, data: Record<string, unknown>) => ({ id, disposition: "present", data });
const fact = (v: unknown) => ({ state: "present", v });

/** A full read with everything a link must not carry beside what it may. */
const RECORD: Record<string, unknown> = {
  parcelNodeId: PARCEL,
  onRecord: {
    countyName: "Bastrop",
    acreage: { value: 1.5 },
    cadRoll: { marketValue: fact(511345), assessedValue: fact(498000), landValue: fact(106715), improvementValue: fact(404630), livingAreaSqft: fact(2140) },
  },
  draw: { label: "100 SAMPLE CREEK DR, BASTROP, TX 78602" },
  brief: {
    sections: [
      present("zoning", { district: "SF-1" }),
      present("setbacks-envelope", { frontFt: 30, sideFt: 10, rearFt: 30, cornerFt: 20 }),
      present("flood", { floodZone: "X", floodway: false }),
      present("land-use", { description: "Single family" }),
    ],
  },
  cityLimitsFact: { status: "incorporated", cityName: "Bastrop" },
  utilityServiceFact: { state: "present", water: { utility: "CITY OF BASTROP" }, sewer: { utility: "CITY OF BASTROP" }, electric: { utility: "SAMPLE ELECTRIC COOP" } },
  structuralFact: { yearBuilt: 1998 },
  schoolDistrictFact: { state: "present", districtName: "Bastrop ISD" },
  maxHeightFtFact: { state: "present", feet: 35 },
  ownerFact: { state: "present", ownerName: "SAMPLE OWNER NAME", ownerMailingAddress: "PO BOX 999 ELSEWHERE TX", exemptionFlags: ["HS"] },
  // not on the list: a sale, a value history, licensed items however they arrive
  saleFact: { salePrice: 777777, saleDate: "2025-01-01" },
  valueHistoryFact: { entries: [{ marketValue: 333333 }] },
  licensed: { liens: "LICENSED-LIEN", title: "LICENSED-TITLE", provider: "partner" },
};
const NEVER = /PO BOX 999|ELSEWHERE|777,?777|333,?333|LICENSED|exemption/i;

const CARD: PublicCard = {
  parcelId: PARCEL, address: "100 SAMPLE CREEK DR, BASTROP, TX 78602", county: "Bastrop", city: "BASTROP", acres: 1.5, zoning: null, floodZone: "X",
  center: [-97.2995, 30.1005], outline: null,
  facts: [
    { group: "Property", rows: [{ label: "Address", value: "100 SAMPLE CREEK DR", state: "ok" }] },
    { group: "Facts on record", rows: [{ label: "Flood", value: "Zone X", state: "ok" }, { label: "Lot", value: "1.5 acres", state: "ok" }] },
  ],
  summary: "A made-up lot.", credits: ["Sample credit."], canonicalUrl: "https://smartsite.cloud/tx/x/x/x-48021_11111",
};

function store(): CardKeyStore & { rows: CardShareKey[] } {
  const rows: CardShareKey[] = [];
  return {
    rows,
    async insert(r) { rows.push({ ...r }); },
    async listByOwner(owner) { return rows.filter((r) => r.ownerUserId === owner); },
    async findByHash(h) { return rows.find((r) => r.keyHash === h) ?? null; },
    async revoke() { return false; },
  };
}

function deps(paidNow: () => boolean) {
  const keys = store();
  const asked: string[] = [];
  const d: CardHostDeps = {
    publicCard: async () => ({ ok: true, card: CARD }),
    floodAreas: async () => [],
    siteModel: async () => ({ content: [] }),
    studyHeadline: async () => null,
    floodMap: async () => ({ content: [] }),
    floodReport: async () => null,
    fullRead: async (owner) => { asked.push(owner); return paidNow() ? carriedFacts(RECORD) : null; },
    keys,
    cardHtml: () => "<!doctype html><html><head><title>Smart Site property</title></head><body></body></html>",
  };
  const app = express();
  registerCardHost(app, d);
  return { app, keys, asked };
}

const read = async (url: string) => (await fetch(url)).text();
const mint = (keys: CardKeyStore, includeFullRead: boolean) => mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: false, includeFullRead });

describe("share-key card with the full read", () => {
  it("a paid key carries the facts, in the page and the text, and never the excluded ones", async () => {
    const { app, keys } = deps(() => true);
    const { key } = await mint(keys, true);
    await withHttpServer(app, async (base) => {
      for (const body of [await read(`${base}/card/k/${key}`), await read(`${base}/card/k/${key}?frame=envelope`), await read(`${base}/card/k/${key}?format=text`)]) {
        for (const value of ["SF-1", "30 ft", "CITY OF BASTROP", "SAMPLE ELECTRIC COOP", "$511,345", "$404,630", "SAMPLE OWNER NAME", "Bastrop ISD", "Inside Bastrop city limits"]) expect(body).toContain(value);
        expect(body).not.toMatch(NEVER);
        expect(body).not.toContain("Mailing");
      }
      const text = await read(`${base}/card/k/${key}?format=text`);
      expect(text).toContain("Zoning: SF-1");
      expect(text.match(/flood zone|- Flood:/gi)).toHaveLength(1);
      expect(Buffer.byteLength(text)).toBeLessThan(CARD_TEXT_MAX_BYTES);
    });
  });

  it("an unpaid key, a lapsed one and /card/p stay the public card", async () => {
    let paid = true;
    const { app, keys, asked } = deps(() => paid);
    const unpaid = await mint(keys, false);
    const lapsed = await mint(keys, true);
    await withHttpServer(app, async (base) => {
      const publicText = await read(`${base}/card/p/${PARCEL}?format=text`);
      expect(await read(`${base}/card/k/${unpaid.key}?format=text`)).toBe(publicText);
      expect(await read(`${base}/card/p/${PARCEL}`)).not.toContain("SAMPLE OWNER NAME");
      expect(asked).toEqual([]);
      paid = false;
      expect(await read(`${base}/card/k/${lapsed.key}?format=text`)).toBe(publicText);
      expect(await read(`${base}/card/k/${lapsed.key}`)).not.toContain("SAMPLE OWNER NAME");
      expect(asked).toEqual(["u1", "u1"]);
    });
  });

  it("carries only the listed rows", () => {
    const groups = carriedFacts(RECORD);
    for (const g of groups) for (const r of g.rows) expect(g.group === "Owner" ? ["Owner of record"] : CARRIED[g.group]).toContain(r.label);
    expect(JSON.stringify(groups)).not.toMatch(NEVER);
  });

  it("never fills a withheld owner", () => {
    const owner = (extra: Record<string, unknown>) => carriedFacts({ ...RECORD, ...extra }).find((g) => g.group === "Owner");
    expect(owner({ ownerFact: { state: "refused", code: "lookup-gated" } })).toBeUndefined();
    expect(owner({ ownerFact: { state: "present", ownerMailingAddress: "PO BOX 999" } })).toBeUndefined();
    // the one-door reader withholds it: the older fact beside it is not used instead
    expect(owner({ oneDoorMode: "on", facts: { owner: { state: "held", words: "Withheld" } } })).toBeUndefined();
    expect(owner({ oneDoorMode: "on", facts: { owner: { state: "value", value: { ownerName: "READER NAME", ownerMailingAddress: "PO BOX 999" } } } })!.rows)
      .toEqual([{ label: "Owner of record", value: "READER NAME", state: "ok" }]);
  });

  it("stays under the text cap with very long values, and the largest real shape", () => {
    const long = "X".repeat(3000);
    const huge = carriedFacts({ ...RECORD, utilityServiceFact: { state: "present", water: { utility: long }, sewer: { utility: long }, electric: { utility: long } } });
    expect(Buffer.byteLength(cardFactsText(CARD, null, huge))).toBeLessThanOrEqual(CARD_TEXT_MAX_BYTES);
    const usual = cardFactsText(CARD, { storms: [{ years: 100, inches: 12.5, deepestFt: 2.1, pondedSqFt: 900 }], floorFt: 420.5, catchmentAcres: 7 }, carriedFacts(RECORD));
    process.stdout.write(`full-read card text: ${Buffer.byteLength(usual)} bytes\n`);
    expect(Buffer.byteLength(usual)).toBeLessThan(CARD_TEXT_MAX_BYTES);
  });

  it("public rows the full read restates are replaced, not repeated", () => {
    const merged = withFullRead(CARD.facts, carriedFacts(RECORD));
    const labels = merged.flatMap((g) => g.rows.map((r) => r.label));
    expect(labels).not.toContain("Flood");
    expect(labels.filter((l) => l === "Flood zone")).toHaveLength(1);
    expect(labels).toContain("Lot");
    expect(merged.filter((g) => g.group === "Property")).toHaveLength(1);
  });
});

describe("the keyed card's words", () => {
  /** The public page's real shape: these facts, each with its source line. */
  const PUBLIC: PublicCard = {
    ...CARD,
    facts: [
      { group: "Property", rows: [{ label: "Address", value: CARD.address, state: "ok" }, { label: "Parcel ID", value: PARCEL, state: "ok" }] },
      {
        group: "Facts on record",
        rows: [["Flood", "Zone X"], ["Land use", "REAL, FARM/RANCH, HOUSE"], ["Lot", "1.5 acres"], ["School district", "Bastrop ISD"], ["Parcel ID", PARCEL]]
          .map(([label, value]) => ({ label: label!, value: value!, state: "ok" as const })),
      },
    ],
    credits: ["Source: county property roll.", "Source: FEMA.", "Source: school district boundaries."],
  };
  const UNZONED = { ...RECORD, schoolDistrictFact: { state: "absent" }, brief: { sections: [present("flood", { floodZone: "X" }), present("land-use", { description: "Single family" })] } };
  const STUDY = { storms: [{ years: 100, inches: 12.5, deepestFt: 2.1, pondedSqFt: 900 }], floorFt: 420.5, catchmentAcres: 7 };
  const lines = (text: string, re: RegExp) => text.split("\n").filter((l) => re.test(l));

  it("states zoning from the full read, or not on record, never the public card's words", () => {
    expect(cardFactsText(PUBLIC, null, carriedFacts(RECORD))).toContain("Zoning: SF-1\n");
    const none = cardFactsText(PUBLIC, null, carriedFacts(UNZONED));
    expect(none).toContain("Zoning: not on record\n");
    expect(none).not.toContain("not published");
    expect(cardFactsText(PUBLIC, null)).toContain("Zoning: not published on the public card\n");
  });

  it("never says the owner shared it", () => {
    const text = cardFactsText(PUBLIC, STUDY, carriedFacts(RECORD));
    expect(text).toContain("\nFull record:\n");
    expect(text).toContain("\nFlood and drainage study:\n");
    expect(text).not.toMatch(/shared by/i);
  });

  it("keeps each fact once, with its source line, whether or not the full read has it", () => {
    for (const record of [RECORD, UNZONED]) {
      const full = carriedFacts(record);
      const text = cardFactsText(PUBLIC, null, full);
      for (const re of [/School district: /, /Land use: /, /flood zone|- Flood:/i, /^Acres:|- Lot:|- Acreage:/, /Parcel ID:/]) expect(lines(text, re)).toHaveLength(1);
      expect(text).toContain("School district: Bastrop ISD");
      for (const credit of PUBLIC.credits) expect(text).toContain(credit);
      const rows = withFullRead(PUBLIC.facts, full).flatMap((g) => g.rows).filter((r) => r.label !== "Parcel ID");
      expect(new Set(rows.map((r) => r.label)).size).toBe(rows.length);
      expect(rows.find((r) => r.label === "School district")?.value).toBe("Bastrop ISD");
    }
    process.stdout.write(cardFactsText(PUBLIC, STUDY, carriedFacts(UNZONED)));
  });
});

describe("who has the full read", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  function cortex(entries: unknown[]) {
    const calls: string[] = [];
    vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
    vi.stubEnv("SERVICE_API_KEY", "k");
    vi.stubGlobal("fetch", async (url: string | URL) => {
      calls.push(new URL(String(url)).pathname);
      return String(url).includes("credits/activity") ? Response.json({ entries }) : Response.json(RECORD);
    });
    return calls;
  }
  const spend = (action: string, days: number, credits = -100) => ({ action, credits, parcelNodeId: PARCEL, at: new Date(Date.now() - days * 86_400_000).toISOString() });

  it("a lookup or a report inside 30 days counts; an old, reversed or other-parcel one does not", async () => {
    for (const [entries, want] of [
      [[spend("lookup", 1)], true],
      [[spend("lookup", 31)], false],
      [[spend("lookup", 1), spend("lookup", 1, 100)], false],
      [[{ ...spend("lookup", 1), parcelNodeId: "48021:2" }], false],
      [[spend("short_read", 1, -2)], false],
      [[], false],
    ] as const) {
      cortex([...entries]);
      expect(await fullReadPaid("u1", false, PARCEL)).toBe(want);
      vi.unstubAllGlobals();
    }
  });

  it("serving reads the record without charging, and only when paid", async () => {
    const paidCalls = cortex([spend("lookup", 2)]);
    const groups = await sharedFullRead("u1", PARCEL, async () => false);
    expect(JSON.stringify(groups)).toContain("SAMPLE OWNER NAME");
    expect(paidCalls).toEqual(["/api/property-explorer/v1/credits/activity", "/api/property-explorer/v1/research/brief"]);
    const unpaidCalls = cortex([]);
    expect(await sharedFullRead("u1", PARCEL, async () => false)).toBeNull();
    expect(unpaidCalls).toEqual(["/api/property-explorer/v1/credits/activity"]);
  });

  it("create_card_link sets and reports it", async () => {
    const keys = store();
    const server = new McpServer({ name: "t", version: "0" });
    registerCardKeyTools(server, { keys, studyPaid: async () => false, fullReadPaid: async (u) => u === "paid", parcelExists: async () => "yes" });
    const tool = (server as unknown as { _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<{ content: { text: string }[] }> }> })._registeredTools.create_card_link!;
    for (const [userId, want] of [["paid", true], ["free", false]] as const) {
      const out = await runWithAuth({ userId, email: null, devRole: false }, () => tool.handler({ parcelId: PARCEL }, {}));
      expect(JSON.parse(out.content[0]!.text).includesFullRead).toBe(want);
    }
    expect(keys.rows.map((r) => r.includeFullRead)).toEqual([true, false]);
  });
});
