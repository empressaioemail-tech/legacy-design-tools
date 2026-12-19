import { describe, expect, it, vi } from "vitest";

const mode = vi.hoisted(() => ({ value: "off" as "off" | "shadow" | "on" }));

vi.mock("./oneDoorReaderClient", () => ({
  readOneDoorRecord: async () => ({ kind: "unavailable", reason: "test", mode: mode.value }),
  oneDoorModeOf: (read: { mode: string }) => read.mode,
}));

const { oneDoorServesParcel } = await import("./oneDoorCountyScope");

describe("oneDoorServesParcel: served = on only", () => {
  it("does not admit a shadow county", async () => {
    mode.value = "shadow";
    expect(await oneDoorServesParcel("48485:1")).toBe(false);
  });
  it("does not admit an off county", async () => {
    mode.value = "off";
    expect(await oneDoorServesParcel("48339:1")).toBe(false);
  });
  it("admits an on county", async () => {
    mode.value = "on";
    expect(await oneDoorServesParcel("48053:1")).toBe(true);
  });
});
