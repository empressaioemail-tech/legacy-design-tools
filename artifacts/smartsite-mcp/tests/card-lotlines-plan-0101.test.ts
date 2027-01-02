/**
 * Nick's 01-01 card test in Claude (open_property for 305 Hoffman Rd, Bastrop) and the rulings that followed:
 *
 * 1. Lot lines: whenever "GIS Parcel Boundary" is ticked the neighbours' lot lines are drawn, the flood study on or off
 *    (#1036 hid them under the study and left the box ticked), and the study's picture sits UNDER them. A failed read of
 *    the parcel tile manifest is retried after 30 s, not after ten minutes.
 * 2. The flood study starts on (both maps) when the lot has one on record; a lot with none has no Flood study layer and
 *    nothing is ever run for it.
 * 3. Plan (place a building) is the first button in the lot bar of every open_property card, and the AI is told to name
 *    it in one short line.
 * 4. Street and place names on the shared map: Mapbox satellite-streets through the card's own tile proxy.
 * 5. The parent bridge trusts only smartsite.cloud (exact), and the page's smartsite:open is taken from start-up.
 *
 * Made-up places; no network; no database.
 */
import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BROWSE_HINT_ZOOM_IN, BROWSE_LOTS_FROM_ZOOM, browseHint, PARCEL_LINE_WIDTH, parcelLayerOn, readyMessage, SHARED_STUDY_ON_BY_DEFAULT } from "../src/card-v2/browse.js";
import { TAP_AGAIN, tapAgain } from "../src/card-v2/host.js";
import { HOUSES_ASK_AI, housesBody, planOffered, railPlanButton } from "../src/card-v2/houses.js";
import { packageRoot } from "../src/property-card-v2/resource.js";
import { _clearSharedMapCacheForTests, MANIFEST_RETRY_MS, sharedMapParcelTiles } from "../src/property-card-v2/shared-map.js";
import { OPEN_PROPERTY_PLAN_LINE, PROPERTY_CARD_V2_INSTRUCTIONS } from "../src/property-card-v2/register.js";
import { _clearTileCacheForTests, aerialUpstreamUrl, fetchAerialTile, registerTileProxy, STREETS_UPSTREAM_BASE } from "../src/tile-proxy.js";
import { PLACE_A_BUILDING_LINE, SMARTSITE_INSTRUCTIONS, SMARTSITE_INSTRUCTIONS_ONE_CARD } from "../src/voice.js";

const src = (rel: string) => fs.readFileSync(path.join(packageRoot(), rel), "utf8");
const app = src("src/card-v2/app.ts");
const shared = src("src/card-v2/map-shared.ts");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  _clearSharedMapCacheForTests();
  _clearTileCacheForTests();
});

