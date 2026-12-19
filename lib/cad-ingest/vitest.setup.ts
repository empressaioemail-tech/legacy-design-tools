import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installZoningLayersFromApprovedRows } from "./src/txgio/zoning-layers";
import type { ZoningSourceRow } from "./src/txgio/zoning-source-read";

const HERE = dirname(fileURLToPath(import.meta.url));
const rows = JSON.parse(
  readFileSync(
    join(HERE, "src/__tests__/__fixtures__/zoning-source-seed-rows.json"),
    "utf8",
  ),
) as ZoningSourceRow[];

installZoningLayersFromApprovedRows(rows);