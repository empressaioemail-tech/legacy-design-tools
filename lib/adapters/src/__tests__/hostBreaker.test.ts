/**
 * County host breaker + bounded wait (Bastrop host hang, 12-11).
 * The falsifier: a fetch that NEVER settles (TCP never establishes) must
 * release the caller within the budget and, after the threshold, fail
 * fast with no network call at all.
 */
import { describe, expect, it, vi } from "vitest";
import { arcgisPointQuery } from "../arcgis";
import {
  HostBreaker,
  HostUnavailableError,
} from "../hostBreaker";

const SERVICE = "https://county.example.test/arcgis/rest/services/P/FeatureServer/0";
const HOST = "county.example.test";

const neverSettles = (): typeof fetch =>
  vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;

function okFetch(features: unknown[] = []): typeof fetch {
  return vi.fn(async () =>
    new Response(JSON.stringify({ features }), { status: 200 }),
  ) as unknown as typeof fetch;
}

function query(
  breaker: HostBreaker,
  fetchImpl: typeof fetch,
  budgetMs = 60,
) {
  return arcgisPointQuery({
    serviceUrl: SERVICE,
    latitude: 30.11,
    longitude: -97.31,
    fetchImpl,
    hostGuard: { breaker, budgetMs, maxAttempts: 3 },
  });
}

describe("bounded wait on a hung county host", () => {
  it("releases a never-settling fetch within the budget with a TIMEOUT", async () => {
    const breaker = new HostBreaker({ threshold: 2 });
    const f = neverSettles();
    const t0 = Date.now();
    const err = await query(breaker, f).catch((e) => e);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(err).toBeInstanceOf(HostUnavailableError);
    expect(err.reason).toBe("TIMEOUT");
    expect(err.host).toBe(HOST);
    expect(err.code).toBe("timeout");
    // One budget for ALL attempts: the hung first attempt consumed it.
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("circuit breaker", () => {
  it("opens after the threshold and fails fast without touching the network", async () => {
    let now = 1_000;
    const breaker = new HostBreaker({ threshold: 2, cooldownMs: 60_000, now: () => now });
    const hung = neverSettles();
    await query(breaker, hung).catch(() => {});
    expect(breaker.isOpen(HOST)).toBe(false);
    await query(breaker, hung).catch(() => {});
    expect(breaker.isOpen(HOST)).toBe(true);

    const probe = okFetch();
    const t0 = Date.now();
    const err = await query(breaker, probe).catch((e) => e);
    expect(Date.now() - t0).toBeLessThan(50);
    expect(err).toBeInstanceOf(HostUnavailableError);
    expect(err.reason).toBe("BREAKER_OPEN");
    expect(probe).not.toHaveBeenCalled();
  });

  it("admits ONE probe after the cool-down; success closes, failure re-opens", async () => {
    let now = 1_000;
    const breaker = new HostBreaker({ threshold: 1, cooldownMs: 60_000, probeLeaseMs: 10_000, now: () => now });
    await query(breaker, neverSettles()).catch(() => {});
    expect(breaker.isOpen(HOST)).toBe(true);

    now += 60_001; // cool-down elapsed
    // Failed probe re-opens for a full cool-down.
    await query(breaker, neverSettles()).catch(() => {});
    expect(breaker.isOpen(HOST)).toBe(true);
    const skipped = okFetch();
    await expect(query(breaker, skipped)).rejects.toMatchObject({ reason: "BREAKER_OPEN" });
    expect(skipped).not.toHaveBeenCalled();

    now += 60_001;
    const healthy = okFetch([{ attributes: { prop_id: 1 } }]);
    const res = await query(breaker, healthy);
    expect(res.features).toHaveLength(1);
    expect(breaker.isOpen(HOST)).toBe(false);
    // Closed again: later calls go through.
    await query(breaker, healthy);
    expect(healthy).toHaveBeenCalledTimes(2);
  });

  it("does not stack probes: concurrent callers keep failing fast while one probe is leased", async () => {
    let now = 1_000;
    const breaker = new HostBreaker({ threshold: 1, cooldownMs: 1_000, probeLeaseMs: 10_000, now: () => now });
    await query(breaker, neverSettles()).catch(() => {});
    now += 1_001;
    const probe = query(breaker, neverSettles(), 200).catch((e) => e); // admitted
    const second = okFetch();
    await expect(query(breaker, second)).rejects.toMatchObject({ reason: "BREAKER_OPEN" });
    expect(second).not.toHaveBeenCalled();
    await probe;
  });

  it("counts connect failures (throwing fetch) but not host ANSWERS", async () => {
    const breaker = new HostBreaker({ threshold: 2 });
    const refused = vi.fn(async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ECONNREFUSED", syscall: "connect", address: "10.0.0.1", port: 443 },
      });
    }) as unknown as typeof fetch;
    const e1 = await query(breaker, refused, 2_000).catch((e) => e);
    expect(e1).toBeInstanceOf(HostUnavailableError);
    expect(e1.reason).toBe("CONNECT_FAILED");

    const b2 = new HostBreaker({ threshold: 1 });
    const envelope = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: 500, message: "boom" } }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(query(b2, envelope)).rejects.not.toBeInstanceOf(HostUnavailableError);
    expect(b2.isOpen(HOST)).toBe(false);
  });

  it("without hostGuard the helper behaves as before (no breaker state)", async () => {
    const f = okFetch([{ attributes: {} }]);
    const res = await arcgisPointQuery({
      serviceUrl: SERVICE,
      latitude: 1,
      longitude: 2,
      fetchImpl: f,
    });
    expect(res.features).toHaveLength(1);
  });
});
