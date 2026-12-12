import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GROUND_TILE_ORIGIN, GROUND_TILE_URL_TEMPLATE, groundTileUrl } from "../src/card/panel-lib.js";
import { resourceCspDomains } from "../src/mcp-app.js";
import {
  _clearTileCacheForTests,
  parseTileCoords,
  registerTileProxy,
  TILE_CACHE_CONTROL,
} from "../src/tile-proxy.js";
import { withHttpServer } from "./http-helper.js";

// Burnet-ish level 19 tile (Texas), same anchor the ground tests pin.
const OK = { z: "19", x: "120403", y: "216130" };

describe("tile proxy: input validation (round 3 item 1)", () => {
  it("accepts a Texas tile in the card's zoom range", () => {
    expect(parseTileCoords(OK.z, OK.x, OK.y)).toEqual({ ok: true, z: 19, x: 120403, y: 216130 });
  });
  it("rejects non-integer input", () => {
    for (const bad of ["1.5", "-1", "abc", "1e3", "0x10", "", " 12", "12/../3", "1;2"]) {
      expect(parseTileCoords(bad, OK.x, OK.y).ok).toBe(false);
      expect(parseTileCoords(OK.z, bad, OK.y).ok).toBe(false);
      expect(parseTileCoords(OK.z, OK.x, bad).ok).toBe(false);
    }
    expect(parseTileCoords(undefined, OK.x, OK.y)).toEqual({ ok: false, refusal: "tile_not_integer" });
  });
  it("rejects zoom outside the card's published range", () => {
    expect(parseTileCoords("13", OK.x, OK.y)).toEqual({ ok: false, refusal: "tile_zoom_out_of_range" });
    expect(parseTileCoords("20", OK.x, OK.y)).toEqual({ ok: false, refusal: "tile_zoom_out_of_range" });
    expect(parseTileCoords("0", "0", "0").ok).toBe(false);
  });
  it("rejects x/y beyond the grid and tiles outside Texas", () => {
    expect(parseTileCoords("19", "524288", OK.y)).toEqual({ ok: false, refusal: "tile_out_of_range" });
    expect(parseTileCoords("19", OK.x, "99999999")).toEqual({ ok: false, refusal: "tile_out_of_range" });
    // Paris at z19
    expect(parseTileCoords("19", "264000", "180000")).toEqual({ ok: false, refusal: "tile_outside_coverage" });
    // x/y swapped lands outside Texas too
    expect(parseTileCoords("19", OK.y, OK.x).ok).toBe(false);
  });
});

describe("tile proxy: route", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    vi.stubEnv("MAPBOX_CARD_TOKEN", "pk.test-token-value");
    _clearTileCacheForTests();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  function app() {
    const a = express();
    registerTileProxy(a);
    return a;
  }

  it("400s bad input without any upstream request", async () => {
    const f = vi.fn();
    globalThis.fetch = f as never;
    await withHttpServer(app(), async (base) => {
      for (const path of ["/tiles/aerial/19/abc/1.jpg", "/tiles/aerial/25/1/1.jpg", "/tiles/aerial/19/1/1.jpg", "/tiles/aerial/19/1.5/2.jpg"]) {
        const res = await realFetch(base + path);
        expect(res.status).toBe(400);
      }
    });
    expect(f).not.toHaveBeenCalled();
  });

  it("fetches Mapbox server-side with the token, caches, sets long Cache-Control, never echoes the token", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const f = vi.fn(async () => new Response(jpeg, { status: 200 }));
    await withHttpServer(app(), async (base) => {
      // route handler uses global fetch; the test's own client must not be the mock
      const hold = globalThis.fetch;
      globalThis.fetch = ((input: unknown, init?: unknown) =>
        String(input).startsWith("http://127.0.0.1") ? realFetch(input as never, init as never) : f()) as never;
      const r1 = await realFetch(`${base}/tiles/aerial/${OK.z}/${OK.x}/${OK.y}.jpg`);
      const r2 = await realFetch(`${base}/tiles/aerial/${OK.z}/${OK.x}/${OK.y}.jpg`);
      globalThis.fetch = hold;
      expect(r1.status).toBe(200);
      expect(r1.headers.get("content-type")).toBe("image/jpeg");
      expect(r1.headers.get("cache-control")).toBe(TILE_CACHE_CONTROL);
      expect(TILE_CACHE_CONTROL).toContain("max-age=");
      expect(Buffer.from(await r1.arrayBuffer()).equals(jpeg)).toBe(true);
      expect(r2.status).toBe(200);
    });
    expect(f).toHaveBeenCalledTimes(1); // second hit came from the cache
  });

  it("an upstream failure is a 502 that does not carry the token", async () => {
    await withHttpServer(app(), async (base) => {
      globalThis.fetch = ((input: unknown, init?: unknown) =>
        String(input).startsWith("http://127.0.0.1")
          ? realFetch(input as never, init as never)
          : Promise.resolve(new Response("denied", { status: 401 }))) as never;
      const res = await realFetch(`${base}/tiles/aerial/${OK.z}/${OK.x}/${OK.y}.jpg`);
      const text = await res.text();
      expect(res.status).toBe(502);
      expect(text).not.toContain("pk.test-token-value");
    });
  });
});

describe("card uses the proxy (round 3 item 1)", () => {
  it("the template and every tile url point at our origin with no token", () => {
    expect(GROUND_TILE_URL_TEMPLATE).toBe("https://mcp.smartsite.cloud/tiles/aerial/{z}/{x}/{y}.jpg");
    expect(groundTileUrl(19, 1, 2)).toBe("https://mcp.smartsite.cloud/tiles/aerial/19/1/2.jpg");
    expect(groundTileUrl(19, 1, 2)).not.toMatch(/access_token|pk\./);
  });
  it("the CSP resource domains include the tile origin", () => {
    vi.stubEnv("PARCEL_TILES_ORIGIN", "https://tiles.example.test");
    expect(GROUND_TILE_ORIGIN).toBe("https://mcp.smartsite.cloud");
    expect(resourceCspDomains()).toContain("https://mcp.smartsite.cloud");
    vi.unstubAllEnvs();
  });
});
