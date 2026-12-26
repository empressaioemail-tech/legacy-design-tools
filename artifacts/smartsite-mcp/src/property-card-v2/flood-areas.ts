/**
 * FEMA flood areas around a lot, for the card's map. Read from the statewide NFHL layer we already hold
 * (tx_fema_nfhl_flood_zone), cut to a box around the lot and simplified in PostGIS, so a county-sized
 * polygon arrives as a few kilobytes. Read only; free; a slow or failed read gives no flood shapes, never
 * a wrong one.
 *
 * Kept: the 1% annual chance areas (SFHA: A, AE, AO, AH, V, VE), the regulatory floodway, and the shaded
 * 0.2% annual chance areas. "Area of minimal flood hazard" (unshaded X) is not drawn.
 */

import { pool } from "@workspace/db";

import type { CardV2FloodArea } from "../property-card-v2-contract.js";

/** Half-size of the box, degrees: about 1 km east-west and 0.9 km north-south around the lot. */
const HALF_LON = 0.01;
const HALF_LAT = 0.008;
const TIMEOUT_MS = 4_000;
const CACHE_MS = 60 * 60_000;
const CACHE_MAX = 300;

const SQL = `with env as (select ST_MakeEnvelope($1, $2, $3, $4, 4326) g)
select z.fld_zone, z.zone_subty, z.sfha_tf,
  ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Intersection(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(z.geometry::text), 4326)), env.g), 0.00001), 6) as gj
from tx_fema_nfhl_flood_zone z, env
where z.west_lng <= $3 and z.east_lng >= $1 and z.south_lat <= $4 and z.north_lat >= $2
  and (z.sfha_tf = 'T' or z.zone_subty ilike '0.2 PCT%')`;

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

export async function floodAreasNear(center: [number, number] | null): Promise<CardV2FloodArea[]> {
  if (!center) return [];
  const [lon, lat] = center;
  const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.areas;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = pool.query<Row>(SQL, [lon - HALF_LON, lat - HALF_LAT, lon + HALF_LON, lat + HALF_LAT]);
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TIMEOUT_MS);
    });
    const res = await Promise.race([read, late]);
    if (!res) {
      read.catch(() => undefined);
      return [];
    }
    const areas = areasFromRows(res.rows);
    cache.delete(key);
    cache.set(key, { at: Date.now(), areas });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    return areas;
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const FLOOD_AREAS_SOURCE = "FEMA National Flood Hazard Layer";
