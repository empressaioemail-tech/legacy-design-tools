/**
 * Card v2 PROTOTYPE: the lot in 3D. Reads the flood study's own ground model (1 m USGS 3DEP resampled to the study grid),
 * the ponding depth for each storm, flow accumulation, building footprints, flow paths and FEMA zones, and draws them
 * with three.js r128 (vendored, MIT). One base picture on the ground (aerial, ground height, slope or water flow), lines
 * and zones painted onto it, standing water as its own surface, buildings as blocks. Renders on demand; no wheel zoom,
 * so the card never steals page scrolling in a chat.
 */
// @ts-ignore vendored three.js r128 has no types
import * as THREE_ from "./vendor/three.module.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const THREE: any = THREE_;

export type Site3dStorm = { years: number; inches: number; depth: string; deepestFt: number; pondedSqFt: number };
export type Site3d = {
  v: 1;
  bbox: { w: number; s: number; e: number; n: number };
  w: number;
  h: number;
  elev: string;
  acc: string;
  storms: Site3dStorm[];
  activeStorm: number;
  buildings: [number, number][][];
  buildingHeightM: number;
  flowPaths: { coordinates: [number, number][]; strength: number }[];
  exits: [number, number][];
  lot: [number, number][];
  ortho: string | null;
  fema: { kind: "floodway" | "high" | "moderate"; geometry: { type: "Polygon"; coordinates: [number, number][][] } }[];
};
export type Base3d = "aerial" | "height" | "slope" | "flow";
export type Over3d = { lot: boolean; buildings: boolean; water: boolean; paths: boolean; fema: boolean; contours: boolean };

const EX = 3; // vertical exaggeration, so 11 m of fall reads on a 560 m frame
const TEX = 2048;

function f32(b64: string): Float32Array {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Float32Array(u.buffer);
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function ramp(stops: [number, [number, number, number]][], t: number): [number, number, number] {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const k = (t - t0) / (t1 - t0);
      return [lerp(c0[0], c1[0], k), lerp(c0[1], c1[1], k), lerp(c0[2], c1[2], k)];
    }
  }
  return stops[stops.length - 1][1];
}
const HEIGHT_RAMP: [number, [number, number, number]][] = [[0, [46, 125, 50]], [0.35, [124, 179, 66]], [0.6, [220, 200, 120]], [0.85, [176, 120, 72]], [1, [120, 80, 56]]];
const SLOPE_RAMP: [number, [number, number, number]][] = [[0, [250, 250, 245]], [0.02, [255, 241, 168]], [0.05, [253, 174, 97]], [0.1, [240, 90, 60]], [0.2, [165, 15, 21]]];
const FLOW_RAMP: [number, [number, number, number]][] = [[0, [24, 28, 40]], [0.35, [40, 60, 110]], [0.7, [80, 160, 220]], [1, [200, 245, 255]]];
const DEPTH_RAMP: [number, [number, number, number]][] = [[0, [186, 230, 253]], [0.3, [56, 189, 248]], [0.6, [37, 99, 235]], [1, [30, 27, 120]]];

export function legendFor(base: Base3d): { title: string; stops: [string, string][] } {
  if (base === "height") return { title: "Ground height", stops: [["#2E7D32", "Low"], ["#DCC878", ""], ["#785038", "High"]] };
  if (base === "slope") return { title: "Slope", stops: [["#FAFAF5", "Flat"], ["#FDAE61", "5%"], ["#A50F15", "20%+"]] };
  if (base === "flow") return { title: "Water flow", stops: [["#283C6E", "Little"], ["#50A0DC", ""], ["#C8F5FF", "Most"]] };
  return { title: "", stops: [] };
}

