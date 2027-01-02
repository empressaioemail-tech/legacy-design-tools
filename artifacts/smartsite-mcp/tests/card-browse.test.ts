/**
 * Find a lot (GET /card/browse): the shared-map card with no lot chosen. Off (no SMARTSITE_CARD_SHARED_MAP) both routes
 * are 404; on, the page opens on the asked view, a tapped lot's card comes from /card/browse/call open_lot, and the card
 * takes smartsite:open only from a frame-ancestors origin. Fakes only: no database, no engine, no network. Made-up places.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { BROWSE_DEFAULT_CENTER, BROWSE_DEFAULT_ZOOM, browseInfo, browsePayload, pageGestures, parseBrowseQuery } from "../src/card-host/browse.js";
import type { PublicCard } from "../src/card-host/public-card.js";
import { BROWSE_TOOLS, cardFrameAncestors, DEFAULT_CARD_FRAME_ANCESTORS, registerCardHost, type CardHostDeps } from "../src/card-host/routes.js";
import {
  BROWSE_CSS, BROWSE_HINT_TAP, BROWSE_HINT_ZOOM_IN, BROWSE_LOTS_FROM_ZOOM, browseHint, featureParcelId, gestureMode, lotMessage, openMessageParcel,
  originAllowed, parseBrowse, postTargets, SHARED_STUDY_ON_BY_DEFAULT, tapOpens,
} from "../src/card-v2/browse.js";
import { TILE_Z_MAX } from "../src/card-v2/geo.js";
import { parseProperty } from "../src/card-v2/contract.js";
import { packageRoot } from "../src/property-card-v2/resource.js";

vi.setConfig({ testTimeout: 30_000 });

const PARCEL = "48021:22222";
const RING: [number, number][] = [[-97.3, 30.1], [-97.299, 30.1], [-97.299, 30.101], [-97.3, 30.101], [-97.3, 30.1]];
const CARD_HTML = "<!doctype html><html><head><title>Smart Site property</title></head><body><main id=card></main></body></html>";
const ARCHIVE = "https://tiles.test.invalid/parcels.abc123.pmtiles";
const CARD: PublicCard = {
  parcelId: PARCEL,
  address: "200 EXAMPLE HOLLOW LN, BASTROP, TX 78602",
  county: "Bastrop",
  city: "BASTROP",
  acres: 0.75,
  zoning: "SF-2",
  floodZone: "X",
  center: [-97.2995, 30.1005],
  outline: { type: "Polygon", coordinates: [RING] },
  facts: [{ group: "Facts on record", rows: [{ label: "Land use", value: "Single family", state: "ok" }] }],
  summary: "A made-up lot.",
  credits: [],
  canonicalUrl: "https://smartsite.cloud/tx/bastrop/bastrop/200-example-hollow-ln-48021_22222",
};

function deps(over: Partial<CardHostDeps> = {}): CardHostDeps & { modelCalls: string[] } {
  const modelCalls: string[] = [];
  return {
    modelCalls,
    publicCard: async (id) => (id === PARCEL ? { ok: true, card: CARD } : { ok: false, reason: "not_found" }),
    floodAreas: async () => [],
    siteModel: async (parcelId, _offset, overlay) => {
      modelCalls.push(`${parcelId}:${overlay}`);
      return { content: [{ type: "text", text: "ok" }], structuredContent: { overlay } };
    },
    studyHeadline: async () => null,
    fullRead: async () => null,
    floodMap: async () => ({ content: [{ type: "text", text: "no" }], isError: true }),
    floodReport: async () => null,
    permitPlansUrl: "",
    keys: { insert: async () => {}, listByOwner: async () => [], findByHash: async () => null, revoke: async () => false },
    cardHtml: () => CARD_HTML,
    aerialTemplate: "https://v2test.example.test/tiles/aerial/{z}/{x}/{y}.jpg",
    parcelTiles: async () => ARCHIVE,
    browse: true,
    ...over,
  };
}
const app = (d: CardHostDeps) => {
  const a = express();
  registerCardHost(a, d);
  return a;
};
/** The payload the page hands the card (page.ts). */
function pagePayload(html: string): Record<string, unknown> {
  const m = /var payload=(\{.*\}),callUrl=new URL\("([^"]+)"/s.exec(html);
  if (!m) throw new Error("no payload in the page");
  return { ...(JSON.parse(m[1]!) as Record<string, unknown>), __callPath: m[2] };
}
const call = (d: CardHostDeps, body: unknown) =>
  request(app(d)).post("/card/browse/call").set("Content-Type", "text/plain").send(typeof body === "string" ? body : JSON.stringify(body));

