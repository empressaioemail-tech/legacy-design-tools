/**
 * QA 12-30 (48021:121413). One Flood and Drainage run covers every format for 30 days: a later export reuses the ready
 * study and charges nothing. And the AI gets the study's headline numbers, not only a file link.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// The REAL charging code (the shared setup stubs it), against a stand-in for the ledger route.
vi.mock("../src/credits.js", async (importOriginal) => await importOriginal<typeof import("../src/credits.js")>());

import { executeFloodDrainageExport } from "../src/flood-drainage-export.js";
import { floodHeadlineLines } from "../src/flood-headline.js";
import { liveBackend } from "../src/property-card-v2/live.js";
import { runWithAuth } from "../src/request-context.js";
import { runSmartsiteTool } from "../src/tools.js";

const PARCEL = "48021:121413";
const DAY = 86_400_000;
const STUDY = {
  wow: {
    stormFrames: [
      { returnPeriodYears: 10, depthInches: 6.1, deepestWaterFeet: 0.42, pondedAreaSqFt: 1234.4 },
      { returnPeriodYears: 25, depthInches: 7.9, deepestWaterFeet: 0.6, pondedAreaSqFt: 2000 },
      { returnPeriodYears: 100, depthInches: 11.2, deepestWaterFeet: 0.96, pondedAreaSqFt: 3456.7 },
    ],
  },
  reportExtras: { floor: { suggestedFt: 412.34 } },
};
const LINES = [
  "10-year storm: max water depth on the lot 0.4 ft, standing-water area 1,234 sq ft.",
  "100-year storm: max water depth on the lot 1.0 ft, standing-water area 3,457 sq ft.",
  "Suggested minimum floor elevation: 412.3 ft NAVD88.",
];

/** Engine and ledger. The ledger keeps the real rule: a report spend on this parcel within 30 days makes the next free. */
function world(opts: { completedAt: string; paidBefore?: boolean; gone?: boolean }) {
  const seen: string[] = [];
  const spends: string[] = opts.paidBefore ? ["flood_drainage:earlier"] : [];
  let completedAt = opts.completedAt;
  let gone = opts.gone === true;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname.endsWith("/credits/mcp-charge")) {
      if (spends.length > 0) return Response.json({ charged: false, refs: [], paidParcels: [PARCEL] });
      spends.push("flood_drainage:now");
      return Response.json({ charged: true, credits: 1000, refs: ["flood_drainage:now"], paidParcels: [PARCEL] });
    }
    if (url.pathname.endsWith("/credits/activity")) {
      return Response.json({ entries: spends.map(() => ({ kind: "spend", credits: -1000, action: "flood_drainage", parcelNodeId: PARCEL, at: new Date().toISOString() })) });
    }
    if (url.pathname.endsWith("/flood-drainage/study")) return Response.json({ data: { study: STUDY } });
    if (url.pathname.endsWith("/flood-drainage/refresh")) {
      gone = false;
      completedAt = new Date().toISOString();
      return Response.json({ state: "ready" }, { status: 202 });
    }
    if (url.pathname.endsWith("/flood-drainage/download")) {
      if (gone) return Response.json({ error: "artifact_evicted" }, { status: 410 });
      if (url.searchParams.get("format") === "csv-flood-drainage") return new Response("a,b", { headers: { "content-type": "text/csv" } });
      return new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
    }
    if (url.pathname.endsWith("/flood-drainage")) return Response.json({ state: "ready", completedAt });
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl: fetchImpl as typeof fetch, seen, spends };
}

function stubEnv(w: ReturnType<typeof world>) {
  vi.stubEnv("CORTEX_API_BASE_URL", "https://cortex.test.invalid");
  vi.stubEnv("SERVICE_API_KEY", "k");
  vi.stubEnv("HAUSKA_ENGINE_API_URL", "https://engine.test.invalid");
  vi.stubEnv("HAUSKA_ENGINE_API_KEY", "g");
  vi.stubGlobal("fetch", w.fetchImpl);
}

