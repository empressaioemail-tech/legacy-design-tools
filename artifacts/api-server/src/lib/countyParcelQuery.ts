/**
 * "Burnet County parcel 49296" -> "48053:49296".
 *
 * A person (or a model relaying one) names a parcel by county and parcel number, not by the typed node id.
 * Free text that is not an address used to fall into the street-address search, come back empty, and then fail
 * the coverage check ("couldn't confirm coverage"). The county name maps to its FIPS and the query becomes the
 * typed node id the route already serves. A parcel keyword (parcel, property, prop, APN, account, ID) is
 * required so a house number after a county name ("Travis County 1200 Main") is never read as a parcel id.
 *
 * Round 3: the id may also come FIRST, with no keyword: "49296 Burnet County", "49296, Burnet County, TX".
 * Before this, the leading 5-digit id was read as a ZIP by the locality parse, so "49296 Burnet County" was
 * checked for coverage as ZIP 49296 (answered "outside coverage", naming an unrelated county) and
 * "49296, Burnet County, TX" came back "coverage unconfirmed". With no keyword the id has to LOOK like a
 * parcel id (digits only, 5 to 12 of them, or one or two letters then 4 to 12 digits) and the county name has
 * to be the whole of the rest of the query, so a street address ("1200 Burnet County Road 4", "1200 Main St,
 * Burnet County") never matches and still goes to address search.
 */

import texasCountyRoster from "../../data/texas_county_roster_v1.json";
import { servedTxParcelCounties } from "./brokerageTxParcels";
import { warmTxParcelCountyModes } from "./txParcelCountyExposure";

const COUNTY_PARCEL_RE =
  /^\s*([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,2}?)\s+county\s*,?\s*(?:(?:tx|texas)\s*,?\s*)?(?:parcel|property|prop|apn|account|acct)(?:\s*(?:id|number|no\.?|num))?\s*(?:#|:|no\.?)?\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*\.?\s*$/i;

const ID_FIRST_RE =
  /^\s*((?:[A-Za-z]{1,2}\d{4,12})|(?:\d{5,12}))\s*,?\s+([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,2}?)\s+county\s*(?:,?\s*(?:tx|texas))?\s*\.?\s*$/i;

export async function parcelNodeIdFromCountyQuery(query: string): Promise<string | null> {
  const m = COUNTY_PARCEL_RE.exec(query);
  const first = m ? null : ID_FIRST_RE.exec(query);
  if (!m && !first) return null;
  const name = (m ? m[1]! : first![2]!).trim().toLowerCase();
  const id = m ? m[2]! : first![1]!;
  if (!/\d/.test(id)) return null;
  // A county named only by the derived registry is usable only while its
  // one-door mode is on: warm that one county, then read the served set.
  const roster = texasCountyRoster.counties as { fips: string; name: string }[];
  const named = roster.find((c) => c.name.toLowerCase() === name);
  if (!named) return null;
  await warmTxParcelCountyModes([named.fips]);
  const county = servedTxParcelCounties().find((c) => c.fips === named.fips);
  return county ? `${county.fips}:${id}` : null;
}
