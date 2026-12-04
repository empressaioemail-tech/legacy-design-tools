import { describe, expect, it, vi } from "vitest";

import { engineRefreshBody, liveViewUrlFor, resolveExportDescriptor } from "../src/export-descriptor.js";

const CONFIG = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
const ID = "48021:34137";

function fetchOf(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as never;
}

describe("export descriptor (what the web sends with a study refresh)", () => {
  it("liveViewUrl is the web's own string", () => {
    expect(liveViewUrlFor(ID)).toBe("/?parcelNodeId=48021%3A34137");
  });

  it("reads the address and county from the property record as the caller", async () => {
    const f = vi.fn(async (_c: unknown, _p: string, init?: { userId?: string; body?: string }) => {
      expect(init?.userId).toBe("user-1");
      expect(JSON.parse(init!.body!)).toEqual({ parcelNodeId: ID });
      return new Response(JSON.stringify({ draw: { label: "1305 Fayette St , Bastrop, TX" }, onRecord: { countyName: " Bastrop " } }), { status: 200 });
    });
    const d = await resolveExportDescriptor(ID, "user-1", 5000, { loadConfig: () => CONFIG, fetchImpl: f as never });
    expect(d).toEqual({ address: "1305 Fayette St, Bastrop, TX", countyName: "Bastrop", liveViewUrl: "/?parcelNodeId=48021%3A34137" });
  });

  it("an unaddressed property's label (its id) is not an address", async () => {
    const d = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: fetchOf({ draw: { label: ID }, onRecord: { countyName: "Bastrop" } }) });
    expect(d).toEqual({ countyName: "Bastrop", liveViewUrl: liveViewUrlFor(ID) });
    const d2 = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: fetchOf({ draw: { label: "Parcel 34137" } }) });
    expect(d2.address).toBeUndefined();
  });

  it("a failed or throwing read sends the live-view link alone, never an invented address", async () => {
    const bad = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: fetchOf({}, 503) });
    expect(bad).toEqual({ liveViewUrl: liveViewUrlFor(ID) });
    const thrown = await resolveExportDescriptor(ID, "u", 5000, {
      loadConfig: () => CONFIG,
      fetchImpl: (async () => {
        throw new Error("boom");
      }) as never,
    });
    expect(thrown).toEqual({ liveViewUrl: liveViewUrlFor(ID) });
    const none = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => null });
    expect(none).toEqual({ liveViewUrl: liveViewUrlFor(ID) });
  });

  it("no time left means no read", async () => {
    const f = vi.fn();
    const d = await resolveExportDescriptor(ID, "u", 0, { loadConfig: () => CONFIG, fetchImpl: f as never });
    expect(f).not.toHaveBeenCalled();
    expect(d).toEqual({ liveViewUrl: liveViewUrlFor(ID) });
  });

  it("engineRefreshBody carries only the fields the web sends", () => {
    expect(engineRefreshBody(null)).toEqual({});
    expect(engineRefreshBody({ liveViewUrl: "/x" })).toEqual({ liveViewUrl: "/x" });
    expect(engineRefreshBody({ address: "A", countyName: "C", liveViewUrl: "/x" })).toEqual({ address: "A", countyName: "C", liveViewUrl: "/x" });
  });
});