const auth = { userId: "u1", email: null, devRole: false };
const body = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]!.text);
const refreshes = (seen: string[]) => seen.filter((s) => s.endsWith("/refresh")).length;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("one flood run covers every format for 30 days", () => {
  it("a second export within 30 days charges zero, starts no new run and renders the asked format", async () => {
    const w = world({ completedAt: ago(7 * 3600_000), paidBefore: true });
    stubEnv(w);
    await runWithAuth(auth, async () => {
      for (const format of ["pdf", "csv", "geojson"]) {
        const out = body(await runSmartsiteTool("export_instrument", { parcelNodeId: PARCEL, kind: "flood", format }));
        expect(out).toMatchObject({ status: "ok", requestedFormat: format, studyRun: { reused: true } });
        expect(out.headline).toBe(LINES.join("\n"));
        expect(out.download).toBeDefined();
      }
    });
    expect(w.spends).toEqual(["flood_drainage:earlier"]);
    expect(refreshes(w.seen)).toBe(0);
  });

  it("the first run is charged once; the next format after it is free and recomposes nothing", async () => {
    const w = world({ completedAt: ago(60_000) });
    stubEnv(w);
    await runWithAuth(auth, async () => {
      expect(body(await runSmartsiteTool("export_instrument", { parcelNodeId: PARCEL, kind: "flood" })).studyRun).toBeUndefined();
      expect(body(await runSmartsiteTool("export_instrument", { parcelNodeId: PARCEL, kind: "flood", format: "csv" })).status).toBe("ok");
    });
    expect(w.spends).toEqual(["flood_drainage:now"]);
    expect(refreshes(w.seen)).toBe(0);
  });

  const deps = (w: ReturnType<typeof world>) => ({
    loadConfig: () => ({ baseUrl: "https://engine.test.invalid", gateToken: "g" }),
    fetchImpl: w.fetchImpl,
    sleepImpl: async () => {},
  });
  const args = { parcelNodeId: PARCEL, callerTier: "public-paid" as const };

  it("a covered study 29 days old is served; 31 days old is run again", async () => {
    const recent = world({ completedAt: ago(29 * DAY) });
    expect(body(await executeFloodDrainageExport(args, deps(recent))).status).toBe("ok");
    expect(refreshes(recent.seen)).toBe(0);
    const old = world({ completedAt: ago(31 * DAY) });
    await executeFloodDrainageExport(args, deps(old));
    expect(refreshes(old.seen)).toBe(1);
  });

  it("a reused study whose file is gone is run again, once", async () => {
    const w = world({ completedAt: ago(2 * DAY), gone: true });
    const out = body(await executeFloodDrainageExport(args, deps(w)));
    expect(out.status).toBe("ok");
    expect(out.studyRun).toBeUndefined();
    expect(refreshes(w.seen)).toBe(1);
  });
});

describe("the AI gets the study's headline numbers", () => {
  it("prints the study's own figures, and says not on record for one it does not hold", () => {
    expect(floodHeadlineLines({ data: { study: STUDY } })).toEqual(LINES);
    expect(floodHeadlineLines({ wow: { stormFrames: [{ returnPeriodYears: 100, deepestWaterFeet: 0, pondedAreaSqFt: null }] } })).toEqual([
      "10-year storm: max water depth on the lot not on record, standing-water area not on record.",
      "100-year storm: max water depth on the lot 0.0 ft, standing-water area not on record.",
      "Suggested minimum floor elevation: not on record.",
    ]);
    expect(floodHeadlineLines({ honestEmpty: true })).toBeNull();
  });

  it("study_status, run_study and get_report carry them for a paid ready study", async () => {
    const w = world({ completedAt: ago(7 * 3600_000), paidBefore: true });
    stubEnv(w);
    await runWithAuth(auth, async () => {
      const b = liveBackend();
      const status = await b.studyStatus(PARCEL);
      expect(textOf(status)).toContain(LINES[2]);
      expect((status.structuredContent as { studies: Array<{ headline?: string }> }).studies[2]!.headline).toBe(LINES.join("\n"));
      const ran = await b.runStudy(PARCEL, "flood");
      expect(ran.structuredContent).toMatchObject({ state: "ready", headline: LINES.join("\n") });
      expect(textOf(ran)).toContain(LINES[2]);
      expect(textOf(await b.report(PARCEL, "flood", 0))).toContain(LINES[2]);
    });
    expect(w.spends).toEqual(["flood_drainage:earlier"]);
    expect(refreshes(w.seen)).toBe(0);
  });
});

function textOf(r: unknown): string {
  return (r as { content: { text: string }[] }).content[0]!.text;
}
