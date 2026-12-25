/**
 * Single-point flood reads are served for Texas only. Elsewhere flood is ruled
 * to whole-parcel area share, which does not exist yet, so a point read is
 * refused with a declared reason and no flood value is produced.
 *
 * A request whose state is unknown is NOT refused when its point is inside the
 * Texas envelope: that is how Texas requests arrive today.
 */

export const POINT_FLOOD_REFUSAL_REASON =
  "Flood is not on record for this location. Single-point flood reads are used in Texas only; " +
  "elsewhere flood needs a whole-parcel area-share read, which does not exist yet.";

/** Same envelope as cad-ingest's TEXAS_WGS84_BOUNDS (a test there holds them equal). */
export const POINT_FLOOD_TEXAS_BOUNDS = {
  westLng: -107.5,
  southLat: 25.0,
  eastLng: -93.0,
  northLat: 37.0,
} as const;

export interface PointFloodSubject {
  latitude?: number | null;
  longitude?: number | null;
  /** 5-digit county FIPS, when the caller knows the parcel's county. */
  countyFips?: string | null;
  /** Adapter jurisdiction slug (`texas`, `utah`, ...). */
  stateKey?: string | null;
  /** Structured state carried on the request (two-letter code). */
  state?: string | null;
}

function outsideTexas(latitude: number, longitude: number): boolean {
  const b = POINT_FLOOD_TEXAS_BOUNDS;
  return longitude < b.westLng || longitude > b.eastLng || latitude < b.southLat || latitude > b.northLat;
}

/** The declared refusal reason, or null when a point flood read is allowed. */
export function pointFloodRefusal(subject: PointFloodSubject): string | null {
  const { latitude, longitude } = subject;
  if (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    outsideTexas(latitude, longitude)
  ) {
    return POINT_FLOOD_REFUSAL_REASON;
  }
  const fips = subject.countyFips?.trim();
  if (fips) return fips.startsWith("48") ? null : POINT_FLOOD_REFUSAL_REASON;
  if (subject.stateKey) return subject.stateKey === "texas" ? null : POINT_FLOOD_REFUSAL_REASON;
  const state = subject.state?.trim() ?? "";
  if (/^[A-Za-z]{2}$/.test(state) && state.toUpperCase() !== "TX") return POINT_FLOOD_REFUSAL_REASON;
  return null;
}
