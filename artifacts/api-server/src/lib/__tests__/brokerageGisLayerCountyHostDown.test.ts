/**
 * POST /gis-layer {layer:"parcels"} for Bastrop returned 504 after 10.2 s
 * because the proxy gave up while cortex waited on maps.co.bastrop.tx.us.
 * Falsifiers: a hung county host must resolve in well under 2 s, serve OUR
 * parcel store with honest provenance when it has the parcel, and otherwise
 * throw HostUnavailableError (the route maps it to 503 upstream_unavailable).
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const storeResult = vi.fn();
vi.mock("../txgioParcelStore", async (orig) => ({
  ...(await orig<typeof import("../txgioParcelStore")>()),
  queryTxgioParcelsGeoJson: (...a: unknown[]) => storeResult(...a),
}));

import { queryTxCountyParcelsGeoJson, type TxParcelCounty } from "../brokerageTxParcels";
import { registryRowToTxParcelCounty } from "../coverage/countyRegistryServe";
import { centralTexasLegacyRows } from "../coverage/testCoverageFixtures";
import { COUNTY_HOST_GUARD } from "@workspace/adapters/txCountyApn";
import { countyHostBreaker, HostUnavailableError } from "@workspace/adapters/hostBreaker";
import { AdapterRunError } from "@workspace/adapters/types";

const bastrop = registryRowToTxParcelCounty(
  centralTexasLegacyRows().find((r) => r.countyFips === "48021")!,
) as TxParcelCounty;
const hung = () =>
  vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
const budget = COUNTY_HOST_GUARD.budgetMs;

beforeEach(() => {
  countyHostBreaker.reset();
  COUNTY_HOST_GUARD.budgetMs = 80;
  storeResult.mockReset();
});
afterEach(() => {
  COUNTY_HOST_GUARD.budgetMs = budget;
  countyHostBreaker.reset();
});

describe("gis-layer parcels, county host hung", () => {
  it("pin: resolves < 2 s from our own store, declared degraded, store provenance", async () => {
    storeResult.mockResolvedValue({
      geojson: { type: "FeatureCollection", features: [{ type: "Feature" }] },
      featureCount: 1,
      queryMode: "pin",
    });
    const t0 = Date.now();
    const r = await queryTxCountyParcelsGeoJson({
      county: bastrop,
      latitude: 30.1105,
      longitude: -97.3153,
      fetchImpl: hung(),
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.featureCount).toBe(1);
    expect(r.degraded).toBe(true);
    expect(r.degradedReason).toBe("COUNTY_HOST_UNAVAILABLE");
    expect(r.degradedDetail).toMatchObject({ host: "maps.co.bastrop.tx.us", hostReason: "TIMEOUT" });
    expect(r.provider).toMatch(/TxGIO/);
    expect(r.serviceUrl).toMatch(/data\.geographic\.texas\.gov/);
  });

  it("bbox: bounded too, and fast-fails once the breaker is open (no fetch)", async () => {
    storeResult.mockResolvedValue({
      geojson: { type: "FeatureCollection", features: [{}] },
      featureCount: 1,
      queryMode: "bbox",
    });
    const bbox = { westLng: -97.32, southLat: 30.1, eastLng: -97.3, northLat: 30.12 };
    await queryTxCountyParcelsGeoJson({ county: bastrop, bbox, forceRefresh: true, fetchImpl: hung() });
    await queryTxCountyParcelsGeoJson({ county: bastrop, bbox, forceRefresh: true, fetchImpl: hung() });
    const f = hung();
    const t0 = Date.now();
    const r = await queryTxCountyParcelsGeoJson({ county: bastrop, bbox, forceRefresh: true, fetchImpl: f });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(f).not.toHaveBeenCalled();
    expect(r.degradedDetail?.hostReason).toBe("BREAKER_OPEN");
  });

  it("no parcel in our store: HostUnavailableError (route answers 503), never a hang", async () => {
    storeResult.mockRejectedValue(new AdapterRunError("no-coverage", "none"));
    const t0 = Date.now();
    const err = await queryTxCountyParcelsGeoJson({
      county: bastrop,
      latitude: 30.1105,
      longitude: -97.3153,
      fetchImpl: hung(),
    }).catch((e) => e);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(err).toBeInstanceOf(HostUnavailableError);
    expect(err.host).toBe("maps.co.bastrop.tx.us");
  });
});
