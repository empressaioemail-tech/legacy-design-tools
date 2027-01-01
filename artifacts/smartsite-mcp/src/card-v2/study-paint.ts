/**
 * The flood study's vector layers as SVG, the way the web app paints them (../flood-study-style.ts has the sources).
 * One function for both maps (map.ts and map-shared.ts), which differ only in how a point is projected and in the
 * zoom they report.
 *
 * Drawn, in the web app's order: the fallback water fills (drainage zones and ponding, only when there is no
 * water-depth picture), the catchment's glow and dashed edge, the flow paths (dark casing, soft glow, a core coloured
 * and sized by strength), the exits. Nothing is filled over dry ground: the study area and catchment fills the web
 * app lays over the whole catchment are left out, so the aerial shows through where the model has no water.
 */
import { FLOOD_STUDY_STYLE as S, FLOW_LAYERS, concentrationPaint, flowPaint } from "../flood-study-style.js";
import { outlineRings } from "./geo.js";

/** The flood study's drawable layers, as the server's flood_map sends them. */
export type StudyLayers = {
  /** The water-depth picture on the web app's ramp, drawn by the server from the study's depth grid. */
  gradient: { png: string; bbox: [number, number, number, number] } | null;
  zones: { concentration: number; geometry: unknown }[];
  ponding: { geometry: unknown }[];
  catchment: { geometry: unknown }[];
  flowLines: { coordinates: number[][]; accumulation: number }[];
  flowPaths: { coordinates: number[][]; strength: number }[];
  exits: [number, number][];
};

type Pt = (lon: number, lat: number) => [number, number];

const f1 = (n: number) => n.toFixed(1);

function ringsPath(geo: unknown, pt: Pt): string {
  return outlineRings(geo)
    .map((ring) => "M" + ring.map(([lon, lat]) => pt(lon!, lat!).map(f1).join(",")).join("L") + "Z")
    .join("");
}

function linePath(coords: number[][], pt: Pt): string {
  return coords.length > 1 ? "M" + coords.map(([lon, lat]) => pt(lon!, lat!).map(f1).join(",")).join("L") : "";
}

/** The paths the web app draws: the engine's traced flow paths when it sends them, else its flow lines (strength 0.35). */
export function studyFlows(study: StudyLayers): { coordinates: number[][]; strength: number | null }[] {
  const paths = study.flowPaths.filter((p) => p.coordinates.length > 1);
  const flows = paths.length > 0 ? paths : study.flowLines.filter((l) => l.coordinates.length > 1).map((l) => ({ coordinates: l.coordinates, strength: null }));
  // Strong paths on top.
  return [...flows].sort((a, b) => (a.strength ?? 0.35) - (b.strength ?? 0.35));
}

/**
 * The study's SVG (the inner markup of the map's study <svg>). pt projects [lon, lat] to the map's pixels; zoom is the
 * MapLibre zoom (512 px tiles) the web app's line widths are keyed to.
 */
export function studySvg(study: StudyLayers, pt: Pt, zoom: number): string {
  const out: string[] = [
    `<defs><filter id="ss-flow-blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${S.flow.glowBlur / 2}"/></filter>` +
      `<filter id="ss-catch-blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${S.catchment.glowBlur / 2}"/></filter></defs>`,
  ];
  if (!study.gradient) {
    // The web app's fallback when there is no water picture: the concentration bands and the modeled ponding.
    for (const band of [0, 1, 2]) {
      const d = study.zones.filter((z) => Math.min(2, Math.max(0, Math.round(z.concentration))) === band).map((z) => ringsPath(z.geometry, pt)).join("");
      const p = concentrationPaint(band);
      if (d) out.push(`<path class="m-s m-s--zone" d="${d}" fill="${p.color}" fill-opacity="${p.opacity}"/>`);
    }
    const pond = study.ponding.map((z) => ringsPath(z.geometry, pt)).join("");
    if (pond) out.push(`<path class="m-s m-s--pond" d="${pond}" fill="${S.ponding.fill}" fill-opacity="0.62" stroke="${S.ponding.rim}" stroke-width="${S.ponding.rimWidth}"/>`);
  }
  const edge = study.catchment.map((z) => ringsPath(z.geometry, pt)).join("");
  if (edge) {
    out.push(`<path class="m-s m-s--catchglow" d="${edge}" fill="none" stroke="${S.catchment.glow}" stroke-width="${S.catchment.glowWidth}" stroke-opacity="0.5" filter="url(#ss-catch-blur)"/>`);
    out.push(`<path class="m-s m-s--catch" d="${edge}" fill="none" stroke="${S.catchment.line}" stroke-width="${S.catchment.lineWidth}" stroke-dasharray="${S.catchment.dash.join(" ")}"/>`);
  }
  const flows = studyFlows(study).map((f) => ({ d: linePath(f.coordinates, pt), p: flowPaint(f.strength, zoom) })).filter((f) => f.d);
  for (const { d, p } of flows) out.push(`<path class="m-s m-s--casing" d="${d}" stroke="${FLOW_LAYERS.casing.color}" stroke-width="${f1(p.casingWidth)}" stroke-opacity="${FLOW_LAYERS.casing.opacity}"/>`);
  for (const { d, p } of flows) out.push(`<path class="m-s m-s--glow" d="${d}" stroke="${FLOW_LAYERS.glow.color}" stroke-width="${f1(p.glowWidth)}" stroke-opacity="${FLOW_LAYERS.glow.opacity}" filter="url(#ss-flow-blur)"/>`);
  for (const { d, p } of flows) out.push(`<path class="m-s m-s--flow" d="${d}" stroke="${p.color}" stroke-width="${f1(p.width)}" stroke-opacity="${FLOW_LAYERS.core.opacity}"/>`);
  for (const [lon, lat] of study.exits) {
    const [x, y] = pt(lon, lat);
    out.push(`<circle class="m-s-exit" r="6" cx="${f1(x)}" cy="${f1(y)}" fill="${S.exitMarker.fill}" stroke="${S.exitMarker.stroke}" stroke-width="2"/>`);
  }
  return out.join("");
}
