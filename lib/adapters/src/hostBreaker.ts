/**
 * Per-host circuit breaker + bounded wall-clock budget for upstream point
 * queries (county ArcGIS hosts).
 *
 * WHY. maps.co.bastrop.tx.us went dark in a way that never refuses: TCP
 * does not establish, so each fetch waits on undici's own connect timeout
 * (~10 s) and `fetchWithRetry` repeats it 3 times, so one county point
 * lookup held a request open ~30 s and then the caller silently fell back to
 * a geo key. Two bounds fix the wait; the caller fixes the silence.
 *
 *   1. {@link boundedFetch} — ONE wall-clock budget for the whole lookup
 *      (all attempts together). The budget is enforced with a race, not
 *      only an AbortSignal, so a fetch that never settles and ignores its
 *      signal still releases the caller on time.
 *   2. {@link HostBreaker} — after `threshold` consecutive timeouts or
 *      connect failures on a host the breaker OPENS: every call to that host
 *      fails immediately (no network) for `cooldownMs`. After the cool-down
 *      exactly one probe is admitted (half-open); its success closes the
 *      breaker, its failure re-opens it for a full cool-down.
 *
 * Only transport failures count (`network-error`, `timeout`). A host that
 * ANSWERS with an HTTP 5xx or an ArcGIS error envelope is up, and a
 * non-intersecting point is a normal answer: neither trips the breaker.
 *
 * Every loop here is bounded: no loops at all in the breaker, and the
 * budget is a single timer cleared in `finally`.
 */

import { AdapterRunError } from "./types";

/** Why a host was not used. */
export type HostUnavailableReason =
  | "BREAKER_OPEN"
  | "TIMEOUT"
  | "CONNECT_FAILED";

/**
 * Thrown when a host was skipped (breaker open) or exhausted its budget.
 * Extends {@link AdapterRunError} (`network-error` / `timeout`) so every
 * existing `catch` that reads `.code` keeps working; callers that want to
 * DECLARE the degradation read `.host` and `.reason`.
 */
export class HostUnavailableError extends AdapterRunError {
  readonly host: string;
  readonly reason: HostUnavailableReason;
  constructor(
    host: string,
    reason: HostUnavailableReason,
    message: string,
  ) {
    super(reason === "TIMEOUT" ? "timeout" : "network-error", message);
    this.name = "HostUnavailableError";
    this.host = host;
    this.reason = reason;
  }
}

export interface HostBreakerOptions {
  /** Consecutive transport failures that open the breaker. Default 2. */
  threshold?: number;
  /** How long an open breaker fails fast before admitting a probe. Default 60 000 ms. */
  cooldownMs?: number;
  /** Lease for the single half-open probe. Default 10 000 ms. */
  probeLeaseMs?: number;
  /** Injected wall clock (tests). */
  now?: () => number;
}

interface HostState {
  failures: number;
  /** While `now < openUntil` the host is skipped. 0 = closed. */
  openUntil: number;
}

export class HostBreaker {
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly probeLeaseMs: number;
  private readonly now: () => number;
  private readonly hosts = new Map<string, HostState>();

  constructor(opts: HostBreakerOptions = {}) {
    this.threshold = Math.max(1, opts.threshold ?? 2);
    this.cooldownMs = Math.max(1, opts.cooldownMs ?? 60_000);
    this.probeLeaseMs = Math.max(1, opts.probeLeaseMs ?? 10_000);
    this.now = opts.now ?? Date.now;
  }

  /** Throws {@link HostUnavailableError} when the host is being skipped. */
  assertClosed(host: string): void {
    const s = this.hosts.get(host);
    if (!s || s.openUntil === 0) return;
    const t = this.now();
    if (t < s.openUntil) {
      throw new HostUnavailableError(
        host,
        "BREAKER_OPEN",
        `${host} is being skipped: ${s.failures} consecutive timeouts/connect failures; retrying in ${Math.ceil((s.openUntil - t) / 1000)}s.`,
      );
    }
    // Cool-down elapsed: admit THIS call as the single probe and lease the
    // slot so concurrent callers keep failing fast while it is in flight.
    s.openUntil = t + this.probeLeaseMs;
  }

