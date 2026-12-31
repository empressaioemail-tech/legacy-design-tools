/**
 * QA 12-30. One run covers every format of a study for 30 days, for Feasibility and Site plan as for Flood and
 * Drainage (tests/flood-reuse-headline.test.ts): a later export reuses the ready study and charges nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// The REAL charging code (the shared setup stubs it), against a stand-in for the ledger route.
vi.mock("../src/credits.js", async (importOriginal) => await importOriginal<typeof import("../src/credits.js")>());

import { runWithAuth } from "../src/request-context.js";
import { runSmartsiteTool } from "../src/tools.js";

// feasibility and site plan polls wait real seconds
vi.setConfig({ testTimeout: 20_000 });

const PARCEL = "48021:121413";
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** Engine and ledger. The ledger keeps the real rule: a report spend on this parcel within 30 days makes the next free. */
function world(segment: "feasibility-export" | "site-plan-export", opts: { completedAt: string; paidBefore?: boolean; gone?: boolean }) {
  const seen: string[] = [];
  const spends: string[] = opts.paidBefore ? ["earlier"] : [];
  let completedAt = opts.completedAt;
  let gone = opts.gone === true;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname.endsWith("/credits/mcp-charge")) {
      if (spends.length > 0) return Response.json({ charged: false, refs: [], paidParcels: [PARCEL] });
      spends.push("now");
      return Response.json({ charged: true, credits: 1000, refs: ["now"], paidParcels: [PARCEL] });
    }
    if (url.pathname.endsWith(`/${segment}/refresh`)) {
      gone = false;
      completedAt = new Date().toISOString();
      return Response.json({ state: "queued", jobRef: "j2", pollAfterMs: 1 }, { status: 202 });
    }
    if (url.pathname.endsWith(`/${segment}/download`)) {
      if (gone) return Response.json({ error: "artifact_evicted" }, { status: 410 });
      return new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
    }
    if (url.pathname.endsWith(`/${segment}`)) return Response.json({ state: "ready", completedAt });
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
const refreshes = (seen: string[]) => seen.filter((s) => s.endsWith("/refresh")).length;

async function exportOnce(w: ReturnType<typeof world>, kind: "feasibility" | "siteplan", format: string) {
  stubEnv(w);
  return runWithAuth(auth, async () => {
    const r = await runSmartsiteTool("export_instrument", { parcelNodeId: PARCEL, kind, format });
    return JSON.parse((r as { content: { text: string }[] }).content[0]!.text);
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const CASES = [
  { kind: "feasibility", segment: "feasibility-export", formats: ["pdf", "pdf"] },
  { kind: "siteplan", segment: "site-plan-export", formats: ["pdf", "dxf", "ifc"] },
] as const;

describe.each(CASES)("one $kind run covers every format for 30 days", ({ kind, segment, formats }) => {
  it("a second export within 30 days charges zero and starts no new run", async () => {
    const w = world(segment, { completedAt: ago(7 * 3600_000), paidBefore: true });
    for (const format of formats) {
      const out = await exportOnce(w, kind, format);
      expect(out).toMatchObject({ status: "ok", kind, studyRun: { reused: true } });
      expect(out.studyRun.note).toContain("cost nothing");
      expect(out.download).toBeDefined();
    }
    expect(w.spends).toEqual(["earlier"]);
    expect(refreshes(w.seen)).toBe(0);
  });

  it("the first run is charged once; asking again is free and draws nothing again", async () => {
    const w = world(segment, { completedAt: ago(60_000) });
    expect((await exportOnce(w, kind, formats[0])).studyRun).toBeUndefined();
    expect((await exportOnce(w, kind, formats[1])).status).toBe("ok");
    expect(w.spends).toEqual(["now"]);
    expect(refreshes(w.seen)).toBe(0);
  });

  it("a newly charged run does not get an old file", async () => {
    const w = world(segment, { completedAt: ago(2 * DAY) });
    const out = await exportOnce(w, kind, formats[0]);
    expect(out.studyRun).toBeUndefined();
    expect(refreshes(w.seen)).toBe(1);
  });

  it("a covered study older than 30 days, or one whose file is gone, is run again once", async () => {
    for (const opts of [{ completedAt: ago(31 * DAY) }, { completedAt: ago(2 * DAY), gone: true }]) {
      const w = world(segment, { ...opts, paidBefore: true });
      const out = await exportOnce(w, kind, formats[0]);
      expect(out.status).toBe("ok");
      expect(out.studyRun).toBeUndefined();
      expect(refreshes(w.seen)).toBe(1);
      expect(w.spends).toEqual(["earlier"]);
    }
  });
});
