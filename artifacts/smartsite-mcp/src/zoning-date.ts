/**
 * "zoning map dated 2021" next to a district whose city layer is older than the current year. Reads the
 * `layerDate` the brief's zoning section carries; a section without one prints nothing new. Same rule as
 * api-server `lib/zoningLayerDate.ts`, which words the free lookup's stub value.
 */
export function zoningDateNote(layerDate: unknown, now: Date = new Date()): string | null {
  if (typeof layerDate !== "string" || !/^\d{4}(-\d{2}){0,2}$/.test(layerDate.trim())) return null;
  const year = Number(layerDate.trim().slice(0, 4));
  return year < now.getUTCFullYear() ? `zoning map dated ${year}` : null;
}

/** The zoning text with the note after it, or the text unchanged. */
export function withZoningDate(text: string, data: Record<string, unknown> | null | undefined): string {
  const note = zoningDateNote(data?.layerDate);
  return note ? `${text}, ${note}` : text;
}
