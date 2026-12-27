/**
 * Ruling 4 on the api-server draw path: an UNENTITLED caller's read still drops the dimensions on a city lot,
 * because the signal is the reader's ungated boolean-only `publicOwnerSuppress`, not the gated owner fact.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { setOneDoorFetcherForTests } from "../oneDoor/oneDoorReaderClient";
import { dropDimensionsForPublicOwner } from "./envelopeDimensionsPublicOwner";
import type { EnvelopeDrawOutcome } from "./envelopeDrawOutcome";

const DIMS = {
  maxWidthFt: 80,
  maxDepthFt: 140,
  frontEdgeBearingDeg: 90,
  frontFacingBearingDeg: 180,
  polygonFt: [[0, 0], [80, 0], [80, 140], [0, 140]] as [number, number][],
  fitRectFt: { x0: 0, y0: 0, x1: 80, y1: 140 },
  basis: "modelled from setbacks" as const,
  envelopeBasis: "setbacks" as const,
  status: "modelled" as const,
};
const outcome = (): EnvelopeDrawOutcome => ({
  state: "modelled",
  chain: "absent",
  model: {
    ringLngLat: [[0, 0], [1, 0], [1, 1], [0, 0]],
    setbacks: { front_ft: 30, side_ft: 10, rear_ft: 30, district: "R-MD" },
    disclosure: "d",
    dimensions: DIMS,
  },
});
const body = (facts: Record<string, unknown>) => ({
  contract: "one-door-v1",
  mode: "on",
  parcelNodeId: "48021:34049",
  countyFips: "48021",
  readAt: "2026-12-11T00:00:00.000Z",
  facts,
});
const src = { adapter: null, vintage: null, asOf: null };
const serve = (facts: Record<string, unknown>) =>
  setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 200, body: body(facts) }));
const dims = async () => {
  const o = await dropDimensionsForPublicOwner(outcome(), "48021:34049");
  return o && o.state === "modelled" ? o.model.dimensions : "n/a";
};

afterEach(() => setOneDoorFetcherForTests(null));

describe("wiring: both draw paths run the envelope outcome through the public-owner drop", () => {
  for (const rel of ["../../routes/propertyExplorer.ts", "../smartSiteStubServe.ts"]) {
    it(rel, () => {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(src).toMatch(/const envelopeOutcome = await dropDimensionsForPublicOwner\(\s*atomPathPending\(snapshot\.envelopeBriefRefusal\)\s*\? await tryComposeEnvelopeModelForDraw/);
    });
  }
});

describe("dropDimensionsForPublicOwner", () => {
  it("FALSIFIER: the owner rails are plan-gated (unentitled caller) but publicOwnerSuppress is true: dimensions are dropped", async () => {
    serve({
      owner: { state: "plan-gated", words: "Included in the property lookup", source: src },
      publicOwnerSuppress: { state: "value", value: true, words: "", source: src },
    });
    expect(await dims()).toBeUndefined();
  });
  it("a private owner keeps its dimensions", async () => {
    serve({ owner: { state: "plan-gated", words: "x", source: src }, publicOwnerSuppress: { state: "value", value: false, words: "", source: src } });
    expect(await dims()).toEqual(DIMS);
  });
  it("owner not evaluable (no suppress fact) keeps them: nothing says the owner is public", async () => {
    serve({ owner: { state: "not-loaded", words: "x", source: src } });
    expect(await dims()).toEqual(DIMS);
  });
  it("fails closed: an unreachable reader or a failed read serves no dimensions", async () => {
    setOneDoorFetcherForTests(async () => ({ kind: "timeout" }));
    expect(await dims()).toBeUndefined();
    serve({ parcelGeometry: { state: "failed", words: "x", source: src } });
    expect(await dims()).toBeUndefined();
  });
  it("no dimensions, or no modelled envelope: no read at all", async () => {
    let calls = 0;
    setOneDoorFetcherForTests(async () => {
      calls++;
      return { kind: "timeout" };
    });
    const noDims = outcome();
    if (noDims.state === "modelled") delete noDims.model.dimensions;
    expect(await dropDimensionsForPublicOwner(noDims, "48021:34049")).toBe(noDims);
    expect(await dropDimensionsForPublicOwner(null, "48021:34049")).toBeNull();
    expect(calls).toBe(0);
  });
});
