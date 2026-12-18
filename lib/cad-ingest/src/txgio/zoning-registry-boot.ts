import pg from "pg";
import {
  fetchApprovedZoningSourceRows,
  registryFromApprovedZoningRows,
} from "./zoning-source-read";
import {
  getZoningLayersRegistry,
  installZoningLayersRegistry,
  isZoningLayersRegistryLoaded,
} from "./zoning-registry";

function factoryRoDsn(): string | null {
  const raw =
    process.env.FACTORY_DATABASE_URL_RO ??
    process.env.FACTORY_DATABASE_URL ??
    "";
  const dsn = raw.trim();
  return dsn || null;
}

export async function loadApprovedZoningLayersFromFactory(
  dsn?: string,
): Promise<number> {
  if (isZoningLayersRegistryLoaded()) {
    return Object.keys(getZoningLayersRegistry()).length;
  }
  const resolved = dsn?.trim() || factoryRoDsn();
  if (!resolved) {
    throw new Error(
      "FACTORY_DATABASE_URL_RO is not set — cannot load approved zoning_source rows",
    );
  }
  const pool = new pg.Pool({ connectionString: resolved, max: 2 });
  try {
    const rows = await fetchApprovedZoningSourceRows(pool);
    installZoningLayersRegistry(registryFromApprovedZoningRows(rows));
    return rows.length;
  } finally {
    await pool.end();
  }
}