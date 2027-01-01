/**
 * The web app's flood study style, ported for the Smart Site card (classic map.ts and shared map-shared.ts) and for
 * the depth picture the server draws (property-card-v2/flood-map.ts). One place, so the card draws a flood study the
 * way the web app does.
 *
 * Source (hauska-map, main at 2fc060c3). @hauska/flood-study-style is not published on npm, so it is copied, not imported:
 * - packages/flood-study-style/flood-study-style.json (the spec: depth ramp, concentration, catchment, ponding, flow,
 *   exit marker, map gradient).
 * - packages/flood-study-style/src/index.ts:22-43 gradientRampColor, :45-55 concentrationPaint, :58-65
 *   pondingDepthFill, :72-102 sampleWetIntensityClipped.
 * - apps/property-explorer/src/browse/flood-map-overlay.ts:116-144 FLOOD_FLOW_WIDTH_EXPR, :147-157
 *   FLOOD_FLOW_COLOR_EXPR, :159-183 FLOOD_FLOW_GLOW_WIDTH_EXPR, :185 FLOOD_FLOW_CASING_COLOR, :188-211
 *   FLOOD_FLOW_CASING_WIDTH_EXPR, :232 ponding fill opacity, :1380-1403 catchment glow and dashed line, :1405-1441
 *   flow casing (0.88), glow (0.65) and core line layers, :1481-1490 exit markers, :1537-1547 the water picture as a
 *   raster at mapGradient.rasterOpacity with linear resampling.
 * - apps/property-explorer/src/browse/flood-map-legend.tsx:104-123 the legend rows (study area, ponding, flow path).
 * Pure (no DOM, no node): the card bundle and the server both import it.
 */

export type Rgba = { r: number; g: number; b: number; a: number };
export type ConcentrationBand = 0 | 1 | 2;

/** flood-study-style.json, schemaVersion 1, "violet-drainage-model" (the parts the card draws). */
export const FLOOD_STUDY_STYLE = {
  schemaVersion: 1,
  label: "violet-drainage-model",
  depthRamp: {
    intensityFloor: 0.02,
    stops: [
      { t: 0, r: 221, g: 214, b: 254, a: 0 },
      { t: 0.1, r: 221, g: 214, b: 254, a: 0.28 },
      { t: 0.28, r: 196, g: 181, b: 253, a: 0.45 },
      { t: 0.52, r: 167, g: 139, b: 250, a: 0.62 },
      { t: 0.78, r: 124, g: 58, b: 237, a: 0.78 },
      { t: 1, r: 91, g: 33, b: 182, a: 0.92 },
    ],
  },
  concentration: {
    "0": { color: "#DDD6FE", opacity: 0.22 },
    "1": { color: "#A78BFA", opacity: 0.34 },
    "2": { color: "#7C3AED", opacity: 0.46 },
    fallback: { color: "#DDD6FE", opacity: 0.22 },
  },
  catchment: {
    fill: "rgba(167,139,250,0.2)",
    line: "rgba(196,181,253,0.95)",
    glow: "rgba(124,58,237,0.45)",
    lineWidth: 1.8,
    glowWidth: 8,
    glowBlur: 6,
    dash: [5, 4],
  },
  ponding: { fill: "rgba(124,58,237,0.55)", rim: "rgba(237,233,254,0.95)", rimWidth: 3.5 },
  flow: {
    core: "#C4B5FD",
    glow: "rgba(139,92,246,0.55)",
    coreWidth: 3,
    glowWidth: 7,
    glowBlur: 4,
    opacity: 0.92,
    ribbonLight: "#DDD6FE",
    ribbonDeep: "#5B21B6",
  },
  exitMarker: { fill: "#7C3AED", stroke: "#FFFFFF" },
  mapGradient: { rasterOpacity: 0.88, resampling: "linear" },
} as const;

const STOPS = FLOOD_STUDY_STYLE.depthRamp.stops;

/** Model intensity 0..1 to RGBA on the water depth ramp (index.ts:22-43). Under the floor: fully transparent. */
export function gradientRampColor(intensity: number): Rgba {
  const x = Math.min(1, Math.max(0, intensity));
  if (x < FLOOD_STUDY_STYLE.depthRamp.intensityFloor) return { r: 0, g: 0, b: 0, a: 0 };
  for (let i = 1; i < STOPS.length; i++) {
    const lo = STOPS[i - 1]!;
    const hi = STOPS[i]!;
    if (x <= hi.t) {
      const span = hi.t - lo.t || 1;
      const f = (x - lo.t) / span;
      return {
        r: Math.round(lo.r + (hi.r - lo.r) * f),
        g: Math.round(lo.g + (hi.g - lo.g) * f),
        b: Math.round(lo.b + (hi.b - lo.b) * f),
        a: lo.a + (hi.a - lo.a) * f,
      };
    }
  }
  const last = STOPS[STOPS.length - 1]!;
  return { r: last.r, g: last.g, b: last.b, a: last.a };
}

