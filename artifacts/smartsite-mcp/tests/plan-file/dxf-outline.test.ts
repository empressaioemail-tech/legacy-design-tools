import { describe, expect, it } from "vitest";

import { readDxfOutline } from "../../src/plan-file/dxf-outline.js";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const pair = (c: number, v: string | number): string => `${c}\n${v}\n`;

function header(insunits?: number): string {
  let s = pair(0, "SECTION") + pair(2, "HEADER") + pair(9, "$ACADVER") + pair(1, "AC1027");
  if (insunits !== undefined) s += pair(9, "$INSUNITS") + pair(70, insunits);
  return s + pair(0, "ENDSEC");
}
function lw(layer: string, pts: Array<[number, number] | [number, number, number]>, closed = true, extra = ""): string {
  let s = pair(0, "LWPOLYLINE") + pair(8, layer) + extra + pair(90, pts.length) + pair(70, closed ? 1 : 0);
  for (const p of pts) {
    s += pair(10, p[0]) + pair(20, p[1]);
    if (p.length === 3) s += pair(42, p[2]);
  }
  return s;
}
function dxf(entities: string, insunits?: number, eof = true): string {
  const h = insunits === undefined ? "" : header(insunits);
  return h + pair(0, "SECTION") + pair(2, "ENTITIES") + entities + pair(0, "ENDSEC") + (eof ? pair(0, "EOF") : "");
}
const rect = (w: number, d: number, ox = 0, oy = 0): Array<[number, number]> => [
  [ox, oy], [ox + w, oy], [ox + w, oy + d], [ox, oy + d],
];
// L-shape 40 x 30 ft with a 20 x 15 notch cut: area 900 sq ft
const L_IN = [[0, 0], [480, 0], [480, 180], [240, 180], [240, 360], [0, 360]] as Array<[number, number]>;
const shoelace = (r: Array<[number, number]>): number =>
  r.reduce((a, p, i) => a + p[0] * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * p[1], 0) / 2;

