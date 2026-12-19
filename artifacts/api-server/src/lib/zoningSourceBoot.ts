/**
 * Boot wiring for the factory `zoning_source` read.
 *
 * Default (ZONING_SOURCE_BOOT_STRICT unset): never blocks startup. Zero
 * approved rows, a read error, or a missing table leaves the zoning layers
 * unavailable (routes refuse 503 `zoning-source-unavailable`, /healthz reports
 * it) and the server still listens.
 *
 * ZONING_SOURCE_BOOT_STRICT=1: restores the hard exit(1) on an unavailable
 * source.
 */
import {
  bootZoningSource,
  type ZoningSourceState,
} from "@workspace/cad-ingest/zoning-layers";

export interface ZoningBootLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export function zoningSourceBootStrict(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (env.ZONING_SOURCE_BOOT_STRICT ?? "").trim() === "1";
}

export async function bootZoningSourceForServer(opts: {
  logger: ZoningBootLogger;
  strict?: boolean;
  boot?: () => Promise<ZoningSourceState>;
  exit?: (code: number) => void;
}): Promise<ZoningSourceState> {
  const strict = opts.strict ?? zoningSourceBootStrict();
  const boot = opts.boot ?? (() => bootZoningSource());
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const state = await boot();
  if (state.state === "loaded") {
    opts.logger.info(
      { count: state.count },
      "zoning_source: loaded approved layers",
    );
    return state;
  }
  if (strict) {
    opts.logger.error(
      { reason: state.reason, strict: true },
      "zoning_source: unavailable at boot and ZONING_SOURCE_BOOT_STRICT=1 — refusing to start",
    );
    exit(1);
    return state;
  }
  opts.logger.error(
    { reason: state.reason, strict: false },
    "zoning_source: unavailable at boot — starting anyway; zoning routes will refuse 503 zoning-source-unavailable",
  );
  return state;
}
