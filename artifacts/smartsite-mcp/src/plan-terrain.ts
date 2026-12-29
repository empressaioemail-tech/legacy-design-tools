/**
 * The ground under a lot for plan placement: heights and slope from the terrain export's own grid (USGS 3DEP, the same model the
 * card's 3D view draws). Free: nothing is charged. When there is no model, placement says slope was not checked.
 */

import { frameToLngLat } from "./placed-building.js";
import type { Ground, Pt } from "./plan-place.js";
import { frameFor, glbGrid, toLocal } from "./property-card-v2/site-model.js";

const FT_PER_M = 3.28084;
/** Slope is read over about this far each side, the way a grading plan reads it, not cell to cell. */
const SLOPE_REACH_M = 2.5;

export function groundFromGlb(glb: Buffer, anchor: { lat: number; lon: number }, lot: Pt[]): Ground | null {
  const g = glbGrid(glb);
  if (!g || g.nx < 2 || g.ny < 2) return null;
  const W = g.maxX - g.minX;
  const H = g.maxY - g.minY;
  const cell = W / (g.nx - 1);
  const cellY = H / (g.ny - 1);
  const frame = frameFor(frameToLngLat(anchor, lot), W, H);
  const k = Math.max(1, Math.round(SLOPE_REACH_M / cell));
  const z = (c: number, r: number) => g.pos[(r * g.nx + c) * 3 + 2]!;
  return (xFt, yFt) => {
    const [lon, lat] = frameToLngLat(anchor, [[xFt, yFt]])[0]!;
    const [mx, my] = toLocal(frame, lon, lat);
    // Row 0 is the north edge.
    const c = Math.round((mx - g.minX) / cell);
    const r = Math.round((g.maxY - my) / cellY);
    if (c < 0 || r < 0 || c >= g.nx || r >= g.ny) return null;
    const c0 = Math.max(0, c - k), c1 = Math.min(g.nx - 1, c + k);
    const r0 = Math.max(0, r - k), r1 = Math.min(g.ny - 1, r + k);
    const dx = (z(c1, r) - z(c0, r)) / ((c1 - c0) * cell);
    const dy = (z(c, r1) - z(c, r0)) / ((r1 - r0) * cellY);
    const slopePct = Math.hypot(dx, dy) * 100;
    const elevFt = z(c, r) * FT_PER_M;
    return Number.isFinite(slopePct) && Number.isFinite(elevFt) ? { slopePct, elevFt } : null;
  };
}
