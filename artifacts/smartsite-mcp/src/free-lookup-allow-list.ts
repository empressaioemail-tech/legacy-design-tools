/**
 * Free lookup boundary (Nick 12-12). find_parcel is the 2c lookup: its result may carry identity (id, label,
 * address), the outline / anchor, the rail states and the three display values (zoning, land use, flood).
 * Owner, market / land / improvement values and year built are the full read (get_smart_site) ONLY.
 *
 * This is an ALLOW-LIST, applied to everything the map wire merges into a find_parcel result, so a field the
 * upstream later adds (or an operator account's wider read) cannot reach the model or the widget. The tool
 * output is both what the model reads and what the host hands the widget.
 */

const STUB_ROW_KEYS = [
  "parcelNodeId",
  "label",
  "url",
  "situs",
  "zoning",
  "landUse",
  "flood",
  "drainage",
  "envelope",
  "anchor",
  "anchorRead",
] as const;

const DRAW_KEYS = ["node", "kind", "label", "url", "asOf", "frame", "ring", "ringOrder", "confidence"] as const;

const VALUE_KEYS = ["zoning", "landUse", "flood", "zoningNote", "setbacksNote"] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in source) out[key] = source[key];
  return out;
}

/** Display strings only: a non-string, empty or oversized value is dropped. */
function allowedValues(raw: unknown): Record<string, string> | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const out: Record<string, string> = {};
  for (const key of VALUE_KEYS) {
    const v = rec[key];
    if (typeof v === "string" && v.trim() && v.length <= 160) out[key] = v.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

/** The outline only: ring and frame, with attrs and overlays forced empty. */
function allowedDraw(raw: unknown): Record<string, unknown> | undefined {
  const draw = asRecord(raw);
  if (!draw) return undefined;
  return { ...pick(draw, DRAW_KEYS), attrs: {}, overlays: [] };
}

function allowedRow(raw: unknown): unknown {
  const row = asRecord(raw);
  if (!row) return raw;
  const out = pick(row, STUB_ROW_KEYS);
  const values = allowedValues(row.values);
  if (values) out.values = values;
  const draw = allowedDraw(row.draw);
  if (draw) out.draw = draw;
  return out;
}

/** One single-parcel stub (or a batch of stub rows) projected onto what the free lookup may carry. */
export function freeLookupAllowList(brief: Record<string, unknown>): Record<string, unknown> {
  const out = allowedRow(brief) as Record<string, unknown>;
  if (Array.isArray(brief.parcels)) out.parcels = brief.parcels.map(allowedRow);
  for (const key of ["notFound", "notFoundReasons", "anchorBatch"] as const) {
    if (key in brief) out[key] = brief[key];
  }
  return out;
}
