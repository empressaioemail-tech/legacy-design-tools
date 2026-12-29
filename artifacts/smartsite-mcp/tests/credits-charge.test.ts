import { describe, expect, it, vi } from "vitest";

import { MCP_TOOL_COSTS, mcpToolCost } from "@workspace/db/smartsite-credits";

// The REAL credits module (the shared setup stubs it for the tool tests).
const credits = await vi.importActual<typeof import("../src/credits.js")>("../src/credits.js");
const { planToolCharge, beginToolCharge, settleToolCharge, REPORT_RUN_WINDOW_MS } = credits;

const CONFIG = { baseUrl: "http://cortex.test", serviceApiKey: "k" };

function fetchReturning(status: number, body: unknown) {
  const calls: { path: string; body: Record<string, unknown>; userId?: string }[] = [];
  const fetchImpl = vi.fn(async (_c: unknown, path: string, init?: { body?: string; userId?: string }) => {
    calls.push({ path, body: init?.body ? JSON.parse(init.body) : {}, userId: init?.userId });
    return new Response(JSON.stringify(body), { status });
  });
  return { fetchImpl: fetchImpl as never, calls };
}

describe("what each MCP call charges (read from the one catalog)", () => {
  it("every priced tool in the spec's table is in the catalog, and nothing else costs more than an AI action", () => {
    expect(MCP_TOOL_COSTS.find_parcel).toEqual({ kind: "flat", credits: 2 });
    expect(MCP_TOOL_COSTS.find_nearest_parcels).toEqual({ kind: "flat", credits: 2 });
    expect(MCP_TOOL_COSTS.get_smart_site).toEqual({ kind: "action", action: "lookup" });
    expect(MCP_TOOL_COSTS.export_instrument).toEqual({ kind: "report" });
    expect(MCP_TOOL_COSTS.create_screen).toEqual({ kind: "per_parcel", action: "screen_parcel" });
    expect(MCP_TOOL_COSTS.save_property).toEqual({ kind: "starts_watch" });
    expect(mcpToolCost("some_future_tool")).toEqual({ kind: "flat", credits: 2 });
  });

  it("flat tools charge one AI action; screens and watches charge nothing here (their routes do)", () => {
    for (const t of ["find_parcel", "find_nearest_parcels", "list_screens", "list_my_properties", "set_property_status", "my_account"]) {
      expect(planToolCharge(t, {})).toEqual({ kind: "flat" });
    }
    expect(planToolCharge("create_screen", { queries: ["a"] })).toEqual({ kind: "none" });
    expect(planToolCharge("add_to_screen", { parcelNodeId: "48021:1" })).toEqual({ kind: "none" });
    expect(planToolCharge("save_property", { parcelNodeId: "48021:1" })).toEqual({ kind: "none" });
  });

  it("place_my_plan is free: reading, placing and moving the person's own plan charge nothing (Nick 12-13)", () => {
    for (const action of ["show", "place", "move"]) {
      expect(planToolCharge("place_my_plan", { parcelNodeId: "48485:102346", action })).toEqual({ kind: "none" });
    }
  });

  it("get_smart_site: the node read is the lookup per id (no extra 2c); the stub read is a 2c action", () => {
    expect(planToolCharge("get_smart_site", { parcelNodeId: "48021:34137" })).toEqual({ kind: "lookup", parcelNodeIds: ["48021:34137"] });
    expect(planToolCharge("get_smart_site", { parcelNodeId: ["48021:1", "48021:2"], depth: "node" })).toEqual({
      kind: "lookup",
      parcelNodeIds: ["48021:1", "48021:2"],
    });
    expect(planToolCharge("get_smart_site", { parcelNodeId: "48021:1", depth: "stub" })).toEqual({ kind: "flat" });
    const longList = Array.from({ length: 12 }, (_, i) => `48021:${i + 1}`);
    expect(planToolCharge("get_smart_site", { parcelNodeId: longList })).toEqual({ kind: "flat" });
  });

  it("export_instrument charges that report's price by kind; the retired X-ray is not priced", () => {
    expect(planToolCharge("export_instrument", { parcelNodeId: "48021:1", kind: "feasibility" })).toEqual({
      kind: "report", reportKind: "feasibility", parcelNodeId: "48021:1",
    });
    expect(planToolCharge("export_instrument", { parcelNodeId: "48021:1", kind: "flood" })).toMatchObject({ kind: "report", reportKind: "flood" });
    expect(planToolCharge("export_instrument", { parcelNodeId: "48021:1", kind: "siteplan" })).toMatchObject({ kind: "report", reportKind: "siteplan" });
    expect(planToolCharge("export_instrument", { parcelNodeId: "48021:1", kind: "terrain" })).toMatchObject({ kind: "report", reportKind: "terrain" });
    expect(planToolCharge("export_instrument", { parcelNodeId: "48021:1", kind: "xray" })).toEqual({ kind: "none" });
    expect(planToolCharge("run_report", { parcelNodeId: "48021:1" })).toEqual({ kind: "lookup", parcelNodeIds: ["48021:1"] });
  });
});

