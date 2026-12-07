import { describe, expect, it, vi } from "vitest";

import { engineRefreshBody, liveViewUrlFor, resolveExportDescriptor } from "../src/export-descriptor.js";

const CONFIG = { baseUrl: "http://cortex.test", serviceApiKey: "k" };
const ID = "48021:34137";

function fetchOf(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as never;
}

describe("export descriptor (what the web sends with a study refresh)", () => {
  it("liveViewUrl is the web's own string", () => {
    // Absolute: a relative footer link does nothing from a PDF.
    expect(liveViewUrlFor(ID)).toBe("https://smartsite.cloud/?parcelNodeId=48021%3A34137");
  });

  it("reads the address and county from the property record as the caller", async () => {
    const f = vi.fn(async (_c: unknown, _p: string, init?: { userId?: string; body?: string }) => {
      expect(init?.userId).toBe("user-1");
      expect(JSON.parse(init!.body!)).toEqual({ parcelNodeId: ID });
      return new Response(JSON.stringify({ draw: { label: "1305 Fayette St , Bastrop, TX" }, onRecord: { countyName: " Bastrop " } }), { status: 200 });
    });
    const d = await resolveExportDescriptor(ID, "user-1", 5000, { loadConfig: () => CONFIG, fetchImpl: f as never });
    expect(d).toEqual({ address: "1305 Fayette St, Bastrop, TX", countyName: "Bastrop", liveViewUrl: "https://smartsite.cloud/?parcelNodeId=48021%3A34137" });
  });

  it("an unaddressed property's label (its id) is not an address", async () => {
    const d = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: fetchOf({ draw: { label: ID }, onRecord: { countyName: "Bastrop" } }) });
    expect(d).toEqual({ countyName: "Bastrop", liveViewUrl: liveViewUrlFor(ID) });
    const d2 = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: fetchOf({ draw: { label: "Parcel 34137" } }) });
    expect(d2.address).toBeUndefined();
  });

  it("an unaddressed record falls back to the address the user searched; the record's own address still wins", async () => {
    const blank = fetchOf({ draw: { label: ID }, onRecord: { countyName: "Travis" } });
    const d = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: blank }, "17003 Simsbrook Drive, Pflugerville, TX");
    expect(d.address).toBe("17003 Simsbrook Drive, Pflugerville, TX");
    const withRecord = fetchOf({ draw: { label: "1305 Fayette St , Bastrop, TX" } });
    const d2 = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: withRecord }, "something else");
    expect(d2.address).toBe("1305 Fayette St, Bastrop, TX");
    // A failed read, no config and no time left all still carry the searched address.
    const bad = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => CONFIG, fetchImpl: fetchOf({}, 503) }, "17003 Simsbrook Drive");
    expect(bad.address).toBe("17003 Simsbrook Drive");
    const noCfg = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => null }, "17003 Simsbrook Drive");
    expect(noCfg.address).toBe("17003 Simsbrook Drive");
  });

  it("a searched 'address' that is only a state shell, a parcel id or a Parcel label is no address", async () => {
    for (const junk of [", TX", "TX", ID, "Parcel 34137", "", "   ", undefined, 42]) {
      const d = await resolveExportDescriptor(ID, "u", 5000, { loadConfig: () => null }, junk);
      expect(d.address).toBeUndefined();
    }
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
