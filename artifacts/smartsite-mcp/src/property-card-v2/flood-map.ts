/**
 * The Flood and Drainage study, drawn on the card's map the way the web app draws it (hauska-map property-explorer,
 * packages/flood-study-style; ported in ../flood-study-style.ts): the water-depth picture, the catchment edge, flow
 * paths and exits. Read from the engine's /flood-drainage/study (the same call the phone's BFF makes), cut down to the
 * drawable layers, and sent to the card as one JSON string in chunks.
 *
 * The water picture is drawn here from the study's standing-water depth grid (wow.modelGrid + the design storm's
 * pondingDepthBase64), on the web app's violet depth ramp: dry cells transparent, depth as a smooth gradient. The
 * engine's own gradient PNG is NOT passed on: it paints the flow-accumulation field in the engine's cyan ramp over
 * most of the study window (about 57% of its cells for 48021:32342), which washed the whole aerial teal. When a study
 * has no depth grid, gradient is null and the card falls back to the ponding and zone polygons, as the web app does
 * when it has no water picture.
 */
import { depthRasterRgba } from "../flood-study-style.js";
import { encodePngRgba } from "./png.js";

type Json = Record<string, unknown>;

export const FLOOD_MAP_CHUNK_CHARS = 240 * 1024;

const rec = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Rounds every coordinate to 6 decimals (about 10 cm), which halves the payload and changes nothing on screen. */
function round(c: unknown): unknown {
  if (typeof c === "number") return Math.round(c * 1e6) / 1e6;
  return Array.isArray(c) ? c.map(round) : c;
}

function f32(b64: unknown): Float32Array | null {
  if (typeof b64 !== "string" || b64.length === 0) return null;
  const buf = Buffer.from(b64, "base64");
  if (buf.length % 4 !== 0) return null;
  const out = new Float32Array(buf.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

/** The design storm's frame: wow.activeStormIndex, else the frame at the study's rainfall depth. */
function designStorm(wow: Json | null, rainfallInches: number | null): Json | null {
  const frames = arr(wow?.stormFrames).map(rec);
  const i = num(wow?.activeStormIndex);
  if (i !== null && Number.isInteger(i) && frames[i]) return frames[i];
  if (rainfallInches !== null) return frames.find((f) => f && Math.abs((num(f.depthInches) ?? NaN) - rainfallInches) < 0.01) ?? null;
  return null;
}

/** The water-depth picture (PNG on its bbox) from the study's depth grid; null when the study carries none. */
export function depthPicture(study: Json): { png: string; bbox: [number, number, number, number] } | null {
  const wow = rec(study.wow);
  const grid = rec(wow?.modelGrid);
  const w = num(grid?.width), h = num(grid?.height);
  const b = rec(grid?.bbox);
  const box = [num(b?.westLng), num(b?.southLat), num(b?.eastLng), num(b?.northLat)];
  if (!w || !h || !Number.isInteger(w) || !Number.isInteger(h) || box.some((x) => x === null)) return null;
  const [west, south, east, north] = box as [number, number, number, number];
  if (!(west < east && south < north)) return null;
  const depth = f32(designStorm(wow, num(study.rainfallDepthInches))?.pondingDepthBase64);
  if (!depth || depth.length !== w * h) return null;
  const img = depthRasterRgba(depth, w, h);
  if (!img) return null;
  return { png: encodePngRgba(img.width, img.height, img.rgba).toString("base64"), bbox: [west, south, east, north] };
}

function polygons(fc: unknown): { geometry: { type: string; coordinates: unknown }; props: Json }[] {
  const out: { geometry: { type: string; coordinates: unknown }; props: Json }[] = [];
  for (const f of arr(rec(fc)?.features)) {
    const g = rec(rec(f)?.geometry);
    if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
    out.push({ geometry: { type: String(g.type), coordinates: round(g.coordinates) }, props: rec(rec(f)?.properties) ?? {} });
  }
  return out;
}

function lines(fc: unknown): { coordinates: unknown; props: Json }[] {
  const out: { coordinates: unknown; props: Json }[] = [];
  for (const f of arr(rec(fc)?.features)) {
    const g = rec(rec(f)?.geometry);
    if (!g) continue;
    if (g.type === "LineString") out.push({ coordinates: round(g.coordinates), props: rec(rec(f)?.properties) ?? {} });
    else if (g.type === "MultiLineString") for (const part of arr(g.coordinates)) out.push({ coordinates: round(part), props: rec(rec(f)?.properties) ?? {} });
  }
  return out;
}

export type FloodMapLayers = {
  v: 1;
  /** The water-depth picture on the web app's ramp (never the engine's cyan PNG); null without a depth grid. */
  gradient: { png: string; bbox: [number, number, number, number] } | null;
  zones: { concentration: number; geometry: unknown }[];
  ponding: { geometry: unknown }[];
  catchment: { geometry: unknown }[];
  flowLines: { coordinates: unknown; accumulation: number }[];
  flowPaths: { coordinates: unknown; strength: number }[];
  exits: [number, number][];
  rainfallInches: number | null;
};

/** The engine study payload (`{data:{study}}` or the study itself) to the card's drawable layers. */
export function floodMapLayers(payload: unknown): FloodMapLayers | null {
  const top = rec(payload);
  const s = rec(rec(top?.data)?.study) ?? rec(top?.study) ?? top;
  if (!s) return null;
  const gradient = depthPicture(s);
  const exits: [number, number][] = [];
  for (const e of arr(s.flowExits)) {
    const r = rec(e);
    const c = arr(r?.coordinates ?? r?.point ?? e);
    const lon = num(r?.lng ?? r?.lon ?? c[0]);
    const lat = num(r?.lat ?? c[1]);
    if (lon !== null && lat !== null) exits.push(round([lon, lat]) as [number, number]);
  }
  const out: FloodMapLayers = {
    v: 1,
    gradient,
    zones: polygons(s.drainageZonesGeoJson).map((p) => ({ concentration: num(p.props.concentration) ?? 0, geometry: p.geometry })),
    ponding: polygons(s.rainfallResultGeoJson).map((p) => ({ geometry: p.geometry })),
    catchment: polygons(s.catchmentGeoJson).map((p) => ({ geometry: p.geometry })),
    flowLines: lines(s.flowLinesGeoJson).map((l) => ({ coordinates: l.coordinates, accumulation: num(l.props.accumulation) ?? 0 })),
    flowPaths: arr(s.flowPaths).flatMap((p) => {
      const r = rec(p);
      return r && Array.isArray(r.coordinates) ? [{ coordinates: round(r.coordinates), strength: num(r.strength) ?? 1 }] : [];
    }),
    exits,
    rainfallInches: num(s.rainfallDepthInches),
  };
  const drawable = out.gradient || out.ponding.length || out.flowLines.length || out.catchment.length;
  return drawable ? out : null;
}

export type FloodMapChunk = { parcelId: string; state: "ready"; chunk: string; offset: number; total: number; next: number | null };

export function chunkFloodMap(parcelId: string, text: string, offset: number): FloodMapChunk {
  const start = Math.min(Math.max(0, Math.trunc(offset)), text.length);
  const end = Math.min(start + FLOOD_MAP_CHUNK_CHARS, text.length);
  return { parcelId, state: "ready", chunk: text.slice(start, end), offset: start, total: text.length, next: end < text.length ? end : null };
}
