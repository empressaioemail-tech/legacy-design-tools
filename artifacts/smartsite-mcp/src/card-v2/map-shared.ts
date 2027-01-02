/**
 * Card v2: the SHARED map, a TEST behind SMARTSITE_CARD_SHARED_MAP (the v2test app only).
 *
 * The same contract as map.ts (createMap, setData, fit, setPlan, setStudy, setLayer), so app.ts is not changed: the
 * shared-map build resolves app.ts's "./map.js" to this file (scripts/card-v2/build.mjs). The ground is MapLibre, the
 * engine of the web app's map (@empressaio/smartsite-map), so it zooms from the whole world to 20 and draws the lot
 * lines from the web app's parcel tiles with the package's own addParcelTiles paint. Everything the card draws itself
 * (the lot outline, zoning fill, FEMA areas, the flood study's lines, the plan and its drag and turn handles) is the same
 * SVG and HTML as map.ts, placed with MapLibre's projection, so it looks the same as today. The flood study's depth
 * picture is the one exception: it is a MapLibre layer (STUDY_LAYER_ID) between the aerial and the lot lines, so the
 * neighbours' lot lines stay on top of the water (an HTML picture over the map covered them).
 *
 * Requests: the aerial tiles through Smart Site's own tile proxy and the parcel PMTiles archive. No style, glyph,
 * sprite or basemap host: the style is built here, with no Carto, OSM, Esri or Mapbox style in it.
 */
import { addParcelTiles, CONTEXT_PARCEL_LINE, PARCEL_TILES_FILL_ID, PARCEL_TILES_GLOW_ID, PARCEL_TILES_LINE_ID, PARCEL_TILES_SELECT_CASING_ID, PARCEL_TILES_SOURCE_ID } from "@empressaio/smartsite-map";
import maplibregl from "maplibre-gl";
import maplibreCss from "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";

import { BROWSE_CSS, BROWSE_LOTS_FROM_ZOOM, browseHint, featureParcelId, gestureMode, PARCEL_LINE_WIDTH, parcelLayerOn } from "./browse.js";
import { isRasterTemplate, outlineRings, TILE_Z_MAX } from "./geo.js";
import type { LayerId, MapData, PlanDrag, PlanLayer, StudyLayers } from "./map.js";
import { studySvg } from "./study-paint.js";
import { installMainThreadWorker } from "./maplibre-main-thread.js";

export type { LayerId, MapData, PlanDrag, PlanLayer, StudyLayers };

/** The web app's parcel layer identity (hauska-map sharedMapDefaults / config.ts). */
const PARCEL_SOURCE_LAYER = "parcels";
const PARCEL_PROMOTE_ID = "parcel_node_id";
const PARCEL_LAYERS = [PARCEL_TILES_GLOW_ID, PARCEL_TILES_SELECT_CASING_ID, PARCEL_TILES_FILL_ID, PARCEL_TILES_LINE_ID];
/** Browse mode's tap target: every lot, filled but never painted (opacity 0 still answers queryRenderedFeatures). */
const BROWSE_HIT_ID = "ss-browse-hit";
/** The flood study's depth picture: a canvas source drawn under the lot lines, at the classic picture's opacity (.88). */
export const STUDY_LAYER_ID = "ss-study";
export const STUDY_PICTURE_OPACITY = 0.88;

/** MapLibre zoom (512 px tiles): 20 is the old map's 21 on 256 px tiles; the aerial proxy serves 0 to 20. */
export const SHARED_MAP_MAX_ZOOM = 20;
/**
 * The deepest aerial tiles asked for: the old map's (TILE_Z_MAX, 19). Past it the imagery is stretched, as the old map
 * does. At 20 the proxy's tiles are softer than 19 stretched, and the flood study sat on a blurrier picture than in the
 * old map.
 */
export const AERIAL_MAX_TILE_ZOOM = TILE_Z_MAX;
/** The old map fitted a lot at up to 19.5 on 256 px tiles. */
const FIT_MAX_ZOOM = 18.5;

const SHARED_CSS = `
.m-gl { position: absolute; inset: 0; z-index: 0; }
.m-gl .maplibregl-canvas { outline: none; }
.m-gl .maplibregl-cooperative-gesture-screen { display: none !important; }
`;