export function createView3d(mount: HTMLElement, data: Site3d, opts: { dark: boolean; onReady?: () => void }) {
  const { w: W, h: H, bbox } = data;
  const elev = f32(data.elev);
  const acc = f32(data.acc);
  let minE = Infinity, maxE = -Infinity;
  for (const z of elev) if (Number.isFinite(z)) { minE = Math.min(minE, z); maxE = Math.max(maxE, z); }
  const lat0 = (bbox.s + bbox.n) / 2, lon0 = (bbox.w + bbox.e) / 2;
  const mx = 111320 * Math.cos((lat0 * Math.PI) / 180), my = 110540;
  const widthM = (bbox.e - bbox.w) * mx, heightM = (bbox.n - bbox.s) * my;
  const cellX = widthM / W, cellY = heightM / H;
  const X = (lon: number) => (lon - lon0) * mx;
  const Z = (lat: number) => -(lat - lat0) * my;
  const at = (c: number, r: number) => elev[Math.max(0, Math.min(H - 1, r)) * W + Math.max(0, Math.min(W - 1, c))];
  const heightAt = (lon: number, lat: number) => {
    const c = ((lon - bbox.w) / (bbox.e - bbox.w)) * W - 0.5, r = ((bbox.n - lat) / (bbox.n - bbox.s)) * H - 0.5;
    const c0 = Math.floor(c), r0 = Math.floor(r), tc = c - c0, tr = r - r0;
    const z = lerp(lerp(at(c0, r0), at(c0 + 1, r0), tc), lerp(at(c0, r0 + 1), at(c0 + 1, r0 + 1), tc), tr);
    return (z - minE) * EX;
  };
  // Canvas pixel of a lon/lat on the ground picture.
  const px = (lon: number) => ((lon - bbox.w) / (bbox.e - bbox.w)) * TEX;
  const py = (lat: number) => ((bbox.n - lat) / (bbox.n - bbox.s)) * TEX;

  const canvas = document.createElement("canvas");
  canvas.className = "v3d-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "The lot in 3D. Drag to turn it.");
  mount.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 6000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 0.85));
  const sun = new THREE.DirectionalLight(0xffffff, 0.55);
  sun.position.set(-300, 500, 200);
  scene.add(sun);

  // Ground: one vertex per grid cell centre.
  const pos = new Float32Array(W * H * 3), uv = new Float32Array(W * H * 2);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = r * W + c;
    pos[i * 3] = (c + 0.5) * cellX - widthM / 2;
    pos[i * 3 + 1] = (at(c, r) - minE) * EX;
    pos[i * 3 + 2] = (r + 0.5) * cellY - heightM / 2;
    uv[i * 2] = (c + 0.5) / W;
    uv[i * 2 + 1] = 1 - (r + 0.5) / H;
  }
  const idx: number[] = [];
  for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 1; c++) {
    const a = r * W + c, b = a + 1, d = a + W, e = d + 1;
    idx.push(a, d, b, b, d, e);
  }
  const ground = new THREE.BufferGeometry();
  ground.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  ground.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  ground.setIndex(idx);
  ground.computeVertexNormals();
  const pic = document.createElement("canvas");
  pic.width = pic.height = TEX;
  const g2 = pic.getContext("2d")!;
  const texture = new THREE.CanvasTexture(pic);
  texture.anisotropy = 8;
  const groundMesh = new THREE.Mesh(ground, new THREE.MeshLambertMaterial({ map: texture, side: THREE.DoubleSide }));
  scene.add(groundMesh);
  // A skirt so the block reads as a slab of ground, not a sheet.
  const skirtMat = new THREE.MeshLambertMaterial({ color: opts.dark ? 0x3a3631 : 0x9c8a74 });
  const skirt: number[] = [];
  const edge = (pts: [number, number][]) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [c0, r0] = pts[i], [c1, r1] = pts[i + 1];
      const p0 = [(c0 + 0.5) * cellX - widthM / 2, (at(c0, r0) - minE) * EX, (r0 + 0.5) * cellY - heightM / 2];
      const p1 = [(c1 + 0.5) * cellX - widthM / 2, (at(c1, r1) - minE) * EX, (r1 + 0.5) * cellY - heightM / 2];
      const b = -6;
      skirt.push(p0[0], p0[1], p0[2], p1[0], b, p1[2], p1[0], p1[1], p1[2], p0[0], p0[1], p0[2], p0[0], b, p0[2], p1[0], b, p1[2]);
    }
  };
  const top: [number, number][] = [], bot: [number, number][] = [], left: [number, number][] = [], right: [number, number][] = [];
  for (let c = 0; c < W; c++) { top.push([c, 0]); bot.push([c, H - 1]); }
  for (let r = 0; r < H; r++) { left.push([0, r]); right.push([W - 1, r]); }
  edge(top); edge(bot); edge(left); edge(right);
  const skirtGeo = new THREE.BufferGeometry();
  skirtGeo.setAttribute("position", new THREE.Float32BufferAttribute(skirt, 3));
  skirtGeo.computeVertexNormals();
  scene.add(new THREE.Mesh(skirtGeo, new THREE.MeshLambertMaterial({ color: skirtMat.color, side: THREE.DoubleSide })));

  // Standing water: its own surface at ground + depth, coloured by depth.
  const water = new THREE.BufferGeometry();
  const wpos = new Float32Array(W * H * 3), wcol = new Float32Array(W * H * 4);
  water.setAttribute("position", new THREE.BufferAttribute(wpos, 3));
  water.setAttribute("color", new THREE.BufferAttribute(wcol, 4));
  water.setIndex(idx);
  const waterMesh = new THREE.Mesh(water, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  waterMesh.renderOrder = 2;
  scene.add(waterMesh);
  const depths = data.storms.map((s) => f32(s.depth));

  // Buildings: footprints as blocks standing on the ground.
  const buildings = new THREE.Group();
  const bMat = new THREE.MeshLambertMaterial({ color: opts.dark ? 0xd6d3cc : 0xf3f1ec });
  for (const ring of data.buildings) {
    if (ring.length < 4) continue;
    const shape = new THREE.Shape(ring.map(([lon, lat]) => new THREE.Vector2(X(lon), -Z(lat))));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: data.buildingHeightM * EX, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    let lo = Infinity;
    for (const [lon, lat] of ring) lo = Math.min(lo, heightAt(lon, lat));
    const m = new THREE.Mesh(geo, bMat);
    m.position.y = lo;
    buildings.add(m);
  }
  scene.add(buildings);

  // The lot line, raised a little off the ground so it stays crisp.
  const lotPts: unknown[] = [];
  for (let i = 0; i < data.lot.length - 1; i++) {
    const [a0, b0] = data.lot[i], [a1, b1] = data.lot[i + 1];
    for (let k = 0; k <= 20; k++) {
      const lon = lerp(a0, a1, k / 20), lat = lerp(b0, b1, k / 20);
      lotPts.push(new THREE.Vector3(X(lon), heightAt(lon, lat) + 1.2, Z(lat)));
    }
  }
  const lotLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(lotPts), new THREE.LineDashedMaterial({ color: 0xff3b30, dashSize: 4, gapSize: 2.5 }));
  lotLine.computeLineDistances();
  lotLine.renderOrder = 3;
  scene.add(lotLine);

  // ---------- the ground picture ----------
  let ortho: HTMLImageElement | null = null;
  if (data.ortho) {
    ortho = new Image();
    ortho.onload = () => { paint(); opts.onReady?.(); };
    ortho.src = `data:image/jpeg;base64,${data.ortho}`;
  }
  const cellImage = (color: (i: number) => [number, number, number]) => {
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d")!;
    const im = g.createImageData(W, H);
    for (let i = 0; i < W * H; i++) {
      const [r, gg, b] = color(i);
      im.data[i * 4] = r; im.data[i * 4 + 1] = gg; im.data[i * 4 + 2] = b; im.data[i * 4 + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    return c;
  };
  const slope = new Float32Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const dzdx = (at(c + 1, r) - at(c - 1, r)) / (2 * cellX), dzdy = (at(c, r + 1) - at(c, r - 1)) / (2 * cellY);
    slope[r * W + c] = Math.hypot(dzdx, dzdy);
  }
  let maxAcc = 1;
  for (const a of acc) maxAcc = Math.max(maxAcc, a);
  const BASES: Record<Base3d, () => HTMLCanvasElement | HTMLImageElement | null> = {
    aerial: () => ortho,
    height: () => cellImage((i) => ramp(HEIGHT_RAMP, (elev[i] - minE) / (maxE - minE || 1))),
    slope: () => cellImage((i) => ramp(SLOPE_RAMP, slope[i])),
    flow: () => cellImage((i) => ramp(FLOW_RAMP, Math.log(1 + acc[i]) / Math.log(1 + maxAcc))),
  };
  const cache = new Map<Base3d, HTMLCanvasElement | HTMLImageElement | null>();
  const contourSegs = (() => {
    // Marching squares at every 2 ft over the grid, in picture pixels.
    const step = 0.6096, out: number[] = [];
    const sx = TEX / W, sy = TEX / H;
    for (let L = Math.ceil(minE / step) * step; L < maxE; L += step) {
      for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 1; c++) {
        const a = at(c, r), b = at(c + 1, r), d = at(c + 1, r + 1), e = at(c, r + 1);
        const pts: number[] = [];
        const cross = (v0: number, v1: number, x0: number, y0: number, x1: number, y1: number) => {
          if ((v0 - L) * (v1 - L) < 0) { const t = (L - v0) / (v1 - v0); pts.push((lerp(x0, x1, t) + 0.5) * sx, (lerp(y0, y1, t) + 0.5) * sy); }
        };
        cross(a, b, c, r, c + 1, r); cross(b, d, c + 1, r, c + 1, r + 1); cross(d, e, c + 1, r + 1, c, r + 1); cross(e, a, c, r + 1, c, r);
        if (pts.length >= 4) out.push(pts[0], pts[1], pts[2], pts[3]);
        if (pts.length === 8) out.push(pts[4], pts[5], pts[6], pts[7]);
      }
    }
    return out;
  })();

  let base: Base3d = data.ortho ? "aerial" : "height";
  const over: Over3d = { lot: true, buildings: true, water: true, paths: true, fema: false, contours: false };
  let storm = Math.max(0, Math.min(data.storms.length - 1, data.activeStorm));

  function paint() {
    if (!cache.has(base)) cache.set(base, BASES[base]());
    const img = cache.get(base);
    g2.fillStyle = opts.dark ? "#2b2a28" : "#e9e5dc";
    g2.fillRect(0, 0, TEX, TEX);
    if (img) { g2.imageSmoothingEnabled = true; g2.drawImage(img, 0, 0, TEX, TEX); }
    if (over.fema) {
      const style = { floodway: ["rgba(11,61,145,.45)", "#0b3d91"], high: ["rgba(26,115,232,.32)", "#1a73e8"], moderate: ["rgba(249,171,0,.28)", "#e37400"] } as const;
      for (const a of data.fema) {
        g2.beginPath();
        for (const ring of a.geometry.coordinates) ring.forEach(([lon, lat], i) => (i ? g2.lineTo(px(lon), py(lat)) : g2.moveTo(px(lon), py(lat))));
        g2.fillStyle = style[a.kind][0]; g2.fill("evenodd");
        g2.strokeStyle = style[a.kind][1]; g2.lineWidth = 3; g2.stroke();
      }
    }
    if (over.contours) {
      g2.strokeStyle = opts.dark ? "rgba(255,255,255,.55)" : "rgba(40,30,20,.55)";
      g2.lineWidth = 2;
      g2.beginPath();
      for (let i = 0; i < contourSegs.length; i += 4) { g2.moveTo(contourSegs[i], contourSegs[i + 1]); g2.lineTo(contourSegs[i + 2], contourSegs[i + 3]); }
      g2.stroke();
    }
    if (over.paths) {
      for (const p of data.flowPaths) {
        g2.beginPath();
        p.coordinates.forEach(([lon, lat], i) => (i ? g2.lineTo(px(lon), py(lat)) : g2.moveTo(px(lon), py(lat))));
        g2.lineCap = "round"; g2.lineJoin = "round";
        g2.strokeStyle = "rgba(124,58,237,.35)"; g2.lineWidth = 6 + 10 * p.strength; g2.stroke();
        g2.strokeStyle = "#C4B5FD"; g2.lineWidth = 2 + 3 * p.strength; g2.stroke();
      }
      for (const [lon, lat] of data.exits) {
        g2.beginPath(); g2.arc(px(lon), py(lat), 12, 0, Math.PI * 2);
        g2.fillStyle = "#7C3AED"; g2.fill(); g2.strokeStyle = "#fff"; g2.lineWidth = 4; g2.stroke();
      }
    }
    texture.needsUpdate = true;
    paintWater();
  }
  function paintWater() {
    const d = depths[storm];
    let maxD = 0.05;
    for (const v of d) maxD = Math.max(maxD, v);
    for (let i = 0; i < W * H; i++) {
      const z = (elev[i] - minE) * EX, dep = d[i] || 0;
      wpos[i * 3] = pos[i * 3]; wpos[i * 3 + 2] = pos[i * 3 + 2];
      const wet = dep > 0.02;
      wpos[i * 3 + 1] = wet ? z + Math.max(0.25, dep * EX) : z - 0.4;
      const [r, g, b] = ramp(DEPTH_RAMP, Math.min(1, dep / Math.min(maxD, 1.2)));
      wcol[i * 4] = r / 255; wcol[i * 4 + 1] = g / 255; wcol[i * 4 + 2] = b / 255; wcol[i * 4 + 3] = wet ? 0.78 : 0;
    }
    water.attributes.position.needsUpdate = true;
    water.attributes.color.needsUpdate = true;
    water.computeBoundingSphere();
    waterMesh.visible = over.water;
    buildings.visible = over.buildings;
    lotLine.visible = over.lot;
    draw();
  }

  // ---------- camera ----------
  const lotC = data.lot.reduce((a, [lon, lat]) => [a[0] + lon / data.lot.length, a[1] + lat / data.lot.length], [0, 0]);
  const target = new THREE.Vector3(X(lotC[0]), heightAt(lotC[0], lotC[1]), Z(lotC[1]));
  const home = { theta: -0.55, phi: 0.95, radius: 380 };
  let { theta, phi, radius } = home;
  function draw() {
    const w = mount.clientWidth, h = mount.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    camera.position.set(target.x + radius * Math.sin(phi) * Math.sin(theta), target.y + radius * Math.cos(phi), target.z + radius * Math.sin(phi) * Math.cos(theta));
    camera.lookAt(target);
    renderer.render(scene, camera);
  }
  let drag: { x: number; y: number; id: number } | null = null;
  const pinch = new Map<number, { x: number; y: number }>();
  let pinchD = 0;
  canvas.addEventListener("pointerdown", (e) => {
    pinch.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.size === 2) { const [a, b] = [...pinch.values()]; pinchD = Math.hypot(a.x - b.x, a.y - b.y); drag = null; return; }
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (pinch.has(e.pointerId)) pinch.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.size === 2) {
      const [a, b] = [...pinch.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchD) radius = Math.max(90, Math.min(900, radius * (pinchD / d)));
      pinchD = d; draw(); return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    theta -= (e.clientX - drag.x) * 0.008;
    phi = Math.max(0.15, Math.min(1.45, phi - (e.clientY - drag.y) * 0.006));
    drag.x = e.clientX; drag.y = e.clientY;
    draw();
  });
  const up = (e: PointerEvent) => { pinch.delete(e.pointerId); if (pinch.size < 2) pinchD = 0; if (drag?.id === e.pointerId) drag = null; };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  const ro = new ResizeObserver(() => draw());
  ro.observe(mount);
  paint();

  return {
    get base() { return base; },
    get over() { return { ...over }; },
    get storm() { return storm; },
    storms: data.storms,
    setBase(b: Base3d) { base = b; paint(); },
    setOver(k: keyof Over3d, on: boolean) { over[k] = on; paint(); },
    setStorm(i: number) { storm = Math.max(0, Math.min(data.storms.length - 1, i)); paintWater(); },
    zoom(f: number) { radius = Math.max(90, Math.min(900, radius * f)); draw(); },
    home() { ({ theta, phi, radius } = home); draw(); },
    draw,
    destroy() { ro.disconnect(); renderer.dispose(); canvas.remove(); },
  };
}
export type View3d = ReturnType<typeof createView3d>;
