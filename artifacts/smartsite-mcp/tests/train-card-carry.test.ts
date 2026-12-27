/** Train 12-27: facts added by #967 and #980 reach the surfaces that shipped after those PRs were written. */
import { describe, expect, it } from "vitest";

import { carriedFacts } from "../src/card-host/full-read.js";
import { trimModelText } from "../src/model-record.js";
import { fullFacts } from "../src/property-card-v2/shape.js";

const read = (setbacks: Record<string, unknown>, zoning: Record<string, unknown> = { district: "R-1" }) => ({
  parcelNodeId: "48021:1",
  brief: {
    sections: [
      { id: "zoning", disposition: "present", data: zoning },
      { id: "setbacks-envelope", disposition: "present", data: setbacks },
    ],
  },
});
const rows = (data: Record<string, unknown>) => fullFacts(data).facts.find((g) => g.group === "Zoning and setbacks")!.rows;

describe("property card v2 rows", () => {
  it("whole lot: one Setbacks row that says so, on the card and on a share-key link", () => {
    const data = read({ frontFt: null, envelopeBasis: "whole_lot_no_setbacks_on_record" });
    const want = { label: "Setbacks", value: "Not judged. Whole lot: no setbacks on record", state: "ok" };
    expect(rows(data)).toContainEqual(want);
    expect(rows(data).map((r) => r.label)).not.toContain("Front setback");
    expect(carriedFacts(data).flatMap((g) => g.rows)).toContainEqual(want);
  });

  it("with setbacks: the four rows as before", () => {
    const labels = rows(read({ frontFt: 25, envelopeBasis: "setbacks" })).map((r) => r.label);
    expect(labels).toContain("Front setback");
    expect(labels).not.toContain("Setbacks");
  });

  it("a stale zoning layer's date is next to the district", () => {
    const zoning = rows(read({}, { district: "R-1", layerDate: "2021-05-01" })).find((r) => r.label === "Zoning");
    expect(zoning?.value).toBe("R-1, zoning map dated 2021");
  });
});

describe("what the AI reads", () => {
  it("keeps draw.envelope's basis, note and area; still drops an envelope shape", () => {
    const text = (envelope: unknown) =>
      (trimModelText({ content: [{ type: "text", text: JSON.stringify({ parcelNodeId: "48021:1", draw: { envelope } }) }], isError: false }, undefined)
        .content[0] as { text: string }).text;
    const note = { envelopeBasis: "whole_lot_no_setbacks_on_record", note: "whole lot note", buildableAreaSqFt: 5000 };
    expect(text(note)).toContain("whole lot note");
    expect(text({ ring: [[0, 0]], something: "shape-only" })).not.toContain("shape-only");
  });
});
