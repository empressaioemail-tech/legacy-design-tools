/** find_parcel's answer to "which one property": shared by the live and preview backends. */

import type { ToolResult } from "../tools-types.js";
import { rec } from "./shape.js";

export type PickedParcel =
  | { ok: true; id: string; hit: Record<string, unknown> }
  | { ok: false; result: ToolResult };

export function pickParcel(body: Record<string, unknown>): PickedParcel {
  const hits = (Array.isArray(body.hits) ? body.hits : []).map(rec).filter((h) => typeof h.parcelNodeId === "string");
  if (hits.length === 1) return { ok: true, id: hits[0]!.parcelNodeId as string, hit: hits[0]! };
  const answer =
    hits.length > 1
      ? {
          status: "choose",
          message: "More than one parcel matches. Ask which one, then call open_property with its parcelId.",
          candidates: hits.slice(0, 10).map((h) => ({ parcelId: h.parcelNodeId, address: h.situsAddress ?? h.label ?? null })),
        }
      : {
          status: "not_found",
          ...(typeof body.missClass === "string" ? { missClass: body.missClass } : {}),
          message: typeof body.missClassDisplayText === "string" ? body.missClassDisplayText : "No parcel matched.",
          ...(typeof body.agentGuidance === "string" ? { agentGuidance: body.agentGuidance } : {}),
        };
  return { ok: false, result: { content: [{ type: "text", text: JSON.stringify(answer) }], isError: false } };
}
