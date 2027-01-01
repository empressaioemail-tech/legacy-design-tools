/**
 * Property card v2: the terrain model package for the card's 3D view (tool site_model).
 * The terrain export's own GLB (engine terrain-export, format glb: a 1 m ground grid over the lot's bounding box,
 * metres, origin at the box's south-west corner, X east, Y north, Z elevation) plus, in the same frame:
 * the flood study's standing water for each storm (a per-vertex wet mask), flow paths and exits, where water gathers,
 * building footprints, the suggested floor and ground facts; the surrounding ground from the study's model grid
 * (coarser, for where the water comes from) with its own wet cells and the catchment edge; aerial tiles for the lot
 * and the surroundings. Read-only: every part is a read of something already built. Never charges.
 */

import { DEFAULT_BUILDING_HEIGHT_M } from "../card-v2/building-block.js";
import { buildEngineGateHeaders, loadEngineApiConfig } from "../engine-client.js";
import { TERRAIN_CREDENTIAL_ID, TERRAIN_PACKAGE_ID } from "../export-link-routes.js";
import { fetchAerialTile } from "../tile-proxy.js";
import { floodMapLayers } from "./flood-map.js";

type Json = Record<string, unknown>;
type Ring = [number, number][];
const rec = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r2 = (v: number) => Math.round(v * 100) / 100;

export const SITE_MODEL_CHUNK_CHARS = 240 * 1024;
const CONTEXT_MARGIN_M = 320;

/** The terrain export's GLB, as the engine serves it to the download links. Null when it has not been built. */
export async function terrainGlb(parcelId: string): Promise<Buffer | null> {
  const b = await terrainFileBytes(parcelId, "glb");
  return b && b.length > 20 && b.readUInt32LE(0) === 0x46546c67 ? b : null;
}