describe("the route is there only with the shared map on", () => {
  it("flag off (no browse dep): GET /card/browse and its /call are 404", async () => {
    const off = deps({ browse: undefined, parcelTiles: undefined, aerialTemplate: undefined });
    const page = await request(app(off)).get("/card/browse");
    expect(page.status).toBe(404);
    expect(page.text).not.toContain("payload");
    const res = await call(off, { name: "open_lot", arguments: { parcelId: PARCEL } });
    expect(res.status).toBe(404);
    expect(res.body.isError).toBe(true);
  });

  it("flag off does not change /card/p", async () => {
    const off = deps({ browse: undefined });
    expect((await request(app(off)).get(`/card/p/${PARCEL}`)).status).toBe(200);
  });

  it("live deps add browse only with SMARTSITE_CARD_SHARED_MAP (the same spread as the shared map's tiles)", () => {
    const src = fs.readFileSync(path.join(packageRoot(), "src/card-host/live-deps.ts"), "utf8");
    expect(src).toMatch(/\.\.\.\(sharedMapOn\(\) \? \{[^}]*browse: true \} : \{\}\)/);
  });
});

describe("GET /card/browse", () => {
  it("opens on the Austin metro at zoom 9, with the same frame-ancestors as /card/p", async () => {
    const d = deps();
    const res = await request(app(d)).get("/card/browse");
    expect(res.status).toBe(200);
    expect(res.headers["content-security-policy"]).toBe(`frame-ancestors ${cardFrameAncestors()}`);
    const lotPage = await request(app(d)).get(`/card/p/${PARCEL}`);
    expect(res.headers["content-security-policy"]).toBe(lotPage.headers["content-security-policy"]);
    expect(res.headers["content-security-policy"]).toContain("https://centexblueprint.net");
    expect(res.headers["content-security-policy"]).toContain("https://smartsite.cloud");
    expect(res.text).toContain("<title>Find a lot · Smart Site</title>");
    const p = pagePayload(res.text);
    expect(p.view).toBe("browse");
    expect(p.__callPath).toBe("/card/browse/call");
    expect(p.browse).toEqual({ center: BROWSE_DEFAULT_CENTER, zoom: 9, origins: DEFAULT_CARD_FRAME_ANCESTORS.split(" ") });
    expect(p.map).toMatchObject({ tiles: { aerial: "https://v2test.example.test/tiles/aerial/{z}/{x}/{y}.jpg", parcels: ARCHIVE, flood: null } });
    expect(p.parcel).toBeUndefined();
    // No lot yet: nothing the card would read as a property.
    expect(parseProperty(p)).toBeNull();
  });

  it("?lat=&lng=&z= sets the starting view", async () => {
    const p = pagePayload((await request(app(deps())).get("/card/browse?lat=30.1252&lng=-97.2935&z=14.5")).text);
    expect(p.browse).toMatchObject({ center: [-97.2935, 30.1252], zoom: 14.5 });
  });

  it("?p= opens straight on the lot: the /card/p?in=page card plus the browse block", async () => {
    const d = deps();
    const p = pagePayload((await request(app(d)).get(`/card/browse?p=${encodeURIComponent(PARCEL)}&lat=30.2&lng=-97.5&z=11`)).text);
    const inPage = pagePayload((await request(app(d)).get(`/card/p/${encodeURIComponent(PARCEL)}?in=page`)).text);
    expect(p.browse).toMatchObject({ center: [-97.5, 30.2], zoom: 11 });
    const { browse: _b, __callPath: _c, ...lot } = p;
    const { __callPath: _d, ...expected } = inPage;
    expect(lot).toEqual(expected);
    expect(lot.hostPage).toBe(true);
    // Signed out: the studies ask to sign in, as on /card/p?in=page.
    expect(lot.account).toMatchObject({ signedIn: false, canRun: false });
    expect(String((lot.account as { creditsUrl: string }).creditsUrl)).toMatch(/signin=1/);
    expect(parseProperty(p)?.parcel.id).toBe(PARCEL);
  });

  it("?p= for a lot the public card does not serve opens browse instead", async () => {
    const p = pagePayload((await request(app(deps())).get("/card/browse?p=48021:nope")).text);
    expect(p.view).toBe("browse");
  });
});

