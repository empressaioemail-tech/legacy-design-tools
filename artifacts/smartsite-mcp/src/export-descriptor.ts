/**
 * The descriptor the web app sends with every study refresh: address, county
 * name and a live-view link. The engine prints them on the sheet masthead, and
 * the study is stored per property, so a refresh without them would overwrite
 * a good sheet (address printed) with one that reads "PARCEL <id>" for everyone.
 *
 * The web gets them from the loaded property card. The connector has no card,
 * so it reads the same facts from the same record the property read uses
 * (research/brief: draw.label is the address, onRecord.countyName the county).
 * A read that fails or finds no address sends what it has; it never invents one.
 */

import { cortexFetch, loadCortexClientConfig, type CortexClientConfig } from "./cortex-client.js";

export type ExportDescriptor = {
  address?: string;
  countyName?: string;
  liveViewUrl: string;
};

export type DescriptorResolver = (timeoutMs: number) => Promise<ExportDescriptor>;

export type DescriptorDeps = {
  loadConfig?: () => CortexClientConfig | null;
  fetchImpl?: typeof cortexFetch;
};

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Where the printed footer link points. It must be absolute: a relative link does nothing from a PDF. */
export const SMARTSITE_ORIGIN = "https://smartsite.cloud";

/** The live-view link printed in the footer of every file: absolute, on the Smart Site host. */
export function liveViewUrlFor(parcelNodeId: string): string {
  return `${SMARTSITE_ORIGIN}/?parcelNodeId=${encodeURIComponent(parcelNodeId)}`;
}

/**
 * The address the user asked about, cleaned for the sheet header: trimmed, one line, no state-only
 * shell (", TX"), and never the parcel id or a "Parcel ..." label. Null when it is not a street address.
 */
export function usableSearchedAddress(raw: unknown, parcelNodeId: string): string | null {
  if (typeof raw !== "string") return null;
  const address = raw.replace(/\s+/g, " ").replace(/\s+,/g, ",").trim().slice(0, 200);
  const street = address.split(",")[0]!.trim();
  if (!/[A-Za-z0-9]/.test(street) || /^[A-Za-z]{2}$/.test(address)) return null;
  if (address === parcelNodeId || /^parcel\b/i.test(address)) return null;
  return address;
}

export async function resolveExportDescriptor(
  parcelNodeId: string,
  userId: string,
  timeoutMs: number,
  deps: DescriptorDeps = {},
  searchedAddress?: unknown,
): Promise<ExportDescriptor> {
  const out: ExportDescriptor = { liveViewUrl: liveViewUrlFor(parcelNodeId) };
  // The property record's own address comes first. When it has none (a blank county situs), the
  // address the user searched for is what the sheet prints, instead of "Address not on record".
  const searched = usableSearchedAddress(searchedAddress, parcelNodeId);
  const config = (deps.loadConfig ?? loadCortexClientConfig)();
  if (!config || timeoutMs <= 0) {
    if (searched) out.address = searched;
    return out;
  }
  try {
    const res = await (deps.fetchImpl ?? cortexFetch)(
      config,
      "/api/property-explorer/v1/research/brief",
      { method: "POST", userId, body: JSON.stringify({ parcelNodeId }), timeoutMs },
    );
    if (!res.ok) {
      if (searched) out.address = searched;
      return out;
    }
    const data = asRecord(await res.json().catch(() => ({})));
    const label = asRecord(data.draw).label;
    const county = asRecord(data.onRecord).countyName;
    if (typeof label === "string") {
      const address = label.replace(/\s+,/, ",").trim();
      // An unaddressed property's label is its id; that is not an address.
      if (address && address !== parcelNodeId && !/^parcel\b/i.test(address)) {
        out.address = address.slice(0, 200);
      }
    }
    if (typeof county === "string" && county.trim()) out.countyName = county.trim().slice(0, 120);
  } catch {
    // A slow or failed read sends the live-view link alone.
  }
  if (!out.address && searched) out.address = searched;
  return out;
}

/** The engine refresh body, only the fields the web sends. */
export function engineRefreshBody(d: ExportDescriptor | null | undefined): Record<string, unknown> {
  if (!d) return {};
  return {
    ...(d.address ? { address: d.address } : {}),
    ...(d.countyName ? { countyName: d.countyName } : {}),
    ...(d.liveViewUrl ? { liveViewUrl: d.liveViewUrl } : {}),
  };
}
