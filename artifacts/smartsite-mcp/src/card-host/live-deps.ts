/** The card host over the live server: the public page read, FEMA areas, the engine terrain and study, the key table. */

import { floodAreasNear } from "../property-card-v2/flood-areas.js";
import { paidStudies, sharedFloodMapChunk, sharedFloodReport, siteModelChunk, studyHeadline } from "../property-card-v2/live.js";
import { cardV2Html } from "../property-card-v2/resource.js";
import { sharedMapAerialTemplate, sharedMapOn, sharedMapParcelTiles } from "../property-card-v2/shared-map.js";
import { isOperatorAccount } from "../identity.js";
import { fullReadPaid, sharedFullRead } from "./full-read.js";
import type { CardKeyToolDeps } from "./key-tools.js";
import { dbCardKeyStore } from "./keys-db.js";
import { readPublicCard } from "./public-card.js";
import type { CardHostDeps } from "./routes.js";

export function liveCardHostDeps(): CardHostDeps {
  return {
    publicCard: (id) => readPublicCard(id),
    floodAreas: floodAreasNear,
    siteModel: (id, offset, overlay) => siteModelChunk(id, offset, overlay),
    studyHeadline,
    floodMap: sharedFloodMapChunk,
    floodReport: sharedFloodReport,
    fullRead: (ownerUserId, parcelId) => sharedFullRead(ownerUserId, parcelId, isOperatorAccount),
    keys: dbCardKeyStore(),
    cardHtml: cardV2Html,
    // SMARTSITE_CARD_SHARED_MAP (v2test only): the shared map's own tiles. Off, neither key is set, as before.
    // Find a lot (GET /card/browse) is part of the same test: on only with it.
    ...(sharedMapOn() ? { aerialTemplate: sharedMapAerialTemplate(), parcelTiles: () => sharedMapParcelTiles(), browse: true } : {}),
  };
}

export function liveCardKeyToolDeps(): CardKeyToolDeps {
  return {
    keys: dbCardKeyStore(),
    studyPaid: async (userId, devRole, parcelId) => (await paidStudies(userId, devRole, parcelId))?.has("flood") === true,
    fullReadPaid,
    parcelExists: async (parcelId) => {
      const read = await readPublicCard(parcelId);
      return read.ok ? "yes" : read.reason === "not_found" ? "no" : "unknown";
    },
    parcelLabel: async (parcelId) => {
      const read = await readPublicCard(parcelId);
      return read.ok ? read.card.address : null;
    },
  };
}