describe("POST /card/browse/call", () => {
  it("open_lot gives the lot's public card payload, the same as /card/p?in=page", async () => {
    const d = deps();
    const res = await call(d, { name: "open_lot", arguments: { parcelId: PARCEL } });
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    const sc = res.body.structuredContent as Record<string, unknown>;
    expect(sc.hostPage).toBe(true);
    expect(sc.ai).toBe("none");
    expect((sc.browse as { origins: string[] }).origins).toEqual(DEFAULT_CARD_FRAME_ANCESTORS.split(" "));
    expect(parseProperty(sc)).toMatchObject({ parcel: { id: PARCEL }, hostPage: true, account: { signedIn: false } });
    expect(JSON.stringify(sc)).not.toMatch(/owner|sale price|market value/i);
  });

  it("site_model gives the bare terrain of any served lot (never the water overlay)", async () => {
    const d = deps();
    const res = await call(d, { name: "site_model", arguments: { parcelId: PARCEL, offset: 0 } });
    expect(res.status).toBe(200);
    expect(d.modelCalls).toEqual([`${PARCEL}:false`]);
  });

  it("refuses other tools, malformed ids, lots it does not serve and bad JSON", async () => {
    const d = deps();
    expect([...BROWSE_TOOLS].sort()).toEqual(["open_lot", "site_model"]);
    expect((await call(d, { name: "run_study", arguments: { parcelId: PARCEL } })).status).toBe(403);
    expect((await call(d, { name: "flood_map", arguments: { parcelId: PARCEL } })).status).toBe(403);
    expect((await call(d, { name: "open_lot", arguments: { parcelId: "not an id" } })).status).toBe(404);
    expect((await call(d, { name: "open_lot", arguments: { parcelId: "48021:nope" } })).status).toBe(404);
    expect((await call(d, { name: "site_model", arguments: { parcelId: "48021:nope" } })).status).toBe(404);
    expect((await call(d, "{not json")).status).toBe(400);
    expect(d.modelCalls).toEqual([]);
  });
});