describe("1. lot lines follow GIS Parcel Boundary, study on or off", () => {
  it("the box alone decides the lines; the land-use fill also needs Zoning", () => {
    expect(parcelLayerOn(false, { parcels: true, zoning: false })).toBe(true);
    expect(parcelLayerOn(false, { parcels: true, zoning: true })).toBe(true);
    expect(parcelLayerOn(false, { parcels: false, zoning: true })).toBe(false);
    expect(parcelLayerOn(true, { parcels: true, zoning: false })).toBe(false);
    expect(parcelLayerOn(true, { parcels: true, zoning: true })).toBe(true);
    // The rule takes no study argument at all: nothing about the flood study can hide the lines.
    expect(parcelLayerOn.length).toBe(2);
  });

  it("the study no longer touches the parcel layers: setStudy and Layers > Flood study redraw only the study", () => {
    expect(shared).not.toContain("!(study !== null && studyOn)");
    const setStudy = /setStudy\(layers: StudyLayers \| null\) \{([\s\S]*?)\n    \},/.exec(shared)![1]!;
    expect(setStudy).toContain("applyStudy();");
    expect(setStudy).not.toContain("applyParcels");
    expect(shared).toMatch(/if \(id === "study"\) \{\s+studyOn = on;\s+applyStudy\(\);/);
  });

  it("the study's picture is a map layer under the lot lines (and over the aerial), at the classic picture's opacity", () => {
    expect(shared).toContain('export const STUDY_LAYER_ID = "ss-study";');
    // Added below the parcel layers; the aerial goes below the study.
    expect(shared).toMatch(/const above = \[BROWSE_HIT_ID, PARCEL_TILES_GLOW_ID\]\.find\(\(id\) => map\.getLayer\(id\)\);[\s\S]{0,200}map\.addLayer\(\{ id: STUDY_LAYER_ID, type: "raster"[\s\S]*?\}, above\);/);
    expect(shared).toMatch(/const below = \[STUDY_LAYER_ID, BROWSE_HIT_ID, PARCEL_TILES_GLOW_ID\]\.find/);
    // No HTML picture over the map in the shared card any more (it covered the lines).
    expect(shared).not.toContain('studyImg.className = "m-study-img"');
    const opacity = /export const STUDY_PICTURE_OPACITY = ([\d.]+);/.exec(shared)![1];
    const css = /\.m-study-img \{[^}]*opacity: ([\d.]+);/.exec(src("src/card-v2/card.css"))![1];
    expect(Number(opacity)).toBe(Number(css));
  });

  it("the Layers box and the map take the same switch: ticking GIS Parcel Boundary sets both the outline and the lines", () => {
    expect(app).toContain('if (id === "lot") map.setLayer("parcels", box.checked);');
    expect(app).toContain('const layersOn = { aerial: true, lot: true, flood: false, zoning: false, study: false };');
    expect(shared).toContain("const visible: Record<LayerId, boolean> = { aerial: true, parcels: true, flood: false };");
  });

  describe("the parcel tile manifest", () => {
    const ok = (url: string) => new Response(JSON.stringify({ url }), { status: 200, headers: { "Content-Type": "application/json" } });
    const ARCHIVE = "https://tiles.test.invalid/parcels.abc.pmtiles";
    const env = { SMARTSITE_CARD_SHARED_MAP: "1" } as NodeJS.ProcessEnv;

    it("a failed first read is tried again after 30 s, not ten minutes", async () => {
      vi.stubEnv("PARCEL_TILES_ORIGIN", "https://tiles.test.invalid");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
      const f = vi.fn(async () => new Response("", { status: 503 }));
      expect(await sharedMapParcelTiles(env, f as unknown as typeof fetch)).toBeNull();
      expect(await sharedMapParcelTiles(env, f as unknown as typeof fetch)).toBeNull();
      expect(f).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + MANIFEST_RETRY_MS + 1);
      f.mockImplementation(async () => ok(ARCHIVE));
      expect(await sharedMapParcelTiles(env, f as unknown as typeof fetch)).toBe(ARCHIVE);
      expect(MANIFEST_RETRY_MS).toBeLessThanOrEqual(30_000);
    });

    it("a failed read after a good one keeps sending the last good archive", async () => {
      vi.stubEnv("PARCEL_TILES_ORIGIN", "https://tiles.test.invalid");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
      const f = vi.fn(async () => ok(ARCHIVE));
      expect(await sharedMapParcelTiles(env, f as unknown as typeof fetch)).toBe(ARCHIVE);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      f.mockImplementation(async () => {
        throw new Error("timeout");
      });
      expect(await sharedMapParcelTiles(env, f as unknown as typeof fetch)).toBe(ARCHIVE);
    });
  });
});

