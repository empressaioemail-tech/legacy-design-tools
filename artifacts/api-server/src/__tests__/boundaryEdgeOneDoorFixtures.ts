/**
 * Test support for the boundary-edge read, which now goes through the ONE door (`facts.boundaryEdges` on
 * `/property-nodes/:id/record`), not the atoms store. `useBoundaryEdgeOneDoor(rows)` installs a one-door fetcher whose
 * record carries those edges, in the payload shape the factory writes (the atom body fields plus its own `entityId`),
 * for whatever parcel is asked. No rows: a record with no `boundaryEdges` fact (the typed `atom-miss`). `null`: the
 * reader cannot be reached (`one-door-unavailable`).
 */
import {
  resetOneDoorModeMemoryForTests,
  setOneDoorFetcherForTests,
} from "../lib/oneDoor/oneDoorReaderClient";

export type BoundaryEdgeOneDoorRow = { entityId: string; body: Record<string, unknown> };

export function boundaryEdgeOneDoorRows(rows: ReadonlyArray<BoundaryEdgeOneDoorRow>): ReadonlyArray<BoundaryEdgeOneDoorRow> {
  return rows;
}

export function boundaryEdgePayloads(rows: ReadonlyArray<BoundaryEdgeOneDoorRow>): Record<string, unknown>[] {
  return [...rows]
    .map((r): Record<string, unknown> => ({ ...r.body, entityId: r.entityId }))
    .sort((a, b) => Number(a.edgeIndex) - Number(b.edgeIndex));
}

export function useBoundaryEdgeOneDoor(rows: ReadonlyArray<BoundaryEdgeOneDoorRow> | null): void {
  resetOneDoorModeMemoryForTests();
  if (rows === null) {
    setOneDoorFetcherForTests(async () => ({ kind: "not-configured" }));
    return;
  }
  setOneDoorFetcherForTests(async ({ parcelNodeId }) => ({
    kind: "ok",
    status: 200,
    body: {
      parcelNodeId,
      countyFips: /^(\d{5}):/.exec(parcelNodeId)?.[1] ?? null,
      contract: "one-door-v1",
      mode: "off",
      readAt: "2026-12-12T12:00:00.000Z",
      facts:
        rows.length === 0
          ? {}
          : {
              boundaryEdges: {
                state: "value",
                value: boundaryEdgePayloads(rows),
                words: "",
                source: { adapter: "property-boundary-edge", vintage: "2026-09-01", asOf: null },
                detail: { edgeCount: rows.length },
              },
            },
    },
  }));
}

export function resetBoundaryEdgeOneDoor(): void {
  setOneDoorFetcherForTests(null);
  resetOneDoorModeMemoryForTests();
}
