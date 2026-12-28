/**
 * The one placed-building record (own-plan-file board 3ey37a4s, Nick 12-13): the building from the person's plan file, where it
 * sits on the lot. It lives as placed-building.json in the property's Naevus room, so the connector, Hauska drafting and the web
 * Build tab all read the same thing. B1 keeps every earlier copy; the newest is current.
 *
 * Frames. The plan outline arrives in feet centred on its own centroid (dxf-outline.ts). The card draws in the parcel's draw frame:
 * US survey feet, origin the parcel centroid (draw.frame.anchor), +y true north. Placing = turn the outline by rotationDeg
 * (counter-clockwise, degrees) and move its centre to centerFt in that frame. Exports want [lng, lat]: a local tangent-plane step
 * from the anchor, plenty at lot scale.
 *
 * Pure. No I/O.
 */

import { checkFootprint, type FootprintAttachment } from "./plan-footprint.js";

export const PLACED_BUILDING_FILE = "placed-building.json";
export const PLACED_BUILDING_CLIENT_REF = "ss-placed-building-v1";
/** The US survey foot, the factor the draw frame declares. */
export const US_SURVEY_FOOT_M = 1200 / 3937;
const EARTH_M_PER_DEG_LAT = 111_132.954;

export type Pt = [number, number];

/** A plan file in the room (place_my_plan). A record with no kind is a file (every record before 12-14). */
export type PlacedFileSource = { kind?: "file"; fileId: string; fileName: string; format: "dxf" | "ifc" | "pdf"; version: number | null; sha256: string | null };
/** A catalog plan picked in plan fit (Naevus listing; hauska-map #605). Additive to v1 (12-14). */
export type PlacedListingSource = { kind: "listing"; offerId: string; title: string };
export type PlacedBuildingSource = PlacedFileSource | PlacedListingSource | PlacedDimensionsSource;

/** Dimensions the person or the host AI gave (place_my_plan footprint): no file behind it. */
export type PlacedDimensionsSource = {
  kind?: "dimensions";
  format: "dimensions";
  widthFt: number;
  depthFt: number;
  attachments: FootprintAttachment[];
  from: "image" | "dimensions";
};

/** The name to show for where the building came from; "" when it came from dimensions, not a file. */
export function sourceName(s: PlacedBuildingSource): string {
  if (s.kind === "listing") return s.title;
  return "fileName" in s ? s.fileName : "";
}

export type PlacedBuildingRecord = {
  v: 1;
  parcelNodeId: string;
  label: string;
  source: PlacedBuildingSource;
  /** The outline from the plan, feet, centred on its own centroid. */
  planRingFt: Pt[];
  /** Where its centre sits in the parcel draw frame (feet from the parcel centroid; x east, y north). */
  centerFt: { x: number; y: number };
  rotationDeg: number;
  /** The parcel centroid the frame is measured from. */
  anchor: { lat: number; lon: number };
  /** The placed outline as [lng, lat], open ring: what the site plan and flood exports take. */
  ringLngLat: Pt[];
  widthFt: number;
  depthFt: number;
  areaSqFt: number;
  placedAt: string;
};

const round = (n: number, dp: number) => {
  const k = 10 ** dp;
  return Math.round(n * k) / k;
};

/** -180 < deg <= 180, one decimal. */
export function normalizeDeg(deg: number): number {
  let d = deg % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return round(d, 1);
}

/** The outline turned by rotationDeg (counter-clockwise) and moved to centerFt, in the parcel draw frame. */
export function placeRing(planRingFt: Pt[], centerFt: { x: number; y: number }, rotationDeg: number): Pt[] {
  const a = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return planRingFt.map(([x, y]) => [round(centerFt.x + x * c - y * s, 2), round(centerFt.y + x * s + y * c, 2)] as Pt);
}

/** Frame feet → [lng, lat] from the anchor (local tangent plane). */
export function frameToLngLat(anchor: { lat: number; lon: number }, pts: Pt[]): Pt[] {
  const mPerDegLon = EARTH_M_PER_DEG_LAT * Math.cos((anchor.lat * Math.PI) / 180);
  return pts.map(([x, y]) => [round(anchor.lon + (x * US_SURVEY_FOOT_M) / mPerDegLon, 7), round(anchor.lat + (y * US_SURVEY_FOOT_M) / EARTH_M_PER_DEG_LAT, 7)] as Pt);
}

