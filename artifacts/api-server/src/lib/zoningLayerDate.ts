/**
 * A stale city zoning layer says how old it is (Nick 12-24: Amarillo 2021, Mesquite 2020 load with the date
 * shown). hauska-factory writes `layerDate` (YYYY-MM-DD) on the zoningDistrict cell of those layers only.
 */

/** The stored layer date, or null when the cell states none that reads as a date. */
export function storedLayerDate(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}(-\d{2}){0,2}$/.test(value.trim()) ? value.trim() : null;
}

/** "zoning map dated 2021" when the layer's year is before the current year; otherwise null. */
export function zoningDateNote(layerDate: unknown, now: Date = new Date()): string | null {
  const date = storedLayerDate(layerDate);
  if (!date) return null;
  const year = Number(date.slice(0, 4));
  return year < now.getUTCFullYear() ? `zoning map dated ${year}` : null;
}
