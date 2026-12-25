import { describe, expect, it, vi } from "vitest";
import { coveredStatesPhrase as registryPhrase, COVERED_STATE_FIPS, STATES_BY_FIPS, TEXAS_ONLY_NOT_APPLICABLE as REGISTRY_CODE, TEXAS_ONLY_WORDS as REGISTRY_WORDS } from "../../../lib/cad-ingest/src/states";
import { COVERAGE, COVERED_STATE_NAMES, TEXAS_ONLY_NOT_APPLICABLE, TEXAS_ONLY_WORDS } from "../src/coverage";
import { customerizePayload } from "../src/customer-payload";

async function texts() {
  vi.resetModules();
  const [voice, constants, prompts, honesty] = await Promise.all([
    import("../src/voice"),
    import("../src/constants"),
    import("../src/prompts"),
    import("../src/tool-honesty"),
  ]);
  const find = constants.SMARTSITE_MCP_TOOLS.find((t) => t.name === "find_parcel")!.description;
  const read = constants.SMARTSITE_MCP_TOOLS.find((t) => t.name === "get_smart_site")!.description;
  return {
    instructions: voice.SMARTSITE_INSTRUCTIONS,
    find,
    read,
    prompt: prompts.SMARTSITE_PROMPTS[0]!.description,
    countyGuidance: honesty.COUNTY_OUT_OF_COVERAGE_GUIDANCE,
    outside: honesty.outOfCoverageAgentGuidance(),
  };
}

describe("coverage and state applicability text", () => {
  it("matches the state registry", () => {
    expect(COVERED_STATE_NAMES).toEqual(COVERED_STATE_FIPS.map((f) => STATES_BY_FIPS[f]!.name));
    expect(COVERAGE).toBe(registryPhrase());
    expect([TEXAS_ONLY_NOT_APPLICABLE, TEXAS_ONLY_WORDS]).toEqual([REGISTRY_CODE, REGISTRY_WORDS]);
  });

  it("keeps today's Texas strings", async () => {
    const t = await texts();
    expect(t.instructions).toContain("You are answering as Smart Site, a Texas property-intelligence service.");
    expect(t.instructions).toContain("Coverage: Texas counties on record; outside that, say Smart Site does not cover the place yet.");
    expect(t.find).toContain("Find one Texas property (address, parcel id, near, or street). Full rules: ");
    expect(t.find).toContain("from county parcel records, for Texas counties on record (the list of counties grows");
    expect(t.read).toContain("Any property in Texas counties on record; it does not need to be saved or on a list.");
    expect(t.prompt).toBe("Zoning, land use, flood and setbacks for one Texas address, with its map card.");
    expect(t.countyGuidance).toContain("in a Texas county Smart Site does not serve yet. Say that plainly");
    expect(t.outside).toContain("Smart Site's parcel data covers Texas today; coverage is expanding over time");
  });

  it("names every covered state", async () => {
    vi.doMock("../src/coverage", async (original) => ({
      ...(await original<typeof import("../src/coverage")>()),
      COVERAGE: "Texas and Florida",
    }));
    const t = await texts();
    vi.doUnmock("../src/coverage");
    for (const s of Object.values(t)) expect(s).toContain("Texas and Florida");
    expect(t.instructions).toContain("Coverage: Texas and Florida counties on record");
  });

  it("words the reason code and keeps it in reasonCode", () => {
    const out = customerizePayload({
      state: "not-applicable",
      reason: TEXAS_ONLY_NOT_APPLICABLE,
      words: TEXAS_ONLY_WORDS,
      detail: { reasonCode: TEXAS_ONLY_NOT_APPLICABLE },
    });
    expect(out).toEqual({
      state: "not-applicable",
      reason: TEXAS_ONLY_WORDS,
      words: TEXAS_ONLY_WORDS,
      detail: { reasonCode: TEXAS_ONLY_NOT_APPLICABLE },
    });
  });
});
