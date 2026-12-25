/** The FEMA pin query is a point flood read: refused outside Texas, unchanged inside. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryGisLayerGeoJson } from "../brokerageGisLayers";

afterEach(() => vi.unstubAllGlobals());

describe("queryGisLayerGeoJson fema pin", () => {
  it("refuses a Florida point with a declared reason and no upstream call", async () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);
    await expect(
      queryGisLayerGeoJson({ layer: "fema", latitude: 25.7743, longitude: -80.1937 }),
    ).rejects.toMatchObject({ code: "no-coverage", message: expect.stringMatching(/Flood is not on record/) });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still queries FEMA for a Texas point", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ type: "FeatureCollection", features: [] }), {
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const result = await queryGisLayerGeoJson({ layer: "fema", latitude: 30.2672, longitude: -97.7431 });
    expect(result.queryMode).toBe("pin");
    expect(fetchImpl).toHaveBeenCalled();
  });
});