let setUp = false;
function setUpOnce(): void {
  if (setUp) return;
  setUp = true;
  installMainThreadWorker();
  // One worker is enough for one card, and each main-thread worker is a copy of the worker code.
  maplibregl.setWorkerCount(1);
  maplibregl.addProtocol("pmtiles", new Protocol().tile);
  const style = document.createElement("style");
  style.textContent = maplibreCss + SHARED_CSS + BROWSE_CSS;
  document.head.appendChild(style);
}

export function createMap(
  el: HTMLElement,
  opts: {
    fullscreen: () => boolean;
    covered: () => number;
    onMoved?: (moved: boolean) => void;
    onPlanDrag?: (d: PlanDrag) => void;
    onPlanDrop?: () => void;
    onPlanKey?: (key: string, big: boolean) => void;
  },
) {
  setUpOnce();
  el.dataset.map = "shared";
  const glEl = document.createElement("div");
  glEl.className = "m-gl";
  el.appendChild(glEl);

  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "m-lot");
  const fill = document.createElementNS(NS, "path");
  fill.setAttribute("class", "m-zoning");
  const line = document.createElementNS(NS, "path");
  line.setAttribute("class", "m-outline");
  svg.append(fill, line);
  const fsvg = document.createElementNS(NS, "svg");
  fsvg.setAttribute("class", "m-floodv");
  const floodPaths: Record<string, SVGPathElement> = {};
  for (const kind of ["moderate", "high", "floodway"]) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("class", "m-fz m-fz--" + kind);
    fsvg.appendChild(p);
    floodPaths[kind] = p;
  }
  // The depth picture is decoded here (img-src data: is in every host's CSP; a fetch of a data: URL is not) and drawn
  // into a canvas that MapLibre paints as a layer under the lot lines.
  const studyImg = new Image();
  const studyCanvas = document.createElement("canvas");
  let studyPictureReady = false;
  studyImg.onload = () => {
    studyCanvas.width = studyImg.naturalWidth;
    studyCanvas.height = studyImg.naturalHeight;
    studyCanvas.getContext("2d")?.drawImage(studyImg, 0, 0);
    studyPictureReady = true;
    applyStudy();
  };
  const ssvg = document.createElementNS(NS, "svg");
  ssvg.setAttribute("class", "m-study");
  // The overlays never take a pointer: MapLibre under them gets every gesture except on the plan's grab box and knob.
  for (const o of [fsvg, ssvg, svg]) (o as SVGElement).style.pointerEvents = "none";
  el.append(fsvg, ssvg, svg);

  const psvg = document.createElementNS(NS, "svg");
  psvg.setAttribute("class", "m-plan");
  const planPath = (cls: string) => {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("class", cls);
    psvg.appendChild(p);
    return p;
  };
  const areaPath = planPath("m-area");
  const bldPath = planPath("m-bld");
  const housePath = planPath("m-house");
  const stem = planPath("m-stem");
  const marksG = document.createElementNS(NS, "g");
  marksG.setAttribute("class", "m-marks");
  psvg.appendChild(marksG);
  const grab = document.createElement("div");
  grab.className = "m-grab";
  grab.tabIndex = 0;
  grab.setAttribute("role", "button");
  grab.setAttribute("aria-label", "Your plan. Drag to move it; arrow keys move it one foot, R turns it.");
  const knob = document.createElement("button");
  knob.type = "button";
  knob.className = "m-knob";
  knob.setAttribute("aria-label", "Turn the plan");
  knob.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/></svg>`;
  grab.hidden = knob.hidden = true;
  // Browse mode's line under the controls ("Zoom in to see the lots" / "Tap a lot to open it").
  const hint = document.createElement("div");
  hint.className = "m-hint";
  hint.setAttribute("role", "status");
  hint.hidden = true;
  el.append(psvg, grab, knob, hint);
  grab.addEventListener("keydown", (e) => {
    if (!/^(Arrow(Up|Down|Left|Right)|r|R)$/.test(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    opts.onPlanKey?.(e.key, e.shiftKey);
  });

  let plan: PlanLayer | null = null;
  let study: StudyLayers | null = null;
  let studyOn = true;
  let data: MapData | null = null;
  let moved = false;
  const visible: Record<LayerId, boolean> = { aerial: true, parcels: true, flood: false };
  let zoning = false;
  let lot = true;
  let styleLoaded = false;
  let parcelsUrl: string | null = null;
  let landUseLine: unknown = null;
  /** The tiles in use: the lot's (setData) or, with no lot open, the browse page's. */
  let tiles: MapData["tiles"] | null = null;
  /** Browse mode (GET /card/browse): no lot open, a tap on a lot names it. */
  let browsing = false;
  let onPick: ((parcelId: string) => void) | null = null;
  /** A line of its own in place of the zoom hint ("Opening the lot…"), until the view moves or a lot opens. */
  let say: string | null = null;

  const map = new maplibregl.Map({
    container: glEl,
    style: { version: 8, sources: {}, layers: [] },
    center: [-99.3, 31.3],
    zoom: 5,
    minZoom: 0,
    maxZoom: SHARED_MAP_MAX_ZOOM,
    maxPitch: 0,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: false,
    // In the chat one finger scrolls the page and a wheel scrolls the chat; two fingers, a mouse drag or ctrl+wheel move
    // the map. Full screen turns this off (syncGestures).
    cooperativeGestures: true,
    renderWorldCopies: false,
    fadeDuration: 0,
    trackResize: true,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  (el as HTMLElement & { __ssMap?: unknown }).__ssMap = map;

  // ?gestures=page (the card is the page's main viewer): inline gestures are full screen's. Read once from the card page's
  // own payload (card-host/page.ts); a chat host has no __ssCardHost and keeps the chat's rule.
  const pageGestures = gestureMode((window as unknown as { __ssCardHost?: { initialResult?: { structuredContent?: unknown } } }).__ssCardHost?.initialResult?.structuredContent) === "page";
  el.dataset.gestures = pageGestures ? "page" : "chat";
  function syncGestures() {
    const full = pageGestures || opts.fullscreen();
    if (full === !map.cooperativeGestures.isEnabled()) return;
    if (full) map.cooperativeGestures.disable();
    else map.cooperativeGestures.enable();
  }
  // Display mode can change between gestures; read it before MapLibre sees the gesture.
  for (const type of ["pointerdown", "touchstart", "wheel", "mousedown"] as const) el.addEventListener(type, syncGestures, { capture: true, passive: true });
  syncGestures();

  function applyBase() {
    if (!styleLoaded || !tiles) return;
    const template = tiles.aerial;
    if (map.getLayer("ss-aerial")) map.removeLayer("ss-aerial");
    if (map.getSource("ss-aerial")) map.removeSource("ss-aerial");
    if (isRasterTemplate(template)) {
      map.addSource("ss-aerial", { type: "raster", tiles: [template], tileSize: 256, minzoom: 0, maxzoom: AERIAL_MAX_TILE_ZOOM });
      // Under everything: the study's picture, then the lot lines, go over it.
      const below = [STUDY_LAYER_ID, BROWSE_HIT_ID, PARCEL_TILES_GLOW_ID].find((id) => map.getLayer(id));
      map.addLayer({ id: "ss-aerial", type: "raster", source: "ss-aerial", layout: { visibility: visible.aerial ? "visible" : "none" } }, below);
    }
    const nextParcels = typeof tiles.parcels === "string" && /\.pmtiles(\?|$)/i.test(tiles.parcels) ? tiles.parcels : null;
    if (nextParcels && nextParcels !== parcelsUrl) {
      parcelsUrl = nextParcels;
      addParcelTiles(map, { url: nextParcels, sourceLayer: PARCEL_SOURCE_LAYER, promoteId: PARCEL_PROMOTE_ID });
      // Neighbours' lot lines from zoom 14 (BROWSE_LOTS_FROM_ZOOM): below it a town's lots are a solid grey mass over the
      // streets (and under 10 the archive holds only coarse coverage shapes). The open lot's own outline is the card's SVG
      // and shows at every zoom. The lines stay 1 px or thinner up to zoom 16.
      for (const id of PARCEL_LAYERS) if (map.getLayer(id)) map.setLayerZoomRange(id, BROWSE_LOTS_FROM_ZOOM, 24);
      if (map.getLayer(PARCEL_TILES_LINE_ID)) map.setPaintProperty(PARCEL_TILES_LINE_ID, "line-width", PARCEL_LINE_WIDTH as never);
      landUseLine = map.getLayer(PARCEL_TILES_LINE_ID) ? map.getPaintProperty(PARCEL_TILES_LINE_ID, "line-color") : null;
      if (!map.getLayer(BROWSE_HIT_ID)) {
        map.addLayer({ id: BROWSE_HIT_ID, type: "fill", source: PARCEL_TILES_SOURCE_ID, "source-layer": PARCEL_SOURCE_LAYER, minzoom: BROWSE_LOTS_FROM_ZOOM, paint: { "fill-color": "#000000", "fill-opacity": 0 }, layout: { visibility: "none" } }, PARCEL_TILES_GLOW_ID);
      }
    }
    applyParcels();
    applyStudy();
  }
  /**
   * The study's depth picture as a MapLibre layer: added (or moved) under the lot lines, shown when a study with a
   * picture is given and Layers > Flood study is on.
   */
  function applyStudy() {
    if (!styleLoaded) return;
    const g = study?.gradient ?? null;
    if (!g || !studyPictureReady) {
      if (map.getLayer(STUDY_LAYER_ID)) map.setLayoutProperty(STUDY_LAYER_ID, "visibility", "none");
      return;
    }
    const [west, south, east, north] = g.bbox;
    const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [[west, north], [east, north], [east, south], [west, south]];
    const src = map.getSource(STUDY_LAYER_ID) as (maplibregl.CanvasSource & { setCoordinates(c: typeof coordinates): void }) | undefined;
    if (src) {
      src.setCoordinates(coordinates);
      // A new picture in the same canvas: MapLibre re-reads a non-animated canvas only when told.
      (src as unknown as { play(): void; pause(): void }).play();
      (src as unknown as { play(): void; pause(): void }).pause();
    } else map.addSource(STUDY_LAYER_ID, { type: "canvas", canvas: studyCanvas, coordinates, animate: false });
    const above = [BROWSE_HIT_ID, PARCEL_TILES_GLOW_ID].find((id) => map.getLayer(id));
    if (!map.getLayer(STUDY_LAYER_ID)) {
      map.addLayer({ id: STUDY_LAYER_ID, type: "raster", source: STUDY_LAYER_ID, paint: { "raster-opacity": STUDY_PICTURE_OPACITY, "raster-fade-duration": 0, "raster-resampling": "linear" } }, above);
    } else if (above) map.moveLayer(STUDY_LAYER_ID, above);
    map.setLayoutProperty(STUDY_LAYER_ID, "visibility", studyOn ? "visible" : "none");
  }
  /**
   * "GIS Parcel Boundary" shows or hides the lot lines. "Zoning / land use" also shows the package's land-use fill and
   * stroke colours on every lot (the web app's zoning toggle); off, the fill is hidden and the lines are the package's
   * neutral parcel line. (The package's own setParcelTilesToggles does this but is not exported.)
   */
  function applyParcels() {
    if (!styleLoaded) return;
    for (const id of PARCEL_LAYERS) {
      if (!map.getLayer(id)) continue;
      map.setLayoutProperty(id, "visibility", parcelLayerOn(id === PARCEL_TILES_FILL_ID, { parcels: visible.parcels, zoning }) ? "visible" : "none");
    }
    if (map.getLayer(PARCEL_TILES_LINE_ID) && landUseLine !== null) {
      map.setPaintProperty(PARCEL_TILES_LINE_ID, "line-color", zoning ? landUseLine : CONTEXT_PARCEL_LINE);
    }
    if (map.getLayer("ss-aerial")) map.setLayoutProperty("ss-aerial", "visibility", visible.aerial ? "visible" : "none");
    if (map.getLayer(BROWSE_HIT_ID)) map.setLayoutProperty(BROWSE_HIT_ID, "visibility", onPick ? "visible" : "none");
  }
  map.on("load", () => {
    styleLoaded = true;
    applyBase();
    schedule();
  });

  const size = () => ({ w: el.clientWidth, h: el.clientHeight });
  const px = (lon: number, lat: number): [number, number] => {
    const p = map.project([lon, lat]);
    return [p.x, p.y];
  };
  const ringPath = (geo: unknown) =>
    outlineRings(geo)
      .map((ring) => "M" + ring.map(([lon, lat]) => px(lon!, lat!).map((n) => n.toFixed(1)).join(",")).join("L") + "Z")
      .join("");

  /** No lot open: nothing of a lot's is drawn over the map. */
  function clearOverlays() {
    for (const p of [fill, line, ...Object.values(floodPaths), areaPath, bldPath, housePath, stem]) p.setAttribute("d", "");
    ssvg.innerHTML = "";
    marksG.replaceChildren();
    grab.hidden = knob.hidden = true;
  }
  function drawHint() {
    hint.hidden = !browsing;
    if (browsing) hint.textContent = say ?? browseHint(map.getZoom());
  }

  function drawLot() {
    if (!data) return;
    const d = ringPath(data.outline);
    fill.setAttribute("d", zoning ? d : "");
    line.setAttribute("d", lot ? d : "");
    const on = study !== null && studyOn;
    // The picture is the GL layer (applyStudy); only the study's lines are drawn here.
    ssvg.innerHTML = on ? studySvg(study!, px, map.getZoom()) : "";
    for (const kind of Object.keys(floodPaths)) {
      floodPaths[kind]!.setAttribute("d", visible.flood ? (data.floodAreas ?? []).filter((a) => a.kind === kind).map((a) => ringPath(a.geometry)).join("") : "");
    }
  }

  function drawPlan() {
    grab.hidden = knob.hidden = !plan;
    if (!plan || !data) {
      for (const p of [areaPath, bldPath, housePath, stem]) p.setAttribute("d", "");
      marksG.replaceChildren();
      return;
    }
    const at = ([lon, lat]: [number, number]) => px(lon, lat);
    const shape = (r: [number, number][]) => "M" + r.map((q) => at(q).map((n) => n.toFixed(1)).join(",")).join("L") + "Z";
    areaPath.setAttribute("d", shape(plan.area));
    bldPath.setAttribute("d", plan.buildings.map(shape).join(""));
    housePath.setAttribute("d", plan.parts.map(shape).join(""));
    psvg.classList.toggle("is-bad", !plan.fits);
    marksG.replaceChildren(
      ...(plan.marks ?? []).map((m) => {
        const [x, y] = at(m.at);
        const g = document.createElementNS(NS, "g");
        g.setAttribute("transform", `translate(${x.toFixed(1)},${y.toFixed(1)})`);
        const dot = document.createElementNS(NS, "circle");
        dot.setAttribute("r", "10");
        const label = document.createElementNS(NS, "text");
        label.textContent = String(m.n);
        g.append(dot, label);
        return g;
      }),
    );
    const pts = plan.parts.flat().map(at);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const gw = Math.max(48, Math.max(...xs) - Math.min(...xs));
    const gh = Math.max(48, Math.max(...ys) - Math.min(...ys));
    grab.style.left = `${(Math.min(...xs) + Math.max(...xs) - gw) / 2}px`;
    grab.style.top = `${(Math.min(...ys) + Math.max(...ys) - gh) / 2}px`;
    grab.style.width = `${gw}px`;
    grab.style.height = `${gh}px`;
    const centre = at(plan.centre);
    const edge = at(plan.handle);
    const len = Math.hypot(edge[0] - centre[0], edge[1] - centre[1]) || 1;
    const out = Math.max(len + 30, Math.hypot(gw, gh) / 2 + 22);
    const kx = centre[0] + ((edge[0] - centre[0]) / len) * out;
    const ky = centre[1] + ((edge[1] - centre[1]) / len) * out;
    stem.setAttribute("d", `M${edge[0].toFixed(1)},${edge[1].toFixed(1)}L${kx.toFixed(1)},${ky.toFixed(1)}`);
    knob.style.left = `${kx}px`;
    knob.style.top = `${ky}px`;
  }

  let told: boolean | null = null;
  let frame = 0;
  function draw() {
    frame = 0;
    if (told !== moved) {
      told = moved;
      opts.onMoved?.(moved);
    }
    if (!data || !el.clientWidth) return;
    drawLot();
    drawPlan();
    el.dataset.zoom = map.getZoom().toFixed(2);
    const c = map.getCenter();
    el.dataset.centre = c.lng.toFixed(7) + "," + c.lat.toFixed(7);
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  // Overlays follow the map in the same frame it draws, so they never lag a pan or a zoom.
  map.on("move", () => draw());
  map.on("resize", () => draw());
  map.on("movestart", (e) => {
    if ((e as { originalEvent?: unknown }).originalEvent) {
      moved = true;
      if (browsing && say) say = null;
    }
  });
  map.on("zoom", () => drawHint());
  // Browse: a tap (MapLibre's click never fires at the end of a drag) on a lot opens it, also with a lot open (the card
  // switches straight to the tapped lot). Set only by browse(), so a card not opened from /card/browse never picks.
  map.on("click", (e) => {
    if (!onPick || !map.getLayer(BROWSE_HIT_ID)) return;
    const hit = map.queryRenderedFeatures(e.point, { layers: [BROWSE_HIT_ID] });
    const id = featureParcelId(hit[0] as { id?: unknown; properties?: Record<string, unknown> } | undefined);
    if (id) onPick(id);
  });
  // A pointer over a lot says it can be tapped.
  map.on("mousemove", (e) => {
    const over = !!onPick && !!map.getLayer(BROWSE_HIT_ID) && map.queryRenderedFeatures(e.point, { layers: [BROWSE_HIT_ID] }).length > 0;
    const want = over ? "pointer" : "";
    if (map.getCanvas().style.cursor !== want) map.getCanvas().style.cursor = want;
  });

  function fit() {
    if (!data) return;
    const { w, h } = size();
    if (!w) return;
    map.resize();
    const covered = opts.covered();
    const open = Math.max(80, h - covered);
    const pad = Math.min(56, open * 0.14);
    const [west, south, east, north] = data.bbox;
    map.fitBounds(
      [[west, south], [east, north]],
      { padding: { top: pad, left: pad, right: pad, bottom: Math.min(h - 40, pad + covered) }, maxZoom: FIT_MAX_ZOOM, animate: false },
    );
    moved = false;
    schedule();
  }

  /* The plan's grab box and knob: a drag there moves or turns the plan, never the map or the chat. */
  const at = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    const ll = map.unproject([e.clientX - r.left, e.clientY - r.top]);
    return [ll.lng, ll.lat] as [number, number];
  };
  let dragging: { id: number; kind: "move" | "turn"; last: [number, number]; moved: boolean } | null = null;
  const handles: [HTMLElement, "move" | "turn"][] = [[grab, "move"], [knob, "turn"]];
  for (const [target, kind] of handles) {
    target.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = { id: e.pointerId, kind, last: at(e), moved: false };
      try { target.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    });
    target.addEventListener("pointermove", (e) => {
      if (!dragging || dragging.id !== e.pointerId) return;
      e.stopPropagation();
      const to = at(e);
      opts.onPlanDrag?.(dragging.kind === "turn" ? { kind: "turn", to } : { kind: "move", from: dragging.last, to });
      dragging.last = to;
      dragging.moved = true;
    });
    const drop = (e: PointerEvent) => {
      if (!dragging || dragging.id !== e.pointerId) return;
      const was = dragging.moved;
      dragging = null;
      if (was) opts.onPlanDrop?.();
    };
    target.addEventListener("pointerup", drop);
    target.addEventListener("pointercancel", drop);
    // MapLibre listens for mouse and touch too: none of the handle's own presses reach it.
    for (const type of ["mousedown", "touchstart", "wheel", "dblclick"] as const) target.addEventListener(type, (e) => e.stopPropagation());
  }

  if (typeof ResizeObserver === "function") new ResizeObserver(() => {
    syncGestures();
    if (moved) schedule();
    else fit();
  }).observe(el);

  return {
    setData(d: MapData) {
      data = d;
      tiles = d.tiles;
      browsing = false;
      say = null;
      drawHint();
      applyBase();
      fit();
    },
    /**
     * Browse mode (the shared-map card only): no lot open. The map shows the page's tiles, starts at `view` when one is
     * given (else stays where it is), hints at the zoom, and calls onPick with a tapped lot's parcel id.
     */
    browse(o: { tiles: MapData["tiles"]; view: { center: [number, number]; zoom: number } | null; onPick: (parcelId: string) => void }) {
      browsing = true;
      onPick = o.onPick;
      say = null;
      data = null;
      plan = null;
      study = null;
      studyPictureReady = false;
      studyImg.removeAttribute("src");
      tiles = o.tiles;
      clearOverlays();
      applyBase();
      map.resize();
      if (o.view) map.jumpTo({ center: o.view.center, zoom: o.view.zoom });
      moved = false;
      drawHint();
      el.dataset.zoom = map.getZoom().toFixed(2);
    },
    /** Browse mode: a line of its own in the hint ("Opening the lot…"), or null for the zoom hint again. */
    browseSay(text: string | null) {
      say = text;
      drawHint();
    },
    fit,
    setPlan(next: PlanLayer | null) {
      plan = next;
      schedule();
    },
    setStudy(layers: StudyLayers | null) {
      study = layers;
      studyPictureReady = false;
      if (layers?.gradient) studyImg.src = "data:image/png;base64," + layers.gradient.png;
      else studyImg.removeAttribute("src");
      applyStudy();
      schedule();
    },
    setLayer(id: LayerId | "lot" | "zoning" | "study", on: boolean) {
      if (id === "study") {
        studyOn = on;
        applyStudy();
      } else if (id === "lot") lot = on;
      else if (id === "zoning") {
        zoning = on;
        applyParcels();
      } else {
        visible[id] = on;
        applyParcels();
      }
      schedule();
    },
  };
}
