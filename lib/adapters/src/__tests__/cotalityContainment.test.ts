/**
 * Cotality code paths fail closed. They run only when the explicit enable
 * flag is set AND credentials are present. Everything else makes no network
 * call and reads no credential.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COTALITY_LICENSED_ENABLE_ENV,
  cotalityGetWithApp,
  cotalityFetchJson,
  cotalityLicensedEnabled,
  cotalityLicensedReady,
  getCotalityAccessToken,
  readCotalityAppCredentials,
  resolveCotalityClip,
  __resetCotalityTokenCacheForTests,
} from "../national/cotalityClient";
import { runAdapters } from "../runner";
import { ALL_ADAPTERS } from "../registry";
import {
  FEDERAL_TIER_CACHE_PREDICATE,
  type AdapterResultCache,
} from "../cache";
import { ROUND_ROCK } from "../__fixtures__/cotalityFixtures";

const CRED_KEYS = [
  "COTALITY_PROPERTY_KEY",
  "COTALITY_PROPERTY_SECRET",
  "COTALITY_SPATIALTILE_KEY",
  "COTALITY_SPATIALTILE_SECRET",
  "COTALITY_RISKMETER_KEY",
  "COTALITY_RISKMETER_SECRET",
];
const ALL_ENV = [COTALITY_LICENSED_ENABLE_ENV, "TX_PARCEL_PROVIDER", ...CRED_KEYS];

const COTALITY_ADAPTERS = ALL_ADAPTERS.filter((a) =>
  a.adapterKey.startsWith("cotality:"),
);

function setCreds(): void {
  for (const k of CRED_KEYS) process.env[k] = "test-" + k.toLowerCase();
}

function failingFetch() {
  return vi.fn(async () => {
    throw new Error("network must not be reached");
  });
}

describe("Cotality containment", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ALL_ENV) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    __resetCotalityTokenCacheForTests();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    __resetCotalityTokenCacheForTests();
  });

  it("registry still holds Cotality adapters (so the sweep below is not vacuous)", () => {
    expect(COTALITY_ADAPTERS.length).toBeGreaterThanOrEqual(8);
  });

  describe("flag unset, credentials present", () => {
    it("reads no credentials and is never ready", () => {
      setCreds();
      expect(cotalityLicensedEnabled()).toBe(false);
      for (const app of ["property", "spatialtile", "riskmeter"] as const) {
        expect(readCotalityAppCredentials(app)).toBeNull();
        expect(cotalityLicensedReady(app)).toBe(false);
      }
    });

    it("no client entry point reaches the network", async () => {
      setCreds();
      const fetchImpl = failingFetch();
      await expect(
        getCotalityAccessToken({
          app: "property",
          fetchImpl,
          adapterKeyForLog: "t",
        }),
      ).rejects.toMatchObject({ code: "no-coverage" });
      await expect(
        cotalityGetWithApp({
          app: "spatialtile",
          path: "/parcels",
          fetchImpl,
          adapterKeyForLog: "t",
          label: "t",
        }),
      ).rejects.toMatchObject({ code: "no-coverage" });
      await expect(
        cotalityFetchJson({
          url: "https://api.cotality.com/spatial-tile/parcels",
          bearerToken: "x",
          fetchImpl,
          adapterKeyForLog: "t",
          label: "t",
        }),
      ).rejects.toMatchObject({ code: "no-coverage" });
      await expect(
        resolveCotalityClip({
          latitude: 30.5,
          longitude: -97.6,
          address: "1904 Heathwood Cir, Round Rock, TX 78664",
          fetchImpl,
          adapterKeyForLog: "t",
        }),
      ).rejects.toMatchObject({ code: "no-coverage" });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("every registered Cotality adapter returns no data and makes no request", async () => {
      setCreds();
      const fetchImpl = failingFetch();
      const outcomes = await runAdapters({
        adapters: COTALITY_ADAPTERS,
        context: { ...ROUND_ROCK, fetchImpl },
      });
      expect(outcomes.length).toBe(COTALITY_ADAPTERS.length);
      for (const o of outcomes) expect(o.status).not.toBe("ok");
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });

  describe("flag set, credentials unset", () => {
    it("is not ready and makes no request", async () => {
      process.env[COTALITY_LICENSED_ENABLE_ENV] = "1";
      expect(cotalityLicensedEnabled()).toBe(true);
      for (const app of ["property", "spatialtile", "riskmeter"] as const) {
        expect(readCotalityAppCredentials(app)).toBeNull();
        expect(cotalityLicensedReady(app)).toBe(false);
      }
      const fetchImpl = failingFetch();
      const outcomes = await runAdapters({
        adapters: COTALITY_ADAPTERS,
        context: { ...ROUND_ROCK, fetchImpl },
      });
      for (const o of outcomes) expect(o.status).not.toBe("ok");
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });

  describe("TX_PARCEL_PROVIDER=off does not enable anything", () => {
    it("adapters stay closed with the provider switch off and credentials present", async () => {
      process.env.TX_PARCEL_PROVIDER = "off";
      setCreds();
      expect(cotalityLicensedEnabled()).toBe(false);
      const fetchImpl = failingFetch();
      const outcomes = await runAdapters({
        adapters: COTALITY_ADAPTERS,
        context: { ...ROUND_ROCK, fetchImpl },
      });
      for (const o of outcomes) expect(o.status).not.toBe("ok");
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });

  describe("flag value is positive and exact", () => {
    it.each(["", "0", "false", "off", "no", "yes", "on", "2", "enabled"])(
      "value %j does not enable",
      (v) => {
        process.env[COTALITY_LICENSED_ENABLE_ENV] = v;
        setCreds();
        expect(cotalityLicensedEnabled()).toBe(false);
        expect(readCotalityAppCredentials("property")).toBeNull();
      },
    );

    it.each(["1", "true", "TRUE", " 1 "])("value %j enables (with credentials)", (v) => {
      process.env[COTALITY_LICENSED_ENABLE_ENV] = v;
      setCreds();
      expect(cotalityLicensedEnabled()).toBe(true);
      expect(readCotalityAppCredentials("property")).not.toBeNull();
      expect(cotalityLicensedReady("riskmeter")).toBe(true);
    });
  });

  describe("no caching of Cotality results", () => {
    it("the federal-tier predicate excludes Cotality adapters", () => {
      for (const a of COTALITY_ADAPTERS) {
        expect(a.tier).toBe("federal");
        expect(FEDERAL_TIER_CACHE_PREDICATE(a)).toBe(false);
      }
      const fema = ALL_ADAPTERS.find((a) => a.adapterKey === "fema:nfhl-flood-zone");
      expect(fema && FEDERAL_TIER_CACHE_PREDICATE(fema)).toBe(true);
    });

    it("the runner never reads or writes the cache for Cotality, even with a permissive predicate", async () => {
      const cache: AdapterResultCache = {
        get: vi.fn(async () => null),
        put: vi.fn(async () => {}),
      };
      await runAdapters({
        adapters: COTALITY_ADAPTERS,
        context: { ...ROUND_ROCK, fetchImpl: failingFetch() },
        cache,
        cachePredicate: () => true,
      });
      expect(cache.get).not.toHaveBeenCalled();
      expect(cache.put).not.toHaveBeenCalled();
    });

    it("CLIP lookups are not shared between requests", async () => {
      process.env[COTALITY_LICENSED_ENABLE_ENV] = "1";
      setCreds();
      let geocodeCalls = 0;
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/oauth/token")) {
          return new Response(
            JSON.stringify({ access_token: "tok", expires_in: 3600 }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        geocodeCalls += 1;
        return new Response(
          JSON.stringify({
            items: [{ clip: "8031593485", latitude: 30.5, longitude: -97.6 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });
      const args = {
        latitude: 30.5,
        longitude: -97.6,
        address: "1904 Heathwood Cir, Round Rock, TX 78664",
        fetchImpl,
        adapterKeyForLog: "t",
      };
      await resolveCotalityClip(args);
      await resolveCotalityClip(args);
      expect(geocodeCalls).toBe(2);
    });
  });
});
