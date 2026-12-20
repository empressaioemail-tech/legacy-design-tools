import { describe, expect, it } from "vitest";
import { attachInlineCard } from "../src/inline-card.js";

describe("S07 inline card title (lane acceptance)", () => {
  it("prefers stub label over short draw.label for flat stub reads", () => {
    const host = {
      parcelNodeId: "48453:192779",
      label: "301 W 2ND ST, Austin, TX 78701",
      situs: "present",
      zoning: "unread",
      landUse: "unread",
      flood: "unread",
      draw: { label: "301 W 2 ST, TX 78701", ring: [] },
    };
    const card = attachInlineCard(host, null).inlineCard;
    expect(card?.title).toBe("301 W 2ND ST, Austin, TX 78701");
  });

  it("uses find_parcel hit situs when draw and label are absent", () => {
    const host = {
      parcelNodeId: "48053:28325",
      hits: [
        {
          parcelNodeId: "48053:28325",
          situsAddress: "800 3RD ST, Marble Falls, TX 78654",
        },
      ],
      situs: "present",
      zoning: "unread",
      landUse: "unread",
      flood: "unread",
    };
    const card = attachInlineCard(host, null).inlineCard;
    expect(card?.title).toBe("800 3RD ST, Marble Falls, TX 78654");
  });
});