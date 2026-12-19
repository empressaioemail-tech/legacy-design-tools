/**
 * ZONING_SOURCE_BOOT_STRICT wiring: default never blocks startup; =1 restores
 * the hard exit. The loader's own empty / error / missing-table handling is
 * covered in lib/cad-ingest (zoningSourceBoot.test.ts).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  bootZoningSourceForServer,
  zoningSourceBootStrict,
} from "../lib/zoningSourceBoot";

const logger = { info: vi.fn(), error: vi.fn() };
const exit = vi.fn();
const unavailable = async () => ({
  state: "unavailable" as const,
  count: 0 as const,
  reason: "zoning_source: factory returned no approved arcgis-featureserver rows",
});
const loaded = async () => ({
  state: "loaded" as const,
  count: 34,
  reason: null,
});

beforeEach(() => {
  logger.info.mockClear();
  logger.error.mockClear();
  exit.mockClear();
});

describe("bootZoningSourceForServer", () => {
  it("default (non-strict) + empty rows: boot returns, no exit, error logged", async () => {
    const state = await bootZoningSourceForServer({
      logger,
      strict: false,
      boot: unavailable,
      exit,
    });
    expect(state.state).toBe("unavailable");
    expect(exit).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("strict + empty rows: exits 1", async () => {
    await bootZoningSourceForServer({
      logger,
      strict: true,
      boot: unavailable,
      exit,
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("loaded rows (control): no exit even when strict", async () => {
    const state = await bootZoningSourceForServer({
      logger,
      strict: true,
      boot: loaded,
      exit,
    });
    expect(state.state).toBe("loaded");
    expect(exit).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledTimes(1);
  });
});

describe("zoningSourceBootStrict", () => {
  it("is off by default and on only for '1'", () => {
    expect(zoningSourceBootStrict({})).toBe(false);
    expect(zoningSourceBootStrict({ ZONING_SOURCE_BOOT_STRICT: "0" })).toBe(false);
    expect(zoningSourceBootStrict({ ZONING_SOURCE_BOOT_STRICT: "true" })).toBe(false);
    expect(zoningSourceBootStrict({ ZONING_SOURCE_BOOT_STRICT: "1" })).toBe(true);
  });
});