describe("the query", () => {
  it("defaults to the Austin metro at zoom 9 with no lot", () => {
    expect(parseBrowseQuery({})).toEqual({ center: BROWSE_DEFAULT_CENTER, zoom: BROWSE_DEFAULT_ZOOM, parcelId: null });
    expect(BROWSE_DEFAULT_ZOOM).toBe(9);
    expect(BROWSE_DEFAULT_CENTER[0]).toBeCloseTo(-97.74, 1);
    expect(BROWSE_DEFAULT_CENTER[1]).toBeCloseTo(30.27, 1);
  });
  it("reads lat, lng and z as plain decimals, lng first in the centre", () => {
    expect(parseBrowseQuery({ lat: "30.5", lng: "-97.8", z: "12" })).toMatchObject({ center: [-97.8, 30.5], zoom: 12 });
    expect(parseBrowseQuery({ lat: " 30 ", lng: "-98", z: "0" })).toMatchObject({ center: [-98, 30], zoom: 0 });
  });
  it("needs both lat and lng; anything malformed or out of range falls back", () => {
    expect(parseBrowseQuery({ lat: "30.5" }).center).toEqual(BROWSE_DEFAULT_CENTER);
    expect(parseBrowseQuery({ lat: "95", lng: "-97" }).center).toEqual(BROWSE_DEFAULT_CENTER);
    expect(parseBrowseQuery({ lat: "30", lng: "-197" }).center).toEqual(BROWSE_DEFAULT_CENTER);
    expect(parseBrowseQuery({ lat: "3e1", lng: "-97" }).center).toEqual(BROWSE_DEFAULT_CENTER);
    expect(parseBrowseQuery({ lat: "0x1e", lng: "-97" }).center).toEqual(BROWSE_DEFAULT_CENTER);
    expect(parseBrowseQuery({ lat: ["30", "31"], lng: "-97" }).center).toEqual(BROWSE_DEFAULT_CENTER);
    expect(parseBrowseQuery({ z: "21" }).zoom).toBe(9);
    expect(parseBrowseQuery({ z: "-1" }).zoom).toBe(9);
    expect(parseBrowseQuery({ z: "Infinity" }).zoom).toBe(9);
  });
  it("takes p only as a parcel id the card host serves", () => {
    expect(parseBrowseQuery({ p: "48021:121413" }).parcelId).toBe("48021:121413");
    expect(parseBrowseQuery({ p: " 48453:A-1.2 " }).parcelId).toBe("48453:A-1.2");
    expect(parseBrowseQuery({ p: "12345:1" }).parcelId).toBeNull();
    expect(parseBrowseQuery({ p: "48021:<script>" }).parcelId).toBeNull();
    expect(parseBrowseQuery({ p: ["48021:1"] }).parcelId).toBeNull();
  });
  it("the origins are the frame-ancestors list, including an override", () => {
    expect(browseInfo({ center: [1, 2], zoom: 3 }, cardFrameAncestors("https://a.example.test https://*.b.example.test")).origins).toEqual(["https://a.example.test", "https://*.b.example.test"]);
    expect(browsePayload(browseInfo({ center: [1, 2], zoom: 3 }, "https://a.example.test"), { aerial: "https://x.test/{z}/{x}/{y}.jpg", parcels: null }, "© Test")).toEqual({
      v: 2, view: "browse", browse: { center: [1, 2], zoom: 3, origins: ["https://a.example.test"] },
      map: { tiles: { aerial: "https://x.test/{z}/{x}/{y}.jpg", parcels: null, flood: null }, attribution: "© Test" }, channel: "public",
    });
  });
});

