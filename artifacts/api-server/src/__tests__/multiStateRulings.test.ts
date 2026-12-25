import { describe, expect, it, vi } from "vitest";

const create = vi.fn(async () => ({ content: [], stop_reason: "end_turn" }));
vi.mock("../lib/briefingLlmClient", async () => ({
  ...(await vi.importActual<typeof import("../lib/briefingLlmClient")>("../lib/briefingLlmClient")),
  getBriefingLlmClient: vi.fn(async () => ({
    kind: "anthropic" as const,
    client: { beta: { messages: { create } } },
  })),
}));
vi.mock("../lib/cellServeRule", () => ({
  loadCellServeDecision: vi.fn(async () => ({ serve: "current-path" })),
}));

import {
  parseOneDoorRecord,
  transportFailedRecord,
} from "../lib/oneDoor/oneDoorReaderClient";
import { interpretParcelRecordCell } from "../lib/parcelRecordCellRead";
import { loadWellFactForServe } from "../lib/wellFactServeCutover";
import { loadSpecialDistrictFactForServe } from "../lib/specialDistrictFactServeCutover";
import { loadAgValuationFactForServe } from "../lib/agValuationFactServeCutover";
import { loadPipelineFactAtom } from "../lib/pipelineFactRead";
import { loadCityLimitsFactForServe } from "../lib/cityLimitsFactServeCutover";
import {
  generateNarrativeSection,
  generateReasoningSummary,
  generateResearchChat,
  generateSummarize,
  NO_SALE_PRICES_RULE,
  RESEARCH_CHAT_RECORD_ONLY_RULES,
} from "../lib/brokerageBriefLlm";
import { generateLaySummary } from "../lib/propertyBriefLaySummary";
import { PE_HELP_WIDGET_SYSTEM_PROMPT } from "../lib/peHelpWidgetPrompt";

const OUTSIDE = ["12086:30-1234", "49035:16-06-101"];
const WORDS = "Does not apply outside Texas.";
const CODE = "TEXAS_ONLY_NOT_APPLICABLE";

const body = (parcelNodeId: string, facts: Record<string, unknown>) => ({
  contract: "one-door-v1",
  mode: "on",
  parcelNodeId,
  facts,
});
const src = { adapter: null, vintage: null, asOf: null };

describe("one-door record", () => {
  const facts = {
    wells: { state: "not-on-record", words: "Not on record.", source: src },
    agValuation: { state: "value", words: "", value: 1, source: src },
    zoningDistrict: { state: "not-applicable", words: "No zoning here.", source: src },
    yearBuilt: { state: "not-on-record", words: "Not on record.", source: src },
    landUseCode: { state: "not-applicable", words: CODE, source: src },
  };

  it.each(OUTSIDE)("applies the state rules to %s", (id) => {
    const out = parseOneDoorRecord(body(id, facts), id)!.facts;
    for (const rail of ["wells", "agValuation", "pipelines", "specialDistricts", "landUseCode"]) {
      expect(out[rail]).toMatchObject({ state: "not-applicable", words: WORDS, detail: { reasonCode: CODE } });
      expect(out[rail]!.value).toBeUndefined();
    }
    expect(out.zoningDistrict).toMatchObject({
      state: "not-on-record",
      words: "Zoning is not on record for this parcel.",
    });
    expect(out.yearBuilt).toMatchObject({ state: "not-on-record", words: "Not on record." });
    const failed = transportFailedRecord(id, ["wells", "flood"]).facts;
    expect(failed.wells!.words).toBe(WORDS);
    expect(failed.flood!.state).toBe("failed");
  });

  it("leaves a Texas record as sent", () => {
    const id = "48453:280238";
    const { landUseCode: _code, ...texas } = facts;
    expect(parseOneDoorRecord(body(id, texas), id)!.facts).toEqual(texas);
    expect(transportFailedRecord(id, ["wells"]).facts.wells!.state).toBe("failed");
  });
});

describe("typed reads outside Texas", () => {
  it.each(OUTSIDE)("does not apply for %s", async (id) => {
    for (const load of [loadWellFactForServe, loadSpecialDistrictFactForServe, loadAgValuationFactForServe, loadPipelineFactAtom]) {
      expect(await load(id)).toMatchObject({ state: "refused", code: CODE, reason: WORDS });
    }
    const city = await loadCityLimitsFactForServe(id, { longitude: -80.2, latitude: 25.8 });
    expect(city.status).toBe("unmeasured");
    expect(city.etjReasonCode).toBe(CODE);
    expect(city.basis).toBe(`City limits are not on record for this parcel. ETJ: ${WORDS}`);
  });

  it("words the reason code on a stored cell", () => {
    const cell = interpretParcelRecordCell("12086:1", "wells", { kind: "not-applicable", reason: CODE }, []);
    expect(JSON.stringify(cell)).toContain(WORDS);
    expect(JSON.stringify(cell)).not.toContain(CODE);
  });
});

describe("brief prompts", () => {
  const base = { address: "1 Main", corpusStatus: "no_match", atoms: [], finishedAt: "2026-01-01T00:00:00Z" };
  async function systems(countyFips: string | null, jurisdiction: string | null): Promise<string[]> {
    create.mockClear();
    const input = { ...base, countyFips, jurisdiction };
    await generateReasoningSummary(input);
    await generateSummarize(input);
    await generateLaySummary({ ...input, presentationMode: "consumer" });
    await generateResearchChat({ ...input, message: "q", history: [] });
    await generateNarrativeSection({ parcelNodeId: countyFips ? `${countyFips}:1` : "48453:1", facts: {} });
    return (create.mock.calls as unknown as Array<[{ system: string }]>).map((c) => c[0].system);
  }

  it.each([["12086", "Florida"], ["49035", "Utah"]])("forbids sale prices for %s", async (fips, name) => {
    const all = await systems(fips, null);
    expect(all).toHaveLength(5);
    for (const s of all) {
      expect(s).toContain(NO_SALE_PRICES_RULE);
      expect(s).not.toContain("Texas");
    }
    expect(all.filter((s) => s.includes(`You are a ${name} `))).toHaveLength(4);
  });

  it("keeps the Texas prompts", async () => {
    const all = await systems("48453", "austin_tx");
    expect(all).toEqual(await systems(null, "austin_tx"));
    expect(all[0]!.startsWith("You are a Texas real estate agent diligence assistant for investor-radar. ")).toBe(true);
    expect(all[1]).toBe(
      "You are a Texas real estate agent diligence assistant. Summarize the provided municipal code atom snippets for a listing brief. Require inline [n] citations matching the source numbers. No compliance guarantees. Respond with JSON only: {\"headline\": string, \"body\": string (plain text)}.",
    );
    expect(all[3]).toContain(RESEARCH_CHAT_RECORD_ONLY_RULES.join(" "));
    for (const s of all) expect(s).not.toContain(NO_SALE_PRICES_RULE);
  });

  it("keeps the help-widget coverage sentence", () => {
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toContain(
      "Smart Site covers Texas counties on record; say that, and nothing broader.",
    );
    expect(PE_HELP_WIDGET_SYSTEM_PROMPT).toContain("never imply coverage beyond Texas.");
  });
});
