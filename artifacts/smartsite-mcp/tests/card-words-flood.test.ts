/**
 * Live retest of #901: baked source detail, customer words in the model-facing payload,
 * the mixed-zone flood headline, and the carousel on an `on` county.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyHostTierToResult } from "../src/host-tier-result.js";
import { ingestHostSessionFromBody, resetHostSessionsForTests } from "../src/host-ui-capability.js";
import { composeInlineCard } from "../src/inline-card.js";

const fact = (card: ReturnType<typeof composeInlineCard>, label: string) => card!.facts.find((f) => f.label === label)!;

function parcel(sections: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { parcelNodeId: "48053:49296", draw: { label: "1202 S WATER ST, BURNET, TX 78611", ring: [], edges: [], overlays: [] }, brief: { sections }, ...extra };
}
const flood = (data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: "flood", title: "Flood", disposition: "present", citations: [], data, ...extra });
const zone = (z: string, share: number, isSfha: boolean | null) => ({ zone: z, isSfha, areaShare: share });

describe("baked path: Jarrell land-use detail names the county roll", () => {
  it("maps data.source cad-roll-address-join, not 'Source not on record.'", () => {
    const card = composeInlineCard(
      parcel([
        { id: "land-use", title: "Land use", disposition: "present", citations: [], data: { code: "A1", source: "cad-roll-address-join", vintage: "property", description: "Single-family residential" } },
      ]) as never,
      null,
      () => null,
    );
    const lu = fact(card, "Land use");
    expect(lu.value).toBe("Single-family residential");
    expect(lu.detail).toBe("County appraisal roll");
  });
});

describe("flood headline", () => {
  const head = (data: Record<string, unknown>, extra?: Record<string, unknown>, oneDoor = false) =>
    fact(
      composeInlineCard(
        parcel(
          [oneDoor ? flood(data, { oneDoor: { state: "value", words: "", source: { adapter: "x" } } }) : flood(data)],
          oneDoor ? { oneDoorMode: "on" } : {},
        ) as never,
        null,
        () => null,
      ),
      "Flood",
    );
  const mixed = { floodZone: "A", zones: [zone("X", 0.982, false), zone("A", 0.016, true), zone("AE", 0.002, true)] };
  it("mixed zones lead with the majority and disclose the SFHA share (baked and one-door)", () => {
    for (const oneDoor of [false, true]) {
      const v = head(mixed, undefined, oneDoor).value;
      expect(v).toBe("Mostly Zone X; 2% in a special flood hazard area (A, AE)");
    }
  });
  it("an SFHA share under one percent says so", () => {
    const v = head({ floodZone: "X", zones: [zone("X", 0.996, false), zone("AE", 0.004, true)] }).value;
    expect(v).toBe("Mostly Zone X; under 1% in a special flood hazard area (AE)");
  });
  it("an SFHA-majority parcel leads with the SFHA zone", () => {
    const v = head({ floodZone: "AE", zones: [zone("AE", 0.8, true), zone("X", 0.2, false)] }).value;
    expect(v).toBe("Mostly Zone AE; 80% in a special flood hazard area (AE)");
  });
  it("a single zone is unchanged", () => {
    expect(head({ floodZone: "X", zones: [zone("X", 1, false)] }).value).toBe("Zone X");
    expect(head({ floodZone: "AE" }).value).toBe("Zone AE");
  });
  it("a point-on-surface read is unchanged", () => {
    expect(head({ floodZone: "A", method: "point-on-surface", zones: mixed.zones }).value).toBe("Zone A, read at a point on the parcel");
  });
  it("the answer line carries the same headline", () => {
    const card = composeInlineCard(parcel([flood(mixed)]) as never, null, () => null)!;
    expect(card.answer).toContain("Flood: Mostly Zone X; 2% in a special flood hazard area (A, AE)");
  });
});

describe("the model-facing payload carries customer words only", () => {
  beforeEach(() => {
    process.env.PE_SHARE_SECRET = "test-share-secret";
    resetHostSessionsForTests();
  });
  afterEach(() => {
    delete process.env.PE_SHARE_SECRET;
  });

  it("serialises none of the internal strings for the Burnet one-door fixture", () => {
    const session = ingestHostSessionFromBody("user-1", {
      jsonrpc: "2.0",
      method: "initialize",
      params: { clientInfo: { name: "claude-ai" }, capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } } },
    });
    const src = { adapter: "@empressaio/setback-corpus", vintage: "2026-10-15", asOf: "2026-10-15" };
    const body = parcel(
      [
        { id: "zoning", title: "Zoning", disposition: "refused", data: null, agentGuidance: 'The record says: "Held while we verify this source". Say that.', oneDoor: { state: "held", words: "Held while we verify this source", source: src }, refusal: { code: "engine-refused", reason: "operator ruling R-2 (2026-09-11)", producer: "rail-writer-registry" } },
        { id: "land-use", title: "Land use", disposition: "present", data: { landUseCode: "FC" }, oneDoor: { state: "value", words: "", source: { adapter: "tx_zoning_district_staging" } } },
        { id: "setbacks-envelope", title: "Setbacks", disposition: "present", data: { frontFt: 25 }, oneDoor: { state: "value", words: "", source: src } },
      ],
      {
        oneDoorMode: "on",
        facts: { zoning: { source: src, detail: { reason: "rail-writer-registry: engine-refused under operator ruling R-2" } } },
      },
    );
    const result = applyHostTierToResult("get_smart_site", { content: [{ type: "text", text: JSON.stringify(body) }] }, session, "user-1");
    const all = JSON.stringify(result);
    for (const bad of ["@empressaio/", "rail-writer-registry", "operator ruling", "_staging", "engine-refused", "Held while we verify"]) {
      expect(all, bad).not.toContain(bad);
    }
    expect(all).not.toContain('"landUseCode":"FC"');
    expect(all).toContain("Not confirmed yet");
    expect(all).toContain('"state":"held"');
  });
});

describe("carousel: live flat street-mode rows", () => {
  const flat = (n: number) => ({
    parcelNodeId: `48053:${n}`, label: `${n} E LEAGUE ST`, url: "https://smartsite.cloud/x",
    situs: "present", zoning: "refused", landUse: "present", flood: "present", drainage: "unread", envelope: "unread",
    anchor: null, anchorRead: { status: "unavailable" },
  });
  it("reads the flat rail keys on the row", () => {
    const card = composeInlineCard({ oneDoorMode: "on", parcels: [1, 2, 3].map(flat) } as never, null, () => null)!;
    expect(card.items).toHaveLength(3);
    for (const item of card.items) {
      const by = Object.fromEntries(item.facts!.map((f) => [f.label, f]));
      expect(by["Land use"]!.value).toBe("In the full read");
      expect(by.Flood!.value).toBe("In the full read");
      expect(by.Zoning!.value).toBe("Not confirmed yet");
      expect(JSON.stringify(item.facts)).not.toContain("Source not on record");
    }
  });
});

describe("flood headline: the live Burnet 48053:49296 shares", () => {
  it("A 0.015872, X 0.98187, AE 0.002258 reads Mostly Zone X; 2% in a special flood hazard area (A, AE)", () => {
    const data = { floodZone: "A", zones: [zone("A", 0.015872, true), zone("X", 0.98187, false), zone("AE", 0.002258, true)] };
    const card = composeInlineCard(parcel([flood(data)]) as never, null, () => null);
    expect(fact(card, "Flood").value).toBe("Mostly Zone X; 2% in a special flood hazard area (A, AE)");
  });
});

describe("carousel on an `on` county reads the row's own rails", () => {
  const row = (id: string, stub: Record<string, string>) => ({ parcelNodeId: id, label: `${id} E LEAGUE ST`, stub });
  it("never says Not available yet for a rail the row marks present", () => {
    const data = {
      oneDoorMode: "on",
      truncated: false,
      parcels: [1, 2, 3].map((n) => row(`48053:${n}`, { zoning: "refused", landUse: "present", flood: "present" })),
    };
    const card = composeInlineCard(data as never, null, () => null)!;
    expect(card.layout).toBe("carousel");
    for (const item of card.items) {
      const by = Object.fromEntries(item.facts!.map((f) => [f.label, f]));
      expect(by["Land use"]!.value).toBe("In the full read");
      expect(by.Flood!.value).toBe("In the full read");
      expect(by.Zoning!.value).toBe("Not confirmed yet");
    }
  });
  it("shows an absent rail as Not on record", () => {
    const data = { parcels: [1, 2, 3].map((n) => row(`48053:${n}`, { zoning: "absent", landUse: "present", flood: "absent-verified" })) };
    const card = composeInlineCard(data as never, null, () => null)!;
    const by = Object.fromEntries(card.items[0]!.facts!.map((f) => [f.label, f]));
    expect(by.Zoning!.value).toBe("Not on record");
    expect(by.Flood!.value).toBe("Not on record");
  });
});

describe("carousel: each item's answer line matches its facts", () => {
  const flat = (n: number) => ({
    parcelNodeId: `48021:${n}`, label: `${n} FAYETTE ST , BASTROP, TX 78602`, url: "https://smartsite.cloud/x",
    situs: "present", zoning: "present", landUse: "present", flood: "present", drainage: "unread", envelope: "present",
    anchor: null, anchorRead: { status: "ok" },
  });
  it("a row whose rails are present never answers Not available yet (live find_nearest_parcels, Bastrop 12-11)", () => {
    const card = composeInlineCard({ parcels: [32324, 36833, 32333].map(flat) } as never, null, () => null)!;
    expect(card.layout).toBe("carousel");
    for (const item of card.items) {
      expect(item.answer).not.toContain("Not available yet");
      for (const f of item.facts!) expect(item.answer).toContain(`${f.label}: ${f.value}`);
    }
  });
  it("an unread rail says Not available yet in both the answer and the fact", () => {
    const rows = [1, 2, 3].map((n) => ({ ...flat(n), zoning: "unread" }));
    const card = composeInlineCard({ parcels: rows } as never, null, () => null)!;
    const item = card.items[0]!;
    const zoning = item.facts!.find((f) => f.label === "Zoning")!;
    expect(item.answer).toContain(`Zoning: ${zoning.value}`);
  });
});
