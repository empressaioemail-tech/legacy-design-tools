/**
 * bootZoningSource never throws: zero approved rows, a read error and a
 * missing table each leave the registry unavailable with a reason (consumers
 * then refuse with zoning-source-unavailable); approved rows load it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pgState = vi.hoisted(() => ({
  mode: "empty" as "empty" | "error" | "missing-table" | "rows",
  rows: [] as unknown[],
}));
const fakePool = () => ({
  async query() {
    if (pgState.mode === "error") throw new Error("connect ECONNREFUSED");
    if (pgState.mode === "missing-table") {
      throw new Error('relation "zoning_source" does not exist');
    }
    return { rows: pgState.mode === "rows" ? pgState.rows : [] } as never;
  },
  async end() {},
});
const deps = { createPool: fakePool };

import {
  bootZoningSource,
  clearZoningLayersRegistryForTests,
  getZoningSourceState,
  installZoningLayersFromApprovedRows,
  resolveZoningLayer,
  ZoningSourceUnavailableError,
  wiredZoningCityKeys,
} from "../txgio/zoning-layers";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_ROWS = JSON.parse(
  readFileSync(join(HERE, "__fixtures__/zoning-source-seed-rows.json"), "utf8"),
);

beforeEach(() => {
  clearZoningLayersRegistryForTests();
  process.env.FACTORY_DATABASE_URL_RO = "postgres://ro@127.0.0.1:1/factory";
  delete process.env.ZONING_REGISTRY_SEED_JSON;
});
afterEach(() => {
  delete process.env.FACTORY_DATABASE_URL_RO;
  installZoningLayersFromApprovedRows(SEED_ROWS);
});

describe("bootZoningSource", () => {
  it("empty table: unavailable, reason says no approved rows, does not throw", async () => {
    pgState.mode = "empty";
    const s = await bootZoningSource(undefined, deps);
    expect(s.state).toBe("unavailable");
    expect(s.reason).toMatch(/no approved/);
    expect(getZoningSourceState()).toEqual(s);
  });

  it("read error: unavailable with the cause", async () => {
    pgState.mode = "error";
    const s = await bootZoningSource(undefined, deps);
    expect(s.state).toBe("unavailable");
    expect(s.reason).toMatch(/ECONNREFUSED/);
  });

  it("missing table: unavailable with the cause", async () => {
    pgState.mode = "missing-table";
    const s = await bootZoningSource(undefined, deps);
    expect(s.state).toBe("unavailable");
    expect(s.reason).toMatch(/zoning_source/);
  });

  it("no FACTORY_DATABASE_URL_RO: unavailable", async () => {
    delete process.env.FACTORY_DATABASE_URL_RO;
    delete process.env.FACTORY_DATABASE_URL;
    const s = await bootZoningSource(undefined, deps);
    expect(s.state).toBe("unavailable");
    expect(s.reason).toMatch(/FACTORY_DATABASE_URL_RO/);
  });

  it("approved rows: loaded with count (control)", async () => {
    pgState.mode = "rows";
    pgState.rows = SEED_ROWS;
    const s = await bootZoningSource(undefined, deps);
    expect(s).toEqual({ state: "loaded", count: SEED_ROWS.length, reason: null });
    expect(resolveZoningLayer("georgetown-tx")?.cityKey).toBe("georgetown-tx");
  });
});

describe("consumers while unavailable", () => {
  it("throw ZoningSourceUnavailableError, never an empty answer", async () => {
    pgState.mode = "empty";
    await bootZoningSource(undefined, deps);
    expect(() => wiredZoningCityKeys("48491")).toThrow(
      ZoningSourceUnavailableError,
    );
    expect(() => resolveZoningLayer("georgetown-tx")).toThrow(
      ZoningSourceUnavailableError,
    );
  });
});
