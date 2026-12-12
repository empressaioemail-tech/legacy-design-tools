import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { companionsFollowCell } from "./parcelGeometryCompanions";
import {
  interpretParcelRecordCell,
  loadParcelRecordCell,
  resetParcelRecordQueryableForTests,
} from "./parcelRecordCellRead";
import {
  resetParcelRecordFetcherForTests,
  setParcelRecordFetcherForTests,
  type ParcelRecordWire,
} from "./parcelRecordReaderClient";

/**
 * parcelGeometry companions follow the cell (Nick, 2026-12-12; county by county, companions kept for
 * reversibility). A txgio_parcel-union cell with leftover edge companions reads no companions; a rows cell
 * still does (a restore works); every other rail is untouched.
 */
const TXGIO = {
  kind: "value",
  value: { geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, placementPoint: { lng: 0.5, lat: 0.5 }, method: "txgio_parcel-union", source: "txgio_parcel", vintage: "2025" },
};
const ROWS = { kind: "value", disposition: "rows", rowCount: 2, source: "property-boundary-edge", vintage: "2026-09-01" };
const COMPANIONS = [
  { rowIndex: 0, payload: { edgeIndex: 0 }, source: "property-boundary-edge", vintage: "2026-09-01" },
  { rowIndex: 1, payload: { edgeIndex: 1 }, source: "property-boundary-edge", vintage: "2026-09-01" },
];
const ROWS_DB = COMPANIONS.map((c) => ({ row_index: c.rowIndex, payload: c.payload, source: c.source, vintage: c.vintage }));

describe("companionsFollowCell", () => {
  const rows = [{ x: 1 }];
  it("parcelGeometry: only a kind:value disposition:rows cell serves companions", () => {
    expect(companionsFollowCell("parcelGeometry", TXGIO, rows)).toEqual([]);
    expect(companionsFollowCell("parcelGeometry", ROWS, rows)).toBe(rows);
    expect(companionsFollowCell("parcelGeometry", null, rows)).toEqual([]);
    expect(companionsFollowCell("parcelGeometry", { kind: "refused" }, rows)).toEqual([]);
    expect(companionsFollowCell("parcelGeometry", { kind: "value", disposition: "empty-set" }, rows)).toEqual([]);
  });
  it("every other rail is unchanged, whatever its cell says", () => {
    expect(companionsFollowCell("flood", { kind: "value" }, rows)).toBe(rows);
    expect(companionsFollowCell("setbackRules", null, rows)).toBe(rows);
  });
});

describe("interpretParcelRecordCell", () => {
  it("a txgio cell with leftover companions reads none; a rows cell reads its companions", () => {
    const txgio = interpretParcelRecordCell("48021:1", "parcelGeometry", TXGIO, ROWS_DB);
    expect(txgio).toMatchObject({ state: "present", companionRows: [] });
    const rows = interpretParcelRecordCell("48021:1", "parcelGeometry", ROWS, ROWS_DB);
    expect(rows).toMatchObject({ state: "present", disposition: "rows" });
    expect((rows as { companionRows: unknown[] }).companionRows).toHaveLength(2);
  });
  it("another rail with a cell that stamps no disposition keeps its companions", () => {
    const flood = interpretParcelRecordCell("48021:1", "flood", { kind: "value", source: "fema", vintage: "2026" }, ROWS_DB);
    expect((flood as { companionRows: unknown[] }).companionRows).toHaveLength(2);
  });
});

function wire(cell: unknown, companions: unknown[]): ParcelRecordWire {
  const rail = { cell, gate: { verdict: null, evaluatedAt: null }, serve: "record", atom: null, atomBacked: false, rendering: null, companions };
  return {
    parcelNodeId: "48021:1", placeKey: "48021:1", countyFips: "48021", railRegistrySha: "x", readAt: "2026-12-12T00:00:00.000Z", refused: null,
    rails: { parcelGeometry: rail, flood: { ...rail, cell: { kind: "value", source: "fema", vintage: "2026" } } },
  } as unknown as ParcelRecordWire;
}

describe("loadParcelRecordCell through the retrieval wire", () => {
  beforeEach(() => {
    vi.stubEnv("RETRIEVAL_API_KEY", "test-key");
    resetParcelRecordQueryableForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetParcelRecordFetcherForTests();
    resetParcelRecordQueryableForTests();
  });

  it("an old engine that still sends orphaned companions beside a txgio cell: none are read", async () => {
    setParcelRecordFetcherForTests(async () => wire(TXGIO, COMPANIONS));
    expect(await loadParcelRecordCell("48021", "1", "parcelGeometry")).toMatchObject({ state: "present", companionRows: [] });
  });
  it("a rows cell keeps its companions (restore works)", async () => {
    setParcelRecordFetcherForTests(async () => wire(ROWS, COMPANIONS));
    const r = await loadParcelRecordCell("48021", "1", "parcelGeometry");
    expect((r as { companionRows: unknown[] }).companionRows).toHaveLength(2);
  });
  it("flood is untouched", async () => {
    setParcelRecordFetcherForTests(async () => wire(TXGIO, COMPANIONS));
    const r = await loadParcelRecordCell("48021", "1", "flood");
    expect((r as { companionRows: unknown[] }).companionRows).toHaveLength(2);
  });
});