describe("2. the flood study starts on, and only a study on record is drawn", () => {
  it("one constant, on; classic turns it on the same way", () => {
    expect(SHARED_STUDY_ON_BY_DEFAULT).toBe(true);
    expect(app).toMatch(/if \(!__SS_BROWSE__ \|\| SHARED_STUDY_ON_BY_DEFAULT\) \{\s+layersOn\.study = true;\s+layersOn\.flood = false;/);
    expect(src("src/card-v2/map.ts")).toContain("let studyOn = true;");
  });

  it("a lot with no study: no drawing is fetched, no layer box, and the card never runs one by itself", () => {
    // Drawn only from a READY study, with flood_map (a read). run_study is sent only from the person's Continue.
    expect(app).toContain('if (!model || studyMapAsked || studyMap || model.studies.flood.state !== "ready") return;');
    const load = /function maybeLoadStudyMap\(\) \{([\s\S]*?)\n\}/.exec(app)![1]!;
    expect(load).toContain('call("flood_map"');
    expect(load).not.toContain("run_study");
    expect(app).toContain('${studyMap ? check("study", "Flood study") : ""}');
    expect(app.match(/call\("run_study"/g)?.length).toBe(1);
    expect(app).toMatch(/async function runStudy\(kind: StudyKind\)/);
  });
});

describe("3. Plan (place a building) in the open_property card's lot bar", () => {
  const chat = { channel: "chat" as const, hostPage: false, link: null, account: { signedIn: true, canRun: true, creditsUrl: null }, parcel: { center: [1, 2] } };

  it("offered in an AI chat, the signed-in web card and Smart Site's public parcel page; never a share link or envelope", () => {
    expect(planOffered(chat)).toBe(true);
    expect(planOffered({ ...chat, channel: "web" })).toBe(true);
    expect(planOffered({ ...chat, channel: "public", hostPage: true, account: { signedIn: false, canRun: false, creditsUrl: "https://smartsite.cloud/sign-in" } })).toBe(true);
    expect(planOffered({ ...chat, channel: "public", hostPage: true, link: { pdf: {}, buildUrl: "https://smartsite.cloud/x" } })).toBe(false);
    expect(planOffered({ ...chat, channel: "public" })).toBe(false);
    expect(planOffered({ ...chat, channel: "envelope" })).toBe(false);
    expect(planOffered({ ...chat, parcel: { center: null } })).toBe(false);
  });

  it("the same button as the place_my_plan card's: first in the row, labelled Plan; it opens the house list, or the plan", () => {
    const none = railPlanButton(false, true, null, "<svg/>");
    expect(none).toContain('data-act="houses"');
    expect(none).toContain('class="pe-btn v2-rail-slot"');
    expect(none).toContain("<span>Plan</span>");
    expect(railPlanButton(true, true, "plan", "<svg/>")).toContain('data-act="plan" aria-pressed="true"');
    expect(railPlanButton(true, false, null, "<svg/>")).toContain('data-act="plan"');
    expect(railPlanButton(false, false, null, "<svg/>")).toBe("");
    expect(app).toMatch(/role="group" aria-label="Reports">\$\{railPlanButton\(m\.plan !== null, planOffered\(m\), sheet, PLAN_ICON\)\}\$\{slot\("siteplan", "Site plan"\)\}/);
  });

  it("tapping it again closes the list; a pick calls place_my_plan through the host, signed out asks to sign in", () => {
    expect(app).toMatch(/case "houses":\s+if \(sheet === "houses"\) closeSheet\(\);\s+else openHouses\(\);/);
    expect(app).toContain('host.callTool("place_my_plan", houseArgs(model!.parcel.id, house))');
    expect(app).toContain("if (model!.hostPage) return host.openLink(model!.account.creditsUrl, true);");
  });

  it("in an AI chat the list also says a size can be asked for; plain words, no price, never 'agent'", () => {
    expect(housesBody(null, null, "", true)).toContain(HOUSES_ASK_AI);
    expect(housesBody(null, null)).not.toContain(HOUSES_ASK_AI);
    expect(app).toContain('m.channel === "chat" && !hostNoAi);');
    for (const text of [housesBody(null, null, "", true), railPlanButton(false, true, null, ""), HOUSES_ASK_AI]) {
      expect(text).not.toMatch(/\$\s?\d|\bagent\b|credit/i);
    }
  });

  it("the AI is told about it in one short line on a buildable lot, and it never becomes an offer of a paid read", () => {
    expect(SMARTSITE_INSTRUCTIONS_ONE_CARD).toContain(PLACE_A_BUILDING_LINE);
    expect(SMARTSITE_INSTRUCTIONS).not.toContain(PLACE_A_BUILDING_LINE);
    expect(PROPERTY_CARD_V2_INSTRUCTIONS).toContain(OPEN_PROPERTY_PLAN_LINE);
    expect(src("src/property-card-v2/register.ts")).toMatch(/ask which one and call again with its parcel id\. " \+\s+`\$\{OPEN_PROPERTY_PLAN_LINE\}`/);
    for (const line of [PLACE_A_BUILDING_LINE, OPEN_PROPERTY_PLAN_LINE]) {
      expect(line).toContain("place_my_plan");
      expect(line).toMatch(/one short line/);
      expect(line).toMatch(/[Nn]ever offer/);
      expect(line).not.toMatch(/\$\s?\d|\bagent\b/i);
    }
    // The existing rule stands.
    expect(SMARTSITE_INSTRUCTIONS_ONE_CARD).toContain("Never end a reply by offering, suggesting or asking about the full read");
  });
});

describe("4. street and place names on the shared map (Mapbox only)", () => {
  const proxy = () => {
    const a = express();
    registerTileProxy(a);
    return a;
  };
  const jpeg = () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200 });

  it("the upstream: satellite-streets on the shared map, bare satellite off; Mapbox's own host, the token never in the page", () => {
    expect(STREETS_UPSTREAM_BASE).toBe("https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/tiles/256");
    expect(aerialUpstreamUrl("17/1/2", "pk.t", true)).toBe("https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/tiles/256/17/1/2?access_token=pk.t");
    expect(aerialUpstreamUrl("17/1/2", "pk.t", false)).toBe("https://api.mapbox.com/v4/mapbox.satellite/17/1/2.jpg90?access_token=pk.t");
    expect(src("src/tile-proxy.ts")).not.toMatch(/carto|openstreetmap\.org|arcgis|esri/i);
  });

  it("flag off: the card's route still asks for bare satellite (classic unchanged)", async () => {
    vi.stubEnv("MAPBOX_SERVER_TOKEN", "pk.server-test");
    const up = vi.fn(async () => jpeg());
    vi.stubGlobal("fetch", up);
    const res = await request(proxy()).get("/tiles/aerial/16/15100/27000.jpg");
    expect(res.status).toBe(200);
    expect(String(up.mock.calls[0]![0])).toMatch(/^https:\/\/api\.mapbox\.com\/v4\/mapbox\.satellite\/16\/15100\/27000\.jpg90\?/);
  });

  it("flag on: the 3D ground stays bare satellite, and the named tiles are cached apart from it", async () => {
    vi.stubEnv("SMARTSITE_CARD_SHARED_MAP", "1");
    vi.stubEnv("MAPBOX_SERVER_TOKEN", "pk.server-test");
    const up = vi.fn(async () => jpeg());
    vi.stubGlobal("fetch", up);
    expect((await request(proxy()).get("/tiles/aerial/16/15100/27000.jpg")).status).toBe(200);
    expect(await fetchAerialTile(16, 15100, 27000)).not.toBeNull();
    expect(up).toHaveBeenCalledTimes(2);
    expect(String(up.mock.calls[0]![0])).toContain("/satellite-streets-v12/tiles/256/16/15100/27000?");
    expect(String(up.mock.calls[1]![0])).toContain("/v4/mapbox.satellite/16/15100/27000.jpg90?");
  });

  it("the names are in the aerial picture, so they sit under the lot lines and the flood study", () => {
    expect(shared).toMatch(/const below = \[STUDY_LAYER_ID, BROWSE_HIT_ID, PARCEL_TILES_GLOW_ID\]/);
  });
});

describe("5. the find-a-lot page's smartsite:open, from start-up", () => {
  it("the card says smartsite:ready", () => {
    expect(readyMessage()).toEqual({ type: "smartsite:ready" });
  });

  it("the listener is on from start-up (not from the first payload), a lot named early waits for the map, and ready is posted", () => {
    const iife = app.slice(app.indexOf("const browse = __SS_BROWSE__"));
    const startUp = iife.slice(0, iife.indexOf("function browseSetUp"));
    expect(startUp).toContain('window.addEventListener("message"');
    expect(startUp).toMatch(/if \(mapReady\) void openLot\(id\);\s+else queuedOpen = id;/);
    expect(startUp).toContain("window.parent.postMessage(readyMessage(), target);");
    expect(startUp).toContain("originAllowed(e.origin, (browseInfo ?? startInfo).origins)");
    const setUp = /function browseSetUp\([\s\S]*?\n      \}\n/.exec(iife)![0];
    expect(setUp).not.toContain('addEventListener("message"');
    expect(setUp).toMatch(/mapReady = true;\s+const id = queuedOpen;\s+queuedOpen = null;\s+if \(id\) void openLot\(id\);/);
  });
});

describe("6. calls a tap makes keep the tap (Smart Site's page asks for user activation)", () => {
  const host = src("src/card-v2/host.ts");
  const list = src("src/card-v2/list.ts");

  it("once ready, callTool sends in the same task: no await, no timer before the message", () => {
    const body = /callTool\(name: string, args: Record<string, unknown>\): Promise<unknown> \{([\s\S]*?)\n    \},/.exec(host)![1]!;
    expect(body).toContain("if (isReady) return send(name, args);");
    expect(body).not.toMatch(/await|setTimeout/);
    const send = /const send = \(name: string, args: Record<string, unknown>\): Promise<unknown> => \{([\s\S]*?)\n  \};/.exec(host)![1]!;
    expect(send).not.toMatch(/await|setTimeout/);
  });

  it("each gated call is made straight from its tap handler, with nothing awaited first", () => {
    for (const [fn, call] of [
      ["async function placeHouse(i: number) {", 'await host.callTool("place_my_plan"'],
      ["async function runStudy(kind: StudyKind) {", 'await call("run_study"'],
      ["async function readDetails() {", 'await call("property_details")'],
      ["async function keepPlan() {", 'await call("keep_plan"'],
    ] as const) {
      const start = app.indexOf(fn);
      const upTo = app.slice(start, app.indexOf(call, start));
      expect(upTo, fn).not.toMatch(/await |setTimeout|requestAnimationFrame/);
    }
    const ask = list.slice(list.indexOf("async function ask("), list.indexOf("await deps.call(name, args)"));
    expect(ask).not.toMatch(/await |setTimeout/);
  });

  it("the page's 'tap again' answer is shown on the card as it is", () => {
    expect(TAP_AGAIN).toBe("Tap the button again to do that.");
    expect(tapAgain(new Error("Tap the button again to do that."))).toBe(TAP_AGAIN);
    expect(tapAgain(new Error("The page could not do that."))).toBeNull();
    expect(tapAgain("Tap the button again to do that.")).toBeNull();
    expect(app).toContain("note = tapAgain(err) ?? note;");
    expect(app).toContain('detailsError = tapAgain(err) ?? "The full record could not be read just now.";');
    expect(app).toContain("planNote = tapAgain(err) ?? (hostNoAi");
    expect(app).toMatch(/const again = tapAgain\(err\);\s+if \(again\) \{\s+model!\.studies\[kind\]\.state = before === "failed" \? "not_started" : before;\s+studyTapNote\[kind\] = again;/);
    expect(list).toContain("failed = tapAgain(err) ??");
  });
});

describe("7. a clean map zoomed out: neighbours' lines from zoom 14, thin to 16, the open lot always outlined", () => {
  it("lines start at 14 and the hint says zoom in below it", () => {
    expect(BROWSE_LOTS_FROM_ZOOM).toBe(14);
    expect(browseHint(12)).toBe(BROWSE_HINT_ZOOM_IN);
    expect(browseHint(13.9)).toBe(BROWSE_HINT_ZOOM_IN);
    expect(shared).toContain("map.setLayerZoomRange(id, BROWSE_LOTS_FROM_ZOOM, 24)");
  });

  it("the line is 1 px or thinner up to zoom 16", () => {
    const [kind, , , ...stops] = PARCEL_LINE_WIDTH as [string, unknown, unknown, ...number[]];
    expect(kind).toBe("interpolate");
    for (let i = 0; i < stops.length; i += 2) if (stops[i]! <= 16) expect(stops[i + 1]!).toBeLessThanOrEqual(1);
    expect(stops[0]).toBe(BROWSE_LOTS_FROM_ZOOM);
    expect(shared).toContain('map.setPaintProperty(PARCEL_TILES_LINE_ID, "line-width", PARCEL_LINE_WIDTH as never);');
  });

  it("the open lot's outline is the card's own drawing, with no zoom limit", () => {
    const drawLot = /function drawLot\(\) \{([\s\S]*?)\n  \}/.exec(shared)![1]!;
    expect(drawLot).toContain('line.setAttribute("d", lot ? d : "");');
    expect(drawLot).not.toMatch(/getZoom\(\)\s*[<>]/);
  });
});