/** One terrain export file (glb, ifc, dxf-3dface, dxf-contour) as the engine serves it. Null when it has not been built. */
export async function terrainFileBytes(parcelId: string, upstream: string): Promise<Buffer | null> {
  const config = loadEngineApiConfig();
  if (!config) return null;
  try {
    const res = await fetch(`${config.baseUrl}/v1/property-nodes/${encodeURIComponent(parcelId)}/terrain-export/download?format=${encodeURIComponent(upstream)}`, {
      headers: {
        Authorization: `Bearer ${config.gateToken}`,
        ...buildEngineGateHeaders({ packageId: TERRAIN_PACKAGE_ID, callerTier: "public-paid", credentialId: TERRAIN_CREDENTIAL_ID }),
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const b = Buffer.from(await res.arrayBuffer());
    return b.length ? b : null;
  } catch {
    return null;
  }
}

/** POSITION of the first mesh: count, bounds and the grid shape (the export is a regular grid, x fastest, north row first). */
export function glbGrid(b: Buffer): { pos: Float32Array; glb: Buffer; nx: number; ny: number; minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } | null {
  try {
    const jsonLen = b.readUInt32LE(12);
    const json = JSON.parse(b.subarray(20, 20 + jsonLen).toString("utf8")) as Json;
    const binStart = 20 + jsonLen + 8;
    const prim = rec(arr(rec(arr(json.meshes)[0]).primitives)[0]);
    const acc = rec(arr(json.accessors)[Number(rec(prim.attributes).POSITION)]);
    const bv = rec(arr(json.bufferViews)[Number(acc.bufferView)]);
    const off = binStart + (num(bv.byteOffset) ?? 0) + (num(acc.byteOffset) ?? 0);
    const count = Number(acc.count);
    const stride = num(bv.byteStride) ?? 12;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = b.readFloatLE(off + i * stride + k * 4);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    // The export stores vertices in the order its triangles first use them. Snap each to its grid column and row
    // (x east, row 0 at the north edge) so masks and the card's grid reads line up.
    const uniq = (k: number) => { const v: number[] = []; for (let i = 0; i < count; i++) v.push(Math.round(pos[i * 3 + k]! * 1000)); return [...new Set(v)].sort((a, b) => a - b); };
    const xs = uniq(0), ys = uniq(1).reverse();
    const nx = xs.length, ny = ys.length;
    if (nx < 2 || ny < 2 || nx * ny !== count) return null;
    const ci = new Map(xs.map((v, i) => [v, i])), ri = new Map(ys.map((v, i) => [v, i]));
    const remap = new Uint32Array(count);
    const rowMajor = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const j = ri.get(Math.round(pos[i * 3 + 1]! * 1000))! * nx + ci.get(Math.round(pos[i * 3]! * 1000))!;
      remap[i] = j;
      rowMajor[j * 3] = pos[i * 3]!; rowMajor[j * 3 + 1] = pos[i * 3 + 1]!; rowMajor[j * 3 + 2] = pos[i * 3 + 2]!;
    }
    const iacc = rec(arr(json.accessors)[Number(prim.indices)]);
    const ibv = rec(arr(json.bufferViews)[Number(iacc.bufferView)]);
    const ioff = binStart + (num(ibv.byteOffset) ?? 0) + (num(iacc.byteOffset) ?? 0);
    const icount = Number(iacc.count);
    const wide = iacc.componentType === 5125;
    const idx = new Uint32Array(icount);
    for (let k = 0; k < icount; k++) idx[k] = remap[wide ? b.readUInt32LE(ioff + k * 4) : b.readUInt16LE(ioff + k * 2)]!;
    const glb = writeGlb(rowMajor, idx, [minX, minY, minZ], [maxX, maxY, maxZ]);
    return { pos: rowMajor, glb, nx, ny, minX, maxX, minY, maxY, minZ, maxZ };
  } catch {
    return null;
  }
}

/** A one-mesh GLB: positions (float VEC3) and uint32 triangle indices, nothing else. */
function writeGlb(pos: Float32Array, idx: Uint32Array, min: number[], max: number[]): Buffer {
  const pb = Buffer.from(pos.buffer, pos.byteOffset, pos.byteLength), ib = Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength);
  const bin = Buffer.concat([pb, ib]);
  const json = {
    asset: { version: "2.0", generator: "Smart Site (terrain export, grid order)" },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pb.length, byteStride: 12, target: 34962 }, { buffer: 0, byteOffset: pb.length, byteLength: ib.length, target: 34963 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: pos.length / 3, type: "VEC3", min, max }, { bufferView: 1, componentType: 5125, count: idx.length, type: "SCALAR" }],
  };
  let jb = Buffer.from(JSON.stringify(json), "utf8");
  if (jb.length % 4) jb = Buffer.concat([jb, Buffer.alloc(4 - (jb.length % 4), 0x20)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + jb.length + 8 + bin.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jb.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, jb, bh, bin]);
}