describe("the card's message rules", () => {
  const list = DEFAULT_CARD_FRAME_ANCESTORS.split(" ");
  it("takes messages only from a frame-ancestors origin", () => {
    for (const o of ["https://smartsite.cloud", "https://www.smartsite.cloud", "https://centexblueprint.net", "https://www.centexblueprint.net", "https://naevus.io", "https://app.naevus.io", "https://a.b.naevus.io"]) {
      expect(originAllowed(o, list), o).toBe(true);
    }
    for (const o of [
      "https://evil.test", "http://smartsite.cloud", "https://smartsite.cloud.evil.test", "https://evilsmartsite.cloud", "https://centexblueprint.net:8443",
      "https://xnaevus.io", "null", "", "https://smartsite.cloud/", "https://api.smartsite.cloud", undefined, 42,
    ]) {
      expect(originAllowed(o, list), String(o)).toBe(false);
    }
  });
  it("a wildcard matches subdomains only, with the same scheme and port", () => {
    expect(originAllowed("https://x.example.test:8443", ["https://*.example.test:8443"])).toBe(true);
    expect(originAllowed("https://x.example.test", ["https://*.example.test:8443"])).toBe(false);
    expect(originAllowed("https://example.test", ["https://*.example.test"])).toBe(false);
  });
  it("smartsite:open carries one parcel id the host serves; anything else is ignored", () => {
    expect(openMessageParcel({ type: "smartsite:open", parcelId: "48021:121413" })).toBe("48021:121413");
    expect(openMessageParcel({ type: "smartsite:open", parcelId: " 48021:121413 " })).toBe("48021:121413");
    expect(openMessageParcel({ type: "smartsite:open", parcelId: "javascript:alert(1)" })).toBeNull();
    expect(openMessageParcel({ type: "smartsite:lot", parcelId: "48021:121413" })).toBeNull();
    expect(openMessageParcel({ jsonrpc: "2.0", method: "smartsite:open" })).toBeNull();
    expect(openMessageParcel("smartsite:open 48021:121413")).toBeNull();
    expect(openMessageParcel(null)).toBeNull();
  });
  it("smartsite:lot goes to the parent's own origin when the browser names it, else to each exact origin", () => {
    expect(lotMessage("48021:1", "1 Sample Rd")).toEqual({ type: "smartsite:lot", parcelId: "48021:1", address: "1 Sample Rd" });
    expect(postTargets(list, "https://smartsite.cloud")).toEqual(["https://smartsite.cloud"]);
    expect(postTargets(list, "https://app.naevus.io")).toEqual(["https://app.naevus.io"]);
    expect(postTargets(list, "https://evil.test")).toEqual([]);
    expect(postTargets(list, null)).toEqual(list.filter((o) => !o.includes("*")));
    expect(postTargets(list, null)).not.toContain("https://*.naevus.io");
  });
  it("reads the browse block the page hands the card", () => {
    expect(parseBrowse({ browse: { center: [-97.7, 30.3], zoom: 9, origins: ["https://smartsite.cloud", "javascript:x", 3, "http://127.0.0.1:5000"] } })).toEqual({
      center: [-97.7, 30.3], zoom: 9, origins: ["https://smartsite.cloud", "http://127.0.0.1:5000"],
    });
    expect(parseBrowse({ browse: { center: [-97.7], zoom: 9 } })).toBeNull();
    expect(parseBrowse({ v: 2, parcel: { id: "48021:1" } })).toBeNull();
  });
  it("the hint: zoom in below the lot-line zoom, tap above it", () => {
    expect(BROWSE_LOTS_FROM_ZOOM).toBe(14);
    expect(browseHint(9)).toBe(BROWSE_HINT_ZOOM_IN);
    expect(browseHint(12)).toBe(BROWSE_HINT_ZOOM_IN);
    expect(browseHint(13.99)).toBe("Zoom in to see the lots");
    expect(browseHint(14)).toBe(BROWSE_HINT_TAP);
    expect(browseHint(16)).toBe("Tap a lot to open it");
  });
  it("a tapped tile feature's parcel id is its parcel_node_id (else the promoted id)", () => {
    expect(featureParcelId({ properties: { parcel_node_id: "48021:121413" } })).toBe("48021:121413");
    expect(featureParcelId({ id: "48453:9", properties: {} })).toBe("48453:9");
    expect(featureParcelId({ id: 17, properties: { parcel_node_id: 17 } })).toBeNull();
    expect(featureParcelId(undefined)).toBeNull();
  });
});

describe("tapping a lot while one is open switches to it", () => {
  it("opens any other lot; not the one open, nor the one already on its way", () => {
    expect(tapOpens("48021:2", null, null)).toBe(true);
    expect(tapOpens("48021:2", "48021:1", null)).toBe(true);
    expect(tapOpens("48021:1", "48021:1", null)).toBe(false);
    expect(tapOpens("48021:2", "48021:1", "48021:2")).toBe(false);
    expect(tapOpens("48021:3", "48021:1", "48021:2")).toBe(true);
    expect(tapOpens(null, "48021:1", null)).toBe(false);
  });
  it("the map keeps the tap target on with a lot open (visibility follows onPick, not browsing)", () => {
    const src = fs.readFileSync(path.join(packageRoot(), "src/card-v2/map-shared.ts"), "utf8");
    expect(src).toContain('map.setLayoutProperty(BROWSE_HIT_ID, "visibility", onPick ? "visible" : "none")');
    expect(src).toContain("if (!onPick || !map.getLayer(BROWSE_HIT_ID)) return;");
    const app = fs.readFileSync(path.join(packageRoot(), "src/card-v2/app.ts"), "utf8");
    expect(app).toContain("tapOpens(parcelId, model?.parcel.id ?? null, browsePending)");
  });
});

