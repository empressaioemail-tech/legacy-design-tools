/**
 * What the AI reads from get_smart_site: the record without boundary shapes and the card's own drawing data.
 * A raw record with its rings, edges and footprints filled the AI's context and was passed on as "the property".
 * structuredContent is never changed here: the card, the list board and the compare grid draw from it.
 */

import type { ToolResult } from "./tools-types.js";

/** Card-only blocks: the AI needs none of them. */
const DROPPED_KEYS = new Set(["boundaryEdgeFact", "footprintGeometry", "inlineCard", "mapRenderReport", "ringOrder"]);
/** Dropped when they hold shapes; a string such as geom: "none" is a word, not a shape. */
const SHAPE_KEYS = new Set(["ring", "edges", "envelope", "geom", "geometry", "coordinates"]);
const GEOJSON_TYPES = /^(Point|MultiPoint|LineString|MultiLineString|Polygon|MultiPolygon|GeometryCollection|Feature|FeatureCollection)$/;

function withoutShapes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutShapes).filter((v) => v !== undefined);
  if (!value || typeof value !== "object") return value;
  const rec = value as Record<string, unknown>;
  if (typeof rec.type === "string" && GEOJSON_TYPES.test(rec.type)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (DROPPED_KEYS.has(k)) continue;
    // draw.envelope is not a shape when it states its basis (the whole-lot note and area): the AI needs those words.
    if (SHAPE_KEYS.has(k) && v !== null && typeof v === "object" && !(k === "envelope" && "envelopeBasis" in v)) continue;
    const next = withoutShapes(v);
    if (next !== undefined) out[k] = next;
  }
  return out;
}

/** A list's parcels keep their outline: the compare grid is drawn from this text when a host forwards nothing else. */
function listWithOutlines(rec: Record<string, unknown>): unknown {
  const out = withoutShapes(rec) as { parcels: Array<Record<string, unknown> | null> };
  const source = rec.parcels as Array<{ draw?: { ring?: unknown } } | null>;
  out.parcels.forEach((parcel, i) => {
    const ring = source[i]?.draw?.ring;
    if (ring && parcel?.draw) (parcel.draw as Record<string, unknown>).ring = ring;
  });
  return out;
}

/** A record's JSON text without shapes (a list keeps each parcel's outline, nothing else). Anything that is not one parcel or a list of parcels passes through. */
export function modelRecordText(text: string): string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return text;
  }
  const rec = data as Record<string, unknown> | null;
  if (!rec || typeof rec !== "object" || !(typeof rec.parcelNodeId === "string" || Array.isArray(rec.parcels))) return text;
  return JSON.stringify(Array.isArray(rec.parcels) ? listWithOutlines(rec) : withoutShapes(rec));
}

const SHAPES_CLAIM = "The full record and geometry summarised above follow in this same result";
const TRIMMED_CLAIM = "The record summarised above follows in this same result, without its boundary shapes";

/**
 * get_smart_site's text parts, trimmed. Grok is left as it was: it has handed the card a structuredContent with
 * nothing to draw, and the card then draws from the text part (panel-lib parseToolContent).
 */
export function trimModelText<T extends ToolResult>(result: T, clientName: string | null): T {
  if (/grok|xai/i.test(clientName ?? "")) return result;
  return {
    ...result,
    content: result.content.map((part) =>
      part.type === "text"
        ? { ...part, text: modelRecordText(part.text).replace(SHAPES_CLAIM, TRIMMED_CLAIM) }
        : part,
    ),
  };
}
