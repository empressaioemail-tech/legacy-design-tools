import type { ZoningLayerConfig } from "./zoning-layers-types";

let registry: Record<string, ZoningLayerConfig> = {};

export class ZoningLayersNotLoadedError extends Error {
  readonly code = "ZONING_LAYERS_NOT_LOADED";

  constructor() {
    super(
      "ZONING_LAYERS_NOT_LOADED: approved zoning_source rows are not installed — call loadApprovedZoningLayersFromFactory or installZoningLayersForTests first",
    );
    this.name = "ZoningLayersNotLoadedError";
  }
}

export function getZoningLayersRegistry(): Record<string, ZoningLayerConfig> {
  if (Object.keys(registry).length === 0) {
    throw new ZoningLayersNotLoadedError();
  }
  return registry;
}

export function isZoningLayersRegistryLoaded(): boolean {
  return Object.keys(registry).length > 0;
}

export function installZoningLayersRegistry(
  next: Record<string, ZoningLayerConfig>,
): void {
  registry = next;
}

export function clearZoningLayersRegistryForTests(): void {
  registry = {};
}