/**
 * Card v2 PROTOTYPE: the terrain model viewer. Loads the same GLB the terrain export hands out (a 1 m ground surface over
 * the lot's bounding box, metres, X east, Y north, Z elevation) and draws it as a model, not a map: elevation colours,
 * slope classes, clay or the aerial photo on the ground; 1 ft contours labelled every 5 ft; the flood study's standing
 * water for each storm, flow paths and exits, where water gathers; the study's suggested finished floor as a level plane;
 * building blocks; the lot line. Tap the ground to read elevation, slope and water there. three.js r128 (vendored, MIT).
 * Renders on demand; no wheel zoom, so the card never steals page scrolling in a chat.
 */
// @ts-ignore vendored three.js r128 has no types
import * as THREE_ from "./vendor/three.module.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const THREE: any = THREE_;

export type ModelStorm = { years: number; inches: number; deepestFt: number; pondedSqFt: number; storedCuFt: number; wet: string };
export type ModelData = {
  v: 1;
  address: string;
  grid: { nx: number; ny: number };
  glb: string;
  lot: [number, number][];
  storms: ModelStorm[];
  activeStorm: number;
  zones: { c: number; rings: [number, number][][] }[];
  paths: { s: number | null; pts: [number, number][] }[];
  exits: { x: number; y: number; bearing: number; to: string }[];
  buildings: [number, number][][];
  buildingHeightM: number;
  facts: { lowFt: number; highFt: number; meanSlopePct: number; maxSlopePct: number; floorFt: number; pondingAtLowFt: number; marginFt: number; catchmentAcres: number; curveNumber: number; soil: string };
  ortho: string | null;
  sources: string;
};
export type ModelBase = "elev" | "aerial" | "slope" | "clay";
export type ModelOver = { contours: boolean; water: boolean; paths: boolean; zones: boolean; floor: boolean; buildings: boolean; lot: boolean; dim: boolean };
export type ModelProbe = { elevFt: number; slopePct: number; wet: boolean; vsFloorFt: number };

const FT = 0.3048;
const toFt = (m: number) => m / FT;
const SLOPE_CLASSES: [number, string, string][] = [[2, "#2E7D32", "0–2%"], [5, "#9CCC65", "2–5%"], [10, "#FBC02D", "5–10%"], [15, "#F57C00", "10–15%"], [Infinity, "#C62828", "15%+"]];
const ELEV_RAMP: [number, [number, number, number]][] = [[0, [38, 110, 80]], [0.3, [120, 170, 90]], [0.55, [222, 205, 135]], [0.8, [190, 130, 80]], [1, [130, 85, 60]]];

function bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function ramp(stops: [number, [number, number, number]][], t: number): [number, number, number] {
  t = Math.min(1, Math.max(0, t));
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, a] = stops[i - 1];
      const [t1, b] = stops[i];
      const k = (t - t0) / (t1 - t0);
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
  }
  return stops[stops.length - 1][1];
}
const hex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/** Reads the first mesh of a GLB: POSITION (float VEC3) and its indices. */
function readGlb(u: Uint8Array): { pos: Float32Array; idx: Uint32Array } {
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB");
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(u.subarray(20, 20 + jsonLen)));
  const binStart = 20 + jsonLen + 8;
  const prim = json.meshes[0].primitives[0];
  const view = (accIndex: number) => {
    const acc = json.accessors[accIndex];
    const bv = json.bufferViews[acc.bufferView];
    return { acc, off: binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0) };
  };
  const p = view(prim.attributes.POSITION);
  const pos = new Float32Array(u.buffer.slice(u.byteOffset + p.off, u.byteOffset + p.off + p.acc.count * 12));
  const i = view(prim.indices);
  const size = i.acc.componentType === 5125 ? 4 : 2;
  const raw = u.buffer.slice(u.byteOffset + i.off, u.byteOffset + i.off + i.acc.count * size);
  const idx = size === 4 ? new Uint32Array(raw) : Uint32Array.from(new Uint16Array(raw));
  return { pos, idx };
}

export function modelLegend(base: ModelBase, d: ModelData): { title: string; html: string } {
  if (base === "elev") {
    const g = ELEV_RAMP.map(([, c]) => `rgb(${c.join(",")})`).join(",");
    return { title: "Ground", html: `<span>${d.facts.lowFt} ft</span><i style="background:linear-gradient(90deg,${g})"></i><span>${d.facts.highFt} ft</span>` };
  }
  if (base === "slope") return { title: "Slope", html: SLOPE_CLASSES.map(([, c, l]) => `<span class="m3-sw"><i style="background:${c}"></i>${l}</span>`).join("") };
  return { title: "", html: "" };
}

