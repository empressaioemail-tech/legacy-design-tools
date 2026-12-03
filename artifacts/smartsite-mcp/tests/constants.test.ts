import { describe, expect, it } from "vitest";

import { LISTED_TOOLS, SMARTSITE_MCP_TOOLS, SERVER_NAME } from "../src/constants.js";
import { renderLlmsTxt } from "../src/health.js";
import { SMARTSITE_INSTRUCTIONS } from "../src/voice.js";

describe("smartsite-mcp constants", () => {
  it("lists exactly eighteen tools, and the listed ones are exactly these thirteen", () => {
    expect(SMARTSITE_MCP_TOOLS).toHaveLength(18);
    expect(new Set(SMARTSITE_MCP_TOOLS.map((t) => t.name)).size).toBe(18);
    expect(LISTED_TOOLS.map((t) => t.name)).toEqual([
      "find_parcel",
      "find_parcels",
      "find_nearest_parcels",
      "get_smart_site",
      "list_my_properties",
      "run_report",
      "my_account",
      "export_instrument",
      "create_screen",
      "add_to_screen",
      "list_screens",
      "save_property",
      "set_property_status",
    ]);
  });

  it("my_account is a listed, live, read-only account tool", () => {
    const t = SMARTSITE_MCP_TOOLS.find((x) => x.name === "my_account");
    expect(t?.readiness).toBe("live");
    expect(t?.description).toMatch(/which account or plan/);
    expect(t?.description).toMatch(/Read-only, no inputs/);
  });

  it("no listed tool title, description or the server instructions carry a retired or banned word", () => {
    const banned =
      /dossier|\bP-\d+|OPS-\d+|\bA-\d{2,}|Hauska|Smart Files|nationwide|Claude Sync|\batoms?\b|withheld|unruled|honest absence|Paid access/i;
    for (const t of LISTED_TOOLS) {
      expect(`${t.title} ${t.description}`, t.name).not.toMatch(banned);
    }
    expect(SMARTSITE_INSTRUCTIONS).not.toMatch(banned);
  });

  it("names the server Smart Site", () => {
    expect(SERVER_NAME).toBe("Smart Site");
  });

  it("marks both records pairs and ask_the_map blocked, each with a reason", () => {
    const blocked = SMARTSITE_MCP_TOOLS.filter((t) => t.readiness === "blocked");
    expect(blocked.map((t) => t.name).sort()).toEqual([
      "ask_the_map",
      "check_request",
      "list_purchased_records",
      "read_purchased_record",
      "request_records",
    ]);
    for (const tool of blocked) {
      expect(
        (tool as { blockedReason?: string }).blockedReason,
        `${tool.name} blockedReason`,
      ).toMatch(/^P-\d+( item \d+)?/);
    }
    const askTheMap = SMARTSITE_MCP_TOOLS.find((t) => t.name === "ask_the_map");
    expect((askTheMap as { blockedReason?: string }).blockedReason).toContain(
      "P-91 item 34",
    );
    // P-242 (this row): list_purchased_records / read_purchased_record are a
    // DIFFERENT, more recent governing decision than request_records /
    // check_request's P-85 item 4 — a future reader must trace to the right
    // one, so the two pairs carry distinct blockedReason values.
    for (const name of ["list_purchased_records", "read_purchased_record"] as const) {
      const tool = SMARTSITE_MCP_TOOLS.find((t) => t.name === name);
      expect((tool as { blockedReason?: string }).blockedReason).toBe("P-242");
    }
  });

  // export_instrument lists X-ray, Flood and Drainage, Terrain, Feasibility and
  // Site plan. The retired names "dossier" and "brief" are accepted by the
  // handler but never appear in the catalog (Words C6; tools.test.ts).
  it("export_instrument is live, lists the five kinds by their customer names, and never names the retired kinds", () => {
    const exportInstrument = SMARTSITE_MCP_TOOLS.find(
      (t) => t.name === "export_instrument",
    );
    expect(exportInstrument?.readiness).toBe("live");
    expect((exportInstrument as { blockedReason?: string }).blockedReason).toBeUndefined();
    for (const kind of ["xray", "flood", "terrain", "feasibility", "siteplan"]) {
      expect(exportInstrument?.description).toContain(kind);
    }
    for (const name of ["X-ray", "Flood and Drainage", "Terrain", "Feasibility", "Site plan"]) {
      expect(exportInstrument?.description).toContain(name);
    }
    expect(exportInstrument?.description).not.toMatch(/dossier|brief|kind_not_available/i);
    expect(exportInstrument?.description).toContain("in_progress");
    expect(exportInstrument?.description).not.toMatch(/\/tools\/export_instrument/);
  });

  it("descriptions do not promise a map, listings, or web search, and owner data is tiered", () => {
    const askTheMap = SMARTSITE_MCP_TOOLS.find((t) => t.name === "ask_the_map");
    expect(askTheMap?.description).not.toMatch(/visible map context/i);
    expect(askTheMap?.description).toContain("not_ready");
    const getSmartSite = SMARTSITE_MCP_TOOLS.find((t) => t.name === "get_smart_site");
    expect(getSmartSite?.description).toContain("upgrade_required");
    expect(getSmartSite?.description).toContain("Array cap 50");
    // H2 (2026-08-30): node bodies average 4,711 chars (largest 5,549); a
    // 50-id node batch is about 235,000, past what the host delivers to the panel.
    expect(getSmartSite?.description).toContain("array cap 25");
    expect(getSmartSite?.description).toMatch(/depth node: array cap 25/);
    expect(getSmartSite?.description).toMatch(/does not need to be saved/);
    expect(getSmartSite?.description).toContain("Owner name and mailing address are included for Studio and Team");
    expect(getSmartSite?.description).toContain("declared refusal");
    expect(getSmartSite?.description).not.toMatch(/does not carry at any depth/);
    expect(getSmartSite?.description).toContain("area figure is not available yet");
    const findParcel = SMARTSITE_MCP_TOOLS.find((t) => t.name === "find_parcel");
    expect(findParcel?.description).toContain("missClass");
    expect(findParcel?.description).toMatch(/not that the parcel does not exist/);
    // P-107 (OPS-16 A-072). find_parcel's own coverage claim was stale
    // ("Central Texas") relative to the store it actually queries, and the
    // description never told a caller the two miss classes mean opposite
    // things. Locked in here so a future edit cannot silently regress
    // either half of the fix.
    expect(findParcel?.description).toContain("out_of_coverage");
    expect(findParcel?.description).not.toMatch(/Central Texas/);
    const listScreens = SMARTSITE_MCP_TOOLS.find((t) => t.name === "list_screens");
    expect(listScreens?.description).toMatch(/does not open a board/);
    for (const name of ["save_property", "set_property_status"] as const) {
      const tool = SMARTSITE_MCP_TOOLS.find((t) => t.name === name);
      expect(tool?.description).toContain("New, Watching, Chasing, Passed");
    }
    // B2 (cortex S9, same cut): a duplicate is a row outcome, not a screen refuse.
    const createScreen =
      SMARTSITE_MCP_TOOLS.find((t) => t.name === "create_screen")?.description ?? "";
    expect(createScreen).not.toContain("duplicate_resolved_node");
    expect(createScreen).not.toMatch(/dedupe first/i);
    expect(createScreen).toContain("degraded.duplicates");
    expect(createScreen).toContain("not written twice");
    expect(
      SMARTSITE_MCP_TOOLS.find((t) => t.name === "add_to_screen")?.description,
    ).toContain("walk, saved, pasted");
  });
});

describe("llms.txt", () => {
  it("includes the hostname and every listed tool", () => {
    const txt = renderLlmsTxt("https://mcp.smartsite.cloud");
    expect(txt).toContain("mcp.smartsite.cloud");
    for (const tool of LISTED_TOOLS) expect(txt).toContain(tool.name);
  });

  // Operator, 2026-10-05: parked tools are not published at all (this replaces
  // P-109 item 3's "advertised not ready" line).
  it("publishes no parked tool and no not-ready marker", () => {
    const txt = renderLlmsTxt("https://mcp.smartsite.cloud");
    for (const tool of SMARTSITE_MCP_TOOLS.filter((t) => t.readiness === "blocked")) {
      expect(txt).not.toContain("`" + tool.name + "`");
    }
    expect(txt).not.toContain("not ready");
  });
});