  recordSuccess(host: string): void {
    this.hosts.delete(host);
  }

  recordFailure(host: string): void {
    const s = this.hosts.get(host) ?? { failures: 0, openUntil: 0 };
    s.failures += 1;
    if (s.failures >= this.threshold) s.openUntil = this.now() + this.cooldownMs;
    this.hosts.set(host, s);
  }

  isOpen(host: string): boolean {
    const s = this.hosts.get(host);
    return !!s && s.openUntil !== 0 && this.now() < s.openUntil;
  }

  reset(): void {
    this.hosts.clear();
  }
}

/** Process-wide breaker shared by every county ArcGIS point lookup. */
export const countyHostBreaker = new HostBreaker();

/** Default wall-clock budget for one county point lookup (all attempts). */
export const COUNTY_POINT_BUDGET_MS = 4_000;

export function hostOfUrl(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export interface BoundedFetch {
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  /** True once the budget (not the caller) aborted the work. */
  budgetExpired(): boolean;
  dispose(): void;
}

/**
 * Wrap `fetchImpl` so every call is released when the shared budget expires,
 * even if the underlying fetch ignores its signal and never settles.
 */
export function boundedFetch(args: {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  budgetMs: number;
}): BoundedFetch {
  const base = args.fetchImpl ?? fetch;
  const ctl = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    ctl.abort();
  }, Math.max(1, args.budgetMs));
  const onCallerAbort = () => ctl.abort();
  if (args.signal) {
    if (args.signal.aborted) ctl.abort();
    else args.signal.addEventListener("abort", onCallerAbort, { once: true });
  }
  const wrapped = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      if (ctl.signal.aborted) {
        reject(new DOMException("This operation was aborted", "AbortError"));
        return;
      }
      const onAbort = () =>
        reject(new DOMException("This operation was aborted", "AbortError"));
      ctl.signal.addEventListener("abort", onAbort, { once: true });
      base(input, { ...init, signal: ctl.signal }).then(
        (r) => {
          ctl.signal.removeEventListener("abort", onAbort);
          resolve(r);
        },
        (e) => {
          ctl.signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    })) as typeof fetch;
  return {
    fetchImpl: wrapped,
    signal: ctl.signal,
    budgetExpired: () => expired,
    dispose: () => {
      clearTimeout(timer);
      args.signal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

/**
 * Run `work` under the host breaker and a wall-clock budget.
 * `work` receives the bounded fetch + signal and must use them.
 * Transport failures (network-error / timeout) count against the host;
 * an answer of any kind resets it.
 */
export async function withHostGuard<T>(args: {
  url: string;
  breaker: HostBreaker;
  budgetMs: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  work: (bounded: { fetchImpl: typeof fetch; signal: AbortSignal }) => Promise<T>;
}): Promise<T> {
  const host = hostOfUrl(args.url);
  args.breaker.assertClosed(host);
  const bounded = boundedFetch({
    fetchImpl: args.fetchImpl,
    signal: args.signal,
    budgetMs: args.budgetMs,
  });
  try {
    const out = await args.work({
      fetchImpl: bounded.fetchImpl,
      signal: bounded.signal,
    });
    args.breaker.recordSuccess(host);
    return out;
  } catch (err) {
    if (args.signal?.aborted && !bounded.budgetExpired()) throw err; // caller gave up: not the host's fault
    if (bounded.budgetExpired()) {
      args.breaker.recordFailure(host);
      throw new HostUnavailableError(
        host,
        "TIMEOUT",
        `${host} did not answer within ${args.budgetMs} ms.`,
      );
    }
    if (
      err instanceof AdapterRunError &&
      (err.code === "network-error" || err.code === "timeout")
    ) {
      args.breaker.recordFailure(host);
      throw new HostUnavailableError(host, "CONNECT_FAILED", err.message);
    }
    // The host answered (HTTP error, ArcGIS envelope, parse error): it is up.
    args.breaker.recordSuccess(host);
    throw err;
  } finally {
    bounded.dispose();
  }
}
