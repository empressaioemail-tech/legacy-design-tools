import { readFileSync } from "node:fs";
import pg from "pg";
import {
  fetchApprovedZoningSourceRows,
  registryFromApprovedZoningRows,
  type ZoningSourceQueryClient,
  type ZoningSourceRow,
} from "./zoning-source-read";
import {
  getZoningLayersRegistry,
  getZoningSourceState,
  installZoningLayersRegistry,
  isZoningLayersRegistryLoaded,
  markZoningSourceUnavailable,
  type ZoningSourceState,
} from "./zoning-registry";

function factoryRoDsn(): string | null {
  const raw =
    process.env.FACTORY_DATABASE_URL_RO ??
    process.env.FACTORY_DATABASE_URL ??
    "";
  const dsn = raw.trim();
  return dsn || null;
}

function seedJsonPath(): string | null {
  const raw = process.env.ZONING_REGISTRY_SEED_JSON?.trim();
  if (!raw) return null;
  const nodeEnv = (process.env.NODE_ENV ?? "").trim();
  if (nodeEnv === "production" && process.env.API_SERVER_BOOT_SMOKE !== "1") {
    throw new Error(
      "ZONING_REGISTRY_SEED_JSON is forbidden when NODE_ENV=production; set FACTORY_DATABASE_URL_RO for approved zoning_source rows",
    );
  }
  return raw;
}

function loadRowsFromSeedJson(path: string): ZoningSourceRow[] {
  const rows = JSON.parse(readFileSync(path, "utf8")) as ZoningSourceRow[];
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(
      `zoning_source: seed JSON at ${path} is empty or not an array`,
    );
  }
  return rows;
}

/** Test seam: replace the pg pool (query + end only). */
export interface ZoningBootDeps {
  createPool?: (dsn: string) => {
    query: ZoningSourceQueryClient["query"];
    end(): Promise<void>;
  };
}

export async function loadApprovedZoningLayersFromFactory(
  dsn?: string,
  deps: ZoningBootDeps = {},
): Promise<number> {
  if (isZoningLayersRegistryLoaded()) {
    return Object.keys(getZoningLayersRegistry()).length;
  }

  const seedPath = seedJsonPath();
  if (seedPath) {
    const rows = loadRowsFromSeedJson(seedPath);
    installZoningLayersRegistry(registryFromApprovedZoningRows(rows));
    return rows.length;
  }

  const resolved = dsn?.trim() || factoryRoDsn();
  if (!resolved) {
    throw new Error(
      "FACTORY_DATABASE_URL_RO is not set — cannot load approved zoning_source rows",
    );
  }
  const pool =
    deps.createPool?.(resolved) ??
    new pg.Pool({
      connectionString: resolved,
      max: 2,
      connectionTimeoutMillis: 10_000,
    });
  try {
    let rows: ZoningSourceRow[];
    try {
      rows = await fetchApprovedZoningSourceRows(pool);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `zoning_source: cannot read approved rows from factory (${detail})`,
      );
    }
    if (rows.length === 0) {
      throw new Error(
        "zoning_source: factory returned no approved arcgis-featureserver rows",
      );
    }
    installZoningLayersRegistry(registryFromApprovedZoningRows(rows));
    return rows.length;
  } finally {
    await pool.end();
  }
}

/**
 * Boot-time load that never throws. Zero approved rows, a read error, or a
 * missing `zoning_source` table all leave the registry empty and record the
 * reason; every consumer then refuses with `zoning-source-unavailable`
 * ({@link ZoningSourceUnavailableError}) instead of answering as if there were
 * no zoning. Callers that want the old hard exit check the returned state
 * (ZONING_SOURCE_BOOT_STRICT=1 in the API server).
 */
export async function bootZoningSource(
  dsn?: string,
  deps: ZoningBootDeps = {},
): Promise<ZoningSourceState> {
  try {
    await loadApprovedZoningLayersFromFactory(dsn, deps);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    markZoningSourceUnavailable(reason);
  }
  return getZoningSourceState();
}
