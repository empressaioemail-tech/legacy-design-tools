/** Card v2: a small slippy map. Raster tiles as <img>, the lot outline as SVG on top. No WebGL, no workers. */
import {
  TILE, TILE_Z_MAX, TILE_Z_MIN, type Camera,
  cameraCentre, fitCamera, isRasterTemplate, outlineRings, project, tileUrl, zoomAt,
} from "./geo.js";

export type LayerId = "aerial" | "parcels" | "flood";
export type MapData = {
  center: [number, number];
  bbox: [number, number, number, number];
  outline: unknown;
  tiles: Record<LayerId, string | null>;
  floodAreas?: { kind: string; geometry: unknown }[];
};

/** The flood study's drawable layers, as the server's flood_map sends them. */
export type StudyLayers = {
  gradient: { png: string; bbox: [number, number, number, number] } | null;
  zones: { concentration: number; geometry: unknown }[];
  ponding: { geometry: unknown }[];
  catchment: { geometry: unknown }[];
  flowLines: { coordinates: number[][]; accumulation: number }[];
  flowPaths: { coordinates: number[][]; strength: number }[];
  exits: [number, number][];
};

/** A plan on the lot (place_my_plan), all [lng, lat]. handle is the rotate control's place; centre the plan's. */
export type PlanLayer = {
  area: [number, number][];
  buildings: [number, number][][];
  parts: [number, number][][];
  centre: [number, number];
  handle: [number, number];
  fits: boolean;
  /** The other ranked spots, by their number. */
  marks?: { at: [number, number]; n: number }[];
};
/** A drag of the plan: by how much it moved, or where the rotate handle now points from the centre; end on release. */
export type PlanDrag = { kind: "move"; from: [number, number]; to: [number, number] } | { kind: "turn"; to: [number, number] };

