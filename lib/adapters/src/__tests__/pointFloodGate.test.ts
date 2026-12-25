/**
 * Single-point flood reads are Texas-only: a Florida (12xxx) parcel or point is
 * refused with a declared reason and no upstream flood value is read.
 */
import { describe, expect, it, vi } from "vitest";
import { femaNfhlAdapter } from "../federal/fema-nfhl";
import { bastropFloodAdapter } from "../local/bastrop-tx";
import { pointFloodRefusal, POINT_FLOOD_REFUSAL_REASON } from "../pointFloodGate";
import { runAdapters } from "../runner";
import type { AdapterContext } from "../types";

const MIAMI = { latitude: 25.7743, longitude: -80.1937 };
const AUSTIN = { latitude: 30.2672, longitude: -97.7431 };

describe("pointFloodRefusal", () => {
  it("refuses a 12xxx county and a point outside Texas", () => {
    expect(pointFloodRefusal({ countyFips: "12086" })).toBe(POINT_FLOOD_REFUSAL_REASON);
    expect(pointFloodRefusal(MIAMI)).toBe(POINT_FLOOD_REFUSAL_REASON);
    // A junk Texas state on a Florida point does not make it Texas.
    expect(pointFloodRefusal({ ...MIAMI, stateKey: "texas", state: "TX" })).toBe(POINT_FLOOD_REFUSAL_REASON);
    // A 12xxx parcel whose point was geocoded into Texas (junk 75xxx ZIP) stays Florida.
    expect(pointFloodRefusal({ ...AUSTIN, countyFips: "12086" })).toBe(POINT_FLOOD_REFUSAL_REASON);
  });

  it("does not refuse Texas, including when the state is unknown", () => {
    expect(pointFloodRefusal(AUSTIN)).toBeNull();
    expect(pointFloodRefusal({ ...AUSTIN, stateKey: null, state: null })).toBeNull();
    expect(pointFloodRefusal({ ...AUSTIN, state: "Texas" })).toBeNull();
    expect(pointFloodRefusal({ ...AUSTIN, stateKey: "texas", state: "LA" })).toBeNull();
    expect(pointFloodRefusal({ countyFips: "48453" })).toBeNull();
    expect(pointFloodRefusal({ latitude: 31.76, longitude: -106.49 })).toBeNull(); // El Paso
  });

  it("refuses a neighbouring state inside the envelope when the request names it", () => {
    expect(pointFloodRefusal({ latitude: 32.52, longitude: -93.75, state: "LA" })).not.toBeNull();
  });
});

describe("point flood adapters", () => {
  const florida: AdapterContext = {
    parcel: { ...MIAMI, state: "FL" },
    jurisdiction: { stateKey: null, localKey: null },
  };

  it("FEMA: declared no-coverage, no upstream call, no cache read", async () => {
    const fetchImpl = vi.fn();
    const cache = { get: vi.fn(), put: vi.fn() };
    const [outcome] = await runAdapters({
      adapters: [femaNfhlAdapter],
      context: { ...florida, fetchImpl },
      cache,
    });
    expect(outcome?.status).toBe("no-coverage");
    expect(outcome?.error?.message).toBe(POINT_FLOOD_REFUSAL_REASON);
    expect(outcome?.result).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(cache.get).not.toHaveBeenCalled();
    await expect(femaNfhlAdapter.run({ ...florida, fetchImpl })).rejects.toMatchObject({ code: "no-coverage" });
  });

  it("Bastrop floodplain refuses a Florida point even if the jurisdiction resolved to Bastrop", async () => {
    const fetchImpl = vi.fn();
    const [outcome] = await runAdapters({
      adapters: [bastropFloodAdapter],
      context: { parcel: MIAMI, jurisdiction: { stateKey: "texas", localKey: "bastrop-tx" }, fetchImpl },
    });
    expect(outcome?.status).toBe("no-coverage");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