/** Lon/lat to the GLB's metres: a local plane at the lot, shifted to the lot box's corner and fitted to the GLB's size. */
export type ModelFrame = { lon0: number; lat0: number; mLon: number; mLat: number; ox: number; oy: number; sx: number; sy: number };
export function frameFor(ring: Ring, w: number, h: number): ModelFrame {
  const lat0 = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const lon0 = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const phi = (lat0 * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const mLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  const xs = ring.map((p) => (p[0] - lon0) * mLon), ys = ring.map((p) => (p[1] - lat0) * mLat);
  const ox = Math.min(...xs), oy = Math.min(...ys);
  const rw = Math.max(...xs) - ox, rh = Math.max(...ys) - oy;
  // within a few percent the box is the same box; past that the GLB was framed some other way and we do not stretch
  const fit = (a: number, b: number) => (b > 0 && Math.abs(a / b - 1) < 0.05 ? a / b : 1);
  return { lon0, lat0, mLon, mLat, ox, oy, sx: fit(w, rw), sy: fit(h, rh) };
}
export function toLocal(f: ModelFrame, lon: number, lat: number): [number, number] {
  return [r2(((lon - f.lon0) * f.mLon - f.ox) * f.sx), r2(((lat - f.lat0) * f.mLat - f.oy) * f.sy)];
}

/** Even-odd scanline fill of rings onto the grid's vertices (x fastest, row 0 at maxY). */
function fillMask(mask: Uint8Array, rings: Ring[], g: { nx: number; ny: number; minX: number; minY: number; maxY: number; cell: number; cellY: number }) {
  if (!rings.length) return;
  let y0 = Infinity, y1 = -Infinity;
  for (const r of rings) for (const p of r) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  const rFirst = Math.max(0, Math.floor((g.maxY - y1) / g.cellY)), rLast = Math.min(g.ny - 1, Math.ceil((g.maxY - y0) / g.cellY));
  for (let r = rFirst; r <= rLast; r++) {
    const y = g.maxY - r * g.cellY;
    const xs: number[] = [];
    for (const ring of rings) {
      for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
        const [xa, ya] = ring[k]!, [xb, yb] = ring[j]!;
        if ((ya > y) !== (yb > y)) xs.push(xa + ((y - ya) / (yb - ya)) * (xb - xa));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k]! - g.minX) / g.cell)), c1 = Math.min(g.nx - 1, Math.floor((xs[k + 1]! - g.minX) / g.cell));
      for (let c = c0; c <= c1; c++) mask[r * g.nx + c] = 1;
    }
  }
}
const bits = (m: Uint8Array) => {
  const out = Buffer.alloc(Math.ceil(m.length / 8));
  for (let i = 0; i < m.length; i++) if (m[i]) out[i >> 3]! |= 1 << (i & 7);
  return out.toString("base64");
};
function ringsOf(geometry: unknown): Ring[][] {
  const g = rec(geometry);
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? arr(g.coordinates) : [];
  return polys.map((p) => arr(p).map((r) => arr(r).map((c) => [Number(arr(c)[0]), Number(arr(c)[1])] as [number, number])));
}
function f32(b64: unknown): Float32Array | null {
  if (typeof b64 !== "string") return null;
  const b = Buffer.from(b64, "base64");
  return b.length % 4 === 0 ? new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)) : null;
}
const tileX = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const tileY = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor((0.5 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / (2 * Math.PI)) * 2 ** z);
};
async function tilesOver(w: number, s: number, e: number, n: number, z: number, cap: number): Promise<{ z: number; x: number; y: number; b64: string }[]> {
  const want: [number, number][] = [];
  for (let x = tileX(w, z); x <= tileX(e, z); x++) for (let y = tileY(n, z); y <= tileY(s, z); y++) want.push([x, y]);
  if (want.length > cap) return [];
  const got = await Promise.all(want.map(async ([x, y]) => ({ x, y, b: await fetchAerialTile(z, x, y) })));
  return got.filter((t) => t.b).map((t) => ({ z, x: t.x, y: t.y, b64: t.b!.toString("base64") }));
}

