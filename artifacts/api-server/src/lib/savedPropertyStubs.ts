/**
 * Stub reads for the saved-properties list (GET /property-explorer/v1/saved-properties).
 *
 * smartsite.cloud measured this list at 4.3 to 11.4 s for 28 saved rows. Cause
 * (routes/propertyExplorer.ts, the list handler): one stub read per row, all
 * fired at once with no cap, no cache and no per-row deadline. Each stub read
 * is a one-door reader call (or the bake path: snapshot + five fact reads), the
 * reader sits behind a 2-connection pool, and the web app asks for the list
 * from several places at once (Watching, pins, Compare, Reports). The reads
 * queue behind each other and one slow row, or one thrown row, holds the whole
 * list.
 *
 * Here: a lean mode (`view=list`) that reads a stub only for a row with no
 * usable stored label, a per-process cache of the stub per parcel (stub rails
 * carry no gated fact and do not depend on the caller), bounded concurrency,
 * and a per-row deadline. A row whose read fails or runs long is served with
 * "unread" rails and a label from the node id, never a failed list.
 */

import { situsCarriesStreetComponent } from "./serveGuards";
import type { SmartSiteStub } from "./smartSiteStub";
import type { StubModeProbe } from "./smartSiteStubServe";

export const SAVED_STUB_CONCURRENCY = 6;
export const SAVED_STUB_TTL_MS = 60_000;
export const SAVED_STUB_ROW_DEADLINE_MS = 3_000;
const SAVED_STUB_MAX_ENTRIES = 2_000;

/** A stored label that is only the node id ("48021:27273", "Parcel 48021:27273") is not an address. */
const NODE_ID_LABEL = /^(parcel\s+)?\d{5}:\S+$/i;

function storedLabelIsAddress(label: string | null): boolean {
  return label != null && !NODE_ID_LABEL.test(label.trim()) && situsCarriesStreetComponent(label);
}

export type StubReader = (
  parcelNodeId: string,
  probe: StubModeProbe,
) => Promise<SmartSiteStub | null>;

interface CacheEntry {
  at: number;
  read: Promise<SmartSiteStub | null>;
}

export interface SavedStubOptions {
  /** true: every row gets its rails (MCP list_my_properties). false: label only (web list). */
  needRails: boolean;
  read?: StubReader;
  now?: () => number;
  cache?: Map<string, CacheEntry>;
  deadlineMs?: number;
  concurrency?: number;
}

const processCache = new Map<string, CacheEntry>();

/** Test seam. */
export function clearSavedStubCacheForTests(): void {
  processCache.clear();
}

function cachedRead(
  parcelNodeId: string,
  probe: StubModeProbe,
  read: StubReader,
  cache: Map<string, CacheEntry>,
  now: number,
): Promise<SmartSiteStub | null> {
  const hit = cache.get(parcelNodeId);
  if (hit && now - hit.at < SAVED_STUB_TTL_MS) return hit.read;
  const pending = read(parcelNodeId, probe);
  const entry: CacheEntry = { at: now, read: pending };
  if (cache.size >= SAVED_STUB_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(parcelNodeId, entry);
  // A failed read is never remembered: the next list asks again.
  pending.catch(() => {
    if (cache.get(parcelNodeId) === entry) cache.delete(parcelNodeId);
  });
  return pending;
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * One entry per input row, in order: the stub, or null when the row was not
 * read (lean mode with a usable stored label), had no stub, failed, or ran
 * past the per-row deadline.
 */
export async function readSavedPropertyStubs(
  rows: ReadonlyArray<{ parcelNodeId: string; label: string | null }>,
  options: SavedStubOptions,
): Promise<Array<SmartSiteStub | null>> {
  // Loaded on first use: smartSiteStubServe pulls in the database client, which
  // a unit test with an injected reader must not need.
  const serve = options.read ? null : await import("./smartSiteStubServe");
  const read: StubReader = options.read ?? ((id, probe) => serve!.assembleSmartSiteStubBody(id, probe));
  const cache = options.cache ?? processCache;
  const clock = options.now ?? Date.now;
  const deadlineMs = options.deadlineMs ?? SAVED_STUB_ROW_DEADLINE_MS;
  const workers = Math.max(1, options.concurrency ?? SAVED_STUB_CONCURRENCY);
  const probe: StubModeProbe = serve ? serve.newStubModeProbe() : { byCounty: new Map() };
  const out: Array<SmartSiteStub | null> = rows.map(() => null);

  const wanted: number[] = [];
  rows.forEach((row, i) => {
    if (options.needRails || !storedLabelIsAddress(row.label)) wanted.push(i);
  });

  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const slot = next++;
      if (slot >= wanted.length) return;
      const i = wanted[slot]!;
      out[i] = await withDeadline(
        cachedRead(rows[i]!.parcelNodeId, probe, read, cache, clock()),
        deadlineMs,
      );
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, wanted.length) }, worker));
  return out;
}
