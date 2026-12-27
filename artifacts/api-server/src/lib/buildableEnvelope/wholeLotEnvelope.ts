/**
 * Nick 12-23: with no setbacks on record the envelope is the WHOLE LOT, the parcel outline.
 *
 * Replaces the rule "no setback table, no envelope". Three things stay true:
 *   - it is always labelled `envelopeBasis: "whole_lot_no_setbacks_on_record"` (against `setbacks`);
 *   - it says plainly that no setbacks are on record;
 *   - no default setbacks are ever invented. Nothing here reads or applies a distance.
 *
 * "No setbacks on record" means the setback rail (or the zoning district it hangs from) is ABSENT. A setback that
 * exists but is held, conditional or unreadable on one axis is NOT this case and keeps its own decline.
 */
import { computeEnvelopeDimensions, ENVELOPE_BASIS_WHOLE_LOT, WHOLE_LOT_NO_SETBACKS_SENTENCE } from "./envelopeDimensions";
import type { EdgeLabelingResult } from "./edgeLabeling";
import { cleanParcelRing, COLLINEAR_MERGE_MAX_FT, ringAreaSqFt, type Ring } from "./geometry";
import type { EnvelopeModelledDraw } from "./envelopeDrawOutcome";

export const WHOLE_LOT_DISCLOSURE = `${WHOLE_LOT_NO_SETBACKS_SENTENCE} Modelled from the lot outline, not a survey.`;

/** The modelled draw for a parcel whose setbacks are absent. Null when the ring is unusable. Never throws. */
export function wholeLotModel(args: {
  /** The parcel ring as the GIS returned it, lng/lat. */
  parcelRing: Ring;
  /** Edge labelling, when a street centreline was read. Without a `road` signal the box stays unstated; the outline and area still serve. */
  labeling?: Pick<EdgeLabelingResult, "edges" | "signal"> | null;
  /** The cleaned ring the labelling indexes into. Defaults to cleaning `parcelRing`. */
  cleanedRing?: Ring;
}): EnvelopeModelledDraw | null {
  try {
    const ring = args.cleanedRing ?? cleanParcelRing(args.parcelRing, COLLINEAR_MERGE_MAX_FT);
    if (!Array.isArray(ring) || ring.length < 4) return null;
    const closed =
      ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? ring : [...ring, ring[0]!];
    const area = ringAreaSqFt(closed);
    if (!Number.isFinite(area) || area <= 0) return null;
    let dimensions: ReturnType<typeof computeEnvelopeDimensions> = null;
    if (args.labeling) {
      try {
        dimensions = computeEnvelopeDimensions({
          cleanedRing: ring,
          envelopeRing: closed,
          labeling: args.labeling,
          envelopeBasis: ENVELOPE_BASIS_WHOLE_LOT,
        });
      } catch {
        dimensions = null;
      }
    }
    return {
      ringLngLat: closed as [number, number][],
      setbacks: null,
      envelopeBasis: ENVELOPE_BASIS_WHOLE_LOT,
      envelopeNote: WHOLE_LOT_NO_SETBACKS_SENTENCE,
      buildableAreaSqFt: Math.round(area),
      disclosure: WHOLE_LOT_DISCLOSURE,
      ...(dimensions ? { dimensions } : {}),
    };
  } catch {
    return null;
  }
}
