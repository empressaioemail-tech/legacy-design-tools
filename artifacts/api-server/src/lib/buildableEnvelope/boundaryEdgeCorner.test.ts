/**
 * The corner edge on the card and the corner edge in the envelope are the same edge.
 *
 * Fixture: the draw ring, edge roles and setbacks served for 48021:32342 (read 2026-12-12), laid at a Bastrop-area
 * anchor. Setbacks front 30, side 10, rear 30, corner 20. The north edge faces an unnamed gravel road, so the OSM
 * labeler (named streets only) calls it a side and insets it 10 ft; the card's boundary-edge atoms call it side_corner.
 * Before this fix the envelope stated a width from the 10 ft inset.
 */
import { describe, expect, it } from "vitest";
import type { SetbackTable } from "@workspace/adapters";
import { feetToMeters, type Ring } from "./geometry";
import { labelEdges } from "./edgeLabeling";
import { mapDistrict } from "./districtMapping";
import { deriveBuildableEnvelope } from "./derive";
import { computeEnvelopeDimensions } from "./envelopeDimensions";
import { labelingDisagreesWithBoundaryEdges, promoteCornerFromBoundaryEdges, type CornerAtomEdge } from "./boundaryEdgeCorner";

const LNG0 = -97.31;
const LAT0 = 30.11;
const M_LAT = (Math.PI / 180) * 6_378_137;
const M_LNG = M_LAT * Math.cos((LAT0 * Math.PI) / 180);
const FT_PER_M = 3937 / 1200;

/** The served draw ring, feet, centroid frame, counter-clockwise. */
const DRAW_RING_FT: [number, number][] = [
  [86.41, 105.45],
  [-90.2, 101.05],
  [-87.94, -104.89],
  [88.06, -106.73],
];
const ROLES = ["side_corner", "front", "rear", "side"] as const;

const TABLE: SetbackTable = {
  jurisdictionKey: "test-tx",
  jurisdictionDisplayName: "Test, TX",
  districts: [
    {
      district_name: "SF-1",
      front_ft: 30,
      side_ft: 10,
      rear_ft: 30,
      side_corner_ft: 20,
      max_height_ft: 35,
      max_lot_coverage_pct: 35,
      max_impervious_pct: 50,
      citation_url: "https://example.test/sf1",
    },
  ],
};

const toLngLat = ([x, y]: [number, number]): [number, number] => [
  LNG0 + feetToMeters(x) / M_LNG,
  LAT0 + feetToMeters(y) / M_LAT,
];
const ring: Ring = [...DRAW_RING_FT, DRAW_RING_FT[0]!].map(toLngLat);

/** Atom endpoints are local metres in the atoms' own frame (here: shifted 40 m, 25 m off the ring's frame). */
function atomEdges(roles: readonly (string | null)[]): CornerAtomEdge[] {
  return DRAW_RING_FT.map((p, i) => {
    const q = DRAW_RING_FT[(i + 1) % DRAW_RING_FT.length]!;
    const m = (v: number, off: number) => v / FT_PER_M + off;
    return {
      role: roles[i] ?? null,
      edgeEndpoints: [
        [m(p[0], 40), m(p[1], 25)],
        [m(q[0], 40), m(q[1], 25)],
      ],
    };
  });
}

function labelFixture() {
  // West: a NAMED residential street (the situs street). North: an UNNAMED road, which `labelEdges` cannot pair as a corner.
  const westX = -90.2 - 20;
  const northY = 103 + 20;
  const labeling = labelEdges({
    ring,
    roads: [
      { name: "Front St", polyline: [toLngLat([westX, -300]), toLngLat([westX, 300])] },
      { name: null, polyline: [toLngLat([-300, northY]), toLngLat([300, northY])] },
    ],
    situsAddress: "100 FRONT ST, BASTROP, TX 78602",
  })!;
  return labeling;
}

function envelopeFor(labeling: ReturnType<typeof labelFixture>) {
  const district = mapDistrict(TABLE, "SF-1")!;
  const derived = deriveBuildableEnvelope({ ring, table: TABLE, district, labeling });
  const envelopeRing = derived.geojson.features[0]!.geometry!.coordinates[0] as Ring;
  const dims = computeEnvelopeDimensions({ cleanedRing: ring, envelopeRing, labeling });
  return { derived, envelopeRing, dims };
}

/** Inset, in feet, of the envelope from the north parcel edge: the nearest envelope vertex to that edge's line. */
function northInsetFt(envelopeRing: Ring): number {
  const [p, q] = [DRAW_RING_FT[0]!, DRAW_RING_FT[1]!];
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const dist = (pt: [number, number]) => {
    const x = (pt[0] - LNG0) * M_LNG * FT_PER_M;
    const y = (pt[1] - LAT0) * M_LAT * FT_PER_M;
    return Math.abs((q[0] - p[0]) * (p[1] - y) - (p[0] - x) * (q[1] - p[1])) / len;
  };
  return Math.min(...envelopeRing.map(dist));
}

