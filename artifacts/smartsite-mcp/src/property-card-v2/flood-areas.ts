/**
 * FEMA flood areas around a lot, for the card's map. Read from FEMA's public NFHL map service (layer 28,
 * flood hazard zones; the same service brokerageGisLayers uses), cut to a box around the lot and clipped
 * here, so a county-sized polygon arrives as a few kilobytes. Not from our statewide NFHL table:
 * serving code reads source tables only through the allowed read paths (check-serving-source-reads).
 * Read only; free; a slow or failed read gives no flood shapes, never a wrong one.
 *
 * Kept: the 1% annual chance areas (SFHA: A, AE, AO, AH, V, VE), the regulatory floodway, and the shaded
 * 0.2% annual chance areas. "Area of minimal flood hazard" (unshaded X) is not drawn.
 */

import type { CardV2FloodArea } from "../property-card-v2-contract.js";

/** Half-size of the box, degrees: about 1 km east-west and 0.9 km north-south around the lot. */
const HALF_LON = 0.01;
const HALF_LAT = 0.008;
const TIMEOUT_MS = 6_000;
const CACHE_MS = 60 * 60_000;
const CACHE_MAX = 300;
const NFHL_ZONES = "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query";

type Row = { fld_zone: string | null; zone_subty: string | null; sfha_tf: string | null; gj: string | null };

const cache = new Map<string, { at: number; areas: CardV2FloodArea[] }>();

export function floodKind(row: Pick<Row, "zone_subty" | "sfha_tf">): CardV2FloodArea["kind"] | null {
  const sub = (row.zone_subty ?? "").toUpperCase();
  if (sub.includes("FLOODWAY")) return "floodway";
  if (row.sfha_tf === "T") return "high";
  if (sub.startsWith("0.2 PCT")) return "moderate";
  return null;
}

/** Rows to card areas: polygons only (a cut can leave lines or points), empty cuts dropped. */
export function areasFromRows(rows: Row[]): CardV2FloodArea[] {
  const out: CardV2FloodArea[] = [];
  for (const row of rows) {
    const kind = floodKind(row);
    if (!kind || !row.gj) continue;
    let g: { type?: string; coordinates?: unknown; geometries?: Array<{ type?: string; coordinates?: unknown }> };
    try {
      g = JSON.parse(row.gj);
    } catch {
      continue;
    }
    const parts = g.type === "GeometryCollection" ? (g.geometries ?? []) : [g];
    for (const p of parts) {
      if ((p.type === "Polygon" || p.type === "MultiPolygon") && Array.isArray(p.coordinates) && p.coordinates.length > 0) {
        out.push({ kind, zone: row.fld_zone ?? "", geometry: { type: p.type, coordinates: p.coordinates } as CardV2FloodArea["geometry"] });
      }
    }
  }
  return out;
}

type Box = { w: number; s: number; e: number; n: number };
type Pt = [number, number];

/** Sutherland-Hodgman: one ring cut to the box. Fewer than 3 distinct points left means nothing to draw. */
export function clipRing(ring: Pt[], b: Box): Pt[] | null {
  let pts = ring.slice(0, ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? -1 : undefined);
  const edges: Array<[(p: Pt) => boolean, (a: Pt, c: Pt) => Pt]> = [
    [(p) => p[0] >= b.w, (a, c) => [b.w, a[1] + ((c[1] - a[1]) * (b.w - a[0])) / (c[0] - a[0])]],
    [(p) => p[0] <= b.e, (a, c) => [b.e, a[1] + ((c[1] - a[1]) * (b.e - a[0])) / (c[0] - a[0])]],
    [(p) => p[1] >= b.s, (a, c) => [a[0] + ((c[0] - a[0]) * (b.s - a[1])) / (c[1] - a[1]), b.s]],
    [(p) => p[1] <= b.n, (a, c) => [a[0] + ((c[0] - a[0]) * (b.n - a[1])) / (c[1] - a[1]), b.n]],
  ];
  for (const [inside, cut] of edges) {
    if (pts.length === 0) break;
    const out: Pt[] = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i]!, prev = pts[(i + pts.length - 1) % pts.length]!;
      if (inside(cur)) {
        if (!inside(prev)) out.push(cut(prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(cut(prev, cur));
    }
    pts = out;
  }
  if (pts.length < 3) return null;
  const r = pts.map((p) => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6] as Pt);
  r.push(r[0]!);
  return r;
}

function clipPolygon(rings: Pt[][], b: Box): Pt[][] | null {
  const outer = rings[0] ? clipRing(rings[0], b) : null;
  if (!outer) return null;
  return [outer, ...rings.slice(1).map((h) => clipRing(h, b)).filter((h): h is Pt[] => h !== null)];
}

/** FEMA GeoJSON features to rows: geometry clipped to the box; a feature with nothing left is dropped. */
export function rowsFromFema(json: unknown, b: Box): Row[] {
  const feats = (json as { features?: unknown[] } | null)?.features;
  if (!Array.isArray(feats)) return [];
  const rows: Row[] = [];
  for (const f of feats) {
    const props = ((f as { properties?: Record<string, unknown> }).properties ?? {}) as Record<string, unknown>;
    const g = (f as { geometry?: { type?: string; coordinates?: unknown } }).geometry;
    if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates as Pt[][]] : g.type === "MultiPolygon" ? (g.coordinates as Pt[][][]) : [];
    const kept = polys.map((p) => clipPolygon(p, b)).filter((p): p is Pt[][] => p !== null);
    if (kept.length === 0) continue;
    const str = (k: string) => (typeof props[k] === "string" ? (props[k] as string) : null);
    rows.push({
      fld_zone: str("FLD_ZONE"),
      zone_subty: str("ZONE_SUBTY"),
      sfha_tf: str("SFHA_TF"),
      gj: JSON.stringify(kept.length === 1 ? { type: "Polygon", coordinates: kept[0] } : { type: "MultiPolygon", coordinates: kept }),
    });
  }
  return rows;
}

export async function floodAreasNear(center: [number, number] | null, fetchImpl: typeof fetch = fetch): Promise<CardV2FloodArea[]> {
  if (!center) return [];
  const [lon, lat] = center;
  const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.areas;
  const b: Box = { w: lon - HALF_LON, s: lat - HALF_LAT, e: lon + HALF_LON, n: lat + HALF_LAT };
  const q = new URLSearchParams({
    geometry: `${b.w},${b.s},${b.e},${b.n}`,
    geometryType: "esriGeometryEnvelope",
    inSR: "4326",
    outSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    where: "SFHA_TF = 'T' OR ZONE_SUBTY LIKE '0.2 PCT%'",
    outFields: "FLD_ZONE,ZONE_SUBTY,SFHA_TF",
    returnGeometry: "true",
    maxAllowableOffset: "0.00001",
    geometryPrecision: "6",
    f: "geojson",
  });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${NFHL_ZONES}?${q}`, { signal: ctl.signal });
    if (!res.ok) return [];
    const json = (await res.json()) as { error?: unknown };
    // ArcGIS reports errors as HTTP 200 with an error body: no shapes, not cached.
    if (!json || json.error) return [];
    const areas = areasFromRows(rowsFromFema(json, b));
    cache.delete(key);
    cache.set(key, { at: Date.now(), areas });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    return areas;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export const FLOOD_AREAS_SOURCE = "FEMA National Flood Hazard Layer";