export type PlaceInput = {
  parcelNodeId: string;
  label: string;
  source: PlacedBuildingRecord["source"];
  planRingFt: Pt[];
  widthFt: number;
  depthFt: number;
  areaSqFt: number;
  anchor: { lat: number; lon: number };
  centerFt: { x: number; y: number };
  rotationDeg: number;
  now: Date;
};

export function buildRecord(i: PlaceInput): PlacedBuildingRecord {
  const rotationDeg = normalizeDeg(i.rotationDeg);
  const centerFt = { x: round(i.centerFt.x, 1), y: round(i.centerFt.y, 1) };
  return {
    v: 1,
    parcelNodeId: i.parcelNodeId,
    label: i.label,
    source: i.source,
    planRingFt: i.planRingFt,
    centerFt,
    rotationDeg,
    anchor: i.anchor,
    ringLngLat: frameToLngLat(i.anchor, placeRing(i.planRingFt, centerFt, rotationDeg)),
    widthFt: i.widthFt,
    depthFt: i.depthFt,
    areaSqFt: i.areaSqFt,
    placedAt: i.now.toISOString(),
  };
}

/** A move east/north (feet) and a turn (degrees, counter-clockwise; a negative turn is clockwise). */
export function moveRecord(r: PlacedBuildingRecord, m: { eastFt?: number; northFt?: number; turnDeg?: number }, now: Date): PlacedBuildingRecord {
  return buildRecord({
    ...r,
    centerFt: { x: r.centerFt.x + (m.eastFt ?? 0), y: r.centerFt.y + (m.northFt ?? 0) },
    rotationDeg: r.rotationDeg + (m.turnDeg ?? 0),
    now,
  });
}

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ptList = (v: unknown, min: number, max: number): Pt[] | null => {
  if (!Array.isArray(v) || v.length < min || v.length > max) return null;
  const out: Pt[] = [];
  for (const p of v) {
    if (!Array.isArray(p) || !fin(p[0]) || !fin(p[1])) return null;
    out.push([p[0], p[1]]);
  }
  return out;
};

/** A stored record, checked; null for anything that is not one (never throws). */
export function parseRecord(text: string, parcelNodeId: string): PlacedBuildingRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (!r || typeof r !== "object" || r.v !== 1 || r.parcelNodeId !== parcelNodeId) return null;
  const src = r.source as Record<string, unknown> | undefined;
  const c = r.centerFt as Record<string, unknown> | undefined;
  const a = r.anchor as Record<string, unknown> | undefined;
  const ring = ptList(r.planRingFt, 4, 200);
  const ll = ptList(r.ringLngLat, 4, 200);
  let source: PlacedBuildingSource;
  if (src && src.kind === "listing") {
    if (typeof src.offerId !== "string" || !src.offerId || typeof src.title !== "string") return null;
    source = { kind: "listing", offerId: src.offerId.slice(0, 120), title: src.title.slice(0, 200) };
  } else if (src && src.format === "dimensions") {
    const checked = checkFootprint({ widthFt: src.widthFt, depthFt: src.depthFt, attachments: src.attachments, source: src.from });
    if (!checked.ok) return null;
    const { widthFt, depthFt, attachments, from } = checked.value;
    source = { format: "dimensions", widthFt, depthFt, attachments, from };
  } else {
    if (!src || (src.kind !== undefined && src.kind !== "file") || typeof src.fileId !== "string" || typeof src.fileName !== "string") return null;
    if (src.format !== "dxf" && src.format !== "ifc" && src.format !== "pdf") return null;
    source = {
      ...(src.kind === "file" ? { kind: "file" as const } : {}),
      fileId: src.fileId,
      fileName: src.fileName,
      format: src.format,
      version: fin(src.version) ? src.version : null,
      sha256: typeof src.sha256 === "string" ? src.sha256 : null,
    };
  }
  if (!c || !fin(c.x) || !fin(c.y) || !a || !fin(a.lat) || !fin(a.lon) || !ring || !ll) return null;
  if (!fin(r.rotationDeg) || !fin(r.widthFt) || !fin(r.depthFt) || !fin(r.areaSqFt) || typeof r.label !== "string") return null;
  return {
    v: 1,
    parcelNodeId,
    label: r.label.slice(0, 80),
    source,
    planRingFt: ring,
    centerFt: { x: c.x, y: c.y },
    rotationDeg: r.rotationDeg,
    anchor: { lat: a.lat, lon: a.lon },
    ringLngLat: ll,
    widthFt: r.widthFt,
    depthFt: r.depthFt,
    areaSqFt: r.areaSqFt,
    placedAt: typeof r.placedAt === "string" ? r.placedAt : "",
  };
}
