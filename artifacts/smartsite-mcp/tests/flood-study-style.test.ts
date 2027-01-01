import { describe, expect, it } from "vitest";

import { studyFlows, studySvg, type StudyLayers } from "../src/card-v2/study-paint.js";
import {
  FLOOD_STUDY_STYLE,
  concentrationPaint,
  depthRampCss,
  depthRasterRgba,
  flowColor,
  flowPaint,
  gradientRampColor,
  pondingDepthFill,
  sampleWetIntensityClipped,
} from "../src/flood-study-style.js";
import { encodePngRgba } from "../src/property-card-v2/png.js";

// The web app's spec (hauska-map packages/flood-study-style/flood-study-style.json) and its tests' expectations.
describe("flood study style (ported from @hauska/flood-study-style)", () => {
  it("keeps the violet drainage spec", () => {
    expect(FLOOD_STUDY_STYLE.label).toBe("violet-drainage-model");
    expect(FLOOD_STUDY_STYLE.depthRamp.intensityFloor).toBe(0.02);
    expect(FLOOD_STUDY_STYLE.depthRamp.stops.map((s) => s.a)).toEqual([0, 0.28, 0.45, 0.62, 0.78, 0.92]);
    expect(FLOOD_STUDY_STYLE.mapGradient).toEqual({ rasterOpacity: 0.88, resampling: "linear" });
  });

  it("depth ramp: transparent under the floor, the stops at their t, monotonic alpha", () => {
    expect(gradientRampColor(0)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(gradientRampColor(0.019).a).toBe(0);
    expect(gradientRampColor(0.1)).toEqual({ r: 221, g: 214, b: 254, a: 0.28 });
    expect(gradientRampColor(0.78)).toEqual({ r: 124, g: 58, b: 237, a: 0.78 });
    expect(gradientRampColor(1)).toEqual({ r: 91, g: 33, b: 182, a: 0.92 });
    expect(gradientRampColor(5)).toEqual(gradientRampColor(1));
    let last = 0;
    for (let t = 0.02; t <= 1; t += 0.01) {
      const a = gradientRampColor(t).a;
      expect(a).toBeGreaterThanOrEqual(last);
      last = a;
    }
  });

  it("concentration bands and ponding fill", () => {
    expect(concentrationPaint(0)).toEqual({ color: "#DDD6FE", opacity: 0.22 });
    expect(concentrationPaint(2)).toEqual({ color: "#7C3AED", opacity: 0.46 });
    expect(concentrationPaint(undefined)).toEqual({ color: "#DDD6FE", opacity: 0.22 });
    expect(pondingDepthFill(0)).toEqual({ color: "transparent", opacity: 0 });
    expect(pondingDepthFill(1)).toEqual({ color: "rgb(91,33,182)", opacity: 0.92 });
  });

  it("clipped bilinear sample never reads a dry corner", () => {
    const g = new Float32Array([1, 1, 1, 0]);
    expect(sampleWetIntensityClipped(g, 2, 2, 0.5, 0.5)).toBeNull();
    const w = new Float32Array([1, 3, 1, 3]);
    expect(sampleWetIntensityClipped(w, 2, 2, 0.5, 0.5)).toBe(2);
    expect(sampleWetIntensityClipped(w, 2, 2, -0.1, 0)).toBeNull();
  });

  it("flow paint: the web app's strength colours and zoom widths", () => {
    expect(flowColor(0)).toBe("rgb(221,214,254)");
    expect(flowColor(0.55)).toBe("rgb(196,181,253)");
    expect(flowColor(1)).toBe("rgb(91,33,182)");
    expect(flowColor(null)).toBe(flowColor(0.35));
    expect(flowPaint(1, 18)).toEqual({ color: "rgb(91,33,182)", width: 16, glowWidth: 22, casingWidth: 20 });
    expect(flowPaint(0, 15)).toMatchObject({ width: 3, glowWidth: 7, casingWidth: 5.5 });
    expect(flowPaint(0.5, 15).width).toBe(5.5);
    // Clamped past the z15 and z18 stops, as MapLibre's interpolate is.
    expect(flowPaint(1, 21)).toEqual(flowPaint(1, 18));
    expect(flowPaint(1, 10)).toEqual(flowPaint(1, 15));
    expect(flowPaint(1, 16.5).width).toBeCloseTo(13.5, 6);
  });

  it("legend swatch uses the ramp's own stops", () => {
    const css = depthRampCss();
    expect(css).toContain("rgba(221, 214, 254, 0) 0%");
    expect(css).toContain("rgba(91, 33, 182, 0.92) 100%");
  });
});

describe("water-depth picture", () => {
  const W = 5, H = 4;
  // One pool of 2 x 2 cells (rows 1-2, cols 1-2), one shallow and one deep; everything else dry.
  const depth = new Float32Array(W * H);
  depth[1 * W + 1] = 0.1; depth[1 * W + 2] = 0.2; depth[2 * W + 1] = 0.2; depth[2 * W + 2] = 0.4;
  const img = depthRasterRgba(depth, W, H, 8)!;
  const alphaAt = (x: number, y: number) => img.rgba[(y * img.width + x) * 4 + 3]!;

  it("dry cells stay fully transparent, so the aerial shows through", () => {
    expect([img.width, img.height]).toEqual([40, 32]);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const cell = depth[Math.floor(y / 8) * W + Math.floor(x / 8)]!;
      if (cell <= 0) expect(alphaAt(x, y)).toBe(0);
    }
  });

  it("reads as a gradient: deeper water is darker and more opaque, and its edge fades", () => {
    const shallow = alphaAt(11, 11), deep = alphaAt(20, 20);
    expect(deep).toBeGreaterThan(shallow);
    const at = (x: number, y: number) => Array.from(img.rgba.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
    expect(at(20, 20).reduce((a, b) => a + b)).toBeLessThan(at(11, 11).reduce((a, b) => a + b));
    // The pool's outer corner is softer than the middle of its edge, which is softer than inside.
    expect(alphaAt(8, 8)).toBeLessThan(alphaAt(8, 16));
    expect(alphaAt(8, 16)).toBeLessThan(alphaAt(15, 16));
  });

  it("nothing to draw when the grid is dry or the wrong size", () => {
    expect(depthRasterRgba(new Float32Array(W * H), W, H)).toBeNull();
    expect(depthRasterRgba(new Float32Array(3), W, H)).toBeNull();
  });

  it("keeps to the engine's 640 px cap", () => {
    const big = new Float32Array(200 * 100).fill(0.1);
    const out = depthRasterRgba(big, 200, 100)!;
    expect([out.width, out.height]).toEqual([600, 300]);
  });

  it("encodes as a PNG of its size", () => {
    const png = encodePngRgba(img.width, img.height, img.rgba);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(40);
    expect(png.readUInt32BE(20)).toBe(32);
    expect(png.subarray(-8, -4).toString("ascii")).toBe("IEND");
  });
});

describe("study SVG (both card maps)", () => {
  const ring = { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const base: StudyLayers = {
    gradient: { png: "x", bbox: [0, 0, 1, 1] },
    zones: [{ concentration: 2, geometry: ring }],
    ponding: [{ geometry: ring }],
    catchment: [{ geometry: ring }],
    flowLines: [{ coordinates: [[0, 0], [1, 1]], accumulation: 40 }],
    flowPaths: [{ coordinates: [[0, 0], [0.5, 0.5]], strength: 1 }, { coordinates: [[0, 1], [1, 0]], strength: 0.2 }],
    exits: [[0.5, 0.5]],
  };
  const pt = (lon: number, lat: number): [number, number] => [lon * 100, 100 - lat * 100];

  it("with a water picture: no fills over dry ground, no ponding octagons, the catchment as an edge only", () => {
    const svg = studySvg(base, pt, 18);
    expect(svg).not.toContain("m-s--zone");
    expect(svg).not.toContain("m-s--pond");
    expect(svg).toMatch(/class="m-s m-s--catch" d="[^"]+" fill="none"[^>]*stroke-dasharray="5 4"/);
    expect(svg).not.toMatch(/rgba\(167,139,250,0\.2\)/);
  });

  it("flow paths: casing, glow, then core, strong on top, sized and coloured by strength", () => {
    const svg = studySvg(base, pt, 18);
    const cores = [...svg.matchAll(/class="m-s m-s--flow" d="([^"]+)" stroke="([^"]+)" stroke-width="([^"]+)"/g)];
    expect(cores.map((m) => [m[2], m[3]])).toEqual([[flowColor(0.2), "6.2"], ["rgb(91,33,182)", "16.0"]]);
    expect(svg.indexOf("m-s--casing")).toBeLessThan(svg.indexOf("m-s--glow"));
    expect(svg.indexOf("m-s--glow")).toBeLessThan(svg.indexOf("m-s--flow"));
    expect(svg).toContain('stroke="rgba(12,8,28,0.92)" stroke-width="20.0" stroke-opacity="0.88"');
    expect(svg).toContain('<circle class="m-s-exit" r="6" cx="50.0" cy="50.0" fill="#7C3AED" stroke="#FFFFFF" stroke-width="2"/>');
  });

  it("the engine's traced paths win; flow lines only when there are none", () => {
    expect(studyFlows(base).map((f) => f.strength)).toEqual([0.2, 1]);
    expect(studyFlows({ ...base, flowPaths: [] })).toEqual([{ coordinates: [[0, 0], [1, 1]], strength: null }]);
  });

  it("without a water picture: the web app's fallback fills", () => {
    const svg = studySvg({ ...base, gradient: null }, pt, 18);
    expect(svg).toContain('class="m-s m-s--zone"');
    expect(svg).toContain('fill="#7C3AED" fill-opacity="0.46"');
    expect(svg).toContain('fill="rgba(124,58,237,0.55)" fill-opacity="0.62" stroke="rgba(237,233,254,0.95)" stroke-width="3.5"');
  });
});
