/**
 * parcelGeometry companions FOLLOW THE CELL (Nick, 2026-12-12; county by county, companions kept for
 * reversibility). The atom-backed cell `{kind:"value", disposition:"rows"}` owns its
 * `parcel_record_companion_row` edge rows. When the factory rewrites the cell to the txgio_parcel-union
 * value, the old rows are orphaned ON PURPOSE (kept, so restoring the prior cell makes them valid again) and
 * must not be served beside it. For the parcelGeometry rail ONLY: companions are served when the cell is a
 * rows value, otherwise `[]`. Every other rail is unchanged (their cells may not stamp a disposition).
 *
 * Mirrors hauska-engine services/retrieval-api `companionsForRail` (parcel-record-reader.ts).
 */
export const PARCEL_GEOMETRY_RAIL_KEY = "parcelGeometry";

export function companionsFollowCell<T>(
  railKey: string,
  cell: unknown,
  companions: readonly T[],
): readonly T[] {
  if (railKey !== PARCEL_GEOMETRY_RAIL_KEY) return companions;
  const rec = cell && typeof cell === "object" && !Array.isArray(cell) ? (cell as Record<string, unknown>) : null;
  return rec !== null && rec.kind === "value" && rec.disposition === "rows" ? companions : [];
}
