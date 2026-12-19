import { describe, expect, it, vi, beforeEach } from "vitest";
import { wireFindParcelForMap } from "../src/map-tool-wire.js";
import type { CortexClientConfig } from "../src/cortex-client.js";

const config = { baseUrl: "https://cortex.test" } satisfies CortexClientConfig;

const mockCortexFetch = vi.fn();
vi.mock("../src/cortex-client.js", () => ({
  cortexFetch: (...args: unknown[]) => mockCortexFetch(...args),
}));

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

async function wire(body: Record<string, unknown>) {
  return JSON.parse(
    await wireFindParcelForMap(config, "u_test", JSON.stringify(body), false),
  ) as Record<string, unknown>;
}

beforeEach(() => {
  mockCortexFetch.mockReset();
  process.env.SMARTSITE_MAP_WIRE = "1";
});

describe("find_parcel map panel: address vs id missClassDisplayText (S03)", () => {
  it("address no-hit uses address wording when lookupQuery is present", async () => {
    const out = await wire({
      hits: [],
      missClass: "no-hit",
      lookupQuery: "106 E Jackson St, Burnet, TX 78611",
    });
    expect(out.missClassDisplayText).toBe(
      "No property at this address is on record yet.",
    );
    expect(out.mapPanelNote).toBe("No property at this address is on record yet.");
  });

  it("parcel-node-id parcel_not_found keeps id wording", async () => {
    mockCortexFetch.mockResolvedValue(
      respond({ error: "parcel_not_found", parcelNodeId: "48053:22884", parcelExists: false }, 404),
    );
    const out = await wire({
      hits: [{ parcelNodeId: "48053:22884", source: "parcel-node-id" }],
      lookupQuery: "48053:22884",
    });
    expect(out.missClassDisplayText).toBe("No parcel with this id is on record.");
    expect(out.mapPanelNote).toBe("No parcel with this id is on record.");
  });

  it("address containment miss (brief 404) uses address wording", async () => {
    mockCortexFetch.mockResolvedValue(
      respond({ error: "parcel_not_found", parcelNodeId: "48053:22884", parcelExists: false }, 404),
    );
    const out = await wire({
      hits: [
        {
          parcelNodeId: "48053:22884",
          source: "address-point-containment",
          situsAddress: "220 S Pierce St, Burnet, TX 78611",
        },
      ],
      lookupQuery: "220 S Pierce St, Burnet, TX 78611",
    });
    expect(out.missClassDisplayText).toBe("No property at this address is on record.");
  });
});