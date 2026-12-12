/**
 * Free-lookup display values (Nick 12-12): the stub card shows the VALUE of the three public facts it
 * already states a state for -- zoning district, land use description, flood zone. Display strings
 * only. Never owner, mailing, dollar or exemption fields, and never in the batch stub.
 *
 * The words match what the full read's card prints for the same facts: the district as stated, the land
 * use DESCRIPTION (a bare county code is never a value), and "Zone X" for flood.
 */

export type SmartSiteStubValues = {
  zoning?: string;
  landUse?: string;
  flood?: string;
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function zoningDisplay(district: unknown): string | null {
  return str(district);
}

export function landUseDisplay(description: unknown): string | null {
  return str(description);
}

/** Row 0 is the largest-share zone; more than one zone reads "Mostly Zone X", as the full read's headline does. */
export function floodDisplay(zones: ReadonlyArray<unknown>, firstZone: unknown): string | null {
  const zone = str(firstZone);
  if (!zone) return null;
  const label = `Zone ${zone.toUpperCase()}`;
  return zones.length > 1 ? `Mostly ${label}` : label;
}

/** The object, or undefined when no value was read (so the stub JSON carries no empty `values`). */
export function compactStubValues(values: SmartSiteStubValues): SmartSiteStubValues | undefined {
  const out: SmartSiteStubValues = {};
  if (values.zoning) out.zoning = values.zoning;
  if (values.landUse) out.landUse = values.landUse;
  if (values.flood) out.flood = values.flood;
  return Object.keys(out).length ? out : undefined;
}

/** The batch stub, screens and saved lists carry states only: the values belong to the single free lookup. */
export function withoutStubValues<T extends { values?: SmartSiteStubValues }>(stub: T): Omit<T, "values"> {
  const { values: _values, ...rest } = stub;
  return rest;
}