/** The whole package, or a plain reason it cannot be built. */
export async function buildSiteModel(
  parcelId: string,
  address: string,
  study: unknown,
  glb: Buffer,
  /**
   * bare: the ground and its surroundings only. No storms, water, wet cells, flow paths, exits, catchment or floor,
   * whatever the study holds; the study may be null. ring: the lot outline when the study is not there to give it.
   */
  opts: { bare?: boolean; ring?: Ring | null } = {},
): Promise<{ ok: true; json: string } | { ok: false; message: string }> {
  const bare = opts.bare === true;
  const s = rec(rec(rec(study).data).study ?? study);
  const grid = glbGrid(glb);
  if (!grid) return { ok: false, message: "The terrain model could not be read." };
  const ring = opts.ring ?? arr(s.parcelRingWgs84).map((p) => [Number(arr(p)[0]), Number(arr(p)[1])] as [number, number]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (ring.length < 4) return { ok: false, message: "There is no lot outline to line the model up with." };
  const W = grid.maxX - grid.minX, H = grid.maxY - grid.minY;
  const frame = frameFor(ring, W, H);
  const L = (lon: number, lat: number) => toLocal(frame, lon, lat);
  const g = { nx: grid.nx, ny: grid.ny, minX: grid.minX, minY: grid.minY, maxY: grid.maxY, cell: W / (grid.nx - 1), cellY: H / (grid.ny - 1) };
  const layers = bare ? null : floodMapLayers(study);
  const wow = rec(s.wow);
  const frames = bare ? [] : arr(wow.stormFrames);

  // standing water per storm, on the model
  const storms = frames.map((raw) => {
    const f = rec(raw);
    const mask = new Uint8Array(grid.nx * grid.ny);
    for (const ft of arr(rec(f.rainfallResultGeoJson).features)) for (const poly of ringsOf(rec(ft).geometry)) fillMask(mask, poly.map((r) => r.map(([x, y]) => L(x, y))), g);
    return {
      years: num(f.returnPeriodYears) ?? 0,
      inches: num(f.depthInches) ?? 0,
      deepestFt: Math.round((num(f.deepestWaterFeet) ?? 0) * 10) / 10,
      pondedSqFt: Math.round(num(f.pondedAreaSqFt) ?? 0),
      storedCuFt: Math.round(num(f.storedVolumeCuFt) ?? 0),
      wet: bits(mask),
    };
  });

  // surroundings: the study's model grid around the lot, its wet cells per storm, the catchment edge
  const mg = rec(wow.modelGrid);
  const bb = rec(mg.bbox);
  const elev = f32(mg.elevationBase64);
  let context: Json | null = null;
  const cw = num(mg.width), ch = num(mg.height), bw = num(bb.westLng), be = num(bb.eastLng), bs = num(bb.southLat), bn = num(bb.northLat);
  let ctxBox: [number, number, number, number] | null = null;
  if (elev && cw && ch && bw !== null && be !== null && bs !== null && bn !== null && elev.length === cw * ch) {
    const dLon = (be - bw) / cw, dLat = (bn - bs) / ch;
    const mLonM = CONTEXT_MARGIN_M / frame.mLon, mLatM = CONTEXT_MARGIN_M / frame.mLat;
    const lw = Math.min(...ring.map((p) => p[0])) - mLonM, le = Math.max(...ring.map((p) => p[0])) + mLonM;
    const ls = Math.min(...ring.map((p) => p[1])) - mLatM, ln = Math.max(...ring.map((p) => p[1])) + mLatM;
    const c0 = Math.max(0, Math.floor((lw - bw) / dLon)), c1 = Math.min(cw - 1, Math.ceil((le - bw) / dLon));
    const r0 = Math.max(0, Math.floor((bn - ln) / dLat)), r1 = Math.min(ch - 1, Math.ceil((bn - ls) / dLat));
    const nx = c1 - c0 + 1, ny = r1 - r0 + 1;
    if (nx > 2 && ny > 2) {
      const sub = new Float32Array(nx * ny);
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) sub[r * nx + c] = elev[(r0 + r) * cw + c0 + c]!;
      const wet = frames.map((raw) => {
        const d = f32(rec(raw).pondingDepthBase64);
        const m = new Uint8Array(nx * ny);
        if (d && d.length === cw * ch) for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) if (d[(r0 + r) * cw + c0 + c]! > 0.025) m[r * nx + c] = 1;
        return bits(m);
      });
      // cell centres in model metres: first column's centre, top row's centre, and the step
      const [x0, yTop] = L(bw + (c0 + 0.5) * dLon, bn - (r0 + 0.5) * dLat);
      const [x1, yBot] = L(bw + (c1 + 0.5) * dLon, bn - (r1 + 0.5) * dLat);
      const catchment = (layers?.catchment ?? []).flatMap((c) => ringsOf(c.geometry).map((poly) => poly[0]!.map(([x, y]) => L(x, y))));
      context = {
        nx, ny, x0, x1, yTop, yBot,
        elev: Buffer.from(sub.buffer).toString("base64"),
        wet, catchment,
      };
      ctxBox = [bw + c0 * dLon, bn - (r1 + 1) * dLat, bw + (c1 + 1) * dLon, bn - r0 * dLat];
    }
  }
  const inCtx = ([x, y]: [number, number]) => !context || (x >= Number(context.x0) - 20 && x <= Number(context.x1) + 20 && y >= Number(context.yBot) - 20 && y <= Number(context.yTop) + 20);

  const zones = (layers?.zones ?? []).flatMap((z) => ringsOf(z.geometry).map((poly) => ({ c: z.concentration, rings: poly.map((r) => r.map(([x, y]) => L(x, y))) })));
  const paths = (layers?.flowPaths ?? []).map((p) => ({ s: p.strength, pts: arr(p.coordinates).map((c) => L(Number(arr(c)[0]), Number(arr(c)[1]))).filter(inCtx) })).filter((p) => p.pts.length > 1);
  const exits = arr(bare ? [] : s.flowExits).map((e) => { const [x, y] = L(Number(rec(e).lng), Number(rec(e).lat)); return { x, y, bearing: num(rec(e).bearingDeg) ?? 0, to: typeof rec(e).receivingAddress === "string" ? String(rec(e).receivingAddress).replace(/\s+,/g, ",").trim() : null }; });
  const buildings = arr(rec(s.buildings).rings)
    .map((r) => arr(r).map((c) => L(Number(arr(c)[0]), Number(arr(c)[1]))))
    .filter((r) => r.length > 2 && r.some(inCtx));
  // bare: the only ground figures are the heights the model itself holds
  const toFt = (m: number) => Math.round((m / 0.3048) * 10) / 10;
  const ex = rec(s.reportExtras), el = bare ? { lowFt: toFt(grid.minZ), highFt: toFt(grid.maxZ) } : rec(ex.elevation), fl = bare ? {} : rec(ex.floor), st = bare ? {} : rec(s.stats);
  const facts = {
    lowFt: num(el.lowFt), highFt: num(el.highFt), meanSlopePct: num(el.meanSlopePct), maxSlopePct: num(el.maxSlopePct),
    floorFt: num(fl.suggestedFt), floorBasis: typeof fl.basis === "string" ? fl.basis : null, pondingAtLowFt: num(fl.pondingFt), marginFt: num(fl.marginFt),
    catchmentAcres: num(st.catchmentAreaSqFt) !== null ? Math.round((num(st.catchmentAreaSqFt)! / 43560) * 10) / 10 : null,
    curveNumber: num(st.curveNumber), soil: typeof st.hydrologicSoilGroup === "string" ? st.hydrologicSoilGroup : null,
  };

  const lw = Math.min(...ring.map((p) => p[0])), le = Math.max(...ring.map((p) => p[0])), ls = Math.min(...ring.map((p) => p[1])), ln = Math.max(...ring.map((p) => p[1]));
  const [lotTiles, ctxTiles] = await Promise.all([
    tilesOver(lw, ls, le, ln, 18, 24),
    ctxBox ? tilesOver(ctxBox[0], ctxBox[1], ctxBox[2], ctxBox[3], 16, 16) : Promise.resolve([]),
  ]);

  const out = {
    v: 2,
    parcelId,
    address,
    grid: { nx: grid.nx, ny: grid.ny },
    glb: grid.glb.toString("base64"),
    frame,
    lot: ring.map(([x, y]) => L(x, y)),
    storms,
    activeStorm: Math.min(Math.max(0, num(wow.activeStormIndex) ?? storms.length - 1), Math.max(0, storms.length - 1)),
    zones, paths, exits, buildings,
    // The footprints carry no height. The study's blockHeightMeters is how far it raises the ground to route water
    // around a building, not how tall the building is, so the card does not draw it.
    buildingHeightM: DEFAULT_BUILDING_HEIGHT_M,
    facts,
    tiles: lotTiles,
    context: context ? { ...context, tiles: ctxTiles } : null,
    sources: bare
      ? "Ground: Smart Site terrain model (USGS 3DEP). Aerial: Mapbox."
      : "Ground: Smart Site terrain model (USGS 3DEP). Water, flow and floor: Smart Site flood study. Aerial: Mapbox.",
  };
  return { ok: true, json: JSON.stringify(out) };
}

export function chunkSiteModel(parcelId: string, text: string, offset: number) {
  const start = Math.max(0, Math.min(offset, text.length));
  const end = Math.min(text.length, start + SITE_MODEL_CHUNK_CHARS);
  return { parcelId, state: "ready" as const, chunk: text.slice(start, end), offset: start, total: text.length, next: end < text.length ? end : null };
}
