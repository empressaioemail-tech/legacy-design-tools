import { describe, expect, it } from "vitest";

import { assembleReport } from "../src/card-v2/chunks.js";
import { creditNotice, parseProperty, parseStudies, toolPayload } from "../src/card-v2/contract.js";
import { fitCamera, isRasterTemplate, outlineRings, tileUrl, zoomAt } from "../src/card-v2/geo.js";
import { creditRequiredResult } from "../src/credits.js";
import { property } from "../scripts/card-v2/fixture.mjs";

const FILE = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
function chunkAt(offset: number, size = 300): Record<string, unknown> {
  const part = FILE.subarray(offset, offset + size);
  const end = offset + part.length;
  return {
    mime: "application/pdf",
    base64: Buffer.from(part).toString("base64"),
    offset,
    total: FILE.length,
    next: end < FILE.length ? end : null,
    fileName: "a/b.pdf",
    url: "https://mcp.smartsite.cloud/files/x",
  };
}

describe("card v2: report chunk assembly", () => {
  it("assembles every byte in order and carries the file name and link", async () => {
    const asked: number[] = [];
    const out = await assembleReport(async (offset) => (asked.push(offset), chunkAt(offset)));
    expect(asked).toEqual([0, 300, 600, 900]);
    expect(out.ok && Array.from(out.file.bytes)).toEqual(Array.from(FILE));
    expect(out.ok && out.file.fileName).toBe("a-b.pdf");
    expect(out.ok && out.file.url).toBe("https://mcp.smartsite.cloud/files/x");
  });

  it("hands a state reply back instead of a file", async () => {
    const out = await assembleReport(async () => ({ state: "preparing" }));
    expect(out).toEqual({ ok: false, data: { state: "preparing" } });
  });

  it("refuses a short file, a next that does not advance, and a chunk out of place", async () => {
    await expect(assembleReport(async (o) => ({ ...chunkAt(o), next: null }))).rejects.toThrow("report_short");
    await expect(assembleReport(async (o) => ({ ...chunkAt(o), next: 0 }))).rejects.toThrow("report_bad_next");
    await expect(assembleReport(async () => chunkAt(300))).rejects.toThrow("report_chunk_out_of_place");
  });
});

describe("card v2: contract parsing", () => {
  it("reads the fixture made from the committed record", () => {
    const m = parseProperty(property)!;
    expect(m.parcel.id).toBe("48021:32342");
    expect(m.flood).toEqual({ zone: "A", readAt: "point" });
    expect(Object.values(m.studies).map((s) => s.state)).toEqual(["not_started", "not_started", "not_started"]);
    expect(m.tiles.aerial).toContain("{z}");
  });

  it("keeps a property with no coordinate (no map), and takes http only on this machine", () => {
    const m = parseProperty({ ...property, parcel: { ...property.parcel, center: null, bbox: null, outline: null } })!;
    expect([m.parcel.center, m.parcel.bbox]).toEqual([null, null]);
    const local = (aerial: string) => parseProperty({ ...property, map: { tiles: { aerial }, attribution: "" } })!.tiles.aerial;
    expect(local("http://localhost:8787/t/{z}/{x}/{y}.jpg")).not.toBeNull();
    expect(local("http://localhost.example.com/t/{z}/{x}/{y}.jpg")).toBeNull();
  });

  it("reads the server's two other credit shapes and drops the link from the line", () => {
    const url = "https://smartsite.cloud/account/credits";
    for (const data of [{ state: "credit_required", message: `Add a card. ${url}`, creditsUrl: url }, { state: "not_started", message: `Add a card. ${url}`, creditsUrl: url }])
      expect(creditNotice(data, null)).toEqual({ message: "Add a card.", button: "Add credit", url });
    expect(creditNotice({ state: "ready", usesCredits: false }, url)).toBeNull();
  });

  it("refuses anything that is not v2 and fills missing studies with unknown", () => {
    expect(parseProperty({ v: 1 })).toBeNull();
    expect(parseProperty(null)).toBeNull();
    expect(parseProperty({ ...property, studies: [] })!.studies.flood.state).toBe("unknown");
    expect(parseStudies([{ kind: "nope" }, { kind: "flood", state: "odd" }]).map((s) => s.state)).toEqual(["unknown"]);
  });

  it("never carries owner rows, a flood share, or a non-https credits link", () => {
    const m = parseProperty({
      ...property,
      flood: { zone: "A", readAt: "point", share: 0.4 },
      facts: [{ group: "Parcel", rows: [{ label: "Owner name", value: "X", state: "ok" }, { label: "Acres", value: "1", state: "ok" }] }],
      account: { signedIn: true, canRun: true, creditsUrl: "javascript:alert(1)" },
    })!;
    expect(m.facts[0]!.rows.map((r) => r.label)).toEqual(["Acres"]);
    expect("share" in m.flood).toBe(false);
    expect(m.account.creditsUrl).toBeNull();
  });

  it("reads the server's credit_required result as it is built today", () => {
    const { data, isError } = toolPayload(creditRequiredResult({ message: "Add a card to keep going.", button: "Add card" }));
    expect(isError).toBe(true);
    expect(creditNotice(data, null)).toMatchObject({ message: "Add a card to keep going.", button: "Add card" });
    expect(creditNotice(data, null)!.url).toMatch(/^https:/);
  });
});

describe("card v2: map arithmetic", () => {
  it("fits the lot and zooms about a fixed point", () => {
    const bbox = property.parcel.bbox;
    const cam = fitCamera(bbox, 390, 492, 390, 492, 56);
    expect(cam.z).toBeGreaterThan(17);
    const same = zoomAt(cam, 195, 246, 390, 492, 2);
    expect(same.x).toBeCloseTo(cam.x, 9);
    expect(same.z).toBeCloseTo(cam.z + 1, 9);
  });

  it("takes raster templates only and reads polygon rings", () => {
    expect(isRasterTemplate("https://a/{z}/{x}/{y}.png")).toBe(true);
    expect(isRasterTemplate("https://a/{z}/{x}/{y}.pbf")).toBe(false);
    expect(isRasterTemplate("https://a/parcels.pmtiles")).toBe(false);
    expect(tileUrl("https://a/{z}/{x}/{y}.png", 3, 1, 2)).toBe("https://a/3/1/2.png");
    expect(tileUrl("https://a?bbox={bbox-epsg-3857}", 0, 0, 0)).toContain("-20037508");
    expect(outlineRings(property.parcel.outline)).toHaveLength(1);
    expect(outlineRings(null)).toEqual([]);
  });
});
