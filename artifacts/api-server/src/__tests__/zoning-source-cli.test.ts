/**
 * Startup gate shared by the Tier 1 bake CLIs. Unavailable source -> named
 * error and exit(1) before any bake work; loaded -> proceeds. A source-level
 * check that both CLIs call it first lives below (reads their main()).
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireZoningSourceAtStartup } from "../lib/zoningSourceCli";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("requireZoningSourceAtStartup", () => {
  it("unavailable: prints zoning-source-unavailable and exits 1", async () => {
    const exit = vi.fn();
    const error = vi.fn();
    await requireZoningSourceAtStartup("node-facet-bake-t1", {
      boot: async () => ({
        state: "unavailable",
        count: 0,
        reason: "zoning_source: factory returned no approved arcgis-featureserver rows",
      }),
      exit,
      error,
      info: vi.fn(),
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls[0]![0]).toContain("zoning-source-unavailable");
    expect(error.mock.calls[0]![0]).toContain("no approved");
  });

  it("loaded (control): no exit", async () => {
    const exit = vi.fn();
    const info = vi.fn();
    const s = await requireZoningSourceAtStartup("x", {
      boot: async () => ({ state: "loaded", count: 34, reason: null }),
      exit,
      error: vi.fn(),
      info,
    });
    expect(s.state).toBe("loaded");
    expect(exit).not.toHaveBeenCalled();
  });

  it("default boot with no factory DSN exits 1 (unavailable, not a throw)", async () => {
    const saved = [
      process.env.FACTORY_DATABASE_URL_RO,
      process.env.FACTORY_DATABASE_URL,
      process.env.ZONING_REGISTRY_SEED_JSON,
    ];
    delete process.env.FACTORY_DATABASE_URL_RO;
    delete process.env.FACTORY_DATABASE_URL;
    delete process.env.ZONING_REGISTRY_SEED_JSON;
    const { clearZoningLayersRegistryForTests, installZoningLayersFromApprovedRows } =
      await import("@workspace/cad-ingest/zoning-layers");
    clearZoningLayersRegistryForTests();
    const exit = vi.fn();
    const error = vi.fn();
    try {
      await requireZoningSourceAtStartup("x", { exit, error, info: vi.fn() });
      expect(exit).toHaveBeenCalledWith(1);
      expect(error.mock.calls[0]![0]).toContain("FACTORY_DATABASE_URL_RO");
    } finally {
      const rows = JSON.parse(
        readFileSync(
          join(
            HERE,
            "../../../../lib/cad-ingest/src/__tests__/__fixtures__/zoning-source-seed-rows.json",
          ),
          "utf8",
        ),
      );
      installZoningLayersFromApprovedRows(rows);
      if (saved[0] !== undefined) process.env.FACTORY_DATABASE_URL_RO = saved[0];
      if (saved[1] !== undefined) process.env.FACTORY_DATABASE_URL = saved[1];
      if (saved[2] !== undefined) process.env.ZONING_REGISTRY_SEED_JSON = saved[2];
    }
  });
});

describe("bake CLIs call the gate first in main()", () => {
  it.each([
    ["nodeFacetBakeTier1Cli.ts", /async function main\(\): Promise<void> \{\n  await requireZoningSourceAtStartup\("node-facet-bake-t1"\);/],
    ["nodeFacetBakeTier1ConformantCli.ts", /async function main\(\) \{\n  await requireZoningSourceAtStartup\("node-facet-bake-t1-conformant"\);/],
  ])("%s", (file, re) => {
    const src = readFileSync(join(HERE, "..", file), "utf8");
    expect(src).toMatch(re);
  });
});