describe("readDxfOutline", () => {
  it("reads an L-shaped house in inches from the header", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", L_IN), 1)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.units).toBe("inches");
    expect(r.unitsFrom).toBe("header");
    expect(r.layer).toBe("A-WALL");
    expect(r.ringFt).toHaveLength(6);
    expect(r.areaSqFt).toBe(Math.round((480 * 180 + 240 * 180) / 144));
    expect(r.widthFt).toBe(40);
    expect(r.depthFt).toBe(30);
    expect(shoelace(r.ringFt)).toBeGreaterThan(0);
    // centred on the centroid
    const a = shoelace(r.ringFt);
    let cx = 0, cy = 0;
    r.ringFt.forEach((p, i) => {
      const q = r.ringFt[(i + 1) % r.ringFt.length]!;
      const cr = p[0] * q[1] - q[0] * p[1];
      cx += (p[0] + q[0]) * cr;
      cy += (p[1] + q[1]) * cr;
    });
    expect(Math.abs(cx / (6 * a))).toBeLessThan(0.01);
    expect(Math.abs(cy / (6 * a))).toBeLessThan(0.01);
    expect(r.notes.join(" ")).toMatch(/inches from the drawing's header/);
  });

  it("makes a clockwise drawing counter-clockwise and drops a repeated closing point", () => {
    const cw = [...rect(40, 30)].reverse();
    const r = readDxfOutline(enc(dxf(lw("A-WALL", [...cw, cw[0]!], false), 2)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ringFt).toHaveLength(4);
    expect(shoelace(r.ringFt)).toBeGreaterThan(0);
    expect(r.areaSqFt).toBe(1200);
  });

  it("reads a feet header", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", rect(40, 30)), 2)));
    expect(r.ok && r.units).toBe("feet");
    expect(r.ok && r.widthFt).toBe(40);
  });

  it("guesses millimeters with a note when there is no header and one unit fits", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", rect(14000, 9000)))));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.unitsFrom).toBe("guessed");
    expect(r.units).toBe("millimeters");
    expect(r.widthFt).toBe(45.9);
    expect(r.notes.join(" ")).toMatch(/guessed/);
  });

  it("prefers feet when feet and another unit both fit, and says which other", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", rect(60, 40)))));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.units).toBe("feet");
    expect(r.unitsFrom).toBe("guessed");
    expect(r.widthFt).toBe(60);
    expect(r.notes.join(" ")).toMatch(/If it is drawn in .*meters.*, tell me\./);
  });

  it("prefers inches over centimeters when feet does not fit", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", rect(720, 480)))));
    expect(r.ok && r.units).toBe("inches");
    expect(r.ok && r.widthFt).toBe(60);
  });

  it("refuses units_unknown when no unit gives a house-sized outline", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", rect(2, 1.5)))));
    expect(r).toMatchObject({ ok: false, reason: "units_unknown" });
  });

  it("prefers the building layer over a bigger site shape", () => {
    const e = lw("PROPERTY-LINE", rect(100, 80, -20, -20)) + lw("SITE", rect(90, 70)) + lw("A-WALL", rect(40, 30, 10, 10));
    const r = readDxfOutline(enc(dxf(e, 2)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.layer).toBe("A-WALL");
    expect(r.widthFt).toBe(40);
    expect(r.candidates).toBe(3);
  });

  it("takes the largest shape overall, with a note, when no layer looks like a building", () => {
    const e = lw("X-1", rect(20, 20)) + lw("X-2", rect(50, 40));
    const r = readDxfOutline(enc(dxf(e, 2)));
    expect(r.ok && r.widthFt).toBe(50);
    expect(r.ok && r.notes.join(" ")).toMatch(/No layer looked like/);
  });

  it("approximates bulge arcs with a bounded number of segments", () => {
    const pts: Array<[number, number, number]> = [[0, 0, 0], [40, 0, 1], [40, 30, 0], [0, 30, 0]];
    const r = readDxfOutline(enc(dxf(lw("A-WALL", pts), 2)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ringFt.length).toBeGreaterThan(4);
    expect(r.ringFt.length).toBeLessThanOrEqual(4 + 16);
  });

  it("reads a closed POLYLINE with VERTEX records", () => {
    let e = pair(0, "POLYLINE") + pair(8, "A-WALL") + pair(70, 1);
    for (const p of rect(40, 30)) e += pair(0, "VERTEX") + pair(8, "A-WALL") + pair(10, p[0]) + pair(20, p[1]);
    e += pair(0, "SEQEND");
    const r = readDxfOutline(enc(dxf(e, 2)));
    expect(r.ok && r.areaSqFt).toBe(1200);
  });

  it("closes a loop made only of LINEs", () => {
    const rc = rect(40, 30);
    let e = "";
    rc.forEach((p, i) => {
      const q = rc[(i + 1) % 4]!;
      e += pair(0, "LINE") + pair(8, "A-WALL") + pair(10, p[0]) + pair(20, p[1]) + pair(11, q[0]) + pair(21, q[1]);
    });
    const r = readDxfOutline(enc(dxf(e, 2)));
    expect(r.ok && r.areaSqFt).toBe(1200);
  });

  it("refuses no_closed_outline for open shapes", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", rect(40, 30), false), 2)));
    expect(r).toMatchObject({ ok: false, reason: "no_closed_outline" });
  });

  it("ignores paper space", () => {
    const e = lw("A-WALL", rect(40, 30), true, pair(67, 1));
    expect(readDxfOutline(enc(dxf(e, 2)))).toMatchObject({ ok: false, reason: "no_closed_outline" });
  });

  it("notes skipped blocks and hatches", () => {
    const e = lw("A-WALL", rect(40, 30)) + pair(0, "INSERT") + pair(2, "DOOR") + pair(0, "HATCH") + pair(8, "A-HATCH");
    const r = readDxfOutline(enc(dxf(e, 2)));
    expect(r.ok && r.notes.join(" ")).toMatch(/Skipped 1 block and 1 hatch\./);
  });

  it("refuses a binary DXF", () => {
    const r = readDxfOutline(enc("AutoCAD Binary DXF\r\n\x1a\x00rest"));
    expect(r).toMatchObject({ ok: false, reason: "binary_dxf" });
    expect(!r.ok && r.message).toMatch(/ASCII DXF/);
  });

  it("refuses a file that is not a DXF", () => {
    expect(readDxfOutline(enc("hello there\nthis is a letter\n"))).toMatchObject({ ok: false, reason: "not_dxf" });
    expect(readDxfOutline(new Uint8Array(0))).toMatchObject({ ok: false, reason: "not_dxf" });
  });

  it("refuses a truncated file", () => {
    const full = dxf(lw("A-WALL", rect(40, 30)), 2, false);
    expect(readDxfOutline(enc(full))).toMatchObject({ ok: false, reason: "truncated" });
    expect(readDxfOutline(enc(full.slice(0, full.length - 15)))).toMatchObject({ ok: false, reason: "truncated" });
  });

  it("refuses too many entities, and too large a file", () => {
    const e = lw("A-WALL", rect(40, 30)).repeat(10);
    expect(readDxfOutline(enc(dxf(e, 2)), { maxEntities: 5 })).toMatchObject({ ok: false, reason: "too_many_entities" });
    expect(readDxfOutline(enc(dxf(e, 2)), { maxBytes: 50 })).toMatchObject({ ok: false, reason: "too_large" });
  });

  it("refuses too small and too big outlines", () => {
    expect(readDxfOutline(enc(dxf(lw("A-WALL", rect(8, 8)), 2)))).toMatchObject({ ok: false, reason: "too_small" });
    expect(readDxfOutline(enc(dxf(lw("A-WALL", rect(600, 100)), 2)))).toMatchObject({ ok: false, reason: "too_big" });
  });

  it("finishes a hostile huge-vertex file within the wall clock", () => {
    let e = pair(0, "LWPOLYLINE") + pair(8, "A-WALL") + pair(90, 3_000_000) + pair(70, 1);
    for (let i = 0; i < 600_000; i++) e += "10\n" + (i % 977) + "\n20\n" + (i % 1013) + "\n42\n99999999999\n";
    const t = Date.now();
    const r = readDxfOutline(enc(dxf(e, 2)), { maxMillis: 1500 });
    expect(Date.now() - t).toBeLessThan(4000);
    expect(r.ok === false || r.ok === true).toBe(true);
    if (!r.ok) expect(["too_large", "no_closed_outline", "too_big"]).toContain(r.reason);
  });

  it("refuses with too_large when the point budget is spent", () => {
    const r = readDxfOutline(enc(dxf(lw("A-WALL", rect(40, 30)).repeat(50), 2)), { maxPoints: 20 });
    expect(r).toMatchObject({ ok: false, reason: "too_large" });
  });

  it("simplifies an outline with more than 200 points", () => {
    const pts: Array<[number, number]> = [];
    const n = 1000;
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      const rad = 30 + 0.8 * Math.sin(a * 40);
      pts.push([Math.cos(a) * rad, Math.sin(a) * rad]);
    }
    const r = readDxfOutline(enc(dxf(lw("A-WALL", pts), 2)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ringFt.length).toBeLessThanOrEqual(200);
    expect(r.ringFt.length).toBeGreaterThanOrEqual(4);
    expect(shoelace(r.ringFt)).toBeGreaterThan(0);
  });
});
