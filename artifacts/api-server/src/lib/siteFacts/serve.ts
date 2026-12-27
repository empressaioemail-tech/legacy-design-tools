/**
 * site-facts/1 read: ONE read of the one-door record, no owner entitlements (nothing in the document is gated),
 * then the pure builder. A record with a `failed` fact is "unavailable", never a document built on a failed read.
 */
import { readOneDoorRecord, recordHasFailedFact } from "../oneDoor/oneDoorReaderClient";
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
  return { kind: "document", document: buildSiteFacts(read.record, opts) };
}