describe("?gestures=page", () => {
  it("only the exact value turns it on", () => {
    expect(pageGestures({ gestures: "page" })).toEqual({ gestures: "page" });
    for (const v of [undefined, "", "PAGE", "chat", ["page"], "page "]) expect(pageGestures({ gestures: v })).toEqual({});
    expect(gestureMode({ gestures: "page" })).toBe("page");
    expect(gestureMode({ gestures: "chat" })).toBe("chat");
    expect(gestureMode({})).toBe("chat");
    expect(gestureMode(null)).toBe("chat");
  });
  it("/card/browse and /card/p carry it in the page payload; without it, nothing changes", async () => {
    const d = deps();
    expect(pagePayload((await request(app(d)).get("/card/browse?gestures=page")).text).gestures).toBe("page");
    expect(pagePayload((await request(app(d)).get(`/card/browse?gestures=page&p=${PARCEL}`)).text).gestures).toBe("page");
    expect(pagePayload((await request(app(d)).get(`/card/p/${PARCEL}?gestures=page`)).text).gestures).toBe("page");
    expect(pagePayload((await request(app(d)).get(`/card/p/${PARCEL}?in=page&gestures=page`)).text).gestures).toBe("page");
    expect(pagePayload((await request(app(d)).get("/card/browse")).text).gestures).toBeUndefined();
    const plain = pagePayload((await request(app(d)).get(`/card/p/${PARCEL}`)).text);
    expect(plain.gestures).toBeUndefined();
    expect(pagePayload((await request(app(d)).get(`/card/p/${PARCEL}?gestures=chat`)).text)).toEqual(plain);
  });
  it("the shared map reads it from the card page's payload and treats it as full screen; the default is the chat's rule", () => {
    const src = fs.readFileSync(path.join(packageRoot(), "src/card-v2/map-shared.ts"), "utf8");
    expect(src).toContain("const full = pageGestures || opts.fullscreen();");
    expect(src).toMatch(/cooperativeGestures: true/);
  });
});

describe("the hint never meets the badge or the buttons", () => {
  it("sits at the bottom centre, above the Mapbox chip, never at the top", () => {
    expect(BROWSE_CSS).toMatch(/\.m-hint \{[^}]*bottom: 48px/);
    expect(BROWSE_CSS).toMatch(/#card\.is-full \.m-hint \{ bottom: 152px; \}/);
    expect(BROWSE_CSS).not.toMatch(/\.m-hint \{[^}]*top:/);
  });
});

describe("zoomed out, the parcel layers stay off the satellite", () => {
  it("every parcel layer and the tap target start at the lot-line zoom (14), not 0", () => {
    const src = fs.readFileSync(path.join(packageRoot(), "src/card-v2/map-shared.ts"), "utf8");
    expect(src).toContain("map.setLayerZoomRange(id, BROWSE_LOTS_FROM_ZOOM, 24)");
    expect(src).not.toContain("map.setLayerZoomRange(id, 0, 24)");
    expect(src).toMatch(/id: BROWSE_HIT_ID, type: "fill",[^}]*minzoom: BROWSE_LOTS_FROM_ZOOM/);
  });
});

