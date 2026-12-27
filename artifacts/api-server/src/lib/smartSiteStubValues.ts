/**
 * Free-lookup display values (Nick 12-12): the stub card shows the VALUE of the three public facts it
 * already states a state for -- zoning district, land use description, flood zone. Display strings
 * only. Never owner, mailing, dollar or exemption fields, and never in the batch stub.
 *
 * The words match what the full read's card prints for the same facts: the district as stated, the land
 * use DESCRIPTION (a bare county code is never a value), and "Zone X" for flood.
 */

import { zoningDateNote } from "./zoningLayerDate";

export type SmartSiteStubValues = {
  zoning?: string;
  landUse?: string;
  flood?: string;
  /** Why there is no zoning to name, when the county does not zone (the reader's not-applicable state). */
  zoningNote?: string;
  /** What the envelope is when no setback applies (whole lot). */
  setbacksNote?: string;
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function zoningDisplay(district: unknown, layerDate?: unknown): string | null {
  const code = str(district);
  const note = zoningDateNote(layerDate);
  return code && note ? `${code}, ${note}` : code;
}

export function landUseDisplay(description: unknown): string | null {
  return str(description);
}

/**
 * More than one zone reads like the full read's headline (`floodMixHeadline`): the lead is the zone with the largest
 * areaShare (NOT row 0: a reader that lists zones alphabetically put an SFHA sliver "A" first and the card said
 * "Mostly Zone A" for a parcel that is 98% Zone X), "Mostly" only above half, and the special flood hazard share is
 * disclosed. Rows with no shares stated fall back to row 0 (the old payload and the atom path state none).
 */
export function floodDisplay(zones: ReadonlyArray<unknown>, firstZone: unknown): string | null {
  const rows = zones
    .map((z) => (z && typeof z === "object" ? (z as Record<string, unknown>) : null))
    .filter((z): z is Record<string, unknown> => !!z);
  const named = rows
    .map((z) => ({ zone: str(z.zone ?? z.floodZone), share: typeof z.areaShare === "number" && Number.isFinite(z.areaShare) ? z.areaShare : null, sfha: z.isSfha === true }))
    .filter((z): z is { zone: string; share: number | null; sfha: boolean } => z.zone !== null);
  const shared = named.length > 1 && named.every((z) => z.share !== null);
  if (shared) {
    const total = named.reduce((n, z) => n + (z.share ?? 0), 0);
    const scale = total > 1.5 ? 1 : 100;
    let lead = named[0]!;
    for (const z of named) if ((z.share ?? 0) > (lead.share ?? 0)) lead = z;
    const leadPct = (lead.share ?? 0) * scale;
    const head = `${leadPct > 50 ? "Mostly" : "Largest share"} Zone ${lead.zone.toUpperCase()}`;
    const sfha = named.filter((z) => z.sfha && (z.share ?? 0) > 0).sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
    const sfhaPct = sfha.reduce((n, z) => n + (z.share ?? 0), 0) * scale;
    if (sfhaPct <= 0) return head;
    const pct = sfhaPct < 1 ? "under 1%" : `${Math.round(sfhaPct)}%`;
    const names = [...new Set(sfha.map((z) => z.zone.toUpperCase()))].join(", ");
    return `${head}; ${pct} in a special flood hazard area (${names})`;
  }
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
  if (values.zoningNote) out.zoningNote = values.zoningNote;
  if (values.setbacksNote) out.setbacksNote = values.setbacksNote;
  return Object.keys(out).length ? out : undefined;
}

/** The batch stub, screens and saved lists carry states only: the values belong to the single free lookup. */
export function withoutStubValues<T extends { values?: SmartSiteStubValues }>(stub: T): Omit<T, "values"> {
  const { values: _values, ...rest } = stub;
  return rest;
}
