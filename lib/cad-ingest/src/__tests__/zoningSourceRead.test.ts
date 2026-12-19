import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  installZoningLayersFromApprovedRows,
  ZONING_LAYERS,
} from "../txgio/zoning-layers";
import {
  registryFromApprovedZoningRows,
  zoningSourceRowToLayerConfig,
  type ZoningSourceRow,
} from "../txgio/zoning-source-read";
import { ZoningLayerHostRefusedError } from "../txgio/zoning-ruled-off-hosts";
import { installZoningLayersRegistry } from "../txgio/zoning-registry";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_ROWS = JSON.parse(
  readFileSync(
    join(HERE, "__fixtures__/zoning-source-seed-rows.json"),
    "utf8",
  ),
) as ZoningSourceRow[];
const SEED_LAYERS = JSON.parse(
  readFileSync(join(HERE, "__fixtures__/zoning-layers-seed.json"), "utf8"),
) as Record<string, unknown>;

describe("zoning_source reader (L17)", () => {
  it("fails when reverted: seed rows must reproduce the former literal (equivalence)", () => {
    const registry = registryFromApprovedZoningRows(SEED_ROWS);
    expect(Object.keys(registry).sort()).toEqual(
      Object.keys(SEED_LAYERS).sort(),
    );
    for (const [entryKey, expected] of Object.entries(SEED_LAYERS)) {
      expect(registry[entryKey]).toEqual(expected);
    }
  });

  it("serves a new approved row without a code change", () => {
    const extra: ZoningSourceRow = {
      registry_key: "synthetic-demo-tx",
      city_key: "synthetic-demo-tx",
      city_name: "Synthetic Demo",
      county_fips: "48999",
      layer_url: "https://gis.example.com/arcgis/rest/services/Zoning/FeatureServer/0",
      layer_kind: "arcgis-featureserver",
      field_map: { codeField: "ZONE" },
      terms_class: "public-gis",
      attribution: "unit test",
      verified_at: "2026-12-18T00:00:00.000Z",
      status: "approved",
      proposed_by: "test",
      proposed_at: "2026-12-18T00:00:00.000Z",
    };
    const base = registryFromApprovedZoningRows(SEED_ROWS);
    installZoningLayersRegistry({
      ...base,
      [extra.registry_key]: zoningSourceRowToLayerConfig(extra),
    });
    expect(ZONING_LAYERS["synthetic-demo-tx"]?.codeField).toBe("ZONE");
    installZoningLayersFromApprovedRows(SEED_ROWS);
  });

  it("never serves a candidate row", () => {
    const candidate: ZoningSourceRow = {
      ...SEED_ROWS[0]!,
      registry_key: "candidate-only-tx",
      city_key: SEED_ROWS[0]!.city_key,
      status: "candidate",
    };
    expect(() => registryFromApprovedZoningRows([candidate])).toThrow(
      /candidate\/retired row must not be installed/,
    );
  });

  it("parses factory-shaped Austin rows with expanded knownBaseCodes in field_map", () => {
    const austinRow = SEED_ROWS.find((r) => r.registry_key === "austin-tx");
    expect(austinRow).toBeDefined();
    const bcp = austinRow!.field_map.baseCodeParse as Record<string, unknown>;
    expect(Array.isArray(bcp.knownBaseCodes)).toBe(true);
    expect((bcp.knownBaseCodes as string[]).length).toBeGreaterThan(10);
    const cfg = zoningSourceRowToLayerConfig(austinRow!);
    expect(cfg.baseCodeParse?.knownBaseCodes?.length).toBeGreaterThan(10);
    expect(cfg.codeField).toBe("ZONING_ZTYPE");
  });

  it("refuses a blocked host (Municode / eCode360)", () => {
    const row: ZoningSourceRow = {
      registry_key: "blocked-host-tx",
      city_key: "blocked-host-tx",
      city_name: "Blocked",
      county_fips: "48001",
      layer_url: "https://library.municode.com/tx/foo/arcgis/rest/services/Z/MapServer/0",
      layer_kind: "arcgis-featureserver",
      field_map: { codeField: "ZONE" },
      terms_class: "public-gis",
      attribution: "test",
      verified_at: null,
      status: "approved",
      proposed_by: "test",
      proposed_at: null,
    };
    expect(() => zoningSourceRowToLayerConfig(row)).toThrow(
      ZoningLayerHostRefusedError,
    );
  });
});