describe("the lot bar always shows the street address", () => {
  const css = fs.readFileSync(path.join(packageRoot(), "src/card-v2/card.css"), "utf8");
  it("on one line the address keeps its width and the facts shorten", () => {
    expect(css).toContain("#card .v2-rail-addr { flex: 0 0 auto; max-width: 62%; }");
    expect(css).toContain("#card .v2-rail-facts { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }");
  });
  it("up to 519 px (390 and 320 phones) the address has its own line and the facts wrap below", () => {
    const m = /@media \(max-width: 519px\) \{([\s\S]*?)\n\}/.exec(css);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("flex-direction: column");
    expect(m![1]).toMatch(/\.v2-rail-addr \{ display: block; max-width: 100%/);
    expect(m![1]).toMatch(/\.v2-rail-facts \{[^}]*white-space: normal/);
  });
});

describe("the flood study on the shared map", () => {
  const app = fs.readFileSync(path.join(packageRoot(), "src/card-v2/app.ts"), "utf8");
  const shared = fs.readFileSync(path.join(packageRoot(), "src/card-v2/map-shared.ts"), "utf8");
  it("starts ON on the shared-map card too (Nick 01-01, one constant), as classic does", () => {
    expect(SHARED_STUDY_ON_BY_DEFAULT).toBe(true);
    expect(app).toMatch(/if \(!__SS_BROWSE__ \|\| SHARED_STUDY_ON_BY_DEFAULT\) \{\s+layersOn\.study = true;/);
    // The map is told the study's state either way (map-shared draws a study it is given unless told off).
    expect(app).toContain('map.setLayer("study", layersOn.study);');
  });
  it("Layers > Flood study turns FEMA off, and the legend follows", () => {
    expect(app).toMatch(/if \(id === "study" && box\.checked && layersOn\.flood\) \{\s+layersOn\.flood = false;\s+map\.setLayer\("flood", false\);/);
  });
  it("draws on the same aerial detail as classic (tiles up to 19), and never hides the lot lines", () => {
    expect(shared).toContain("export const AERIAL_MAX_TILE_ZOOM = TILE_Z_MAX;");
    expect(TILE_Z_MAX).toBe(19);
    expect(shared).not.toMatch(/studyOn\)?\s*&&\s*\(id !== PARCEL_TILES_FILL_ID/);
    expect(shared).not.toContain("!(study !== null && studyOn)");
    expect(shared).toContain('map.setLayoutProperty(id, "visibility", parcelLayerOn(id === PARCEL_TILES_FILL_ID, { parcels: visible.parcels, zoning }) ? "visible" : "none");');
  });
});

describe("the card opens on the lot, in the 2D map", () => {
  it("no host can open it in 3D: hostContext.startView is not read; only the payload's ?view=3d opts in", () => {
    const host = fs.readFileSync(path.join(packageRoot(), "src/card-v2/host.ts"), "utf8");
    const app = fs.readFileSync(path.join(packageRoot(), "src/card-v2/app.ts"), "utf8");
    expect(host).not.toMatch(/c\.startView/);
    expect(app).not.toContain("hostStartIn3d");
    expect(app).toContain("if (next.startIn3d) open3d();");
  });
  it("re-fits to the lot on every resize until the person moves the map, and on a payload that comes late", () => {
    const src = fs.readFileSync(path.join(packageRoot(), "src/card-v2/map-shared.ts"), "utf8");
    expect(src).toMatch(/new ResizeObserver\(\(\) => \{\s+syncGestures\(\);\s+if \(moved\) schedule\(\);\s+else fit\(\);/);
    expect(src).toMatch(/function fit\(\) \{[\s\S]{0,120}map\.resize\(\);/);
    expect(src).toMatch(/setData\(d: MapData\) \{[\s\S]{0,200}fit\(\);/);
  });
});

describe("the builds: browse is in the shared-map page only, and the classic page is unchanged", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "card-browse-"));
  const build = (args: string[]) => {
    const r = spawnSync(process.execPath, ["scripts/card-v2/build.mjs", ...args], { cwd: packageRoot(), encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  };
  build([path.join(tmp, "classic")]);
  build([path.join(tmp, "shared"), "--shared-map"]);
  const classic = fs.readFileSync(path.join(tmp, "classic", "index.html"), "utf8");
  const shared = fs.readFileSync(path.join(tmp, "shared", "index.html"), "utf8");

  it("both pages carry the lot bar's address rule (card.css is shared)", () => {
    for (const page of [classic, shared]) expect(page).toContain("@media (max-width: 519px)");
  });

  it("the shared-map page carries find a lot", () => {
    for (const s of ["open_lot", "smartsite:lot", "smartsite:open", "All lots", "Zoom in to see the lots", "Tap a lot to open it", "ss-browse-hit", "parcel_node_id"]) expect(shared, s).toContain(s);
    expect(shared).not.toContain("__SS_BROWSE__");
  });

  it("the classic page has none of it", () => {
    for (const s of ["open_lot", "smartsite:lot", "smartsite:open", "All lots", "Zoom in to see the lots", "ss-browse-hit", "__SS_BROWSE__", "btn-browse", "m-hint"]) expect(classic, s).not.toContain(s);
  });
});
