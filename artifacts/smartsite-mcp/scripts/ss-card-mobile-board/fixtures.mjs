/**
 * Real-shaped payloads for the mobile card board and its tests. The base is the
 * committed 48021:32342 get_smart_site record (no owner, mailing address or
 * dollar field in it), re-labelled to the Jarrell 48491:R543845 shape Nick saw
 * in Grok: a street with no number, zoning refused, flood zone X.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const baseRecord = path.join(here, "../artifact-html-gate/records/48021-32342.json");

export const JARRELL_ADDRESS = "TOWN CENTER BLVD, JARRELL, TX 76537";

/** ring true: the parcel outline is on the result. ring false: the real 48491 read carried none. */
export function jarrell({ ring }) {
  const r = JSON.parse(fs.readFileSync(baseRecord, "utf8"));
  delete r.mapRenderReport;
  r.parcelNodeId = "48491:R543845";
  r.onRecord = { apn: "R543845", countyFips: "48491", countyName: "Williamson", situsState: "TX" };
  r.draw.node = "48491:R543845";
  r.draw.label = JARRELL_ADDRESS;
  r.draw.attrs = { apn: "R543845", countyFips: "48491", countyName: "Williamson", situsState: "TX" };
  r.cityLimitsFact = { status: "incorporated", cityName: "Jarrell" };
  const sec = (id) => r.brief.sections.find((s) => s.id === id);
  Object.assign(sec("zoning"), { disposition: "refused", dispositionDisplayText: "Refused", data: null, citations: [], reason: "The zoning map for this city could not be read." });
  Object.assign(sec("land-use"), { data: { landUseCode: null, landUseLabel: null } });
  Object.assign(sec("flood").data, { floodZone: "X", method: "point-on-surface" });
  if (!ring) {
    r.draw.ring = [];
    r.draw.edges = [];
    r.draw.overlays = [];
    r.anchor = null;
    r.anchorRead = { status: "unavailable" };
  }
  return r;
}

const rails = (a) => ({ situs: a[0], zoning: a[1], landUse: a[2], flood: a[3], drainage: a[4], envelope: a[5] });
export const board = {
  id: "jarrell-search",
  name: "Town Center Blvd, Jarrell",
  screen: { id: "jarrell-search", name: "Town Center Blvd, Jarrell" },
  rows: [
    { query: "161 TOWN CENTER BLVD, JARRELL, TX 76537", parcelNodeId: "48491:R000161", resolution: "resolved", stub: rails(["present", "refused", "present", "present", "unread", "refused"]), stubRead: "ok" },
    { query: "151 TOWN CENTER BLVD, JARRELL, TX 76537", parcelNodeId: "48491:R000151", resolution: "resolved", stub: rails(["present", "present", "present", "present", "unread", "present"]), stubRead: "ok" },
    { query: JARRELL_ADDRESS, parcelNodeId: "48491:R543845", resolution: "resolved", stub: rails(["present", "refused", "present", "present", "unread", "refused"]), stubRead: "ok" },
  ],
};

export const refused = {
  status: "refused",
  reason: "constraint_projection_missing",
  message: "That county's constraint index is not built yet.",
  reasonDisplayText: "The search index for that county is not ready yet.",
  errorClass: "serve_refused",
};

/** Engine #627 optional facts, fixture only (not deployed): lot dimensions and a positive-only public-owner flag. */
export function jarrellPublicOwner({ ring }) {
  const r = jarrell({ ring });
  r.facts = {
    lotDimensions: { value: { display: "about 44 × 467 ft" } },
    publicOwner: { value: { display: "A city government (public body)" } },
  };
  return r;
}

/** Own-plan board (Nick 12-13): the building read from a plan file, in the card's local foot frame. Synthetic plan, no real owner words. */
const PLAN_RING = [[-28, -10], [28, -10], [28, 30], [-4, 30], [-4, 52], [-28, 52], [-28, -10]];
export function withPlan(status, room = null) {
  const r = jarrell({ ring: true });
  r.proposedBuilding = {
    status,
    parcelNodeId: "48491:R543845",
    label: "Your house",
    fileName: "Morgan-house-A101.dxf",
    format: "dxf",
    from: "layer A-WALL-EXT, the largest closed outline",
    widthFt: 56,
    depthFt: 62,
    areaSqFt: 2768,
    ringFt: PLAN_RING,
    room,
    notes: status === "to_confirm" ? ["Units read from the file: feet.", "The garage and the house were joined into one outline."] : [],
  };
  return r;
}
