import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://coverage-test:unused@127.0.0.1:1/unused";
  }
});
import { seedCoverageRegistryForTests } from "./coverageClient";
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
});