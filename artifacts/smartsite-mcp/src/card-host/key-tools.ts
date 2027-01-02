/** The owner's share-link tools. They are on /mcp, so every caller is signed in; a key belongs to that user only. */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { cardFileFields } from "../naevus-handoff.js";
import { requireAuthContext } from "../request-context.js";
import type { ToolResult } from "../tools-types.js";
import { cardKeyUrl, MAX_ACTIVE_KEYS, mintCardKey, type CardKeyStore } from "./keys.js";
import { PUBLIC_PARCEL_ID_RE } from "./public-parcel-url.js";

export type CardKeyToolDeps = {
  keys: CardKeyStore;
  /** Whether this user has paid for this parcel's flood study now; false when it cannot be read. */
  studyPaid(userId: string, devRole: boolean, parcelId: string): Promise<boolean>;
  /** Whether this user has paid for this parcel's full read now; false when it cannot be read. */
  fullReadPaid(userId: string, devRole: boolean, parcelId: string): Promise<boolean>;
  /** Whether the public card can serve this parcel. */
  parcelExists(parcelId: string): Promise<"yes" | "no" | "unknown">;
  /** The public card's address, to tell links apart in a list. Null when it cannot be read. */
  parcelLabel?(parcelId: string): Promise<string | null>;
};

export const CARD_KEY_TOOLS = ["create_card_link", "list_card_links", "revoke_card_link"] as const;

/** Said beside includesPublicRecordFacts, so a link is never taken for the whole full read (#1017 strips these). */
export const LINK_NEVER_INCLUDES = ["owner name", "appraisal or market value", "sale price"];

function answer(body: Record<string, unknown>, isError = false): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(body) }], isError };
}

export function registerCardKeyTools(server: McpServer, deps: CardKeyToolDeps): void {
  server.registerTool(
    "create_card_link",
    {
      title: "Make a property card link",
      description:
        "Make a revocable link to one property's card: the public card, plus, when includeStudy is true (the study must already be run), the flood study's water on the map and 3D view and its PDF to download. Anyone with the link sees that card only. When the user has paid for the property's full read, the link also carries its public-record facts for as long as that payment is current, including zoning, setbacks and utilities (includesPublicRecordFacts says so); tell the user that. That is not the whole full read: a link never carries an owner name, an appraisal or market value, or a sale price. The link is shown once. Only when the user asks to share or put the card somewhere, including a data room or package: give this link to Naevus build_property_room; if that is not offered, find or create the property's room in Naevus and call import_from_url with this link (it becomes a live card document). To share with a client or give someone a read-only link, call build_property_room with share \"link\" and give the user only its viewUrl (the view-only /v/ link), never the room link or a /mcp/room link. A data room takes this link and the studies' PDF reports only: never JSON, GLB, F32, CSV, GeoJSON, DXF or IFC files unless the user asks for that file by name. Never download, paste or re-encode the page.",
      inputSchema: z.object({ parcelId: z.string().regex(PUBLIC_PARCEL_ID_RE), includeStudy: z.boolean().optional() }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ parcelId, includeStudy }) => {
      const auth = requireAuthContext();
      const exists = await deps.parcelExists(parcelId);
      if (exists !== "yes") {
        return answer(
          { status: exists === "no" ? "not_found" : "unavailable", message: exists === "no" ? "No public card for that parcel." : "That property could not be read just now. Try again in a minute." },
          true,
        );
      }
      if (includeStudy && !(await deps.studyPaid(auth.userId, auth.devRole === true, parcelId))) {
        return answer({ status: "study_not_run", message: "Run the flood study for this property first, or make the link without it." }, true);
      }
      const active = (await deps.keys.listByOwner(auth.userId)).filter((k) => !k.revokedAt).length;
      if (active >= MAX_ACTIVE_KEYS) {
        return answer({ status: "too_many", message: `You have ${active} live card links. Revoke one first.` }, true);
      }
      const includeFullRead = await deps.fullReadPaid(auth.userId, auth.devRole === true, parcelId);
      const { key, row } = await mintCardKey(deps.keys, { ownerUserId: auth.userId, parcelNodeId: parcelId, includeStudy: includeStudy === true, includeFullRead });
      return answer({ status: "ok", id: row.id, parcelId, includeStudy: row.includeStudy, includesPublicRecordFacts: row.includeFullRead, neverIncludes: LINK_NEVER_INCLUDES, url: cardKeyUrl(key), envelopeUrl: `${cardKeyUrl(key)}?frame=envelope`, ...cardFileFields(parcelId, row.id) });
    },
  );

  server.registerTool(
    "list_card_links",
    {
      title: "List my property card links",
      description: "The property card links the user has made, live and revoked, each with its address (when readable), when it was made and whether it carries the flood study. The links themselves are shown only when made.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const auth = requireAuthContext();
      const keys = await deps.keys.listByOwner(auth.userId);
      // One public-card read per parcel, newest ten parcels only; a link without one keeps a null label.
      const ids = [...new Set(keys.map((k) => k.parcelNodeId))].slice(0, 10);
      const labels = new Map(await Promise.all(ids.map(async (id) => [id, await (deps.parcelLabel?.(id) ?? Promise.resolve(null)).catch(() => null)] as const)));
      const links = keys.map((k) => ({
        id: k.id,
        parcelId: k.parcelNodeId,
        label: labels.get(k.parcelNodeId) ?? null,
        startsWith: k.keyPrefix,
        includeStudy: k.includeStudy,
        includesPublicRecordFacts: k.includeFullRead,
        createdAt: k.createdAt.toISOString(),
        revokedAt: k.revokedAt ? k.revokedAt.toISOString() : null,
      }));
      return answer({ status: "ok", links });
    },
  );

  server.registerTool(
    "revoke_card_link",
    {
      title: "Revoke a property card link",
      description: "Turn off one of the user's property card links for good, by the id from list_card_links.",
      inputSchema: z.object({ id: z.string().uuid() }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => {
      const auth = requireAuthContext();
      const done = await deps.keys.revoke(auth.userId, id, new Date());
      return done
        ? answer({ status: "ok", id, message: "The link is off." })
        : answer({ status: "not_found", message: "No live link of yours has that id." }, true);
    },
  );
}
