/**
 * /api/brokerage/v1/* — Property Brief Chrome extension API.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { anthropicChatShim } from "./anthropicChatShim";
import request from "supertest";
import { mintSessionToken } from "../lib/sessionToken";
import { DEFAULT_TENANT_ID } from "../middlewares/session";
import type { Express } from "express";
import { ctx } from "./test-context";

const TEST_API_KEY = "brokerage-test-key-001";
const TEST_SERVICE_TOKEN = "brokerage-service-token-test";

const retrieveAtomsForQuestionMock = vi.hoisted(() => vi.fn());
const geocodeAddressMock = vi.hoisted(() => vi.fn());
const completeChatMock = vi.hoisted(() => vi.fn());
const fetchBrokerageSiteContextMock = vi.hoisted(() => vi.fn());
const recordGtmEventMock = vi.hoisted(() => vi.fn());
// Defaults to true so existing tests (which rely on retrieveAtomsForQuestion
// resolving atoms and never exercise the "not configured" branch) keep their
// current substrateStatus/degradedReasons behavior unchanged.
const isSubstrateRetrievalConfiguredMock = vi.hoisted(() => vi.fn(() => true));

vi.mock("@workspace/db", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) throw new Error("brokerageBrief.test: ctx.schema not set");
      return ctx.schema.db;
    },
  };
});

vi.mock("@workspace/site-context/server", () => ({
  geocodeAddress: geocodeAddressMock,
}));

vi.mock("@workspace/codes", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/codes")>("@workspace/codes");
  return {
    ...actual,
    retrieveAtomsForQuestion: retrieveAtomsForQuestionMock,
    countAtomsForJurisdiction: vi.fn(async () => 10),
    isSubstrateRetrievalConfigured: isSubstrateRetrievalConfiguredMock,
  };
});

vi.mock("../lib/brokerageSiteContext", () => ({
  fetchBrokerageSiteContext: fetchBrokerageSiteContextMock,
  formatSiteContextForLlm: (ctx: { layers: unknown[] }) =>
    ctx.layers.length ? "Site context layers:\n- mock" : "",
  formatBrokerageContextForLlm: (input: {
    siteContext?: { layers: unknown[] };
    privateRestrictionsBlock?: string;
  }) => {
    const parts = [
      input.siteContext?.layers.length ? "Site context layers:\n- mock" : "",
      input.privateRestrictionsBlock ?? "",
    ].filter(Boolean);
    return parts.join("\n\n");
  },
  stripSiteContextForClient: (ctx: {
    placeKey: string;
    layers: Array<{ payload?: unknown; [key: string]: unknown }>;
  }) => ({
    placeKey: ctx.placeKey,
    layers: ctx.layers.map(({ payload: _payload, ...layer }) => layer),
  }),
  stripBriefPayloadForClient: (brief: Record<string, unknown>) => {
    const raw = brief.siteContext as
      | {
          placeKey: string;
          layers: Array<{ payload?: unknown; [key: string]: unknown }>;
        }
      | undefined;
    if (!raw) return brief;
    return {
      ...brief,
      siteContext: {
        placeKey: raw.placeKey,
        layers: raw.layers.map(({ payload: _payload, ...layer }) => layer),
      },
    };
  },
}));

vi.mock("../lib/recordGtmEvent", () => ({
  recordGtmEvent: recordGtmEventMock,
  GTM_CONSENT_VERSION: "2026-05-26-v1",
}));

vi.mock("../lib/briefingLlmClient", async () => {
  const actual = await vi.importActual<typeof import("../lib/briefingLlmClient")>(
    "../lib/briefingLlmClient",
  );
  return {
    ...actual,
    getBriefingLlmClient: vi.fn(async () => ({
      kind: "anthropic" as const,
      client: anthropicChatShim(completeChatMock),
    })),
  };
});

const { setupRouteTests } = await import("./setup");
const { resetBrokerageApiKeysForTests } = await import(
  "../middlewares/brokerageAuth"
);
const { __resetServiceApiKeyCacheForTests } = await import(
  "../lib/serviceToken"
);
const { setBriefingLlmClient } = await import("../lib/briefingLlmClient");
const {
  setResearchChatCivicHttpForTests,
  resetResearchChatCivicHttpForTests,
  assertLabeledWebSearchCitation,
} = await import("../lib/brokerageResearchChatWebSearch");
const { brokerageBriefRuns } = await import("@workspace/db");
const { eq } = await import("drizzle-orm");
const { SubstrateRetrievalError } = await import("@workspace/codes");

const hasDb =
  Boolean(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL) &&
  process.env.VITEST_DATABASE_STUB !== "1";

let getApp: () => Express;
if (hasDb) {
  setupRouteTests((g) => {
    getApp = g;
  });
}

const authHeaders = {
  Authorization: `Bearer ${TEST_API_KEY}`,
  "X-Hauska-Install-Id": "install-brief-test-aaaaaaaa",
};

const layVerdictsJson = JSON.stringify({
  verdicts: [
    {
      id: "adu",
      label: "ADU / guest house",
      status: "maybe",
      oneLine: "Local rules mention ADUs — confirm with the city.",
      detailParagraph: "Code hints at accessory dwelling rules; zoning still controls.",
    },
    {
      id: "flood",
      label: "Flood risk",
      status: "maybe",
      oneLine: "FEMA shows elevated flood exposure.",
      detailParagraph: "Budget for flood insurance and verify with your agent.",
    },
    {
      id: "major_restrictions",
      label: "Major restrictions",
      status: "maybe",
      oneLine: "Setbacks or rental rules may limit plans.",
      detailParagraph: "Review setbacks and STR rules before renovating.",
    },
    {
      id: "corpus_coverage",
      label: "Local code coverage",
      status: "yes",
      oneLine: "Hauska has adopted-code coverage for this city.",
      detailParagraph: "This is research, not a permit approval.",
    },
  ],
});

function mockLlmResponses() {
  completeChatMock.mockImplementation(
    async (opts: { system?: string }) => {
      const system = opts.system ?? "";
      if (system.includes("lay-friendly") || system.includes("verdicts")) {
        return layVerdictsJson;
      }
      if (system.includes("research assistant") || system.includes("property intel")) {
        return JSON.stringify({
          answer: "An ADU may be possible subject to zoning. Confirm with planning.",
        });
      }
      return JSON.stringify({
        headline: "ADU and setbacks may apply for this Bastrop lot.",
        body: "The code addresses accessory dwellings [1]. Agents should verify zoning.",
      });
    },
  );
}

const mockAtom = {
  id: "did:hauska:atom:bastrop-adu-1",
  sourceName: "bastrop_municode",
  jurisdictionKey: "bastrop_tx",
  codeBook: "MUNI_CODE",
  edition: "current",
  sectionNumber: "3.2.1",
  sectionTitle: "Accessory dwelling units",
  body: "ADUs shall comply with setback requirements in Section 5.4.",
  sourceUrl: "https://example.com/adu",
  score: 0.82,
  retrievalMode: "vector",
};

beforeEach(() => {
  process.env.BROKERAGE_API_KEYS = TEST_API_KEY;
  process.env.SERVICE_API_KEY = TEST_SERVICE_TOKEN;
  resetBrokerageApiKeysForTests();
  __resetServiceApiKeyCacheForTests();
  recordGtmEventMock.mockReset();
  geocodeAddressMock.mockReset();
  geocodeAddressMock.mockResolvedValue({
    latitude: 30.11,
    longitude: -97.32,
    jurisdictionCity: "Bastrop",
    jurisdictionState: "TX",
    jurisdictionFips: null,
    source: "nominatim",
    geocodedAt: new Date().toISOString(),
  });
  retrieveAtomsForQuestionMock.mockReset();
  retrieveAtomsForQuestionMock.mockResolvedValue([mockAtom]);
  isSubstrateRetrievalConfiguredMock.mockReset();
  isSubstrateRetrievalConfiguredMock.mockReturnValue(true);
  fetchBrokerageSiteContextMock.mockReset();
  fetchBrokerageSiteContextMock.mockResolvedValue({
    placeKey: "coord:30.00000:-97.00000",
    layers: [
      {
        layerKind: "fema-nfhl-flood-zone",
        adapterKey: "fema:nfhl-flood-zone",
        tier: "federal",
        status: "ok",
        summary: "Flood Zone AE (high-risk)",
      },
    ],
  });
  completeChatMock.mockReset();
  mockLlmResponses();
  setBriefingLlmClient({
    kind: "anthropic",
    client: anthropicChatShim(completeChatMock),
  });
  setResearchChatCivicHttpForTests(async () => {
    throw new Error("civic fetch disabled in brief suite unless a test injects");
  });
});

afterEach(() => {
  delete process.env.BROKERAGE_API_KEYS;
  delete process.env.SERVICE_API_KEY;
  resetBrokerageApiKeysForTests();
  __resetServiceApiKeyCacheForTests();
  setBriefingLlmClient(null);
  resetResearchChatCivicHttpForTests();
});

describe.skipIf(!hasDb)("GET /api/brief-coverage", () => {
  it("serves static coverage HTML without auth", async () => {
    const res = await request(getApp()).get("/api/brief-coverage");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/html/);
    expect(res.text).toContain("Central TX coverage");
  });
});

describe.skipIf(!hasDb)("POST /api/brokerage/v1/brief", () => {
  it("returns 401 without API key", async () => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
    expect(res.status).toBe(401);
  });

  it("extension_public is retired: a caller presenting the old chrome-extension key gets a real 401, not a granted tier (operator ruling 2026-09-07)", async () => {
    process.env.BROKERAGE_EXTENSION_PUBLIC_KEY = "formerly-real-extension-key";
    resetBrokerageApiKeysForTests();
    try {
      const res = await request(getApp())
        .post("/api/brokerage/v1/brief")
        .set({ Authorization: "Bearer formerly-real-extension-key" })
        .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe("unauthorized");
    } finally {
      delete process.env.BROKERAGE_EXTENSION_PUBLIC_KEY;
      resetBrokerageApiKeysForTests();
    }
  });

  it("returns validation_error errorClass on invalid body", async () => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.errorClass).toBe("validation_error");
  });

  it("runs brief with anthropic reasoning for Bastrop address", async () => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({
        address: "251 Cool Water Dr, Bastrop, TX 78602",
        source: "zillow",
      });

    expect(res.status).toBe(200);
    expect(res.body.runId).toBeTruthy();
    expect(res.body.jurisdiction).toBe("bastrop_tx");
    expect(res.body.siteContext.layers).toHaveLength(1);
    expect(res.body.siteContext.layers[0].layerKind).toBe(
      "fema-nfhl-flood-zone",
    );
    expect(fetchBrokerageSiteContextMock).toHaveBeenCalled();
    expect(res.body.sections).toHaveLength(5);
    expect(res.body.reasoningSummary.method).toBe("anthropic");
    expect(res.body.laySummary).toBeTruthy();
    expect(res.body.laySummary.verdicts.length).toBeGreaterThanOrEqual(3);
    expect(res.body.laySummary.verdicts[0].status).toMatch(
      /^(yes|maybe|no|unknown)$/,
    );
    expect(res.body.presentationMode).toBe("consumer");
    expect(retrieveAtomsForQuestionMock).toHaveBeenCalled();
    expect(completeChatMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(res.body.citations.length).toBeGreaterThan(0);
    const aduCitation = res.body.citations.find(
      (c: { snippet?: string; query?: string }) =>
        /adu|accessory|secondary unit/i.test(
          `${c.snippet ?? ""} ${c.query ?? ""}`,
        ),
    );
    expect(aduCitation).toBeTruthy();
    expect(res.body.atoms.inlineRefs.length).toBeGreaterThan(0);

    if (!ctx.schema) throw new Error("schema missing");
    const [row] = await ctx.schema.db
      .select()
      .from(brokerageBriefRuns)
      .where(eq(brokerageBriefRuns.id, res.body.runId))
      .limit(1);
    expect(row).toBeTruthy();
  });

  it("annotates an errored substrate and does not silently websearch", async () => {
    retrieveAtomsForQuestionMock.mockRejectedValue(
      new SubstrateRetrievalError(
        "http_error",
        "Code retrieval substrate returned HTTP 503",
        503,
      ),
    );

    const res = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });

    expect(res.status).toBe(200);
    expect(res.body.substrateStatus).toBe("error");
    expect(res.body.degradedReasons).toContain(
      "Code retrieval substrate unavailable; local code results may be incomplete",
    );
    expect(res.body.coverage).toEqual({
      degraded: true,
      reason:
        "Code retrieval substrate unavailable; local code results may be incomplete",
    });
    expect(res.body.localCodeSource).toBe("none");
    expect(res.body.citations).toEqual([]);
    expect(res.body.sections.every((section: { hits: unknown[] }) =>
      section.hits.length === 0,
    )).toBe(true);
  });

  it("refuses a signed-in user session on POST /brief with 403 (no brief price is ruled)", async () => {
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: "user-brief-refused" },
    });
    const res = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set({ Authorization: `Bearer ${token}` })
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("brief_not_available_to_user_sessions");
  });

  it("service token path skips install id and surfaces billable signal", async () => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set({ Authorization: `Bearer ${TEST_SERVICE_TOKEN}` })
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });

    expect(res.status).toBe(200);
    expect(res.body.runId).toBeTruthy();
    expect(res.headers["x-hauska-billable"]).toBe("property-brief-v1");
    expect(res.body.meta.metering).toEqual({
      billable: true,
      sku: "property-brief-v1",
    });
    expect(res.body.reasoningSummary.method).toBe("anthropic");
    expect(res.body.laySummary.verdicts.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!hasDb)("GET /api/brokerage/v1/brief/:runId", () => {
  it("returns persisted brief run for service token", async () => {
    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
    expect(briefRes.status).toBe(200);

    const getRes = await request(getApp())
      .get(`/api/brokerage/v1/brief/${briefRes.body.runId}`)
      .set({ Authorization: `Bearer ${TEST_SERVICE_TOKEN}` });

    expect(getRes.status).toBe(200);
    expect(getRes.body.runId).toBe(briefRes.body.runId);
    expect(getRes.body.reasoningSummary.method).toBe("anthropic");
    expect(getRes.body.laySummary).toBeTruthy();
  });

  it("returns 404 for unknown runId", async () => {
    const res = await request(getApp())
      .get("/api/brokerage/v1/brief/00000000-0000-4000-8000-000000000001")
      .set({ Authorization: `Bearer ${TEST_SERVICE_TOKEN}` });
    expect(res.status).toBe(404);
  });
});

describe.skipIf(!hasDb)("POST /api/brokerage/v1/brief/summarize", () => {
  it("returns anthropic summary with citations", async () => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/brief/summarize")
      .set(authHeaders)
      .send({
        address: "251 Cool Water Dr, Bastrop, TX 78602",
        jurisdiction: "bastrop_tx",
        corpusStatus: "in_corpus",
        atoms: [
          {
            atomDid: mockAtom.id,
            snippet: mockAtom.body,
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.headline).toBeTruthy();
    expect(res.body.html).toContain("<p>");
    expect(res.body.method).toBe("anthropic");
    expect(res.body.citations.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!hasDb)(
  "POST /api/brokerage/v1/research/narrative-section (OPS-16 P-120 item 6)",
  () => {
    it("rejects an unauthenticated caller — reuses the router's own auth gate, no bypass", async () => {
      const res = await request(getApp())
        .post("/api/brokerage/v1/research/narrative-section")
        .send({
          parcelNodeId: "48453:12345",
          facts: { zoning: { status: "present", district: "SF-3" } },
        });
      expect(res.status).toBe(401);
    });

    it("a real MCP service-token caller (the same SERVICE_API_KEY path hauska-mcp-server already uses) gets a real narrative with per-category markers", async () => {
      completeChatMock.mockResolvedValueOnce(
        "The parcel is zoned SF-3, permitting single-family residential use [zoning]. No flood hazard determination could be made for this parcel [flood].",
      );

      const res = await request(getApp())
        .post("/api/brokerage/v1/research/narrative-section")
        .set({ Authorization: `Bearer ${TEST_SERVICE_TOKEN}` })
        .send({
          parcelNodeId: "48453:12345",
          facts: {
            zoning: { status: "present", district: "SF-3" },
            flood: { status: "absent" },
          },
          courthouseDocuments: [
            { citation: "Deed Restriction 2019-004521", excerpt: "No mobile homes." },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.narrative).toContain("[zoning]");
      expect(res.body.narrative).toContain("[flood]");
      expect(res.body.generatedBy).toBe("anthropic");
      expect(typeof res.body.generatedAt).toBe("string");
      // Locked contract with hauska-engine: no citedSections field — the
      // caller derives it itself by scanning for its own facts keys.
      expect(res.body.citedSections).toBeUndefined();
    });

    it("400s on a missing parcelNodeId — the router's own validation, not a silent pass-through", async () => {
      const res = await request(getApp())
        .post("/api/brokerage/v1/research/narrative-section")
        .set({ Authorization: `Bearer ${TEST_SERVICE_TOKEN}` })
        .send({ facts: { zoning: { status: "present" } } });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("invalid_request");
    });

    it("falls back to rules-v1 honestly when the LLM returns nothing, never a fabricated narrative", async () => {
      completeChatMock.mockResolvedValueOnce(null);
      const res = await request(getApp())
        .post("/api/brokerage/v1/research/narrative-section")
        .set({ Authorization: `Bearer ${TEST_SERVICE_TOKEN}` })
        .send({
          parcelNodeId: "48453:12345",
          facts: { zoning: { status: "absent" } },
        });
      expect(res.status).toBe(200);
      expect(res.body.generatedBy).toBe("rules-v1");
      expect(res.body.narrative).toMatch(/unavailable/i);
    });
  },
);

describe.skipIf(!hasDb)("POST /api/brokerage/v1/research/chat", () => {
  it("returns 404 for unknown runId", async () => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        runId: "00000000-0000-4000-8000-000000000001",
        message: "Can the buyer add an ADU?",
        history: [],
      });
    expect(res.status).toBe(404);
  });

  it("answers with citations when run exists", async () => {
    completeChatMock.mockResolvedValueOnce(
      JSON.stringify({
        answer:
          "An ADU may be permitted subject to zoning [1]. Confirm with Bastrop planning.",
      }),
    );

    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
    expect(briefRes.status).toBe(200);

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        runId: briefRes.body.runId,
        message: "Can the buyer add an ADU?",
        history: [],
      });

    expect(chatRes.status).toBe(200);
    expect(chatRes.body.message).toMatch(/ADU/i);
    expect(chatRes.body.method).toBe("anthropic");
    expect(chatRes.body.sources).toBeDefined();
    expect(Array.isArray(chatRes.body.sources)).toBe(true);
    expect(chatRes.body.presentationMode).toBe("consumer");
    expect(retrieveAtomsForQuestionMock.mock.calls.length).toBeGreaterThan(5);
    const aduRetrievalCalls = retrieveAtomsForQuestionMock.mock.calls.filter(
      (c) =>
        /adu|accessory|guest house|secondary unit/i.test(
          String(c[0]?.question ?? ""),
        ),
    );
    expect(aduRetrievalCalls.length).toBeGreaterThan(0);
  });

  it("annotates a zero-atom substrate result without throwing, and still answers", async () => {
    retrieveAtomsForQuestionMock.mockReset();
    retrieveAtomsForQuestionMock.mockResolvedValue([]);
    isSubstrateRetrievalConfiguredMock.mockReturnValue(true);
    completeChatMock.mockResolvedValueOnce(
      JSON.stringify({
        answer: "An ADU may be permitted subject to zoning. Confirm with Bastrop planning.",
      }),
    );

    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
    expect(briefRes.status).toBe(200);

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        runId: briefRes.body.runId,
        message: "Can the buyer add an ADU?",
        history: [],
      });

    expect(chatRes.status).toBe(200);
    // The chat answer must still generate exactly as it does today — this
    // is observability/degrade-signaling only, not a behavior gate.
    expect(chatRes.body.message).toMatch(/ADU/i);
    expect(chatRes.body.substrateStatus).toBe("error");
    expect(
      chatRes.body.degradedReasons.some((r: string) =>
        /substrate returned zero atoms for \d+ queries \(jurisdiction=bastrop_tx\)/.test(
          r,
        ),
      ),
    ).toBe(true);
  });

  it("does not set substrateStatus/degradedReasons on a healthy non-zero retrieval", async () => {
    isSubstrateRetrievalConfiguredMock.mockReturnValue(true);
    completeChatMock.mockResolvedValueOnce(
      JSON.stringify({
        answer: "An ADU may be permitted subject to zoning [1]. Confirm with Bastrop planning.",
      }),
    );

    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
    expect(briefRes.status).toBe(200);

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        runId: briefRes.body.runId,
        message: "Can the buyer add an ADU?",
        history: [],
      });

    expect(chatRes.status).toBe(200);
    expect(chatRes.body.substrateStatus).toBeUndefined();
    expect(chatRes.body.degradedReasons).toBeUndefined();
  });

  it("accepts message + address without runId when a brief exists", async () => {
    completeChatMock.mockResolvedValueOnce(
      JSON.stringify({
        answer: "Setbacks depend on zoning [1].",
      }),
    );

    const address = "251 Cool Water Dr, Bastrop, TX 78602";
    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address });
    expect(briefRes.status).toBe(200);

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        address,
        message: "What are the setbacks?",
        history: [],
      });

    expect(chatRes.status).toBe(200);
    expect(chatRes.body.message).toMatch(/setback/i);
  });

  it("answers area questions from map context without a brief run", async () => {
    completeChatMock.mockResolvedValueOnce(
      JSON.stringify({
        answer:
          "Rent looks strongest on Oak St parcels with higher rent estimates in your map view.",
      }),
    );

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        message: "Where is rent strongest in what I am looking at?",
        history: [],
        areaContext: {
          scope: "area",
          jurisdictionKey: "bastrop_tx",
          jurisdictionCity: "Bastrop",
          jurisdictionState: "TX",
          activeFilters: { minRent: 1800 },
          visibleParcels: [
            {
              address: "100 Oak St, Bastrop, TX",
              rentZestimate: 2200,
              verdict: "keep",
            },
            {
              address: "200 Pine St, Bastrop, TX",
              rentZestimate: 1600,
              verdict: "pass",
            },
          ],
        },
      });

    expect(chatRes.status).toBe(200);
    expect(chatRes.body.areaContextApplied).toBe(true);
    expect(chatRes.body.message).toMatch(/rent/i);
  });

  it("logs starter_prompt_selected when starterPromptId is sent", async () => {
    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({
        address: "251 Cool Water Dr, Bastrop, TX 78602",
        starterPromptId: "adu",
        personaBucket: "owner_buyer",
      });
    expect(briefRes.status).toBe(200);

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        runId: briefRes.body.runId,
        message: "Could we add an ADU?",
        history: [],
        starterPromptId: "adu",
        personaBucket: "owner_buyer",
      });
    expect(chatRes.status).toBe(200);

    const starterEvents = recordGtmEventMock.mock.calls.filter(
      (c) => c[0]?.eventType === "starter_prompt_selected",
    );
    expect(starterEvents.length).toBeGreaterThanOrEqual(2);
    expect(starterEvents[0]![0].payload).toMatchObject({
      starterPromptId: "adu",
      personaBucket: "owner_buyer",
    });
  });

  it("corpus-miss school question cites websearch: and not unlabeled web text", async () => {
    retrieveAtomsForQuestionMock.mockResolvedValue([]);
    setResearchChatCivicHttpForTests(async (url) => ({
      status: 200,
      body: "<html><body>Bastrop ISD attendance zones.</body></html>",
      finalUrl: url,
    }));
    completeChatMock.mockResolvedValueOnce(
      JSON.stringify({
        answer: "School assignment is published by Bastrop ISD as a web-search backup.",
      }),
    );

    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address: "906 Chestnut St, Bastrop, TX 78602" });
    expect(briefRes.status).toBe(200);

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        runId: briefRes.body.runId,
        message: "What school assignment is this parcel in?",
        history: [],
      });

    expect(chatRes.status).toBe(200);
    const web = (chatRes.body.sources as Array<{ atomDid: string; label?: string; snippet?: string; disclosure?: string; source?: string }>).filter(
      (s) => s.atomDid.startsWith("websearch:"),
    );
    expect(web.length).toBeGreaterThan(0);
    for (const s of web) {
      assertLabeledWebSearchCitation(s);
    }
    expect(
      (chatRes.body.sources as Array<{ atomDid: string }>).some((s) =>
        s.atomDid.startsWith("websearch:"),
      ),
    ).toBe(true);
  });

  it("corpus-hit ADU chat does not add a websearch: citation", async () => {
    const briefRes = await request(getApp())
      .post("/api/brokerage/v1/brief")
      .set(authHeaders)
      .send({ address: "251 Cool Water Dr, Bastrop, TX 78602" });
    expect(briefRes.status).toBe(200);

    const chatRes = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(authHeaders)
      .send({
        runId: briefRes.body.runId,
        message: "Can the buyer add an ADU?",
        history: [],
      });

    expect(chatRes.status).toBe(200);
    expect(
      (chatRes.body.sources as Array<{ atomDid: string }>).some((s) =>
        s.atomDid.startsWith("websearch:"),
      ),
    ).toBe(false);
    expect(
      (chatRes.body.sources as Array<{ atomDid: string }>).some((s) =>
        s.atomDid === mockAtom.id,
      ),
    ).toBe(true);
  });
});
