/**
 * Startup gate for CLIs that read the loaded zoning layers (the Tier 1 bakes).
 *
 * Before #952 the layers were a compile-time literal, so a bake always had
 * them. They now come from factory `zoning_source`; a CLI that never loads
 * them would throw mid-run (or, worse, a future caller could bake with an
 * empty registry). This loads them through the same loader and fallback the
 * server uses (FACTORY_DATABASE_URL_RO, else FACTORY_DATABASE_URL) and exits
 * non-zero with the named `zoning-source-unavailable` error when the source is
 * not usable. Never bakes with empty zoning.
 */
import {
  bootZoningSource,
  ZONING_SOURCE_UNAVAILABLE_CODE,
  type ZoningSourceState,
} from "@workspace/cad-ingest/zoning-layers";

export async function requireZoningSourceAtStartup(
  label: string,
  opts: {
    boot?: () => Promise<ZoningSourceState>;
    exit?: (code: number) => void;
    error?: (msg: string) => void;
    info?: (msg: string) => void;
  } = {},
): Promise<ZoningSourceState> {
  const boot = opts.boot ?? (() => bootZoningSource());
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const error = opts.error ?? ((m: string) => console.error(m));
  const info = opts.info ?? ((m: string) => console.log(m));
  const state = await boot();
  if (state.state === "loaded") {
    info(`[${label}] zoning_source: ${state.count} approved layers loaded`);
    return state;
  }
  error(
    `[${label}] ERROR: ${ZONING_SOURCE_UNAVAILABLE_CODE}: ${state.reason}. ` +
      `Set FACTORY_DATABASE_URL_RO (or FACTORY_DATABASE_URL) to a factory database with approved zoning_source rows; refusing to bake with empty zoning.`,
  );
  exit(1);
  return state;
}
