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

/** Same string the web client builds (floodDrainageClient buildFloodDrainageRefreshBody). */
export function liveViewUrlFor(parcelNodeId: string): string {
  return `/?parcelNodeId=${encodeURIComponent(parcelNodeId)}`;
}

export async function resolveExportDescriptor(
  parcelNodeId: string,
  userId: string,
  timeoutMs: number,
  deps: DescriptorDeps = {},
): Promise<ExportDescriptor> {
  const out: ExportDescriptor = { liveViewUrl: liveViewUrlFor(parcelNodeId) };
  const config = (deps.loadConfig ?? loadCortexClientConfig)();
  if (!config || timeoutMs <= 0) return out;
  try {
    const res = await (deps.fetchImpl ?? cortexFetch)(
      config,
      "/api/property-explorer/v1/research/brief",
      { method: "POST", userId, body: JSON.stringify({ parcelNodeId }), timeoutMs },
    );
    if (!res.ok) return out;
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
