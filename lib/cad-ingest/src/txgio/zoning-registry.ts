import type { ZoningLayerConfig } from "./zoning-layers-types";

let registry: Record<string, ZoningLayerConfig> = {};

/** Named refusal code surfaced to HTTP callers (503) and logs. */
export const ZONING_SOURCE_UNAVAILABLE_CODE = "zoning-source-unavailable";

export type ZoningSourceState =
  | { state: "loaded"; count: number; reason: null }
  | { state: "unavailable"; count: 0; reason: string };

/**
 * Boot outcome of the factory `zoning_source` read. Starts `unavailable`
 * (nothing has been loaded yet) so an unbooted process can never read as
 * "zoning loaded".
 */
let zoningSourceReason: string | null = "zoning_source not loaded yet";

export class ZoningLayersNotLoadedError extends Error {
  readonly code: string = "ZONING_LAYERS_NOT_LOADED";

  constructor(message?: string) {
    super(
      message ??
        "ZONING_LAYERS_NOT_LOADED: approved zoning_source rows are not installed — call loadApprovedZoningLayersFromFactory or installZoningLayersForTests first",
    );
    this.name = "ZoningLayersNotLoadedError";
  }
}

/**
 * Thrown by every consumer of the registry while the zoning source is
 * unavailable. Subclass of {@link ZoningLayersNotLoadedError} so existing
 * `instanceof` checks keep working; HTTP layers map it to
 * 503 `zoning-source-unavailable`. Never an empty answer.
 */
export class ZoningSourceUnavailableError extends ZoningLayersNotLoadedError {
  readonly refusalCode = ZONING_SOURCE_UNAVAILABLE_CODE;
  readonly reason: string;

  constructor(reason: string) {
    super(`${ZONING_SOURCE_UNAVAILABLE_CODE}: ${reason}`);
    this.name = "ZoningSourceUnavailableError";
    this.reason = reason;
  }
}

export function isZoningSourceUnavailableError(
  err: unknown,
): err is ZoningLayersNotLoadedError {
  return err instanceof ZoningLayersNotLoadedError;
}

export function getZoningSourceState(): ZoningSourceState {
  const count = Object.keys(registry).length;
  if (count > 0) return { state: "loaded", count, reason: null };
  return {
    state: "unavailable",
    count: 0,
    reason: zoningSourceReason ?? "approved zoning_source rows are not installed",
  };
}

/** Record why the boot load produced no registry (zero rows, read error, missing table). */
export function markZoningSourceUnavailable(reason: string): void {
  registry = {};
  zoningSourceReason = reason;
}

export function getZoningLayersRegistry(): Record<string, ZoningLayerConfig> {
  if (Object.keys(registry).length === 0) {
    throw new ZoningSourceUnavailableError(
      zoningSourceReason ?? "approved zoning_source rows are not installed",
    );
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
  zoningSourceReason =
    Object.keys(next).length > 0 ? null : "installed registry is empty";
}

export function clearZoningLayersRegistryForTests(): void {
  registry = {};
  zoningSourceReason = "cleared for tests";
}
