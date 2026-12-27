/**
 * site-facts/1 read: ONE read of the one-door record, no owner entitlements (nothing in the document is gated),
 * then the pure builder. A record with a `failed` fact is "unavailable", never a document built on a failed read.
 */
import { readOneDoorRecord, recordHasFailedFact } from "../oneDoor/oneDoorReaderClient";
import { readOneDoorGroundElevation, readOneDoorLiveFacts, type OneDoorGroundElevationResult, type OneDoorLiveFactsResult } from "../oneDoor/oneDoorLiveFacts";
import { buildSiteFacts, type SiteFactsDocument } from "./build";

export type SiteFactsRead =
  | { kind: "document"; document: SiteFactsDocument }
  | { kind: "parcel-not-found" }
  | { kind: "unavailable"; reason: string };

export async function readSiteFacts(parcelNodeId: string, opts: { now?: () => Date } = {}): Promise<SiteFactsRead> {
  const read = await readOneDoorRecord(parcelNodeId, { entitlements: [] });
  if (read.kind === "parcel-not-found") return { kind: "parcel-not-found" };
  if (read.kind === "unavailable") return { kind: "unavailable", reason: read.reason };
  if (recordHasFailedFact(read.record)) return { kind: "unavailable", reason: "A fact failed to load just now." };
  // Soil and climate are live-only on the record. Ask the one door's own service (the client the full read uses), keyed by the
  // record's placement point. Never throws; an unreachable route leaves those fields not_on_record with the reason, never a default.
  // Skipped when the record already states soil itself (the day the door folds it in).
  let live: OneDoorLiveFactsResult | undefined;
  let ground: OneDoorGroundElevationResult | undefined;
  const soil = read.record.facts.soil;
  const geom = read.record.facts.parcelGeometry;
  const place = geom && geom.state === "value" && geom.value && typeof geom.value === "object" ? (geom.value as { placementPoint?: { lat?: unknown; lng?: unknown } }).placementPoint : undefined;
  const hasPoint = !!place && typeof place.lat === "number" && typeof place.lng === "number";
  const point = hasPoint ? { latitude: place!.lat as number, longitude: place!.lng as number } : null;
  // Ground elevation is derived live by the reader over this parcel's own outline (the reader reads the record; nothing about the
  // polygon is sent from here). Asked beside soil and climate, in its own call and time budget.
  const [soilRead, groundRead] = await Promise.all([
    point && read.record.mode === "on" && !(soil && soil.state === "value") ? readOneDoorLiveFacts(point) : Promise.resolve(undefined),
    point && read.record.mode === "on" ? readOneDoorGroundElevation(point, parcelNodeId) : Promise.resolve(undefined),
  ]);
  live = soilRead;
  ground = groundRead;
  return { kind: "document", document: buildSiteFacts(read.record, { ...opts, live, ground }) };
}