describe("beginToolCharge: charge before the call runs", () => {
  it("a flat call is charged once through the ledger route, as the caller", async () => {
    const r = fetchReturning(200, { charged: true, credits: 2, refs: ["mcp:find_parcel:abc12345"], paidParcels: [] });
    const out = await beginToolCharge(
      { userId: "u1", devRole: false, tool: "find_parcel", args: { query: "x" } },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, newCallId: () => "abc12345" },
    );
    expect(out.ok).toBe(true);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ path: "/api/property-explorer/v1/credits/mcp-charge", userId: "u1", body: { callId: "abc12345", tool: "find_parcel", kind: "flat" } });
  });

  it("the lookup is charged per property; the paid properties come back for the owner fields and the engine", async () => {
    const r = fetchReturning(200, { charged: true, credits: 100, refs: ["lookup:48021:1:mcp:c1"], paidParcels: ["48021:1"] });
    const out = await beginToolCharge(
      { userId: "u1", devRole: false, tool: "get_smart_site", args: { parcelNodeId: "48021:1" } },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, newCallId: () => "c1c1c1c1" },
    );
    expect(out).toMatchObject({ ok: true, charge: { lookupPaid: true, paidParcels: ["48021:1"] } });
    expect(r.calls[0]!.body).toMatchObject({ kind: "lookup", parcelNodeIds: ["48021:1"] });
  });

  it("a report run is keyed to a stable run window, so asking again for the same file is free", async () => {
    const r = fetchReturning(200, { charged: true, credits: 1000, refs: ["r"], paidParcels: [] });
    const t0 = 5 * REPORT_RUN_WINDOW_MS + 1000;
    for (const t of [t0, t0 + 60_000]) {
      await beginToolCharge(
        { userId: "u1", devRole: false, tool: "export_instrument", args: { parcelNodeId: "48021:1", kind: "feasibility" } },
        { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl, now: () => t },
      );
    }
    expect(r.calls[0]!.body.runKey).toBe(r.calls[1]!.body.runKey);
    expect(r.calls[0]!.body).toMatchObject({ kind: "report", reportKind: "feasibility", parcelNodeIds: ["48021:1"] });
  });

  it("a retry after a failed (reversed) run starts a new run; asking again after that success is free (bug 2026-12-13)", async () => {
    // a tiny ledger: a reversed ref is refused ref_reused, a paid ref is free, a new ref is charged
    const reversed = new Set<string>(["mcp-5"]);
    const paid = new Set<string>();
    const calls: string[] = [];
    const fetchImpl = (async (_c: unknown, _p: string, init?: { body?: string }) => {
      const runKey = String(JSON.parse(init!.body!).runKey);
      calls.push(runKey);
      if (reversed.has(runKey)) return new Response(JSON.stringify({ error: "ref_reused", message: "That run was already reversed; start a new one.", balanceCredits: 999288, neededCredits: 500 }), { status: 402 });
      if (paid.has(runKey)) return new Response(JSON.stringify({ charged: false, refs: [], paidParcels: [] }), { status: 200 });
      paid.add(runKey);
      return new Response(JSON.stringify({ charged: true, credits: 500, refs: [runKey], paidParcels: [] }), { status: 200 });
    }) as never;
    const t = 5 * REPORT_RUN_WINDOW_MS + 1000;
    const run = () => beginToolCharge(
      { userId: "u1", devRole: false, tool: "export_instrument", args: { parcelNodeId: "48053:22871", kind: "terrain" } },
      { loadConfig: () => CONFIG, fetchImpl, now: () => t },
    );
    const retry = await run();
    expect(retry.ok).toBe(true);
    if (retry.ok) expect(retry.charge.refs).toEqual(["mcp-5-r1"]);
    expect(calls).toEqual(["mcp-5", "mcp-5-r1"]);
    const again = await run();
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.charge.refs).toEqual([]); // the same file again: not charged again
  });

  it("a run key walk is bounded: a ledger that refuses every key ends in the credit notice, not a loop", async () => {
    const r = fetchReturning(402, { error: "ref_reused", message: "That run was already reversed; start a new one." });
    const out = await beginToolCharge(
      { userId: "u1", devRole: false, tool: "export_instrument", args: { parcelNodeId: "48021:1", kind: "terrain" } },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl },
    );
    expect(out.ok).toBe(false);
    expect(r.calls.length).toBeLessThanOrEqual(9);
  });

  it("a lookup refused ref_reused is not retried (only report runs walk keys)", async () => {
    const r = fetchReturning(402, { error: "ref_reused" });
    await beginToolCharge({ userId: "u1", devRole: false, tool: "get_smart_site", args: { parcelNodeId: "48021:1" } }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl });
    expect(r.calls.length).toBe(1);
  });

  it("an out-of-credit or add-a-card refusal is the credit notice (never a plan notice), and nothing runs", async () => {
    const r = fetchReturning(402, { error: "add_card", message: "You've used your free credit. Add a card to keep going.", button: "add_card", balanceCredits: 0, neededCredits: 100 });
    const out = await beginToolCharge(
      { userId: "u1", devRole: false, tool: "get_smart_site", args: { parcelNodeId: "48021:1" } },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl },
    );
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.result.isError).toBe(true);
    const body = JSON.parse((out.result.content[0] as { text: string }).text);
    expect(body).toMatchObject({ status: "credit_required", reason: "add_card", button: "add_card" });
    expect(body).not.toHaveProperty("neededCredits");
    expect(body.reasonDisplayText).toContain("Add a card to keep going");
    expect(body.reasonDisplayText).toContain("https://smartsite.cloud/?account=credits");
    expect(JSON.stringify(body)).not.toMatch(/upgrade|plan/i);
  });

  it("a failed payment says paid actions are paused", async () => {
    const r = fetchReturning(402, { error: "payment_failed", message: "Your last bill didn't go through, so paid actions are paused. Update your card to keep going. Your saved properties and free features are unchanged.", button: "update_card" });
    const out = await beginToolCharge(
      { userId: "u1", devRole: false, tool: "find_parcel", args: {} },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl },
    );
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(JSON.parse((out.result.content[0] as { text: string }).text)).toMatchObject({ status: "credit_required", reason: "payment_failed", button: "update_card" });
  });

  it("if billing cannot be reached nothing runs and nothing is charged (fails closed)", async () => {
    const noConfig = await beginToolCharge({ userId: "u1", devRole: false, tool: "find_parcel", args: {} }, { loadConfig: () => null });
    expect(noConfig.ok).toBe(false);
    const down = fetchReturning(503, {});
    const out = await beginToolCharge({ userId: "u1", devRole: false, tool: "find_parcel", args: {} }, { loadConfig: () => CONFIG, fetchImpl: down.fetchImpl });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(JSON.parse((out.result.content[0] as { text: string }).text).reason).toBe("billing_unavailable");
  });

  it("an operator account is never charged, and no ledger call is made", async () => {
    const r = fetchReturning(200, {});
    const out = await beginToolCharge({ userId: "ops", devRole: true, tool: "export_instrument", args: { parcelNodeId: "48021:1", kind: "terrain" } }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl });
    expect(out.ok).toBe(true);
    expect(r.calls).toHaveLength(0);
  });

  it("tools with their own charge (screens, watch) make no ledger call from here", async () => {
    const r = fetchReturning(200, {});
    const out = await beginToolCharge({ userId: "u1", devRole: false, tool: "create_screen", args: { queries: ["a"] } }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl });
    expect(out.ok).toBe(true);
    expect(r.calls).toHaveLength(0);
  });
});

