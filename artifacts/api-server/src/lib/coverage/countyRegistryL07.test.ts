import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://coverage-test:unused@127.0.0.1:1/unused";
  }
});
import {
  createCoverageClient,
  seedCoverageRegistryForTests,
  setCoverageClientForTests,
} from "./coverageClient";
import { catalogFromSnapshot, registryRowToTxParcelCounty, servedFipsFromSnapshot } from "./countyRegistryServe";
import {
  andersonRegistryRow,
  centralTexasLegacyRows,
  installFakeCoverageClient,
  snapshotFromRows,
} from "./testCoverageFixtures";
import { servedTxParcelCounties, resolveTxParcelCounty } from "../brokerageTxParcels";

vi.mock("@workspace/db", () => ({
  db: {},
  txgioParcel: {},
  txgioAddress: {},
}));

const { searchPlaceByPrefix } = await import("../txgioAddressResolve");

beforeEach(() => {
  setCoverageClientForTests(null);
  seedCoverageRegistryForTests(null);
});

describe("L07 acceptance: registry-driven routing", () => {
  it("a county only in /coverage (48001) is routable when one-door is on", () => {
    installFakeCoverageClient([andersonRegistryRow("on")]);
    const county = resolveTxParcelCounty({ latitude: 31.92, longitude: -95.75 });
    expect(county?.fips).toBe("48001");
    expect(servedTxParcelCounties().map((c) => c.fips)).toContain("48001");
  });

  it("when coverage is unreachable, searchPlaceByPrefix declines with a named reason", async () => {
    seedCoverageRegistryForTests(
      snapshotFromRows([], {
        ok: false,
        refusalCode: "coverage-fetch-failed",
        refusalReason: "coverage endpoint returned HTTP 503",
      }),
    );
    const result = await searchPlaceByPrefix({
      query: "100 Main St, Palestine, TX 75801",
      database: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [] }),
          }),
        }),
      } as never,
      coverageSource: {
        checkCoverage: async () => ({
          status: "indeterminate",
          reason: "coverage registry unreadable",
        }),
      },
    });
    expect(result.missClass).toBe("coverage_check_unavailable");
  });

  it("legacy central-TX counties still route when registry lists them on", () => {
    installFakeCoverageClient(centralTexasLegacyRows());
    expect(resolveTxParcelCounty({ latitude: 30.2672, longitude: -97.7431 })?.fips).toBe("48453");
  });

  it("catalog and servedFips honor snapshot.ok", () => {
    const snap = snapshotFromRows(centralTexasLegacyRows(), {
      ok: false,
      refusalCode: "coverage-fetch-failed",
      refusalReason: "down",
    });
    expect(catalogFromSnapshot(snap)).toEqual([]);
    expect(servedFipsFromSnapshot(snap).size).toBe(0);
  });

  it("fips-only rows route by FIPS without registry bbox or centroid", () => {
    const row = {
      ...andersonRegistryRow("on"),
      countyFips: "48053",
      name: "Burnet",
      bbox: null,
      centroid: null,
      routing: "fips-only" as const,
    };
    const county = registryRowToTxParcelCounty(row);
    expect(county?.routing).toBe("fips-only");
    expect(county?.fips).toBe("48053");
  });

  it("searchPlaceByPrefix surfaces refusalCode when the real coverage client cannot reach /coverage", async () => {
    const client = createCoverageClient({
      now: () => 0,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => ({ status: 503, body: null, etag: null }),
    });
    setCoverageClientForTests(client);
    await client.warm();
    const result = await searchPlaceByPrefix({
      query: "100 Main St, Palestine, TX 75801",
      database: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [] }),
          }),
        }),
      } as never,
      coverageSource: {
        checkCoverage: async () => {
          throw new Error("must not reach parcel-record coverage when registry is down");
        },
      },
    });
    expect(result.missClass).toBe("coverage_check_unavailable");
    expect(result.refusalCode).toBe("coverage-fetch-failed");
  });
});