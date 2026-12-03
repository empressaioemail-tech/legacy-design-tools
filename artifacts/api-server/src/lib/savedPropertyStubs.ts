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
 * a per-row deadline and a whole-list deadline. A row whose read fails or runs
 * long is served with "unread" rails and a label from the node id, never a
 * failed list. A transport-failed read (the reader was unreachable, so every
 * rail is "unread" for a reason that is not the parcel) is never cached, and a
 * "no stub" answer is cached only briefly.
 */

import { situsCarriesStreetComponent } from "./serveGuards";
import type { SmartSiteStub } from "./smartSiteStub";
import type { StubModeProbe } from "./smartSiteStubServe";

export const SAVED_STUB_CONCURRENCY = 6;
export const SAVED_STUB_TTL_MS = 60_000;
/** A "no stub" answer (bake miss, reader 404) may be a race with a bake in progress: remember it briefly. */
export const SAVED_STUB_NULL_TTL_MS = 10_000;
export const SAVED_STUB_ROW_DEADLINE_MS = 3_000;
/** Whole-list budget: after it, every row not yet read is served "unread". */
export const SAVED_LIST_DEADLINE_LEAN_MS = 5_000;
export const SAVED_LIST_DEADLINE_FULL_MS = 8_000;
const SAVED_STUB_MAX_ENTRIES = 2_000;

/**
 * A stored label that is only the node id ("48021:27273", "Parcel 48021:27273") or a bare parcel
 * number ("Parcel 27273") is not an address.
 */