describe("settleToolCharge: a failed call is given back", () => {
  const charge = { refs: ["ref-a", "ref-b"], lookupPaid: false, paidParcels: [] as string[] };

  it("an error result reverses exactly the references this call charged", async () => {
    const r = fetchReturning(200, { reversed: true, credits: 1000 });
    await settleToolCharge(
      { userId: "u1", charge, result: { content: [{ type: "text", text: "{}" }], isError: true } },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl },
    );
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ path: "/api/property-explorer/v1/credits/mcp-reverse", userId: "u1", body: { refs: ["ref-a", "ref-b"] } });
  });

  it("a thrown call is also given back", async () => {
    const r = fetchReturning(200, {});
    await settleToolCharge({ userId: "u1", charge, result: undefined }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl });
    expect(r.calls).toHaveLength(1);
  });

  it("a successful call keeps its charge", async () => {
    const r = fetchReturning(200, {});
    await settleToolCharge(
      { userId: "u1", charge, result: { content: [{ type: "text", text: "{}" }], isError: false } },
      { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl },
    );
    expect(r.calls).toHaveLength(0);
  });

  it("nothing charged means nothing to give back", async () => {
    const r = fetchReturning(200, {});
    await settleToolCharge({ userId: "u1", charge: { refs: [], lookupPaid: false, paidParcels: [] }, result: undefined }, { loadConfig: () => CONFIG, fetchImpl: r.fetchImpl });
    expect(r.calls).toHaveLength(0);
  });
});
