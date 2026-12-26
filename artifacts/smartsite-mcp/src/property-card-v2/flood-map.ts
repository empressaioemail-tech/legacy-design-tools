/**
 * The Flood and Drainage study, drawn on the card's map the way the phone draws it: the engine's rendered
 * water-depth picture (gradient PNG, placed on its bbox), the drainage-concentration zones, modeled ponding,
 * the catchment edge and the flow lines. Read from the engine's /flood-drainage/study (the same call the
 * phone's BFF makes), cut down to the drawable layers, and sent to the card as one JSON string in chunks.
 */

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
  const g = rec(s.gradient);
  const gb = rec(g?.bbox);
  const box = gb ? [num(gb.westLng), num(gb.southLat), num(gb.eastLng), num(gb.northLat)] : [];
  const gradient =
    g && typeof g.pngBase64 === "string" && g.pngBase64.length > 0 && box.length === 4 && box.every((x) => x !== null)
      ? { png: g.pngBase64, bbox: box as [number, number, number, number] }
      : null;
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
