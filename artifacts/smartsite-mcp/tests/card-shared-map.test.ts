/**
 * SMARTSITE_CARD_SHARED_MAP: off is the classic card (map.ts, no MapLibre, Texas zoom 14-19 tiles, the same CSP);
 * on is the shared-map test card (MapLibre), its own tile proxy at zoom 0-20 anywhere, and its origin in the CSP.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GROUND_TILE_URL_TEMPLATE } from "../src/card/panel-lib.js";
import { probeCspDomains, resourceCspDomains } from "../src/mcp-app.js";
import { cardV2HtmlPath, packageRoot } from "../src/property-card-v2/resource.js";
import {
  _clearSharedMapCacheForTests,
  cardMapTiles,
  parcelArchiveFromManifest,
  sharedMapCspOrigins,
  sharedMapOn,
  sharedMapParcelTiles,
} from "../src/property-card-v2/shared-map.js";
import { _clearTileCacheForTests, parseTileCoords, registerTileProxy } from "../src/tile-proxy.js";

const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;
const ARCHIVE = "https://tiles.test.invalid/parcels.abc123.pmtiles";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  _clearSharedMapCacheForTests();
  _clearTileCacheForTests();
});

describe("the flag", () => {
  it("is off unless set to 1 or true, read like SMARTSITE_CARD_V2_DEMO_DATA", () => {
    expect(sharedMapOn(env({}))).toBe(false);
    expect(sharedMapOn(env({ SMARTSITE_CARD_SHARED_MAP: "0" }))).toBe(false);
    expect(sharedMapOn(env({ SMARTSITE_CARD_SHARED_MAP: "yes" }))).toBe(false);
    expect(sharedMapOn(env({ SMARTSITE_CARD_SHARED_MAP: "1" }))).toBe(true);
    expect(sharedMapOn(env({ SMARTSITE_CARD_SHARED_MAP: " TRUE " }))).toBe(true);
  });

  it("is in the v2test app spec only", () => {
    const root = path.resolve(packageRoot(), "../..");
    const v2test = fs.readFileSync(path.join(root, "infra/do/smartsite-mcp-v2test.app.yaml"), "utf8");
    const prod = fs.readFileSync(path.join(root, "infra/do/smartsite-mcp.app.yaml"), "utf8");
    expect(v2test).toMatch(/\{ key: SMARTSITE_CARD_SHARED_MAP, scope: RUN_TIME, type: GENERAL, value: "1" \}/);
    expect(prod).not.toMatch(/SMARTSITE_CARD_SHARED_MAP/);
  });
});

describe("which card page is served", () => {
  const root = "/pkg";
  it("off: the classic page", () => {
    expect(cardV2HtmlPath(env({}), root)).toBe(path.join(root, "dist", "card-v2", "index.html"));
  });
  it("on: the shared-map page", () => {
    expect(cardV2HtmlPath(env({ SMARTSITE_CARD_SHARED_MAP: "1" }), root)).toBe(path.join(root, "dist", "card-v2-shared-map", "index.html"));
  });
  it("SMARTSITE_CARD_V2_HTML still overrides both", () => {
    expect(cardV2HtmlPath(env({ SMARTSITE_CARD_SHARED_MAP: "1", SMARTSITE_CARD_V2_HTML: "/x.html" }), root)).toBe("/x.html");
  });
});

describe("the two builds: off = old map, on = new map", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "card-shared-map-"));
  const build = (args: string[]) => {
    const r = spawnSync(process.execPath, ["scripts/card-v2/build.mjs", ...args], { cwd: packageRoot(), encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  };
  build([path.join(tmp, "classic")]);
  build([path.join(tmp, "shared"), "--shared-map"]);
  const classic = fs.readFileSync(path.join(tmp, "classic", "index.html"), "utf8");
  const shared = fs.readFileSync(path.join(tmp, "shared", "index.html"), "utf8");

  it("the classic page carries map.ts and no MapLibre code", () => {
    expect(classic).toContain("m-layer m-");
    expect(classic).not.toContain("__ssMapLibreWorker");
    expect(classic).not.toMatch(/setWorkerUrl|maplibregl\.Map|getWorkerCount/);
    expect(classic).not.toMatch(/pmtiles:\/\/|PMTiles/);
  });

  it("the shared-map page carries MapLibre with its worker on the page's thread, and not map.ts", () => {
    expect(shared).toContain("__ssMapLibreWorker");
    expect(shared).toMatch(/setWorkerUrl/);
    expect(shared).toContain("hauska-parcel-tiles");
    expect(shared).not.toContain("m-layer m-");
    // No React from the map package.
    expect(shared).not.toMatch(/react\.production|__SECRET_INTERNALS/);
  });
});

describe("the map tiles the card is given", () => {
  it("off: the classic aerial template, no parcel tiles, and no manifest read", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await cardMapTiles(GROUND_TILE_URL_TEMPLATE, env({}))).toEqual({ aerial: GROUND_TILE_URL_TEMPLATE, parcels: null, flood: null });
    expect(await sharedMapParcelTiles(env({}), fetchSpy as unknown as typeof fetch)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("on: this app's own tile proxy and the web app's parcel archive", async () => {
    vi.stubEnv("SMARTSITE_CARD_SHARED_MAP", "1");
    vi.stubEnv("SMARTSITE_MCP_PUBLIC_URL", "https://v2test.example.test/");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ url: ARCHIVE, sourceLayer: "parcels" }), { status: 200 })));
    expect(await cardMapTiles(GROUND_TILE_URL_TEMPLATE)).toEqual({
      aerial: "https://v2test.example.test/tiles/aerial/{z}/{x}/{y}.jpg",
      parcels: ARCHIVE,
      flood: null,
    });
  });

  it("on: an archive off the declared parcel tile origin, or an unreadable manifest, gives no lot lines", async () => {
    expect(parcelArchiveFromManifest({ url: "https://elsewhere.test/parcels.x.pmtiles" }, "https://tiles.test.invalid")).toBeNull();
    expect(parcelArchiveFromManifest({ url: "https://tiles.test.invalid/parcels.json" }, "https://tiles.test.invalid")).toBeNull();
    expect(parcelArchiveFromManifest({ url: ARCHIVE }, "https://tiles.test.invalid")).toBe(ARCHIVE);
    const failing = vi.fn(async () => new Response("no", { status: 503 }));
    expect(await sharedMapParcelTiles(env({ SMARTSITE_CARD_SHARED_MAP: "1" }), failing as unknown as typeof fetch)).toBeNull();
  });
});

describe("the card's CSP", () => {
  it("off: exactly the classic origins", () => {
    expect(sharedMapCspOrigins(env({}))).toEqual([]);
    expect(probeCspDomains()).toEqual(["https://api.mapbox.com", "https://tiles.test.invalid", "https://services7.arcgis.com", "https://mcp.smartsite.cloud"]);
  });

  it("on: adds this app's origin (the tile proxy) to connect and resource domains; the parcel archive origin is already there", () => {
    vi.stubEnv("SMARTSITE_CARD_SHARED_MAP", "1");
    vi.stubEnv("SMARTSITE_MCP_PUBLIC_URL", "https://v2test.example.test");
    expect(probeCspDomains()).toContain("https://v2test.example.test");
    expect(probeCspDomains()).toContain("https://tiles.test.invalid");
    expect(resourceCspDomains()).toContain("https://v2test.example.test");
  });
});

describe("the tile proxy", () => {
  it("classic rule: zoom 14-19 inside Texas only", () => {
    expect(parseTileCoords("5", "7", "13")).toEqual({ ok: false, refusal: "tile_zoom_out_of_range" });
    expect(parseTileCoords("20", "0", "0")).toEqual({ ok: false, refusal: "tile_zoom_out_of_range" });
    expect(parseTileCoords("15", "0", "0")).toEqual({ ok: false, refusal: "tile_outside_coverage" });
  });

  it("shared-map rule: zoom 0-20 anywhere, still integers inside the grid", () => {
    const anywhere = { anywhere: true };
    expect(parseTileCoords("0", "0", "0", anywhere)).toEqual({ ok: true, z: 0, x: 0, y: 0 });
    expect(parseTileCoords("15", "0", "0", anywhere)).toEqual({ ok: true, z: 15, x: 0, y: 0 });
    expect(parseTileCoords("20", "1048575", "1048575", anywhere)).toEqual({ ok: true, z: 20, x: 1048575, y: 1048575 });
    expect(parseTileCoords("21", "0", "0", anywhere)).toEqual({ ok: false, refusal: "tile_zoom_out_of_range" });
    expect(parseTileCoords("2", "4", "0", anywhere)).toEqual({ ok: false, refusal: "tile_out_of_range" });
    expect(parseTileCoords("2", "-1", "0", anywhere)).toEqual({ ok: false, refusal: "tile_not_integer" });
  });

  const app = () => {
    const a = express();
    registerTileProxy(a);
    return a;
  };

  it("off: a world tile is refused before any upstream request, with no CORS header", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const res = await request(app()).get("/tiles/aerial/3/1/3.jpg");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "tile_zoom_out_of_range" });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("on: a world tile is fetched, with CORS for the sandboxed card's fetch()", async () => {
    vi.stubEnv("SMARTSITE_CARD_SHARED_MAP", "1");
    const upstream = vi.fn(async () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const res = await request(app()).get("/tiles/aerial/3/1/3.jpg");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    // Street and place names: Mapbox's satellite-streets tiles, through the same route (no new host, token server-side).
    expect(String(upstream.mock.calls[0]?.[0])).toMatch(/^https:\/\/api\.mapbox\.com\/styles\/v1\/mapbox\/satellite-streets-v12\/tiles\/256\/3\/1\/3\?access_token=/);
  });
});