describe("promoteCornerFromBoundaryEdges: 48021:32342 fixture", () => {
  it("FALSIFIER: the unnamed-road north edge is labeled side by the OSM labeler (this is main's behaviour)", () => {
    const labeling = labelFixture();
    expect(labeling.edges[0]!.label).toBe("side");
    const { envelopeRing } = envelopeFor(labeling);
    expect(northInsetFt(envelopeRing)).toBeLessThan(13);
  });

  it("promotes the north edge to side_corner and insets it by the corner setback (20 ft), not the side setback", () => {
    const labeling = promoteCornerFromBoundaryEdges(labelFixture(), ring, atomEdges(ROLES));
    expect(labeling.edges[0]!.label).toBe("side_corner");
    expect(labeling.cornerLot).toBe(true);
    const { derived, envelopeRing, dims } = envelopeFor(labeling);
    expect(northInsetFt(envelopeRing)).toBeGreaterThan(19);
    expect(northInsetFt(envelopeRing)).toBeLessThan(24);
    expect(derived.insetFeetPerEdge![0]).toBe(20);
    // width along the north-south run: parcel ~207 ft less side 10 and corner 20
    expect(dims).not.toBeNull();
    expect(dims!.maxWidthFt).toBeGreaterThan(172);
    expect(dims!.maxWidthFt).toBeLessThan(180);
  });

  it("changes only the one edge: front, rear and the south side keep their labels and insets", () => {
    const before = labelFixture();
    const after = promoteCornerFromBoundaryEdges(before, ring, atomEdges(ROLES));
    const changed = after.edges.map((e, i) => (e.label !== before.edges[i]!.label ? i : -1)).filter((i) => i >= 0);
    expect(changed).toEqual([0]);
    expect(after.edges.map((e) => e.label)).toEqual(["side_corner", "front", "side", "rear"].map((l, i) => (i === 0 ? l : before.edges[i]!.label)));
  });

  it("no corner role in the atoms, no atoms, or an unreadable frame leaves the labeling untouched (same object)", () => {
    const before = labelFixture();
    expect(promoteCornerFromBoundaryEdges(before, ring, atomEdges(["side", "front", "rear", "side"]))).toBe(before);
    expect(promoteCornerFromBoundaryEdges(before, ring, [])).toBe(before);
    expect(promoteCornerFromBoundaryEdges(before, ring, null)).toBe(before);
    const bad = atomEdges(ROLES).map((e) => ({ ...e, edgeEndpoints: "nope" }));
    expect(promoteCornerFromBoundaryEdges(before, ring, bad)).toBe(before);
  });

  it("never promotes an edge that is not near the atoms' corner edge (a corner role on the far side does not leak)", () => {
    const before = labelFixture();
    // mark the WEST (front) atom as the only corner: the north side edge's nearest parallel atom is the north atom (role side)
    const after = promoteCornerFromBoundaryEdges(before, ring, atomEdges(["side", "side_corner", "rear", "side"]));
    expect(after.edges[0]!.label).toBe("side");
    expect(after.edges[1]!.label).toBe("front");
  });

  it("never demotes or relabels front/rear even when the atoms disagree", () => {
    const before = labelFixture();
    const after = promoteCornerFromBoundaryEdges(before, ring, atomEdges(["side_corner", "side", "side", "side_corner"]));
    for (let i = 0; i < before.edges.length; i++) {
      if (before.edges[i]!.label === "front" || before.edges[i]!.label === "rear") {
        expect(after.edges[i]!.label).toBe(before.edges[i]!.label);
      }
    }
  });
});

describe("labelingDisagreesWithBoundaryEdges: 48021:32342 fixture", () => {
  it("the atoms say the south alley is rear and the east is a side, the labeler says east is rear: disagreement, even after corner promotion", () => {
    const labeling = promoteCornerFromBoundaryEdges(labelFixture(), ring, atomEdges(ROLES));
    expect(labeling.edges.map((e) => e.label)).toEqual(["side_corner", "front", "side", "rear"]);
    expect(labelingDisagreesWithBoundaryEdges(labeling, ring, atomEdges(ROLES))).toBe(true);
  });

  it("agreeing roles (south side, east rear in the atoms too) is not a disagreement", () => {
    const agreeing = ["side_corner", "front", "side", "rear"];
    const labeling = promoteCornerFromBoundaryEdges(labelFixture(), ring, atomEdges(agreeing));
    expect(labelingDisagreesWithBoundaryEdges(labeling, ring, atomEdges(agreeing))).toBe(false);
  });

  it("no atoms, role-less atoms or unreadable endpoints are not a disagreement", () => {
    const labeling = labelFixture();
    expect(labelingDisagreesWithBoundaryEdges(labeling, ring, null)).toBe(false);
    expect(labelingDisagreesWithBoundaryEdges(labeling, ring, [])).toBe(false);
    expect(labelingDisagreesWithBoundaryEdges(labeling, ring, atomEdges([null, null, null, null]))).toBe(false);
    expect(labelingDisagreesWithBoundaryEdges(labeling, ring, atomEdges(ROLES).map((e) => ({ ...e, edgeEndpoints: 1 })))).toBe(false);
  });
});