export function createModel3d(mount: HTMLElement, d: ModelData, opts: { dark: boolean; onChange?: () => void; onProbe?: (p: ModelProbe | null) => void }) {
  const { pos, idx } = readGlb(bytes(d.glb));
  const n = pos.length / 3;
  const NX = d.grid.nx, NY = d.grid.ny;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const W = maxX - minX, H = maxY - minY;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const S = (x: number, y: number, z: number) => [x - cx, z - minZ, -(y - cy)] as const; // scene: Y up, true metres
  const cell = W / (NX - 1);
  const zAt = (x: number, y: number) => {
    // grid: x fastest, row 0 at the north edge
    const c = Math.min(NX - 1.001, Math.max(0, (x - minX) / cell));
    const r = Math.min(NY - 1.001, Math.max(0, (maxY - y) / (H / (NY - 1))));
    const c0 = Math.floor(c), r0 = Math.floor(r), fc = c - c0, fr = r - r0;
    const g = (rr: number, cc: number) => pos[(rr * NX + cc) * 3 + 2];
    return (g(r0, c0) * (1 - fc) + g(r0, c0 + 1) * fc) * (1 - fr) + (g(r0 + 1, c0) * (1 - fc) + g(r0 + 1, c0 + 1) * fc) * fr;
  };
  const slopeAt = (i: number) => {
    const c = i % NX, r = Math.floor(i / NX);
    const z = (rr: number, cc: number) => pos[(Math.min(NY - 1, Math.max(0, rr)) * NX + Math.min(NX - 1, Math.max(0, cc))) * 3 + 2];
    const k = 2; // measure over about 5 m, the way a grading plan reads slope, not cell to cell
    const dzdx = (z(r, c + k) - z(r, c - k)) / (2 * k * cell);
    const dzdy = (z(r - k, c) - z(r + k, c)) / (2 * k * cell);
    return Math.hypot(dzdx, dzdy) * 100;
  };
  const slope = new Float32Array(n);
  for (let i = 0; i < n; i++) slope[i] = slopeAt(i);
  const wetMasks = d.storms.map((s) => bytes(s.wet));
  const isWet = (storm: number, i: number) => ((wetMasks[storm][i >> 3] >> (i & 7)) & 1) === 1;

  const state = {
    base: "elev" as ModelBase,
    over: { contours: true, water: true, paths: true, zones: false, floor: false, buildings: true, lot: true, dim: true } as ModelOver,
    storm: Math.min(Math.max(0, d.activeStorm), d.storms.length - 1),
    exag: 2,
  };

  /* ---------- scene ---------- */
  const canvas = document.createElement("canvas");
  canvas.className = "v3d-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `3D terrain model of ${d.address}. Drag to turn, pinch to zoom, tap the ground to read it.`);
  mount.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.dark ? 0x1b1c1f : 0xeef1f5);
  const camera = new THREE.PerspectiveCamera(32, 1, 1, 6000);
  scene.add(new THREE.HemisphereLight(0xffffff, opts.dark ? 0x30343c : 0xb8c0cc, 0.75));
  const sun = new THREE.DirectionalLight(0xffffff, 0.7);
  sun.position.set(-160, 260, 120);
  scene.add(sun);
  const world = new THREE.Group();
  scene.add(world);

  // Ground: the GLB surface, as is.
  const P = new Float32Array(n * 3);
  const UV = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const [x, y, z] = S(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z;
    UV[i * 2] = (pos[i * 3] - minX) / W; UV[i * 2 + 1] = (pos[i * 3 + 1] - minY) / H;
  }
  const ground = new THREE.BufferGeometry();
  ground.setAttribute("position", new THREE.BufferAttribute(P, 3));
  ground.setAttribute("uv", new THREE.BufferAttribute(UV, 2));
  ground.setIndex(new THREE.BufferAttribute(idx, 1));
  ground.computeVertexNormals();
  const colors = new Float32Array(n * 3);
  ground.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const groundMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const groundMesh = new THREE.Mesh(ground, groundMat);
  world.add(groundMesh);

  // Sides and base, so it reads as a model block.
  const skirt = (() => {
    const pts: number[] = [];
    const base = -3;
    const edge = (list: number[]) => {
      for (let k = 0; k < list.length - 1; k++) {
        const a = list[k], b = list[k + 1];
        const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2], bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
        pts.push(ax, ay, az, bx, by, bz, bx, base, bz, ax, ay, az, bx, base, bz, ax, base, az);
      }
    };
    const top = [...Array(NX).keys()];
    const bottom = top.map((c) => (NY - 1) * NX + c).reverse();
    const left = [...Array(NY).keys()].map((r) => r * NX).reverse();
    const right = [...Array(NY).keys()].map((r) => r * NX + NX - 1);
    edge(top); edge(right); edge(bottom); edge(left);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: opts.dark ? 0x5a5048 : 0xb9a58c, side: THREE.DoubleSide }));
  })();
  world.add(skirt);

  // Aerial photo texture.
  let aerialTex: any = null;
  if (d.ortho) {
    const img = new Image();
    img.onload = () => { aerialTex = new THREE.Texture(img); aerialTex.needsUpdate = true; aerialTex.anisotropy = 4; if (state.base === "aerial") paintGround(); draw(); };
    img.src = "data:image/jpeg;base64," + d.ortho;
  }

  function paintGround() {
    const span = maxZ - minZ || 1;
    for (let i = 0; i < n; i++) {
      let c: [number, number, number];
      if (state.base === "elev") c = ramp(ELEV_RAMP, (pos[i * 3 + 2] - minZ) / span);
      else if (state.base === "slope") c = hex(SLOPE_CLASSES.find(([lim]) => slope[i] < lim)![1]);
      else c = opts.dark ? [200, 196, 188] : [236, 232, 224];
      colors[i * 3] = c[0] / 255; colors[i * 3 + 1] = c[1] / 255; colors[i * 3 + 2] = c[2] / 255;
    }
    ground.attributes.color.needsUpdate = true;
    const aerial = state.base === "aerial" && aerialTex;
    groundMat.vertexColors = !aerial;
    groundMat.map = aerial ? aerialTex : null;
    groundMat.color = new THREE.Color(0xffffff);
    groundMat.needsUpdate = true;
  }

  // Draped overlay: where water gathers, flow paths and exits, shade outside the lot. Painted on a canvas, laid on a copy of the ground.
  const OW = 512, OH = Math.round((512 * H) / W);
  const ov = document.createElement("canvas");
  ov.width = OW; ov.height = OH;
  const octx = ov.getContext("2d")!;
  const ovTex = new THREE.CanvasTexture(ov);
  const ovMesh = new THREE.Mesh(ground, new THREE.MeshBasicMaterial({ map: ovTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  world.add(ovMesh);
  const ox = (x: number) => ((x - minX) / W) * OW;
  const oy = (y: number) => ((maxY - y) / H) * OH;
  function paintOverlay() {
    octx.clearRect(0, 0, OW, OH);
    if (state.over.dim) {
      octx.beginPath();
      octx.rect(0, 0, OW, OH);
      d.lot.forEach(([x, y], k) => (k ? octx.lineTo(ox(x), oy(y)) : octx.moveTo(ox(x), oy(y))));
      octx.closePath();
      octx.fillStyle = opts.dark ? "rgba(0,0,0,.45)" : "rgba(255,255,255,.5)";
      octx.fill("evenodd");
    }
    if (state.over.zones) {
      for (const z of d.zones) {
        octx.beginPath();
        for (const r of z.rings) r.forEach(([x, y], k) => (k ? octx.lineTo(ox(x), oy(y)) : octx.moveTo(ox(x), oy(y))));
        octx.fillStyle = ["rgba(167,139,250,.22)", "rgba(139,92,246,.38)", "rgba(109,40,217,.55)"][Math.min(2, z.c)];
        octx.fill("evenodd");
      }
    }
    if (state.over.paths) {
      for (const p of d.paths) {
        for (const [w, col] of [[10, "rgba(124,58,237,.28)"], [3.5, "#7C3AED"]] as const) {
          octx.beginPath();
          p.pts.forEach(([x, y], k) => (k ? octx.lineTo(ox(x), oy(y)) : octx.moveTo(ox(x), oy(y))));
          octx.strokeStyle = col; octx.lineWidth = w; octx.lineCap = "round"; octx.lineJoin = "round"; octx.stroke();
        }
      }
      for (const e of d.exits) {
        octx.beginPath(); octx.arc(ox(e.x), oy(e.y), 9, 0, Math.PI * 2);
        octx.fillStyle = "#fff"; octx.fill(); octx.lineWidth = 4; octx.strokeStyle = "#7C3AED"; octx.stroke();
      }
    }
    ovTex.needsUpdate = true;
  }

  // Standing water: the study's ponded area for the chosen storm, as a surface just above the ground.
  const WP = new Float32Array(P.length);
  for (let i = 0; i < n; i++) { WP[i * 3] = P[i * 3]; WP[i * 3 + 1] = P[i * 3 + 1] + 0.08; WP[i * 3 + 2] = P[i * 3 + 2]; }
  const waterGeo = new THREE.BufferGeometry();
  waterGeo.setAttribute("position", new THREE.BufferAttribute(WP, 3));
  const waterMesh = new THREE.Mesh(waterGeo, new THREE.MeshLambertMaterial({ color: 0x2f80ed, emissive: 0x0b3d91, emissiveIntensity: 0.35, transparent: true, opacity: 0.78, side: THREE.DoubleSide }));
  world.add(waterMesh);
  function buildWater() {
    const out: number[] = [];
    for (let k = 0; k < idx.length; k += 3) {
      const a = idx[k], b = idx[k + 1], c = idx[k + 2];
      if (isWet(state.storm, a) && isWet(state.storm, b) && isWet(state.storm, c)) out.push(a, b, c);
    }
    waterGeo.setIndex(out);
    waterGeo.computeVertexNormals();
  }

  // Contours: 1 ft, with every 5 ft darker and labelled.
  const contours = new THREE.Group();
  world.add(contours);
  (() => {
    const minor: number[] = [], major: number[] = [];
    const lo = Math.ceil(toFt(minZ)), hi = Math.floor(toFt(maxZ));
    const labelAt = new Map<number, [number, number, number]>();
    for (let k = 0; k < idx.length; k += 3) {
      const t = [idx[k], idx[k + 1], idx[k + 2]];
      const zf = t.map((i) => toFt(pos[i * 3 + 2]));
      const zmin = Math.min(...zf), zmax = Math.max(...zf);
      for (let L = Math.ceil(zmin); L <= Math.floor(zmax) && L <= hi && L >= lo; L++) {
        const hits: number[][] = [];
        for (let e = 0; e < 3; e++) {
          const i0 = t[e], i1 = t[(e + 1) % 3], z0 = zf[e], z1 = zf[(e + 1) % 3];
          if ((z0 - L) * (z1 - L) < 0) {
            const f = (L - z0) / (z1 - z0);
            hits.push([P[i0 * 3] + (P[i1 * 3] - P[i0 * 3]) * f, L * FT - minZ + 0.06, P[i0 * 3 + 2] + (P[i1 * 3 + 2] - P[i0 * 3 + 2]) * f]);
          }
        }
        if (hits.length === 2) {
          const dst = L % 5 === 0 ? major : minor;
          dst.push(...hits[0], ...hits[1]);
          if (L % 5 === 0) {
            const mx = (hits[0][0] + hits[1][0]) / 2, mz = (hits[0][2] + hits[1][2]) / 2;
            const prev = labelAt.get(L);
            const score = Math.abs(mx - W * 0.32); // keep labels along one side of the lot
            if (!prev || score < Math.abs(prev[0] - W * 0.32)) labelAt.set(L, [mx, L * FT - minZ, mz]);
          }
        }
      }
    }
    const seg = (arr: number[], color: number, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
    };
    contours.add(seg(minor, opts.dark ? 0xffffff : 0x3c3c3c, opts.dark ? 0.28 : 0.32));
    contours.add(seg(major, opts.dark ? 0xffffff : 0x1f1f1f, 0.85));
    for (const [L, [x, y, z]] of labelAt) {
      const c = document.createElement("canvas");
      c.width = 192; c.height = 72;
      const g = c.getContext("2d")!;
      g.font = "700 44px Inter, system-ui, sans-serif";
      g.textAlign = "center"; g.textBaseline = "middle";
      g.lineWidth = 10; g.lineJoin = "round"; g.strokeStyle = opts.dark ? "rgba(20,20,22,.9)" : "rgba(255,255,255,.95)";
      g.strokeText(`${L}′`, 96, 36);
      g.fillStyle = opts.dark ? "#fff" : "#1f1f1f";
      g.fillText(`${L}′`, 96, 36);
      const tex = new THREE.CanvasTexture(c);
      tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
      sp.position.set(x, y + 1.2, z);
      sp.scale.set(0.085, 0.032, 1);
      sp.userData.label = true;
      contours.add(sp);
    }
  })();

  // Suggested finished floor: a level plane at the study's height.
  const floorY = d.facts.floorFt * FT - minZ;
  const floorGroup = new THREE.Group();
  const fp = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
  fp.rotation.x = -Math.PI / 2;
  fp.position.y = floorY;
  floorGroup.add(fp);
  const fe = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-W / 2, floorY, -H / 2), new THREE.Vector3(W / 2, floorY, -H / 2), new THREE.Vector3(W / 2, floorY, H / 2), new THREE.Vector3(-W / 2, floorY, H / 2)]), new THREE.LineBasicMaterial({ color: 0xb45309 }));
  floorGroup.add(fe);
  (() => {
    const L = d.facts.floorFt * FT, arr: number[] = [];
    for (let k = 0; k < idx.length; k += 3) {
      const t = [idx[k], idx[k + 1], idx[k + 2]];
      const hits: number[][] = [];
      for (let e = 0; e < 3; e++) {
        const i0 = t[e], i1 = t[(e + 1) % 3], z0 = pos[i0 * 3 + 2], z1 = pos[i1 * 3 + 2];
        if ((z0 - L) * (z1 - L) < 0) { const f = (L - z0) / (z1 - z0); hits.push([P[i0 * 3] + (P[i1 * 3] - P[i0 * 3]) * f, L - minZ + 0.12, P[i0 * 3 + 2] + (P[i1 * 3 + 2] - P[i0 * 3 + 2]) * f]); }
      }
      if (hits.length === 2) arr.push(...hits[0], ...hits[1]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    floorGroup.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xd97706 })));
  })();
  world.add(floorGroup);

  // Buildings: the study's footprints as plain blocks, set on the lowest ground under each.
  const blds = new THREE.Group();
  for (const ring of d.buildings) {
    const shape = new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x - cx, y - cy)));
    const base = Math.min(...ring.map(([x, y]) => zAt(x, y))) - minZ;
    const g = new THREE.ExtrudeGeometry(shape, { depth: d.buildingHeightM + 0.6, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0xf7f7f5 }));
    m.position.y = base - 0.3;
    blds.add(m);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: 0x6b6b6b }));
    e.position.y = base - 0.3;
    blds.add(e);
  }
  world.add(blds);

  // Lot line.
  const lotPts: any[] = [];
  for (let k = 0; k < d.lot.length - 1; k++) {
    const [x0, y0] = d.lot[k], [x1, y1] = d.lot[k + 1];
    const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let s = 0; s <= steps; s++) {
      const x = x0 + ((x1 - x0) * s) / steps, y = y0 + ((y1 - y0) * s) / steps;
      const [X, Y, Z] = S(x, y, zAt(x, y) + 0.35);
      lotPts.push(new THREE.Vector3(X, Y, Z));
    }
  }
  const lotLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(lotPts), new THREE.LineDashedMaterial({ color: 0xe53935, dashSize: 3, gapSize: 2 }));
  lotLine.computeLineDistances();
  world.add(lotLine);

  // Probe marker.
  const pin = new THREE.Group();
  const pinStem = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 8, 8), new THREE.MeshBasicMaterial({ color: 0x0b57d0 }));
  pinStem.position.y = 4;
  const pinHead = new THREE.Mesh(new THREE.SphereGeometry(1.3, 16, 12), new THREE.MeshBasicMaterial({ color: 0x0b57d0 }));
  pinHead.position.y = 8.6;
  pin.add(pinStem, pinHead);
  pin.visible = false;
  scene.add(pin);

  /* ---------- camera ---------- */
  const target = new THREE.Vector3(0, (maxZ - minZ) * 0.4, 0);
  const home0 = { th: -0.55, ph: 0.95, R: Math.max(W, H) * 1.85 };
  let th = home0.th, ph = home0.ph, R = home0.R;
  function applyExag() {
    world.scale.y = state.exag;
    target.y = (maxZ - minZ) * 0.4 * state.exag;
    if (pin.visible) pin.position.y = pin.userData.y * state.exag;
  }
  let padBottom = 0, lastPad = -1;
  function draw() {
    const w = mount.clientWidth, h = mount.clientHeight;
    if (!w || !h) return;
    const pr = renderer.getPixelRatio();
    if (canvas.width !== Math.round(w * pr) || canvas.height !== Math.round(h * pr) || lastPad !== padBottom) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // keep the model centred in the space above the readout
      lastPad = padBottom;
      if (padBottom > 0 && padBottom < h * 0.6) camera.setViewOffset(w, h + padBottom, 0, padBottom, w, h); else camera.clearViewOffset();
      camera.updateProjectionMatrix();
    }
    camera.position.set(target.x + R * Math.sin(ph) * Math.sin(th), target.y + R * Math.cos(ph), target.z + R * Math.sin(ph) * Math.cos(th));
    camera.lookAt(target);
    // contour labels: about 12 px tall on screen at any card size
    const sy = 12 / ((h / 2) / Math.tan((camera.fov * Math.PI) / 360));
    for (const o of contours.children) if (o.userData.label) o.scale.set(sy * (192 / 72), sy, 1);
    renderer.render(scene, camera);
  }
  function syncVisibility() {
    contours.visible = state.over.contours;
    waterMesh.visible = state.over.water;
    floorGroup.visible = state.over.floor;
    blds.visible = state.over.buildings;
    lotLine.visible = state.over.lot;
  }

  /* ---------- input ---------- */
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch0 = 0, moved = 0;
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y); } });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    moved += Math.abs(dx) + Math.abs(dy);
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 1) { th -= dx * 0.008; ph = Math.min(1.45, Math.max(0.12, ph - dy * 0.006)); }
    else if (pointers.size === 2) { const [a, b] = [...pointers.values()]; const dd = Math.hypot(a.x - b.x, a.y - b.y); if (pinch0) R = Math.min(home0.R * 3, Math.max(25, (R * pinch0) / dd)); pinch0 = dd; }
    draw();
    opts.onChange?.();
  });
  const up = (e: PointerEvent) => {
    const was = pointers.size;
    pointers.delete(e.pointerId);
    if (was === 1 && moved < 6) probe(e);
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", (e) => pointers.delete(e.pointerId));
  const ray = new THREE.Raycaster();
  function probe(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObject(groundMesh)[0];
    if (!hit) { pin.visible = false; draw(); opts.onProbe?.(null); return; }
    const x = hit.point.x + cx, y = cy - hit.point.z;
    const z = zAt(x, y);
    const c = Math.round((x - minX) / cell), rr = Math.round((maxY - y) / (H / (NY - 1)));
    const i = Math.min(NY - 1, Math.max(0, rr)) * NX + Math.min(NX - 1, Math.max(0, c));
    pin.userData.y = z - minZ;
    pin.position.set(hit.point.x, (z - minZ) * state.exag, hit.point.z);
    pin.visible = true;
    draw();
    opts.onProbe?.({ elevFt: toFt(z), slopePct: slope[i], wet: isWet(state.storm, i), vsFloorFt: toFt(z) - d.facts.floorFt });
  }
  const ro = new ResizeObserver(() => draw());
  ro.observe(mount);

  paintGround();
  paintOverlay();
  buildWater();
  syncVisibility();
  applyExag();
  draw();

  return {
    get base() { return state.base; },
    get over() { return state.over; },
    get storm() { return state.storm; },
    get exag() { return state.exag; },
    get storms() { return d.storms; },
    get facts() { return d.facts; },
    get heading() { return th; },
    hasAerial: !!d.ortho,
    setBase(b: ModelBase) { state.base = b; paintGround(); draw(); },
    setOver(k: keyof ModelOver, on: boolean) { state.over[k] = on; if (k === "zones" || k === "paths" || k === "dim") paintOverlay(); syncVisibility(); draw(); },
    setStorm(i: number) { state.storm = i; buildWater(); draw(); },
    setExag(x: number) { state.exag = x; applyExag(); draw(); },
    zoom(f: number) { R = Math.min(home0.R * 3, Math.max(25, R * f)); draw(); },
    home() { th = home0.th; ph = home0.ph; R = home0.R; draw(); },
    setPad(px: number) { padBottom = Math.max(0, Math.round(px)); draw(); },
    north() { th = 0; ph = 0.35; R = home0.R * 1.15; draw(); opts.onChange?.(); },
    clearProbe() { pin.visible = false; draw(); },
    draw,
    destroy() { ro.disconnect(); renderer.dispose(); canvas.remove(); },
  };
}
export type Model3d = ReturnType<typeof createModel3d>;