/** A drainage-concentration band's fill (index.ts:45-55). */
export function concentrationPaint(band: number | undefined): { color: string; opacity: number } {
  const key = band === 0 || band === 1 || band === 2 ? (String(band) as "0" | "1" | "2") : "fallback";
  const e = FLOOD_STUDY_STYLE.concentration[key];
  return { color: e.color, opacity: e.opacity };
}

/** Normalized pond depth 0..1 within modeled ponding to one fill colour (index.ts:58-65). */
export function pondingDepthFill(depthNorm: number): { color: string; opacity: number } {
  const c = gradientRampColor(Math.min(1, Math.max(0, depthNorm)));
  if (c.a <= 0) return { color: "transparent", opacity: 0 };
  return { color: `rgb(${c.r},${c.g},${c.b})`, opacity: c.a };
}

/**
 * Bilinear sample of a row-major wet grid (index.ts:72-102). Null when the point lies outside the grid or any corner
 * is dry: smoothing never spreads water into cells the model left dry.
 */
export function sampleWetIntensityClipped(wet: Float32Array, width: number, height: number, colF: number, rowF: number): number | null {
  if (width < 1 || height < 1 || wet.length !== width * height) return null;
  const col0 = Math.floor(colF);
  const row0 = Math.floor(rowF);
  const col1 = col0 + 1;
  const row1 = row0 + 1;
  if (col0 < 0 || row0 < 0 || col1 >= width || row1 >= height) return null;
  const v00 = wet[row0 * width + col0]!;
  const v10 = wet[row0 * width + col1]!;
  const v01 = wet[row1 * width + col0]!;
  const v11 = wet[row1 * width + col1]!;
  if (v00 <= 0 || v10 <= 0 || v01 <= 0 || v11 <= 0) return null;
  const tx = colF - col0;
  const ty = rowF - row0;
  return v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
}

/* ---------- the web app's flow paint (flood-map-overlay.ts), evaluated for one path at one zoom ---------- */

/** MapLibre's ["interpolate", ["linear"], input, ...stops], clamped at the ends. */
function lerpStops(x: number, stops: readonly (readonly [number, number])[]): number {
  if (x <= stops[0]![0]) return stops[0]![1];
  for (let i = 1; i < stops.length; i++) {
    const [x1, y1] = stops[i]!;
    const [x0, y0] = stops[i - 1]!;
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
  }
  return stops[stops.length - 1]![1];
}

/** A path's strength as the web app reads it: ["coalesce", ["get", "strength"], 0.35]. */
function strengthOf(s: number | null | undefined): number {
  return typeof s === "number" && Number.isFinite(s) ? s : 0.35;
}

/** The zoom-then-strength width expressions (z15 and z18 stops; MapLibre zoom, 512 px tiles). */
const FLOW_WIDTH = { 15: [[0, 3], [0.5, 5.5], [1, 11]], 18: [[0, 5], [0.5, 8], [1, 16]] } as const;
const FLOW_GLOW_WIDTH = { 15: [[0, 7], [1, 16]], 18: [[0, 10], [1, 22]] } as const;
const FLOW_CASING_WIDTH = { 15: [[0, 5.5], [1, 14]], 18: [[0, 8], [1, 20]] } as const;

function zoomed(expr: { 15: readonly (readonly [number, number])[]; 18: readonly (readonly [number, number])[] }, strength: number, zoom: number): number {
  return lerpStops(zoom, [[15, lerpStops(strength, expr[15])], [18, lerpStops(strength, expr[18])]]);
}

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** FLOOD_FLOW_COLOR_EXPR: light violet upstream (0) to the core (0.55) to deep violet downstream (1), in RGB. */
export function flowColor(strength: number | null | undefined): string {
  const s = strengthOf(strength);
  const F = FLOOD_STUDY_STYLE.flow;
  const stops: [number, [number, number, number]][] = [[0, hexRgb(F.ribbonLight)], [0.55, hexRgb(F.core)], [1, hexRgb(F.ribbonDeep)]];
  const rgb = [0, 1, 2].map((i) => Math.round(lerpStops(s, stops.map(([t, c]) => [t, c[i]!] as const))));
  return `rgb(${rgb.join(",")})`;
}

export type FlowPaint = { color: string; width: number; glowWidth: number; casingWidth: number };

