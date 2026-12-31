/**
 * A made-up long lot shaped like the one in QA 2026-12-30: about 8.7 acres, no setbacks on record, the street on the south end,
 * the house near it, a shed and a garage beside and behind, and a barn (bigger than the house) far back. No owner data.
 */
import { frameToLngLat } from "../../src/placed-building.js";
import type { Pt } from "../../src/plan-place.js";

export const LONG_ANCHOR = { lat: 30.11, lon: -97.32 };
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
export const LONG_LOT = rect(-130, -725, 130, 725);
export const LONG_BUILDINGS = [
  { id: "barn", ringFt: rect(-60, 250, 20, 310) },
  { id: "house", ringFt: rect(-40, -600, 20, -560) },
  { id: "garage", ringFt: rect(55, -545, 85, -515) },
  { id: "shed", ringFt: rect(-95, -505, -75, -485) },
];
export const LONG_STREET: [Pt, Pt] = [[-130, -725], [130, -725]];

export const longLl = (r: Pt[]) => frameToLngLat(LONG_ANCHOR, r);

/** The plan-context read for this lot, as the API serves it. */
export const longContext = (parcelNodeId: string) => ({
  schema: "plan-context/1",
  parcelNodeId,
  lot: longLl(LONG_LOT),
  envelope: { state: "whole_lot", ring: longLl(LONG_LOT) },
  frontEdges: [longLl(LONG_STREET)],
  buildings: LONG_BUILDINGS.map((b) => ({ id: b.id, ring: longLl(b.ringFt) })),
  buildingsState: "present",
  propertySaved: false,
  savedPlan: null,
});
