/** Card v2: Web Mercator arithmetic for the slippy map (256 px tiles). Pure: no DOM. */
export const TILE = 256;
export const TILE_Z_MIN = 14;
export const TILE_Z_MAX = 19;
export const VIEW_Z_MIN = 14;
export const VIEW_Z_MAX = 21;

export type World = { x: number; y: number };

export function project(lon: number, lat: number, z: number): World {
  const n = TILE * 2 ** z;
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}

export type Camera = { z: number; x: number; y: number }; // x,y: centre in world pixels at zoom 0
export function cameraCentre(cam: Camera): World {
  return { x: cam.x * 2 ** cam.z, y: cam.y * 2 ** cam.z };
}

export function clampZoom(z: number): number {
  return Math.min(VIEW_Z_MAX, Math.max(VIEW_Z_MIN, z));
}

/** Fit a [w,s,e,n] box into a width x height area whose top left is the viewport's, leaving `pad` px each side. */
export function fitCamera(bbox: readonly number[], width: number, height: number, viewW: number, viewH: number, pad: number): Camera {
  const a = project(bbox[0]!, bbox[3]!, 0);
  const b = project(bbox[2]!, bbox[1]!, 0);
  const w = Math.max(1e-9, b.x - a.x);
  const h = Math.max(1e-9, b.y - a.y);
  const z = clampZoom(Math.min(Math.log2(Math.max(40, width - 2 * pad) / w), Math.log2(Math.max(40, height - 2 * pad) / h), 19.5));
  const k = 2 ** z;
  // The box's centre lands at the centre of the uncovered area, not of the whole viewport.
  return { z, x: (a.x + b.x) / 2 + (viewW - width) / 2 / k, y: (a.y + b.y) / 2 + (viewH - height) / 2 / k };
}

/** Zoom by `factor` keeping the point (px,py) of the viewport still. */
export function zoomAt(cam: Camera, px: number, py: number, viewW: number, viewH: number, factor: number): Camera {
  const z = clampZoom(cam.z + Math.log2(factor));
  const dx = px - viewW / 2;
  const dy = py - viewH / 2;
  const k0 = 2 ** cam.z;
  const k1 = 2 ** z;
  return { z, x: cam.x + dx / k0 - dx / k1, y: cam.y + dy / k0 - dy / k1 };
}

/** Raster templates only: {z}/{x}/{y} or a {bbox-epsg-3857} export. Vector tile sources cannot be drawn by this map. */
export function isRasterTemplate(t: string | null): t is string {
  if (!t || /\.(pbf|mvt|pmtiles)(\?|$)/i.test(t)) return false;
  return t.includes("{bbox-epsg-3857}") || (t.includes("{z}") && t.includes("{x}") && t.includes("{y}"));
}

export function tileUrl(template: string, z: number, x: number, y: number): string {
  if (template.includes("{bbox-epsg-3857}")) {
    const R = 20037508.342789244;
    const size = (2 * R) / 2 ** z;
    const box = [-R + x * size, R - (y + 1) * size, -R + (x + 1) * size, R - y * size];
    return template.replace("{bbox-epsg-3857}", box.join(","));
  }
  return template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
}

/** Every ring of a Polygon, MultiPolygon, Feature, FeatureCollection or LineString, as [lon,lat] lists. */
export function outlineRings(geo: unknown): number[][][] {
  const g = geo as { type?: string; coordinates?: unknown; geometry?: unknown; features?: unknown[] } | null;
  if (!g || typeof g !== "object") return [];
  if (g.type === "Feature") return outlineRings(g.geometry);
  if (g.type === "FeatureCollection") return (g.features ?? []).flatMap(outlineRings);
  const ring = (r: unknown): number[][] =>
    Array.isArray(r) ? r.filter((p): p is number[] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) : [];
  const c = g.coordinates as unknown[];
  if (!Array.isArray(c)) return [];
  if (g.type === "Polygon" || g.type === "MultiLineString") return c.map(ring).filter((r) => r.length > 1);
  if (g.type === "MultiPolygon") return c.flatMap((p) => (Array.isArray(p) ? p.map(ring) : [])).filter((r) => r.length > 1);
  if (g.type === "LineString") return [ring(c)].filter((r) => r.length > 1);
  return [];
}