/** One flow path's paint at a MapLibre zoom: core colour and the core, glow and casing widths in px. */
export function flowPaint(strength: number | null | undefined, zoom: number): FlowPaint {
  const s = strengthOf(strength);
  return {
    color: flowColor(s),
    width: zoomed(FLOW_WIDTH, s, zoom),
    glowWidth: zoomed(FLOW_GLOW_WIDTH, s, zoom),
    casingWidth: zoomed(FLOW_CASING_WIDTH, s, zoom),
  };
}

/** The web app's flow line layers (flood-map-overlay.ts:185, :1405-1441): a dark casing, a soft glow, the core. */
export const FLOW_LAYERS = {
  casing: { color: "rgba(12,8,28,0.92)", opacity: 0.88 },
  glow: { color: FLOOD_STUDY_STYLE.flow.glow, opacity: 0.65, blur: FLOOD_STUDY_STYLE.flow.glowBlur },
  core: { opacity: FLOOD_STUDY_STYLE.flow.opacity },
} as const;

/** The depth ramp as a CSS gradient, for the legend swatch: the same stops the map paints with. */
export function depthRampCss(): string {
  return `linear-gradient(90deg, ${STOPS.map((s) => `rgba(${s.r}, ${s.g}, ${s.b}, ${s.a}) ${Math.round(s.t * 100)}%`).join(", ")})`;
}

/* ---------- the water-depth picture ---------- */

/** Pixels per model cell in the depth picture, and its longest side (the engine's own cap, GRADIENT_MAX_AXIS_PX). */
export const DEPTH_PX_PER_CELL = 8;
export const DEPTH_MAX_AXIS_PX = 640;

/**
 * The study's standing-water depth grid (metres, row 0 = north) as RGBA on the web app's depth ramp.
 *
 * - Dry cells (depth 0) stay fully transparent: the aerial shows through unchanged. Nothing outside the modeled
 *   water is painted.
 * - Depth is normalised by the deepest cell (pondingDepthFill's "normalized pond depth within modeled ponding"), so
 *   shallow water is faint and the deepest water is the ramp's dark end.
 * - Smoothing: inside wet ground the depth is sampled bilinearly (sampleWetIntensityClipped); where a neighbour is
 *   dry, only the wet neighbours are blended. The water's edge is softened by how much of the sample's neighbourhood
 *   is wet (a bilinear wet mask, eased), so blocks of cells read as rounded pools instead of octagons. Both stay
 *   inside the wet cells: nothing is painted on a cell the model left dry.
 */
/** The wet share of a sample's neighbourhood over which the water's edge fades in (0.5 is the cell boundary). */
export const EDGE_FADE = [0.3, 0.8] as const;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function depthRasterRgba(depth: Float32Array, width: number, height: number, pxPerCell = DEPTH_PX_PER_CELL): { width: number; height: number; rgba: Uint8Array } | null {
  if (width < 1 || height < 1 || depth.length !== width * height) return null;
  let max = 0;
  for (const v of depth) if (Number.isFinite(v) && v > max) max = v;
  if (max <= 0) return null;
  const k = Math.max(1, Math.min(pxPerCell, Math.floor(DEPTH_MAX_AXIS_PX / Math.max(width, height))));
  const W = width * k;
  const H = height * k;
  const rgba = new Uint8Array(W * H * 4);
  const at = (c: number, r: number) => {
    if (c < 0 || r < 0 || c >= width || r >= height) return 0;
    const v = depth[r * width + c]!;
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  for (let y = 0; y < H; y++) {
    const rowF = (y + 0.5) / k - 0.5;
    const cellR = Math.floor((y + 0.5) / k);
    for (let x = 0; x < W; x++) {
      const cellC = Math.floor((x + 0.5) / k);
      if (at(cellC, cellR) <= 0) continue;
      const colF = (x + 0.5) / k - 0.5;
      const c0 = Math.floor(colF), r0 = Math.floor(rowF), tx = colF - c0, ty = rowF - r0;
      const wts = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
      const vals = [at(c0, r0), at(c0 + 1, r0), at(c0, r0 + 1), at(c0 + 1, r0 + 1)];
      let wetW = 0, sum = 0;
      for (let j = 0; j < 4; j++) if (vals[j]! > 0) { wetW += wts[j]!; sum += wts[j]! * vals[j]!; }
      const v = sampleWetIntensityClipped(depth, width, height, colF, rowF) ?? (wetW > 0 ? sum / wetW : 0);
      const edge = smoothstep(EDGE_FADE[0], EDGE_FADE[1], wetW);
      const c = gradientRampColor(v / max);
      if (c.a <= 0 || edge <= 0) continue;
      const i = (y * W + x) * 4;
      rgba[i] = c.r;
      rgba[i + 1] = c.g;
      rgba[i + 2] = c.b;
      rgba[i + 3] = Math.round(c.a * edge * 255);
    }
  }
  return { width: W, height: H, rgba };
}
