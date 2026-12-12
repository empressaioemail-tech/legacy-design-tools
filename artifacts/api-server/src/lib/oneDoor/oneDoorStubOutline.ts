/**
 * FREE LOOKUP OUTLINE (Nick 12-12: "yes include the outline in the free
 * lookup"). A single-parcel stub carries the parcel OUTLINE and nothing else
 * from the full read: `draw` with the ring and frame, `attrs` and `overlays`
 * empty. The ring is public state parcel geometry (TxGIO / StratMap).
 *
 * ONE DOOR: this is composed from the SAME reader record the stub rails were
 * just composed from (`facts.parcelGeometry`, read with no entitlements). It
 * makes no read of its own: no bake, no atoms, no second reader call. When the
 * record has no usable geometry value (or the stub came from the legacy
 * bake-backed path, `record` null), there is no outline and the stub is
 * unchanged. Zoning, setbacks, owner and values are never part of it.
 */

import type { OneDoorRecord } from "./oneDoorReaderClient";
import { oneDoorParcelGeometry } from "./oneDoorParcelGeometry";
import { tryAssembleGeometryOnlyParcelDraw } from "../parcelDrawFromReads";
import type { ParcelDrawStub } from "../parcelDrawStub";

export function oneDoorStubOutlineDraw(
  parcelNodeId: string,
  label: string,
  record: OneDoorRecord | null,
): ParcelDrawStub | undefined {
  if (!record) return undefined;
  const geometry = oneDoorParcelGeometry(record);
  if (!geometry) return undefined;
  const draw = tryAssembleGeometryOnlyParcelDraw({
    parcelNodeId,
    label,
    queryPoint: geometry.placementPoint,
    boundary: null,
    readerGeometry: geometry,
  });
  // Outline only: a draw without a ring is not an outline.
  if (!draw || !draw.ring || draw.ring.length < 3) return undefined;
  return { ...draw, attrs: {}, overlays: [] };
}
