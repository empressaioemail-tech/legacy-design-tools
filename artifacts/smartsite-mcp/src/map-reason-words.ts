/** P-446. Machine reason → plain sentence for the MCP map card. No imports. */

const PARCEL_NODE_ID_LOOKUP = /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** True when find_parcel `query` mode was a parcel node id, not a street address. */
export function lookupReadsAsParcelNodeId(query: string): boolean {
  return PARCEL_NODE_ID_LOOKUP.test(query.trim());
}

/** parcel_not_found after an address lookup vs an explicit parcel id. */
export function mapParcelNotFoundDisplayText(fromAddress: boolean): string {
  return fromAddress
    ? "No property at this address is on record."
    : "No parcel with this id is on record.";
}

/** no-hit / empty hits on an address lookup (id lookups keep the generic map line). */
export function mapNoParcelHitsDisplayText(fromAddress: boolean): string {
  return fromAddress
    ? "No property at this address is on record yet."
    : "No parcel matched this lookup, so there is no map to draw.";
}

export function mapGroundReasonWords(reason: string): string {
  switch (reason) {
    case "ground_tile_cap":
      return "Aerial view is shown zoomed out because this parcel covers too much ground at closer zoom.";
    case "ground_anchor_unread":
      return "Aerial view is not shown yet because the map anchor was not included in this result.";
    case "ground_anchor_missing":
      return "Aerial view is not shown because no map anchor was read for this parcel.";
    case "ground_anchor_absent":
      return "Aerial view is not shown because county records carry no anchor point for this parcel.";
    case "ground_anchor_error":
      return "Aerial view is still loading or could not be read; the parcel outline is shown.";
    case "ground_anchor_skipped":
      return "Aerial view is not shown for this stub read; call again at node depth for imagery.";
    case "ground_no_ring":
      return "No parcel outline was returned to draw on the map.";
    case "ground_off_world":
    case "ground_anchor_off_world":
      return "Aerial view is not shown because the anchor lies outside the map.";
    case "multi_ground_extent":
      return "Set spans more than 5280 ft; rings drawn without imagery.";
    case "map_no_parcel_hits":
      return mapNoParcelHitsDisplayText(false);
    case "map_no_parcel_hits_address":
      return mapNoParcelHitsDisplayText(true);
    case "map_located_unbound":
      return "An address was found but no parcel is bound to it yet, so there is no parcel map.";
    case "map_credit_required":
      return "The full read for this parcel opens with its property lookup.";
    case "map_parcel_not_found":
      return mapParcelNotFoundDisplayText(false);
    case "map_parcel_not_found_address":
      return mapParcelNotFoundDisplayText(true);
    case "map_wiring_failed":
      return "The parcel list could not be loaded for the map panel.";
    default:
      if (reason.startsWith("ground_anchor_")) {
        return "Aerial view is not shown (" + reason.replace(/^ground_anchor_/, "") + ").";
      }
      return reason.replace(/_/g, " ");
  }
}