const NODE_ID_LABEL = /^(?:parcel\s+#?\d[\w:.-]*|\d{5}:\S+)$/i;

function storedLabelIsAddress(label: string | null): boolean {
  return label != null && !NODE_ID_LABEL.test(label.trim()) && situsCarriesStreetComponent(label);
}

export interface StubReadOutcome {
  stub: SmartSiteStub | null;
  /** The reader could not be reached; the stub (if any) is the all-unread transport-failed shape. */
  transportFailed?: boolean;
}

/**
 * A reader may return the stub (or null) directly, or an outcome that flags a transport failure.
 * The optional signal is aborted when the read passes its deadline; a reader that cannot cancel
 * ignores it (the default reader goes through the one-door client and the database pool, neither of
 * which takes an AbortSignal today, so a timed-out default read runs to completion and its result is
 * dropped).
 */
export type StubReader = (
  parcelNodeId: string,
  probe: StubModeProbe,
  signal?: AbortSignal,
) => Promise<SmartSiteStub | StubReadOutcome | null>;

function toOutcome(v: SmartSiteStub | StubReadOutcome | null): StubReadOutcome {
  if (v === null) return { stub: null };
  if (typeof v === "object" && "stub" in v) return v as StubReadOutcome;
  return { stub: v as SmartSiteStub };
}

interface CacheEntry {
  /** When the read started: every list sharing this read measures its deadline from here. */
  startedAt: number;
  /** When the cached answer stops being served; set when the read settles. */
  expiresAt: number;
  read: Promise<StubReadOutcome>;
  /** Set once the read settles with an answer; a settled entry is served at once, whatever its age. */
  outcome?: StubReadOutcome;
  controller: AbortController;
}

export interface SavedStubOptions {
  /** true: every row gets its rails (MCP list_my_properties). false: label only (web list). */
  needRails: boolean;
  read?: StubReader;
  now?: () => number;
  cache?: Map<string, CacheEntry>;
  deadlineMs?: number;
  listDeadlineMs?: number;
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
  now: () => number,
): CacheEntry {
  const hit = cache.get(parcelNodeId);
  if (hit && now() < hit.expiresAt) return hit;
  const controller = new AbortController();
  const startedAt = now();
  const entry: CacheEntry = {
    startedAt,
    expiresAt: startedAt + SAVED_STUB_TTL_MS,
    read: Promise.resolve().then(() => read(parcelNodeId, probe, controller.signal)).then(toOutcome),
    controller,
  };
  if (cache.size >= SAVED_STUB_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(parcelNodeId, entry);
  entry.read.then(
    (outcome) => {
      entry.outcome = outcome;
      if (outcome.transportFailed) {
        // Never remember a read that failed to reach the reader: the next list asks again.
        if (cache.get(parcelNodeId) === entry) cache.delete(parcelNodeId);
      } else if (outcome.stub === null) {
        entry.expiresAt = now() + SAVED_STUB_NULL_TTL_MS;
      } else {
        entry.expiresAt = now() + SAVED_STUB_TTL_MS;
      }
    },
    () => {
      if (cache.get(parcelNodeId) === entry) cache.delete(parcelNodeId);
    },
  );
  return entry;
}

/**
 * Wait for a read until `untilMs` (an absolute clock time), then give up with null.
 * The deadline is absolute, not "from when this row started waiting": a row that joins a read already
 * in flight (another list started it) is cut off when that read's own deadline passes, not a fresh
 * deadline later. A timed-out read is aborted when the reader supports an AbortSignal and dropped
 * from the cache; otherwise it keeps running and its result is discarded.
 */
function waitUntil(
  entry: CacheEntry,
  untilMs: number,
  now: () => number,
  abortOnTimeout: boolean,
  evict: () => void,
): Promise<SmartSiteStub | null> {
  if (entry.outcome) return Promise.resolve(entry.outcome.stub);
  const remaining = untilMs - now();
  return new Promise<SmartSiteStub | null>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const giveUp = () => {
      if (abortOnTimeout) {
        entry.controller.abort();
        evict();
      }
      resolve(null);
    };
    if (remaining <= 0) {
      giveUp();
      return;
    }
    timer = setTimeout(giveUp, remaining);
    entry.read.then(
      (outcome) => {
        if (timer) clearTimeout(timer);
        resolve(outcome.stub);
      },
      () => {
        if (timer) clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * One entry per input row, in order: the stub, or null when the row was not
 * read (lean mode with a usable stored label), had no stub, failed, ran past
 * the per-row deadline, or was still unread when the whole-list deadline passed.
 */
export async function readSavedPropertyStubs(
  rows: ReadonlyArray<{ parcelNodeId: string; label: string | null }>,
  options: SavedStubOptions,
): Promise<Array<SmartSiteStub | null>> {
  // Loaded on first use: smartSiteStubServe pulls in the database client, which
  // a unit test with an injected reader must not need.
  const serve = options.read ? null : await import("./smartSiteStubServe");
  const read: StubReader =
    options.read ??
    (async (id, probe) => {
      const r = await serve!.readSmartSiteStub(id, probe);
      if (r.kind !== "stub") return { stub: null };
      return { stub: r.stub, transportFailed: r.transportFailed === true };
    });
  const cache = options.cache ?? processCache;
  const clock = options.now ?? Date.now;
  const rowDeadlineMs = options.deadlineMs ?? SAVED_STUB_ROW_DEADLINE_MS;
  const listDeadlineMs =
    options.listDeadlineMs ?? (options.needRails ? SAVED_LIST_DEADLINE_FULL_MS : SAVED_LIST_DEADLINE_LEAN_MS);
  const listEnd = clock() + listDeadlineMs;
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
      // Past the whole-list budget: the rest are served "unread" without starting a read.
      if (clock() >= listEnd) return;
      const i = wanted[slot]!;
      const id = rows[i]!.parcelNodeId;
      const entry = cachedRead(id, probe, read, cache, clock);
      // The row deadline counts from when the read STARTED (shared by every list on this read),
      // and never runs past the whole-list deadline.
      const until = Math.min(entry.startedAt + rowDeadlineMs, listEnd);
      out[i] = await waitUntil(entry, until, clock, until !== listEnd, () => {
        if (cache.get(id) === entry) cache.delete(id);
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, wanted.length) }, worker));
  return out;
}
