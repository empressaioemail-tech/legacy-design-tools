#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const p = join(HERE, "../src/txgio/zoning-layers.ts");
const lines = readFileSync(p, "utf8").split(/\r?\n/);
const head = lines.slice(0, 54);
const tail = lines.slice(1021);
const mid = `import type { ZoningLayerConfig } from "./zoning-layers-types";
export type { ZoningLayerConfig } from "./zoning-layers-types";
export {
  AUSTIN_BASE_CODES,
  AUSTIN_INTERIM_QUALIFIERS,
  PLANNED_DEVELOPMENT_FLAGS,
  PLANNED_DEVELOPMENT_PATTERN,
} from "./zoning-layers-types";
export {
  clearZoningLayersRegistryForTests,
  getZoningLayersRegistry,
  installZoningLayersRegistry,
  isZoningLayersRegistryLoaded,
  ZoningLayersNotLoadedError,
} from "./zoning-registry";
export { loadApprovedZoningLayersFromFactory } from "./zoning-registry-boot";
import { getZoningLayersRegistry } from "./zoning-registry";
import {
  installZoningLayersRegistry as installRegistry,
} from "./zoning-registry";
import {
  registryFromApprovedZoningRows,
  type ZoningSourceRow,
} from "./zoning-source-read";

/** Install approved \`zoning_source\` rows (tests + local boot without DB round-trip). */
export function installZoningLayersFromApprovedRows(
  rows: readonly ZoningSourceRow[],
): void {
  installRegistry(registryFromApprovedZoningRows(rows));
}

/**
 * Approved rows from factory \`zoning_source\`; populated at boot or in tests.
 * Replaces the deleted compile-time literal (L17).
 */
export const ZONING_LAYERS: Record<string, ZoningLayerConfig> = new Proxy(
  {} as Record<string, ZoningLayerConfig>,
  {
    get(_target, prop) {
      const reg = getZoningLayersRegistry();
      if (prop === "then") return undefined;
      if (typeof prop === "symbol") {
        if (prop === Symbol.toStringTag) return "Object";
        return reg[prop as keyof typeof reg];
      }
      return reg[prop as keyof typeof reg];
    },
    ownKeys() {
      return Reflect.ownKeys(getZoningLayersRegistry());
    },
    getOwnPropertyDescriptor(_target, prop) {
      const reg = getZoningLayersRegistry();
      if (
        typeof prop === "string" &&
        Object.prototype.hasOwnProperty.call(reg, prop)
      ) {
        return {
          configurable: true,
          enumerable: true,
          value: reg[prop],
          writable: false,
        };
      }
      return undefined;
    },
  },
);
`.split(/\n/);

writeFileSync(p, [...head, ...mid, ...tail].join("\n"));
console.log("rewrote", p);