/**
 * The model-facing payload is whitelisted: every free-text string leaf passes the customer-text check.
 * Fixtures are built from the strings the live Burnet (one-door) and Jarrell (baked) reads carried.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isCustomerText, isExemptLeaf } from "../src/customer-payload.js";
import { applyHostTierToResult } from "../src/host-tier-result.js";
import { ingestHostSessionFromBody, resetHostSessionsForTests } from "../src/host-ui-capability.js";

function leaves(v: unknown, path: string[], out: Array<{ path: string; s: string }>): void {
  if (typeof v === "string") out.push({ path: path.join("."), s: v });
  else if (Array.isArray(v)) v.forEach((x, i) => leaves(x, [...path, String(i)], out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) leaves(x, [...path, k], out);
}

const BURNET_BAD = [
  "not built yet: no writer: the buildable-envelope figure is refused program-wide (2026-09-11 'ENVELOPE DRAWN, FIGURE REFUSED') KNOWN OPEN FLAG",
  "deferred rail (A-215 ruling 4)",
  "land-use code FC is not in the 48053 published code table NO_PUBLISHED_LIST_FOR_COUNTY",
];
const JARRELL_BAD = [
  "LANDUSE_JOIN_HOLD county 48491 — TxGIO prop_id does not join",
  "zoningDistrict rail refused for this place_key: the city map was not read",
  "outside all 12 CONFIRMED_CITIES",
  "getSetbackTable(jurisdictionKey) probe",
  "Atom miss, not a GIS parcel outline",
  "maxImperviousCoverPct has no legacy serve path",
  "parcel_record cityLimits: none (source: landing_parcel_jurisdiction)",
];

const z = (zone: string, areaShare: number, isSfha: boolean) => ({ zone, areaShare, isSfha });

const burnet = () => ({
  parcelNodeId: "48053:49296",
  oneDoorMode: "on",
  draw: { label: "1202 S WATER ST, BURNET, TX 78611", ring: [], edges: [], overlays: [] },
  brief: {
    sections: [
      { id: "zoning", title: "Zoning", disposition: "refused", data: null, reason: BURNET_BAD[1], oneDoor: { state: "held", words: "Held while we verify this source", source: { adapter: "@empressaio/setback-corpus", vintage: "2026-10-15" } } },
      { id: "land-use", title: "Land use", disposition: "present", data: { landUseCode: "FC" }, oneDoor: { state: "value", words: "", source: { adapter: "cad-property-land-use-v1" } } },
      { id: "flood", title: "Flood", disposition: "present", data: { floodZone: "A", inSpecialFloodHazardArea: true, zones: [z("A", 0.015872, true), z("X", 0.98187, false), z("AE", 0.002258, true)] }, oneDoor: { state: "value", words: "", source: { adapter: "x-v2" } } },
    ],
  },
  facts: {
    landUseCode: { state: "value", value: "FC", words: "", source: { adapter: "cad-property-land-use-v1" }, detail: { reason: BURNET_BAD[2] } },
    envelope: { state: "not-loaded", words: "Not available for this county yet", detail: { reason: BURNET_BAD[0] } },
    ruling: { state: "not-loaded", words: "", detail: { reason: BURNET_BAD[1] } },
  },
});

const jarrell = () => ({
  parcelNodeId: "48491:R012163",
  draw: { label: "100 W FM 487, JARRELL, TX 76537", ring: [], edges: [], overlays: [] },
  brief: {
    sections: [
      { id: "land-use", title: "Land use", disposition: "present", reason: JARRELL_BAD[0], data: { code: "A1", description: "Single-family residential", source: "cad-roll-address-join", sourceAdapter: "cad-property-land-use-v1" } },
      { id: "zoning", title: "Zoning", disposition: "refused", data: null, reason: JARRELL_BAD[1], refusal: { code: "engine-refused", reason: JARRELL_BAD[2], producer: "tx-rrc-pipeline-staged-v1" }, agentGuidance: JARRELL_BAD[3] },
      { id: "setbacks-envelope", title: "Setbacks", disposition: "refused", data: null, reason: JARRELL_BAD[4], sourceAdapter: "ml-global-building-footprints-v1" },
    ],
  },
  cityLimitsFact: { basis: JARRELL_BAD[6], sourceTier: "baked-facet-intel-v1" },
  maxImperviousFact: { note: JARRELL_BAD[5] },
});

describe("model-facing payload is whitelisted", () => {
  beforeEach(() => {
    process.env.PE_SHARE_SECRET = "test-share-secret";
    resetHostSessionsForTests();
  });
  afterEach(() => {
    delete process.env.PE_SHARE_SECRET;
  });
  const run = (body: Record<string, unknown>) => {
    const session = ingestHostSessionFromBody("user-1", {
      jsonrpc: "2.0",
      method: "initialize",
      params: { clientInfo: { name: "claude-ai" }, capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } } },
    });
    return applyHostTierToResult("get_smart_site", { content: [{ type: "text", text: JSON.stringify(body) }] }, session, "user-1");
  };

  for (const [name, make, bad] of [
    ["Burnet one-door", burnet, BURNET_BAD],
    ["Jarrell baked", jarrell, JARRELL_BAD],
  ] as const) {
    it(`${name}: every free-text leaf in content and structuredContent passes the customer-text check`, () => {
      const result = run(make() as never);
      const all: Array<{ path: string; s: string }> = [];
      leaves(result.structuredContent, ["structuredContent"], all);
      for (const part of result.content) {
        if (part.type !== "text" || typeof part.text !== "string") continue;
        try {
          leaves(JSON.parse(part.text), ["content"], all);
        } catch {
          all.push({ path: "content", s: part.text });
        }
      }
      expect(all.length).toBeGreaterThan(10);
      const failing = all.filter((l) => !isExemptLeaf(l.s) && !isCustomerText(l.s));
      expect(failing, JSON.stringify(failing.slice(0, 3))).toEqual([]);
      const text = JSON.stringify(result);
      for (const b of bad) expect(text, b).not.toContain(b);
      for (const w of ["engine-refused", "@empressaio", "tx-rrc-pipeline", "ml-global"]) expect(text, w).not.toContain(w);
      expect(all.filter((l) => !/^https?:/.test(l.s) && /-v\d\b/.test(l.s))).toEqual([]);
      expect(text).not.toMatch(/"(sourceAdapter|sourceTier)":"[^"]*(-v\d|_)/);
    });
  }

  it("Burnet: no bare FC, and the flood data leads with the majority zone and a headline", () => {
    const text = JSON.stringify(run(burnet() as never).structuredContent);
    expect(text).not.toContain('"FC"');
    const sc = run(burnet() as never).structuredContent as { brief: { sections: Array<{ id: string; data: Record<string, unknown> }> } };
    const fl = sc.brief.sections.find((s) => s.id === "flood")!.data;
    expect(fl.floodZone).toBe("X");
    expect(fl.floodHeadline).toBe("Mostly Zone X; 2% in a special flood hazard area (A, AE)");
    expect(Array.isArray(fl.zones) && fl.zones.length).toBe(3);
  });

  it("keeps state codes", () => {
    const text = JSON.stringify(run(burnet() as never).structuredContent);
    expect(text).toContain('"state":"held"');
    expect(text).toContain('"state":"not-loaded"');
    expect(text).toContain('"disposition":"refused"');
  });
});
