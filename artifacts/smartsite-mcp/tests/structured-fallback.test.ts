import { describe, expect, it } from "vitest";
import { parseToolContent, parseToolResult } from "../src/card/panel-lib.js";

/* Grok (12-12 retest): the card got structuredContent with 19 keys and a JSON text part, and
   drew "Nothing to draw". The structured copy was trimmed; the text part is the full record. */
const full = {
  parcelNodeId: "48053:49296",
  draw: {
    node: "48053:49296",
    kind: "parcel",
    label: "1202 S WATER STREET",
    url: "https://smartsite.cloud/p/48053:49296",
    attrs: {},
    overlays: [],
    ring: [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
  },
  cardContract: "single-parcel",
};
const trimmed = { answerGuidance: "Answer as Smart Site.", runId: "r1", mode: "one-door-reader-v1", oneDoorMode: "on" };

describe("structuredContent trimmed by the host", () => {
  it("the fixtures mean what the test says: trimmed alone has nothing to draw, full does", () => {
    expect(["empty", "unreadable"]).toContain(parseToolResult(JSON.stringify(trimmed)).kind);
    expect(["empty", "unreadable"]).not.toContain(parseToolResult(JSON.stringify(full)).kind);
  });

  it("falls back to the full JSON text part when the structured copy has nothing to draw", () => {
    const m = parseToolContent({ content: [{ type: "text", text: JSON.stringify(full) }], structuredContent: trimmed });
    expect(m.kind).toBe(parseToolResult(JSON.stringify(full)).kind);
    expect(["empty", "unreadable"]).not.toContain(m.kind);
  });

  it("keeps the structured copy when it draws, even if the text differs", () => {
    const m = parseToolContent({ content: [{ type: "text", text: JSON.stringify(trimmed) }], structuredContent: full });
    expect(m.kind).toBe(parseToolResult(JSON.stringify(full)).kind);
  });

  it("stays empty when neither copy draws, and never reads prose as the record", () => {
    expect(["empty", "unreadable"]).toContain(
      parseToolContent({ content: [{ type: "text", text: JSON.stringify(trimmed) }], structuredContent: trimmed }).kind,
    );
    expect(["empty", "unreadable"]).toContain(
      parseToolContent({ content: [{ type: "text", text: "Found parcel 48053:49296." }], structuredContent: trimmed }).kind,
    );
  });
});
