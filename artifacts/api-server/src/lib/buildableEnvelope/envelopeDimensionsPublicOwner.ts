/**
 * Site-to-house ruling 4 on the api-server draw path: a publicly owned parcel is never buildable, so its draw carries
 * no envelope dimensions. The owner rails are gated, so this reads the reader's UNGATED boolean-only
 * `facts.publicOwnerSuppress` (hauska-engine), which carries no name, code or kind. It runs only when the draw is
 * about to carry dimensions, so a parcel without them costs no extra read. Fail closed: if the signal cannot be read
 * (transport, parse, or a read the reader reports as failed), no dimensions are served rather than a possibly-wrong box on a city lot. A read that succeeds
 * but has no suppress fact (owner not evaluable) leaves the dimensions, because nothing says the owner is public.
 */
import { readOneDoorRecord } from "../oneDoor/oneDoorReaderClient";
import type { EnvelopeDrawOutcome } from "./envelopeDrawOutcome";

export async function dropDimensionsForPublicOwner(
  outcome: EnvelopeDrawOutcome | null,
  parcelNodeId: string,
): Promise<EnvelopeDrawOutcome | null> {
  if (!outcome || outcome.state !== "modelled" || !outcome.model.dimensions) return outcome;
  let suppress = true;
  try {
    const read = await readOneDoorRecord(parcelNodeId, { entitlements: [] });
    if (read.kind === "record") {
      const fact = read.record.facts.publicOwnerSuppress;
      // A read the reader reports as failed (any fact) is an unevaluated owner too: fail closed.
      const failed = Object.values(read.record.facts).some((f) => f.state === "failed");
      suppress = failed || (!!fact && fact.state === "value" && fact.value === true);
    } else if (read.kind === "parcel-not-found") {
      suppress = false;
    }
  } catch {
    suppress = true;
  }
  if (!suppress) return outcome;
  const { dimensions: _dropped, ...model } = outcome.model;
  return { ...outcome, model };
}
