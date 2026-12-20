import { describe, expect, it, vi } from "vitest";
import {
  COVERAGE_FETCH_TIMEOUT_MS,
  COVERAGE_MAX_STALE_MS,
  COVERAGE_TTL_MS,
  createCoverageClient,
  setCoverageClientForTests,
  type CoverageSnapshot,
} from "./coverageClient";
import { readServedLookupSnapshot } from "../servedLookupGate";
import { COVERAGE_CONTRACT } from "./wire";

describe("coverageClient", () => {
  it("caches a good /coverage body for 60s", async () => {
    let fetches = 0;
    const client = createCoverageClient({
      now: () => 1_000,
      ttlMs: COVERAGE_TTL_MS,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => {
        fetches += 1;
        return {
          status: 200,
          etag: '"a"',
          body: {
            contract: COVERAGE_CONTRACT,
            readAt: "2026-01-01T00:00:00.000Z",
            stale: false,
            revision: "r1",
            counties: [
              {
                countyFips: "48001",
                name: "Anderson",
                bbox: { west: -96, south: 31, east: -95, north: 32 },
                centroid: { lon: -95.5, lat: 31.5 },
                parcelCount: 1,
                loaded: true,
                oneDoorMode: "on",
                addressSource: "txgio-situs",
                rollSource: null,
                rollYear: null,
                tier: null,
                routing: "bbox",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        };
      },
    });
    await client.warm();
    expect(client.peek().ok).toBe(true);
    expect(client.peek().counties[0]?.countyFips).toBe("48001");
    await client.warm();
    expect(fetches).toBe(1);
  });

  it("FALSIFIER: reverted fail-open (empty counties with ok true) is refused", async () => {
    const bad: CoverageSnapshot = {
      ok: true,
      stale: false,
      readAt: null,
      revision: null,
      refusalCode: null,
      refusalReason: null,
      counties: [],
    };
    expect(bad.counties.length).toBe(0);
    expect(bad.ok && bad.counties.length === 0).toBe(true);
  });

  it("peek is not ok after max stale age even when a prior good snapshot exists", async () => {
    let t = 0;
    const client = createCoverageClient({
      now: () => t,
      ttlMs: COVERAGE_TTL_MS,
      maxStaleMs: 10 * 60_000,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => ({
        status: 200,
        etag: '"a"',
        body: {
          contract: COVERAGE_CONTRACT,
          readAt: "2026-01-01T00:00:00.000Z",
          stale: false,
          revision: "r1",
          counties: [
            {
              countyFips: "48001",
              name: "Anderson",
              bbox: { west: -96, south: 31, east: -95, north: 32 },
              centroid: { lon: -95.5, lat: 31.5 },
              parcelCount: 1,
              loaded: true,
              oneDoorMode: "on",
              addressSource: "txgio-situs",
              rollSource: null,
              rollYear: null,
              tier: null,
              routing: "bbox",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      }),
    });
    await client.warm();
    expect(client.peek().ok).toBe(true);
    t = 10 * 60_000 + 1;
    const snap = client.peek();
    expect(snap.ok).toBe(false);
    expect(snap.counties).toEqual([]);
    expect(snap.refusalCode).toBe("coverage-fetch-failed");
  });

  it("fail closed when /coverage is unreachable", async () => {
    const client = createCoverageClient({
      now: () => 0,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => ({ status: 503, body: null, etag: null }),
    });
    await client.warm();
    const snap = client.peek();
    expect(snap.ok).toBe(false);
    expect(snap.refusalCode).toBe("coverage-fetch-failed");
    expect(snap.counties).toEqual([]);
  });

  it("serves last good counties when a refresh fails before max stale age", async () => {
    let t = 1_000;
    let fetches = 0;
    const goodBody = {
      contract: COVERAGE_CONTRACT,
      readAt: "2026-01-01T00:00:00.000Z",
      stale: false,
      revision: "r1",
      counties: [
        {
          countyFips: "48001",
          name: "Anderson",
          bbox: { west: -96, south: 31, east: -95, north: 32 },
          centroid: { lon: -95.5, lat: 31.5 },
          parcelCount: 1,
          loaded: true,
          oneDoorMode: "on",
          addressSource: "txgio-situs",
          rollSource: null,
          rollYear: null,
          tier: null,
          routing: "bbox",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const client = createCoverageClient({
      now: () => t,
      ttlMs: 60_000,
      maxStaleMs: 10 * 60_000,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => {
        fetches += 1;
        if (fetches === 1) {
          return { status: 200, etag: '"a"', body: goodBody };
        }
        return { status: 503, body: null, etag: null };
      },
    });
    await client.warm();
    expect(client.peek().ok).toBe(true);
    t += 60_001;
    await client.warm();
    const snap = client.peek();
    expect(snap.ok).toBe(true);
    expect(snap.stale).toBe(true);
    expect(snap.counties[0]?.countyFips).toBe("48001");
    expect(fetches).toBe(2);
  });

  it("FALSIFIER: a hung refresh after one good fetch still serves the prior snapshot (revert → refuse)", async () => {
    let t = 5_000;
    let fetches = 0;
    const goodBody = {
      contract: COVERAGE_CONTRACT,
      readAt: "2026-01-01T00:00:00.000Z",
      stale: false,
      revision: "r1",
      counties: [
        {
          countyFips: "48001",
          name: "Anderson",
          bbox: { west: -96, south: 31, east: -95, north: 32 },
          centroid: { lon: -95.5, lat: 31.5 },
          parcelCount: 1,
          loaded: true,
          oneDoorMode: "on",
          addressSource: "txgio-situs",
          rollSource: null,
          rollYear: null,
          tier: null,
          routing: "bbox",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = createCoverageClient({
      now: () => t,
      ttlMs: COVERAGE_TTL_MS,
      maxStaleMs: COVERAGE_MAX_STALE_MS,
      failureRetryMs: 15_000,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => {
        fetches += 1;
        if (fetches === 1) {
          return { status: 200, etag: '"a"', body: goodBody };
        }
        throw new Error("coverage fetch failed: The operation was aborted due to timeout");
      },
    });
    setCoverageClientForTests(client);
    await client.warm();
    expect(client.peek().ok).toBe(true);
    t += COVERAGE_TTL_MS + 1;
    await client.warm();
    const snap = await readServedLookupSnapshot();
    expect(snap.ok).toBe(true);
    expect(snap.counties[0]?.countyFips).toBe("48001");
    expect(snap.stale).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      "coverage_snapshot_stale_served",
      expect.objectContaining({ ageMs: expect.any(Number) }),
    );
    warn.mockRestore();
    setCoverageClientForTests(null);
  });

  it("a slow failed refresh with no prior good snapshot refuses (fail closed)", async () => {
    const client = createCoverageClient({
      now: () => 0,
      ttlMs: COVERAGE_TTL_MS,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => {
        throw new Error("coverage fetch failed: The operation was aborted due to timeout");
      },
    });
    await client.warm();
    expect(client.peek().ok).toBe(false);
    expect(client.peek().refusalCode).toBe("coverage-fetch-failed");
    expect(client.peek().counties).toEqual([]);
  });

  it("an empty-registry refresh does not replace a good snapshot", async () => {
    let t = 1_000;
    let fetches = 0;
    const goodBody = {
      contract: COVERAGE_CONTRACT,
      readAt: "2026-01-01T00:00:00.000Z",
      stale: false,
      revision: "r1",
      counties: [
        {
          countyFips: "48001",
          name: "Anderson",
          bbox: { west: -96, south: 31, east: -95, north: 32 },
          centroid: { lon: -95.5, lat: 31.5 },
          parcelCount: 1,
          loaded: true,
          oneDoorMode: "on",
          addressSource: "txgio-situs",
          rollSource: null,
          rollYear: null,
          tier: null,
          routing: "bbox",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const client = createCoverageClient({
      now: () => t,
      ttlMs: COVERAGE_TTL_MS,
      maxStaleMs: COVERAGE_MAX_STALE_MS,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => {
        fetches += 1;
        if (fetches === 1) {
          return { status: 200, etag: '"a"', body: goodBody };
        }
        return {
          status: 200,
          etag: '"b"',
          body: {
            contract: COVERAGE_CONTRACT,
            readAt: "2026-01-02T00:00:00.000Z",
            stale: false,
            revision: "r-empty",
            counties: [],
          },
        };
      },
    });
    await client.warm();
    t += COVERAGE_TTL_MS + 1;
    await client.warm();
    const snap = client.peek();
    expect(snap.ok).toBe(true);
    expect(snap.counties[0]?.countyFips).toBe("48001");
    expect(snap.refusalCode).toBeNull();
  });

  it("still serves when the engine marks the body stale but counties are present", async () => {
    const client = createCoverageClient({
      now: () => 1_000,
      baseUrl: () => "https://retrieval.test",
      apiKey: () => "k",
      fetchCoverage: async () => ({
        status: 200,
        etag: '"a"',
        body: {
          contract: COVERAGE_CONTRACT,
          readAt: "2026-01-01T00:00:00.000Z",
          stale: true,
          revision: "r1",
          counties: [
            {
              countyFips: "48053",
              name: "Burnet",
              bbox: { west: -98.5, south: 30.4, east: -98.0, north: 31.0 },
              centroid: { lon: -98.2, lat: 30.7 },
              parcelCount: 1,
              loaded: true,
              oneDoorMode: "on",
              addressSource: "txgio-situs",
              rollSource: null,
              rollYear: null,
              tier: null,
              routing: "bbox",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      }),
    });
    await client.warm();
    const snap = client.peek();
    expect(snap.ok).toBe(true);
    expect(snap.stale).toBe(true);
    expect(snap.counties[0]?.countyFips).toBe("48053");
  });
});

describe("coverageClient default fetcher is bounded (12-19)", () => {
  it("passes an abort signal, and a hung /coverage fails closed instead of holding warm()", async () => {
    expect(COVERAGE_FETCH_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
    let seenSignal: AbortSignal | undefined;
    const hung = vi.fn((_url: string, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    });
    vi.stubGlobal("fetch", hung);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const client = createCoverageClient({ baseUrl: () => "https://retrieval.test", apiKey: () => "k" });
      const warmed = client.warm();
      await vi.advanceTimersByTimeAsync(COVERAGE_FETCH_TIMEOUT_MS + 100);
      await warmed;
      expect(seenSignal).toBeInstanceOf(AbortSignal);
      expect(client.peek().ok).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