const ORDER: LayerId[] = ["aerial", "parcels", "flood"];
const MAX_TILES_PER_LAYER = 80;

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
  const layers = {} as Record<LayerId, HTMLDivElement>;
  const imgs = {} as Record<LayerId, Map<string, HTMLImageElement>>;
  for (const id of ORDER) {
    const div = document.createElement("div");
    div.className = "m-layer m-" + id;
    el.appendChild(div);
    layers[id] = div;
    imgs[id] = new Map();
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "m-lot");
  const fill = document.createElementNS(svg.namespaceURI, "path");
  fill.setAttribute("class", "m-zoning");
  const line = document.createElementNS(svg.namespaceURI, "path");
  line.setAttribute("class", "m-outline");
  svg.append(fill, line);
  // FEMA flood areas: their own layer under the lot outline, one path per kind (0.2% under 1% under floodway).
  const fsvg = document.createElementNS(svg.namespaceURI, "svg");
  fsvg.setAttribute("class", "m-floodv");
  const floodPaths: Record<string, SVGPathElement> = {};
  for (const kind of ["moderate", "high", "floodway"]) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("class", "m-fz m-fz--" + kind);
    fsvg.appendChild(p);
    floodPaths[kind] = p;
  }
  // Flood study (the phone's drawing): the engine's water-depth picture, then zones, ponding, catchment and flow in SVG.
  const NS = "http://www.w3.org/2000/svg";
  const studyImg = document.createElement("img");
  studyImg.className = "m-study-img";
  studyImg.alt = "";
  studyImg.hidden = true;
  const ssvg = document.createElementNS(NS, "svg");
  ssvg.setAttribute("class", "m-study");
  const sp: Record<string, SVGPathElement> = {};
  for (const k of ["z0", "z1", "z2", "pond", "catch", "flowglow", "flow", "path"]) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("class", "m-s m-s--" + k);
    ssvg.appendChild(p);
    sp[k] = p;
  }
  const exitsG = document.createElementNS(NS, "g");
  ssvg.appendChild(exitsG);
  el.append(fsvg, studyImg, ssvg, svg);
  // The plan: drawn over the lot, moved by an HTML grab box (a finger on it moves the plan, not the chat).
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
  el.append(psvg, grab, knob);
  grab.addEventListener("keydown", (e) => {
    if (!/^(Arrow(Up|Down|Left|Right)|r|R)$/.test(e.key)) return;
    e.preventDefault();
    opts.onPlanKey?.(e.key, e.shiftKey);
  });
  let plan: PlanLayer | null = null;
  let study: StudyLayers | null = null;
  let studyOn = true;

  let data: MapData | null = null;
  let cam: Camera = { z: 17, x: 0, y: 0 };
  let moved = false;
  const visible: Record<LayerId, boolean> = { aerial: true, parcels: true, flood: false };
  let zoning = false;
  let lot = true;
  let frame = 0;

  const size = () => ({ w: el.clientWidth, h: el.clientHeight });

  function drawLayer(id: LayerId) {
    const div = layers[id];
    const template = data?.tiles[id] ?? null;
    div.hidden = !visible[id];
    if (!visible[id] || !isRasterTemplate(template)) return;
    const { w, h } = size();
    const sharp = (window.devicePixelRatio || 1) > 1.5 ? 1 : 0;
    let tz = Math.min(TILE_Z_MAX, Math.max(TILE_Z_MIN, Math.round(cam.z) + sharp));
    const c = cameraCentre(cam);
    const range = () => {
      const scale = 2 ** (cam.z - tz);
      const left = c.x / scale - w / 2 / scale;
      const top = c.y / scale - h / 2 / scale;
      return {
        scale, left, top,
        x0: Math.floor(left / TILE), x1: Math.floor((left + w / scale) / TILE),
        y0: Math.floor(top / TILE), y1: Math.floor((top + h / scale) / TILE),
      };
    };
    let r = range();
    while (tz > TILE_Z_MIN && (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > MAX_TILES_PER_LAYER) {
      tz--;
      r = range();
    }
    const want = new Set<string>();
    let pending = 0;
    for (let x = r.x0; x <= r.x1; x++) {
      for (let y = r.y0; y <= r.y1; y++) {
        const key = `${tz}/${x}/${y}`;
        want.add(key);
        let img = imgs[id].get(key);
        if (!img) {
          img = document.createElement("img");
          img.alt = "";
          img.draggable = false;
          img.dataset.z = String(tz);
          img.dataset.x = String(x);
          img.dataset.y = String(y);
          img.onload = () => schedule();
          img.onerror = () => {
            img!.dataset.failed = "1";
            img!.style.visibility = "hidden";
            schedule();
          };
          img.src = tileUrl(template, tz, x, y);
          imgs[id].set(key, img);
          div.appendChild(img);
        }
        if (!img.complete) pending++;
      }
    }
    for (const [key, img] of imgs[id]) {
      // Old zoom levels stay under the new one until it has arrived, so a zoom never flashes empty.
      if (!want.has(key) && (pending === 0 || Number(img.dataset.z) === tz)) {
        img.remove();
        imgs[id].delete(key);
        continue;
      }
      const z = Number(img.dataset.z);
      const k = 2 ** (cam.z - z);
      const px = Number(img.dataset.x) * TILE * k - (c.x - w / 2);
      const py = Number(img.dataset.y) * TILE * k - (c.y - h / 2);
      img.style.transform = `translate(${px}px,${py}px) scale(${k})`;
      img.style.zIndex = z === tz ? "1" : "0";
    }
  }

  function drawLot() {
    if (!data) return;
    const { w, h } = size();
    const c = cameraCentre(cam);
    const d = outlineRings(data.outline)
      .map((ring) => "M" + ring.map(([lon, lat]) => {
        const p = project(lon!, lat!, cam.z);
        return `${(p.x - c.x + w / 2).toFixed(1)},${(p.y - c.y + h / 2).toFixed(1)}`;
      }).join("L") + "Z")
      .join("");
    fill.setAttribute("d", zoning ? d : "");
    line.setAttribute("d", lot ? d : "");
    const path = (geo: unknown) =>
      outlineRings(geo)
        .map((ring) => "M" + ring.map(([lon, lat]) => {
          const p = project(lon!, lat!, cam.z);
          return `${(p.x - c.x + w / 2).toFixed(1)},${(p.y - c.y + h / 2).toFixed(1)}`;
        }).join("L") + "Z")
        .join("");
    const on = study !== null && studyOn;
    const polyline = (coords: number[][]) =>
      coords.length > 1
        ? "M" + coords.map(([lon, lat]) => {
            const p = project(lon!, lat!, cam.z);
            return `${(p.x - c.x + w / 2).toFixed(1)},${(p.y - c.y + h / 2).toFixed(1)}`;
          }).join("L")
        : "";
    for (const k of [0, 1, 2]) sp["z" + k]!.setAttribute("d", on ? study!.zones.filter((z) => Math.min(2, Math.max(0, z.concentration)) === k).map((z) => path(z.geometry)).join("") : "");
    sp.pond!.setAttribute("d", on ? study!.ponding.map((z) => path(z.geometry)).join("") : "");
    sp.catch!.setAttribute("d", on ? study!.catchment.map((z) => path(z.geometry)).join("") : "");
    const flow = on ? study!.flowLines.map((l) => polyline(l.coordinates)).join("") : "";
    sp.flowglow!.setAttribute("d", flow);
    sp.flow!.setAttribute("d", flow);
    sp.path!.setAttribute("d", on ? study!.flowPaths.map((l) => polyline(l.coordinates)).join("") : "");
    exitsG.innerHTML = on
      ? study!.exits.map(([lon, lat]) => {
          const p = project(lon, lat, cam.z);
          return `<circle class="m-s-exit" r="5" cx="${(p.x - c.x + w / 2).toFixed(1)}" cy="${(p.y - c.y + h / 2).toFixed(1)}"/>`;
        }).join("")
      : "";
    const g = on ? study!.gradient : null;
    studyImg.hidden = !g;
    if (g) {
      const [west, south, east, north] = g.bbox;
      const nw = project(west, north, cam.z);
      const se = project(east, south, cam.z);
      studyImg.style.left = `${(nw.x - c.x + w / 2).toFixed(1)}px`;
      studyImg.style.top = `${(nw.y - c.y + h / 2).toFixed(1)}px`;
      studyImg.style.width = `${(se.x - nw.x).toFixed(1)}px`;
      studyImg.style.height = `${(se.y - nw.y).toFixed(1)}px`;
    }
    for (const kind of Object.keys(floodPaths)) {
      floodPaths[kind]!.setAttribute("d", visible.flood ? (data.floodAreas ?? []).filter((a) => a.kind === kind).map((a) => path(a.geometry)).join("") : "");
    }
  }

  function drawPlan() {
    grab.hidden = knob.hidden = !plan;
    if (!plan || !data) {
      for (const p of [areaPath, bldPath, housePath, stem]) p.setAttribute("d", "");
      marksG.replaceChildren();
      return;
    }
    const { w, h } = size();
    const c = cameraCentre(cam);
    const px = ([lon, lat]: [number, number]) => {
      const p = project(lon, lat, cam.z);
      return [p.x - c.x + w / 2, p.y - c.y + h / 2] as const;
    };
    const shape = (r: [number, number][]) => "M" + r.map((q) => px(q).map((n) => n.toFixed(1)).join(",")).join("L") + "Z";
    areaPath.setAttribute("d", shape(plan.area));
    bldPath.setAttribute("d", plan.buildings.map(shape).join(""));
    housePath.setAttribute("d", plan.parts.map(shape).join(""));
    psvg.classList.toggle("is-bad", !plan.fits);
    marksG.replaceChildren(
      ...(plan.marks ?? []).map((m) => {
        const [x, y] = px(m.at);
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
    const pts = plan.parts.flat().map(px);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    // Big enough for a finger, whatever the zoom.
    const gw = Math.max(48, Math.max(...xs) - Math.min(...xs));
    const gh = Math.max(48, Math.max(...ys) - Math.min(...ys));
    grab.style.left = `${(Math.min(...xs) + Math.max(...xs) - gw) / 2}px`;
    grab.style.top = `${(Math.min(...ys) + Math.max(...ys) - gh) / 2}px`;
    grab.style.width = `${gw}px`;
    grab.style.height = `${gh}px`;
    const centre = px(plan.centre);
    const edge = px(plan.handle);
    const len = Math.hypot(edge[0] - centre[0], edge[1] - centre[1]) || 1;
    const out = Math.max(len + 30, Math.hypot(gw, gh) / 2 + 22);
    const kx = centre[0] + ((edge[0] - centre[0]) / len) * out;
    const ky = centre[1] + ((edge[1] - centre[1]) / len) * out;
    stem.setAttribute("d", `M${edge[0].toFixed(1)},${edge[1].toFixed(1)}L${kx.toFixed(1)},${ky.toFixed(1)}`);
    knob.style.left = `${kx}px`;
    knob.style.top = `${ky}px`;
  }

  /** A viewport point as [lng, lat]. */
  function lngLatAt(x: number, y: number): [number, number] {
    const { w, h } = size();
    const c = cameraCentre(cam);
    const world = TILE * 2 ** cam.z;
    const wx = c.x - w / 2 + x;
    const wy = c.y - h / 2 + y;
    return [(wx / world) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / world))) * 180) / Math.PI];
  }

  let told: boolean | null = null;
  function draw() {
    if (told !== moved) {
      told = moved;
      opts.onMoved?.(moved);
    }
    frame = 0;
    if (!data || !el.clientWidth) return;
    for (const id of ORDER) drawLayer(id);
    drawLot();
    drawPlan();
    el.dataset.zoom = cam.z.toFixed(2);
    el.dataset.centre = cam.x.toFixed(7) + "," + cam.y.toFixed(7);
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function fit() {
    if (!data) return;
    const { w, h } = size();
    if (!w) return;
    const open = Math.max(80, h - opts.covered());
    cam = fitCamera(data.bbox, w, open, w, h, Math.min(56, open * 0.14));
    moved = false;
    schedule();
  }

  /* One finger scrolls the chat while inline; a mouse drag or two fingers move the map. Fullscreen: everything moves it. */
  const points = new Map<number, { x: number; y: number; touch: boolean }>();
  const at = (e: MouseEvent) => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  let dragging: { id: number; kind: "move" | "turn"; last: [number, number]; moved: boolean } | null = null;
  el.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const kind = grab.contains(e.target as Node) ? "move" : knob.contains(e.target as Node) ? "turn" : null;
    if (kind) {
      e.preventDefault();
      const p = at(e);
      dragging = { id: e.pointerId, kind, last: lngLatAt(p.x, p.y), moved: false };
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      return;
    }
    points.set(e.pointerId, { ...at(e), touch: e.pointerType === "touch" });
    try { el.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
  });
  const drop = (e: PointerEvent) => {
    if (!dragging || dragging.id !== e.pointerId) return;
    const moved = dragging.moved;
    dragging = null;
    if (moved) opts.onPlanDrop?.();
  };
  el.addEventListener("pointerup", drop);
  el.addEventListener("pointercancel", drop);
  el.addEventListener("pointermove", (e) => {
    if (dragging && dragging.id === e.pointerId) {
      const p = at(e);
      const to = lngLatAt(p.x, p.y);
      opts.onPlanDrag?.(dragging.kind === "turn" ? { kind: "turn", to } : { kind: "move", from: dragging.last, to });
      dragging.last = to;
      dragging.moved = true;
      return;
    }
    const prev = points.get(e.pointerId);
    if (!prev) return;
    const p = { ...at(e), touch: prev.touch };
    const { w, h } = size();
    if (points.size === 2) {
      const other = [...points].find(([id]) => id !== e.pointerId)![1];
      const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
      const d1 = Math.hypot(p.x - other.x, p.y - other.y);
      const k = 2 ** cam.z;
      cam = { ...cam, x: cam.x - (p.x - prev.x) / 2 / k, y: cam.y - (p.y - prev.y) / 2 / k };
      if (d0 > 0 && d1 > 0) cam = zoomAt(cam, (p.x + other.x) / 2, (p.y + other.y) / 2, w, h, d1 / d0);
      moved = true;
      schedule();
    } else if (points.size === 1 && (!p.touch || opts.fullscreen())) {
      const k = 2 ** cam.z;
      cam = { ...cam, x: cam.x - (p.x - prev.x) / k, y: cam.y - (p.y - prev.y) / k };
      moved = true;
      schedule();
    }
    points.set(e.pointerId, p);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) el.addEventListener(type, (e) => points.delete((e as PointerEvent).pointerId));
  el.addEventListener("wheel", (e) => {
    if (!(e.ctrlKey || e.metaKey || opts.fullscreen())) return; // the chat scrolls
    e.preventDefault();
    const { w, h } = size();
    const p = at(e);
    cam = zoomAt(cam, p.x, p.y, w, h, Math.exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0015)));
    moved = true;
    schedule();
  }, { passive: false });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => (moved ? schedule() : fit())).observe(el);

  return {
    setData(d: MapData) {
      data = d;
      for (const id of ORDER) {
        imgs[id].clear();
        layers[id].textContent = "";
      }
      fit();
    },
    fit,
    setPlan(next: PlanLayer | null) {
      plan = next;
      schedule();
    },
    setStudy(layers: StudyLayers | null) {
      study = layers;
      if (layers?.gradient) studyImg.src = "data:image/png;base64," + layers.gradient.png;
      else studyImg.removeAttribute("src");
      schedule();
    },
    setLayer(id: LayerId | "lot" | "zoning" | "study", on: boolean) {
      if (id === "study") studyOn = on;
      else if (id === "lot") lot = on;
      else if (id === "zoning") zoning = on;
      else visible[id] = on;
      schedule();
    },
  };
}
