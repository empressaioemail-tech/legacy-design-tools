/**
 * Bastrop host hang (12-11): POST /parcel-key took ~31 s and answered a geo
 * key with a null county and NO sign anything was wrong. Falsifiers:
 *   - a county host whose fetch never settles must not hold capture past the
 *     short budget;
 *   - the county must still resolve (48021) without that host;
 *   - the degradation must be DECLARED, not silent;
 *   - an APN from our own parcel store carries honest provenance ("txgio").
 * fetch is injected (the test env rejects non-loopback fetch).
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/adapters/national/cotalityClient", () => ({
  resolveCotalityClip: vi.fn(),
  readCotalityAppCredentials: vi.fn(() => null),
}));
vi.mock("@workspace/site-context/server", () => ({
  geocodeAddress: vi.fn(),
}));

import { captureParcelKey } from "../brokerageParcelKey";
import { COUNTY_HOST_GUARD } from "../brokerageParcelApn";
import { countyHostBreaker } from "@workspace/adapters/hostBreaker";

/** The Bastrop point from the 12-11 integration seat. */
const BASTROP = { latitude: 30.1105, longitude: -97.3153 };

const hung = () =>
  vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;

const originalBudget = COUNTY_HOST_GUARD.budgetMs;
beforeEach(() => {
  countyHostBreaker.reset();
  COUNTY_HOST_GUARD.budgetMs = 80;
});
afterEach(() => {
  COUNTY_HOST_GUARD.budgetMs = originalBudget;
  countyHostBreaker.reset();
});

describe("captureParcelKey — county host hung", () => {
  it("answers fast, resolves 48021 from our parcel store, declares the degradation", async () => {
    const lookup = vi.fn(async (fips: string) =>
      fips === "48021"
        ? { propId: "R12345", sourceUrl: "https://store.example/48021" }
        : null,
    );
    const t0 = Date.now();
    const r = await captureParcelKey(BASTROP, {
      fetchImpl: hung(),
      parcelPointLookup: lookup,
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.countyFips).toBe("48021");
    expect(r.county).toBe("Bastrop");
    expect(r.keyKind).toBe("apn");
    expect(r.parcelKey).toBe("apn:48021:R12345");
    expect(r.apn).toBe("R12345");
    expect(r.provenance.provider).toBe("txgio");
    expect(r.countyResolvedBy).toBe("txgio-store-pip");
    expect(r.degraded).toMatchObject({
      reason: "COUNTY_HOST_UNAVAILABLE",
      host: "maps.co.bastrop.tx.us",
      hostReason: "TIMEOUT",
      fallback: "txgio-store-apn",
    });
  });

  it("with no parcel in our store: geo key, county from the routing table, no invented APN", async () => {
    const t0 = Date.now();
    const r = await captureParcelKey(BASTROP, {
      fetchImpl: hung(),
      parcelPointLookup: vi.fn(async () => null),
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.keyKind).toBe("geo");
    expect(r.parcelKey).toBe("geo:30.11050,-97.31530");
    expect(r.apn).toBeNull();
    expect(r.countyFips).toBe("48021");
    expect(r.countyResolvedBy).toBe("routing-table-estimate");
    expect(r.provenance.provider).toBe("geocode");
    expect(r.degraded?.reason).toBe("COUNTY_HOST_UNAVAILABLE");
    expect(r.degraded?.fallback).toBe("routing-table-county");
  });

  it("a hung STORE lookup is bounded too", async () => {
    const t0 = Date.now();
    const r = await captureParcelKey(BASTROP, {
      fetchImpl: hung(),
      parcelPointLookup: vi.fn(() => new Promise<never>(() => {})),
      storeLookupTimeoutMs: 100,
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.countyFips).toBe("48021");
    expect(r.degraded).toBeDefined();
  });

  it("opens the breaker, then fails fast with no network call", async () => {
    const lookup = vi.fn(async () => null);
    await captureParcelKey(BASTROP, { fetchImpl: hung(), parcelPointLookup: lookup });
    await captureParcelKey(BASTROP, { fetchImpl: hung(), parcelPointLookup: lookup });
    const f = hung();
    const t0 = Date.now();
    const r = await captureParcelKey(BASTROP, { fetchImpl: f, parcelPointLookup: lookup });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(f).not.toHaveBeenCalled();
    expect(r.countyFips).toBe("48021");
    expect(r.degraded).toMatchObject({
      reason: "COUNTY_HOST_UNAVAILABLE",
      hostReason: "BREAKER_OPEN",
    });
  });

  it("an HTTP error body is COUNTY_LOOKUP_FAILED, not a host outage", async () => {
    const f = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: 500, message: "boom" } }), { status: 200 }),
    ) as unknown as typeof fetch;
    const r = await captureParcelKey(BASTROP, { fetchImpl: f, parcelPointLookup: vi.fn(async () => null) });
    expect(r.degraded?.reason).toBe("COUNTY_LOOKUP_FAILED");
    expect(r.degraded?.host).toBe("maps.co.bastrop.tx.us");
    expect(r.countyFips).toBe("48021");
  });
});

describe("captureParcelKey — healthy county host", () => {
  it("returns the county APN with no degraded field", async () => {
    const f = vi.fn(async () =>
      new Response(JSON.stringify({ features: [{ attributes: { prop_id: 99001 } }] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const r = await captureParcelKey(BASTROP, { fetchImpl: f, parcelPointLookup: vi.fn(async () => null) });
    expect(r.parcelKey).toBe("apn:48021:99001");
    expect(r.provenance.provider).toBe("county-gis");
    expect(r.countyResolvedBy).toBe("county-gis");
    expect(r.degraded).toBeUndefined();
  });

  it("a genuine no-parcel answer is not degradation", async () => {
    const f = vi.fn(async () =>
      new Response(JSON.stringify({ features: [] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const r = await captureParcelKey(BASTROP, { fetchImpl: f, parcelPointLookup: vi.fn(async () => null) });
    expect(r.keyKind).toBe("geo");
    expect(r.degraded).toBeUndefined();
  });
});
