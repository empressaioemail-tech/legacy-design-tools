/**
 * "Burnet County parcel 49296" -> "48053:49296".
 *
 * A person (or a model relaying one) names a parcel by county and parcel number, not by the typed node id.
 * Free text that is not an address used to fall into the street-address search, come back empty, and then fail
 * the coverage check ("couldn't confirm coverage"). The county name maps to its FIPS and the query becomes the
 * typed node id the route already serves. A parcel keyword (parcel, property, prop, APN, account, ID) is
 * required so a house number after a county name ("Travis County 1200 Main") is never read as a parcel id.
 */

import { TX_PARCEL_COUNTIES } from "./brokerageTxParcels";

const COUNTY_PARCEL_RE =
  /^\s*([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,2}?)\s+county\s*,?\s*(?:(?:tx|texas)\s*,?\s*)?(?:parcel|property|prop|apn|account|acct)(?:\s*(?:id|number|no\.?|num))?\s*(?:#|:|no\.?)?\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*\.?\s*$/i;

export function parcelNodeIdFromCountyQuery(query: string): string | null {
  const m = COUNTY_PARCEL_RE.exec(query);
  if (!m) return null;
  const name = m[1]!.trim().toLowerCase();
  const id = m[2]!;
  if (!/\d/.test(id)) return null;
  const county = TX_PARCEL_COUNTIES.find((c) => c.name.toLowerCase() === name);
  return county ? `${county.fips}:${id}` : null;
}
