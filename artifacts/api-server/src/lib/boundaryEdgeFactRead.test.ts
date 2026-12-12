/**
 * Dual-grammar property-boundary-edge bind + interpret. No store.
 *
 * Snapshot / CAD / GIS / txgio_parcel values are out of this file on
 * purpose. Geometry comes from the atom body, never from a GIS parcel
 * outline. L17: refuse probes use lowercase `from cad_property` only.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundaryEdgeFactFromRecord,
  interpretBoundaryEdgeFactRows,
  loadBoundaryEdgeFactAtom,
  boundaryEdgeFactBindPrefixes,
  boundaryEdgeFactPrefixRanges,
} from "./boundaryEdgeFactRead";
import { setOneDoorFetcherForTests } from "./oneDoor/oneDoorReaderClient";
import {
  boundaryEdgeOneDoorRows,
  resetBoundaryEdgeOneDoor,
  useBoundaryEdgeOneDoor,
} from "../__tests__/boundaryEdgeOneDoorFixtures";

const GOLD = "48021:34137";
const GOLD_PADDED = "48021:34137.00000000";
const GOLD_FRONT = "48021:34137:boundary:2";
const CC_HISTORIC = "48021:28286";
const MISS = "00000:does-not-exist";

const LOCAL_ENU: [[number, number], [number, number]] = [
  [0, 0],
  [30.18, 0],
];

function goldBody(edgeIndex: number, extra: Record<string, unknown>) {
  return {
    entityType: "property-boundary-edge",
    atomDid: `pbedge_4802134137_${edgeIndex}`,
    boundaryEdgeId: `48021:34137:boundary:${edgeIndex}`,
    parcelNodeId: GOLD,
    countyFips: "48021",
    propId: "34137",
    edgeIndex,
    interior: {
      ringCcw: true,
      centroidInside: true,
      inwardNormal: { x: 0, y: 1 },
      edgeEndpoints: LOCAL_ENU,
    },
    propertyLineTags: {
      bearing: "N 0°00' E",
      distanceFeet: 99.0,
      provenance: {
        kind: "gis-approximate",
        honesty: "GIS-approximate from ring endpoints; never survey-grade",
        source: "depth-warm-projectRing",
      },
    },
    sourceAdapter: "descriptor-fixture",
    extractedAt: "2026-07-29T21:07:59.334Z",
    ...extra,
  };
}

const GOLD_EDGES = [
  {
    entityId: "48021:34137:boundary:0",
    body: goldBody(0, {
      role: "rear",
      adjacencyKind: "alley",
      facingRoad: {
        roadNodeId: "48021:road:925036023",
        classification: "alley",
        provenance: "osm-overpass-v1",
      },
      setback: { feet: 5, provenance: "descriptor-fixture" },
    }),
  },
  {
    entityId: "48021:34137:boundary:1",
    body: goldBody(1, {
      role: "side",
      adjacencyKind: "neighbor-parcel",
      parcelNeighborPropId: "34169",
      facingRoad: null,
      setback: { feet: 0, provenance: "descriptor-fixture" },
    }),
  },
  {
    entityId: GOLD_FRONT,
    body: goldBody(2, {
      role: "front",
      adjacencyKind: "ROW",
      frontBasis: "situs-street-match",
      parcelNeighborPropId: "34121",
      facingRoad: {
        roadNodeId: "48021:road:15113284",
        classification: "residential",
        provenance: "osm-overpass-v1",
      },
      setback: { feet: 15, provenance: "descriptor-fixture" },
    }),
  },
  {
    entityId: "48021:34137:boundary:3",
    body: goldBody(3, {
      role: "side_corner",
      adjacencyKind: "ROW",
      facingRoad: {
        roadNodeId: "48021:road:129017865",
        classification: "residential",
        provenance: "osm-overpass-v1",
      },
      setback: { feet: 0, provenance: "descriptor-fixture" },
    }),
  },
];

describe("boundaryEdgeFactBindPrefixes — dual grammar on parcel prefixes only", () => {
  it("returns integer then padded for an integer inbound id", () => {
    expect(boundaryEdgeFactBindPrefixes(GOLD)).toEqual([GOLD, GOLD_PADDED]);
  });

  it("inverts a padded inbound id to the same pair", () => {
    expect(boundaryEdgeFactBindPrefixes(GOLD_PADDED)).toEqual([
      GOLD,
      GOLD_PADDED,
    ]);
  });

  it("never collapses to one prefix and never appends :boundary: or :sd:", () => {
    const prefixes = boundaryEdgeFactBindPrefixes(GOLD);
    expect(prefixes).toHaveLength(2);
    expect(new Set(prefixes).size).toBe(2);
    expect(prefixes[0]).toBe(GOLD);
    expect(prefixes[1]).toBe(GOLD_PADDED);
    expect(prefixes.join("|")).not.toContain(":sd:");
    expect(prefixes.join("|")).not.toContain(":boundary:");
  });

  it("builds prefix-range bounds that close on the writer :boundary: suffix", () => {
    const ranges = boundaryEdgeFactPrefixRanges(
      boundaryEdgeFactBindPrefixes(GOLD),
    );
    expect(ranges.integerStart).toBe("48021:34137:boundary:");
    expect(ranges.integerEnd).toBe("48021:34137:boundary;");
    expect(ranges.paddedStart).toBe("48021:34137.00000000:boundary:");
    expect(ranges.paddedEnd).toBe("48021:34137.00000000:boundary;");
  });
});

describe("interpretBoundaryEdgeFactRows", () => {
  it("serves gold 48021:34137 as present from writer keys and atom-body geometry", () => {
    const read = interpretBoundaryEdgeFactRows(
      GOLD,
      GOLD_EDGES.map((e) => ({ entity_id: e.entityId, body: e.body })),
    );
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.source).toBe("property-boundary-edge");
    expect(read.boundAs).toBe(GOLD_FRONT);
    expect(read.tried).toEqual([GOLD, GOLD_PADDED]);
    expect(read.entityId).toBe(GOLD_FRONT);
    expect(read.edgeIndex).toBe(2);
    expect(read.role).toBe("front");
    expect(read.adjacencyKind).toBe("ROW");
    expect(read.frontBasis).toBe("situs-street-match");
    expect(read.facingRoad?.roadNodeId).toBe("48021:road:15113284");
    expect(read.edges).toHaveLength(4);
    expect(read.interior?.edgeEndpoints).toEqual(LOCAL_ENU);
    expect(read.propertyLineTags?.provenance?.kind).toBe("gis-approximate");
    expect(read.sourceAdapter).toBe("descriptor-fixture");
    expect(JSON.stringify(read)).not.toContain("txgio_parcel");
    expect(JSON.stringify(read)).not.toContain("GIS-MUST-NOT-LEAK");
  });

  it("serves a confirmatory 48021:28286 fixture as present", () => {
    const read = interpretBoundaryEdgeFactRows(CC_HISTORIC, [
      {
        entity_id: "48021:28286:boundary:2",
        body: {
          entityType: "property-boundary-edge",
          parcelNodeId: CC_HISTORIC,
          edgeIndex: 2,
          role: "front",
          adjacencyKind: "ROW",
          interior: { edgeEndpoints: LOCAL_ENU },
        },
      },
    ]);
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.entityId).toBe("48021:28286:boundary:2");
    expect(read.source).toBe("property-boundary-edge");
  });

  it("empty rows are atom-miss, not a copied GIS outline", () => {
    const read = interpretBoundaryEdgeFactRows(MISS, []);
    expect(read.state).toBe("refused");
    if (read.state !== "refused") return;
    expect(read.code).toBe("atom-miss");
    expect(read.source).toBe("property-boundary-edge");
    expect(read.tried).toEqual([MISS, `${MISS}.00000000`]);
    expect(read.reason).toMatch(/Atom miss, not a GIS parcel outline/);
    expect(read).not.toHaveProperty("interior");
    expect(read).not.toHaveProperty("edges");
  });

  it("padded-only fixture yields present via inbound integer", () => {
    const paddedKey = "48021:34137.00000000:boundary:2";
    const read = interpretBoundaryEdgeFactRows(GOLD, [
      {
        entity_id: paddedKey,
        body: goldBody(2, {
          parcelNodeId: GOLD_PADDED,
          role: "front",
          adjacencyKind: "ROW",
        }),
      },
    ]);
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.boundAs).toBe(paddedKey);
    expect(read.tried).toEqual([GOLD, GOLD_PADDED]);
    expect(read.source).toBe("property-boundary-edge");
  });

  it("both grammars disagreeing on edgeIndex set is bind-conflict", () => {
    const read = interpretBoundaryEdgeFactRows(GOLD, [
      {
        entity_id: "48021:34137:boundary:0",
        body: goldBody(0, { role: "rear", adjacencyKind: "alley" }),
      },
      {
        entity_id: "48021:34137.00000000:boundary:2",
        body: goldBody(2, {
          parcelNodeId: GOLD_PADDED,
          role: "front",
          adjacencyKind: "ROW",
        }),
      },
    ]);
    expect(read.state).toBe("refused");
    if (read.state !== "refused") return;
    expect(read.code).toBe("bind-conflict");
  });

  it("missing body.edgeIndex is malformed, not an invented GIS ring", () => {
    const read = interpretBoundaryEdgeFactRows(GOLD, [
      {
        entity_id: GOLD_FRONT,
        body: { entityType: "property-boundary-edge", role: "front" },
      },
    ]);
    expect(read.state).toBe("refused");
    if (read.state !== "refused") return;
    expect(read.code).toBe("malformed-atom");
    expect(read.reason).toMatch(/edgeIndex/);
  });

  it("does not copy GIS / snapshot field names onto boundaryEdgeFact from a non-atom body", () => {
    const read = interpretBoundaryEdgeFactRows(
      GOLD,
      GOLD_EDGES.map((e) => ({ entity_id: e.entityId, body: e.body })),
    );
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read).not.toHaveProperty("txgio_parcel");
    expect(read).not.toHaveProperty("parcelRing");
    expect(read).not.toHaveProperty("FOOTPRINT");
    expect(read.source).toBe("property-boundary-edge");
  });

  it("classifies a dimensional gold setback as value on both the lead and every edge", () => {
    const read = interpretBoundaryEdgeFactRows(
      GOLD,
      GOLD_EDGES.map((e) => ({ entity_id: e.entityId, body: e.body })),
    );
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.setback.state).toBe("value");
    if (read.setback.state !== "value") return;
    expect(read.setback.feet).toBe(15);
    expect(read.setback.provenance).toBe("descriptor-fixture");
    for (const edge of read.edges) {
      expect(edge.setback.state).toBe("value");
      expect(edge.setback).toHaveProperty("feet");
    }
  });

  it("serves refused with the retired derivation named when the lead setback is road-class-setback-table", () => {
    const read = interpretBoundaryEdgeFactRows(GOLD, [
      {
        entity_id: GOLD_FRONT,
        body: goldBody(2, {
          role: "front",
          adjacencyKind: "ROW",
          setback: {
            feet: 15,
            provenance: "road-class-setback-table",
            atomCitation: "bastrop_tx",
          },
        }),
      },
    ]);
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.setback.state).toBe("refused");
    expect(read.setback.basis).toMatch(/retired road-class derivation/);
    expect(read.setback.basis).toMatch(/road class is not a setback/);
    expect(read.setback.basis).not.toContain("road-class-setback-table");
    expect(read.setback).not.toHaveProperty("feet");
    expect(read.edges[0]?.setback.state).toBe("refused");
    expect(read.edges[0]?.setback).not.toHaveProperty("feet");
  });

  it("serves unknown, never absent-verified, for storage-port-proof/phase-1a", () => {
    const read = interpretBoundaryEdgeFactRows(GOLD, [
      {
        entity_id: GOLD_FRONT,
        body: goldBody(2, {
          role: "front",
          adjacencyKind: "ROW",
          setback: {
            feet: 0,
            provenance: "storage-port-proof/phase-1a",
          },
        }),
      },
    ]);
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.setback.state).toBe("unknown");
    expect(read.setback.basis).toMatch(/phase-1a storage-port proof/);
    expect(read.setback.basis).not.toContain("storage-port-proof/phase-1a");
    expect(read.setback.state).not.toBe("absent");
    expect(JSON.stringify(read.setback)).not.toContain("absent-verified");
    expect(read.edges[0]?.setback.state).toBe("unknown");
  });
});

const R_FORM = "48491:R012163"; // Williamson: served id R-form, atoms numeric-keyed (48491:70831:boundary:N)
const wcadPayload = (edgeIndex: number, extra: Record<string, unknown> = {}) => ({
  entityId: `48491:70831:boundary:${edgeIndex}`,
  edgeIndex,
  role: edgeIndex === 0 ? "front" : "side",
  adjacencyKind: "ROW",
  parcelNeighborPropId: null,
  facingRoad: null,
  frontBasis: null,
  setback: null,
  interior: { edgeEndpoints: LOCAL_ENU },
  propertyLineTags: null,
  status: null,
  sourceAdapter: "descriptor-fixture",
  ...extra,
});
const oneDoorRecord = (facts: Record<string, unknown>) =>
  ({ parcelNodeId: R_FORM, countyFips: "48491", mode: "on", readAt: null, facts }) as never;
const edgesFact = (value: unknown[]) => ({
  state: "value",
  value,
  words: "",
  source: { adapter: "property-boundary-edge", vintage: "2026-09-01", asOf: null },
});

describe("boundaryEdgeFactFromRecord — the one-door source", () => {
  it("Williamson: an R-form served id with numeric-keyed edge payloads is present, not an atom-miss", () => {
    const read = boundaryEdgeFactFromRecord(
      R_FORM,
      oneDoorRecord({ boundaryEdges: edgesFact([wcadPayload(2), wcadPayload(0), wcadPayload(1)]) }),
    );
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.edges.map((e) => e.edgeIndex)).toEqual([0, 1, 2]);
    expect(read.entityId).toBe("48491:70831:boundary:0"); // lead = the front edge
    expect(read.role).toBe("front");
    expect(read.tried).toEqual([R_FORM, `${R_FORM}.00000000`]);
    expect(read.edges[0]?.interior?.edgeEndpoints).toEqual(LOCAL_ENU);
  });

  it("a record with no boundaryEdges fact is the typed atom-miss refusal, never a GIS outline", () => {
    const read = boundaryEdgeFactFromRecord(R_FORM, oneDoorRecord({}));
    expect(read.state).toBe("refused");
    if (read.state !== "refused") return;
    expect(read.code).toBe("atom-miss");
    expect(read.source).toBe("property-boundary-edge");
    expect(read.tried).toEqual([R_FORM, `${R_FORM}.00000000`]);
    expect(read.reason).toMatch(/not a GIS parcel outline/);
  });

  it("no record (reader unreachable) and a failed fact are one-door-unavailable", () => {
    for (const rec of [null, oneDoorRecord({ boundaryEdges: { state: "failed", words: "x", source: {} } })]) {
      const read = boundaryEdgeFactFromRecord(R_FORM, rec);
      expect(read.state).toBe("refused");
      if (read.state !== "refused") return;
      expect(read.code).toBe("one-door-unavailable");
      expect(read.reason).toMatch(/Refusing rather than reading atoms/);
    }
  });

  it("a held fact and a payload without edgeIndex are malformed-atom, not an invented edge", () => {
    const held = boundaryEdgeFactFromRecord(
      R_FORM,
      oneDoorRecord({ boundaryEdges: { state: "held", words: "Held", source: {}, detail: { reason: "bad row" } } }),
    );
    expect(held.state === "refused" && held.code).toBe("malformed-atom");
    const bad = boundaryEdgeFactFromRecord(R_FORM, oneDoorRecord({ boundaryEdges: edgesFact([{ role: "front" }]) }));
    expect(bad.state === "refused" && bad.code).toBe("malformed-atom");
  });

  it("retired edges are dropped, an all-retired set is refused, and setback is classified at parse", () => {
    const some = boundaryEdgeFactFromRecord(
      R_FORM,
      oneDoorRecord({
        boundaryEdges: edgesFact([wcadPayload(0, { setback: { feet: 15, provenance: "descriptor-fixture" } }), wcadPayload(1, { status: "retired" })]),
      }),
    );
    expect(some.state).toBe("present");
    if (some.state !== "present") return;
    expect(some.edges).toHaveLength(1);
    expect(some.edges[0]?.setback.state).toBe("value");
    const none = boundaryEdgeFactFromRecord(R_FORM, oneDoorRecord({ boundaryEdges: edgesFact([wcadPayload(0, { status: "retired" })]) }));
    expect(none.state === "refused" && none.code).toBe("malformed-atom");
  });
});

describe("loadBoundaryEdgeFactAtom — reads the master table through the one door", () => {
  afterEach(() => resetBoundaryEdgeOneDoor());

  it("fetches the record when none is handed in, and serves the edges", async () => {
    useBoundaryEdgeOneDoor(boundaryEdgeOneDoorRows(GOLD_EDGES));
    const read = await loadBoundaryEdgeFactAtom(GOLD);
    expect(read.state).toBe("present");
    if (read.state !== "present") return;
    expect(read.entityId).toBe(GOLD_FRONT);
    expect(read.role).toBe("front");
    expect(read.edges).toHaveLength(4);
    expect(read.source).toBe("property-boundary-edge");
  });

  it("uses the record a caller already holds, with no second fetch", async () => {
    let fetches = 0;
    setOneDoorFetcherForTests(async () => {
      fetches += 1;
      return { kind: "not-configured" };
    });
    const read = await loadBoundaryEdgeFactAtom(R_FORM, {
      record: oneDoorRecord({ boundaryEdges: edgesFact([wcadPayload(0)]) }),
    });
    expect(read.state).toBe("present");
    expect(fetches).toBe(0);
  });

  it("an unreachable reader is the typed one-door-unavailable refusal, and an unknown parcel is atom-miss", async () => {
    useBoundaryEdgeOneDoor(null);
    const down = await loadBoundaryEdgeFactAtom(GOLD);
    expect(down.state === "refused" && down.code).toBe("one-door-unavailable");
    setOneDoorFetcherForTests(async () => ({ kind: "ok", status: 404, body: { errorClass: "parcel-not-found", mode: "off" } }));
    const gone = await loadBoundaryEdgeFactAtom(MISS);
    expect(gone.state === "refused" && gone.code).toBe("atom-miss");
  });

  it("an empty record is atom-miss", async () => {
    useBoundaryEdgeOneDoor(boundaryEdgeOneDoorRows([]));
    const read = await loadBoundaryEdgeFactAtom(GOLD);
    expect(read.state === "refused" && read.code).toBe("atom-miss");
  });
});

describe("boundaryEdgeFactRead source does not name the retired stores", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(here, "boundaryEdgeFactRead.ts"), "utf8");

  it("holds no atoms connection and reads no bake/CAD/GIS", () => {
    expect(src).not.toMatch(/FROM\s+cad_property/i);
    expect(src).not.toMatch(/FROM\s+place_layer_snapshots/i);
    expect(src).not.toMatch(/FROM\s+txgio_parcel/i);
    expect(src).not.toMatch(/FROM\s+atoms\b/i);
    expect(src).not.toMatch(/process\.env\.ATOMS_DATABASE_URL/);
    expect(src).not.toMatch(/from "pg"/);
    expect(src).not.toMatch(/ST_Intersects|ST_DWithin/i);
  });

  it("classifies setback at parse; does not copy raw rec.setback onto the item", () => {
    expect(src).toMatch(/serveBoundaryEdgeSetback\(rec\.setback\)/);
    expect(src).not.toMatch(/setback:\s*rec\.setback/);
  });
});
