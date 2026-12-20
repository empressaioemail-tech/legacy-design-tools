import { describe, expect, it } from "vitest";
import { composeSmartSiteStub } from "./smartSiteStub";
import {
  composeDisplaySitusLine,
  formatTxgioDisplaySitus,
  titleCaseCityName,
} from "./situsCompose";

/**
 * Lane S07 statewide 12-19. Card / find_parcel titles must carry city+ZIP,
 * title-case city, preserve ordinals on the raw street line, omit empty slots,
 * and never back-fill a withheld unreadable situs.
 */
describe("S07 card title / display situs (lane acceptance)", () => {
  it("titleCaseCityName: odd-case and internal caps", () => {
    expect(titleCaseCityName("Marble falls")).toBe("Marble Falls");
    expect(titleCaseCityName("McKinney")).toBe("McKinney");
    expect(titleCaseCityName("DeSoto")).toBe("DeSoto");
    expect(titleCaseCityName("AUSTIN")).toBe("Austin");
    expect(titleCaseCityName("McAllen")).toBe("McAllen");
    expect(titleCaseCityName("LaGrange")).toBe("LaGrange");
    expect(titleCaseCityName("McGregor")).toBe("McGregor");
  });

  it("Austin 48453:192779-shaped row: full line with 2ND, Austin, TX 78701", () => {
    expect(
      formatTxgioDisplaySitus({
        situsAddress: "301 W 2ND ST, Austin, TX 78701",
        situsCity: "Austin",
        situsState: "TX",
        situsZip: "78701",
      }),
    ).toBe("301 W 2ND ST, Austin, TX 78701");
  });

  it("Marble Falls 48053:28325-shaped row: title-cases city from column", () => {
    expect(
      formatTxgioDisplaySitus({
        situsAddress: "800 3RD ST , , TX",
        situsCity: "Marble falls",
        situsState: "TX",
        situsZip: "78654",
      }),
    ).toBe("800 3RD ST, Marble Falls, TX 78654");
  });

  it("missing city and ZIP → street and state only, no empty slots", () => {
    expect(
      composeDisplaySitusLine({
        situsAddress: "800 3RD ST , , TX",
        situsCity: null,
        situsState: "TX",
        situsZip: null,
      }),
    ).toBe("800 3RD ST, TX");
  });

  it("withheld unreadable situs is not back-filled from columns", () => {
    expect(
      composeDisplaySitusLine({
        situsAddress: ", ,",
        situsCity: "Austin",
        situsState: "TX",
        situsZip: "78701",
      }),
    ).toBe(", ,");
  });

  it("stub label uses display compose (card title source on free lookup)", () => {
    const stub = composeSmartSiteStub({
      parcelNodeId: "48053:28325",
      facets: {
        baseFacts: {
          situsAddress: "800 3RD ST , , TX",
          situsCity: "Marble falls",
          situsState: "TX",
          situsZip: "78654",
        },
      },
      flood: { attempted: false },
    });
    expect(stub.label).toBe("800 3RD ST, Marble Falls, TX 78654");
  });
});