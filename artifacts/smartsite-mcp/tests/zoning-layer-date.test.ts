/**
 * A stale city zoning layer says how old it is (Nick 12-24). The date is the zoningDistrict cell's `layerDate`,
 * served by the reader in the fact's `detail`; shown only when its year is before the current year.
 */

import { describe, expect, it } from "vitest";
import { composeOneDoorBriefBody } from "../../api-server/src/lib/oneDoor/oneDoorSurfaces.ts";
import { parseOneDoorRecord } from "../../api-server/src/lib/oneDoor/oneDoorReaderClient.ts";
import { composeOneDoorSmartSiteStub } from "../../api-server/src/lib/oneDoor/oneDoorStub.ts";
import { answerFirstSingleHtml } from "../src/card/answer-first-html.js";
import { detailHtml } from "../src/card/detail-html.js";
import { parcelFactSubheadHtml, parseToolResult } from "../src/card/panel-lib.js";
import { attachInlineCard } from "../src/inline-card.js";
import { zoningDateNote } from "../src/zoning-date.js";

const PARCEL = "48375:100";
const SOURCE = { adapter: "tx_zoning_district_staging", vintage: "2026-12-24", asOf: "2026-12-24" };
const THIS_YEAR = new Date().getUTCFullYear();

function record(detail?: Record<string, unknown>) {
  return parseOneDoorRecord(
    {
      parcelNodeId: PARCEL,
      countyFips: "48375",
      contract: "one-door-v1",
      mode: "on",
      readAt: "2026-12-24T12:00:00.000Z",
      facts: {
        situsAddress: { state: "value", value: "101 SYNTHETIC WAY", words: "", source: SOURCE },
        zoningDistrict: { state: "value", value: "R-1", words: "", source: SOURCE, ...(detail ? { detail } : {}) },
      },
    },
    PARCEL,
  )!;
}

function surfaces(detail?: Record<string, unknown>) {
  const body = composeOneDoorBriefBody({
    runId: "pe-r1-test.test",
    parcelNodeId: PARCEL,
    record: record(detail),
    draw: {
      node: PARCEL,
      kind: "parcel",
      label: "101 SYNTHETIC WAY",
      url: "",
      asOf: null,
      frame: { units: "ft", origin: "centroid", yAxis: "true-north", convertedFrom: "local-enu-m", factor: "us-survey-foot", quality: "gis-approximate", anchor: null },
      ring: [[10, 10], [-10, 10], [-10, -10], [10, -10]],
      attrs: {},
      overlays: [],
      confidence: "seed",
    },
  });
  const withCard = attachInlineCard(body, "https://smartsite.cloud/card#t");
  const model = parseToolResult(JSON.stringify(withCard));
  const card = withCard.inlineCard as { facts: Array<{ label: string; value: string }> };
  return {
    zoningRow: card.facts.find((f) => f.label === "Zoning")?.value,
    stub: composeOneDoorSmartSiteStub(PARCEL, record(detail)).values?.zoning,
    html: [
      answerFirstSingleHtml(model),
      detailHtml(model, { groundOn: false, floodOn: false, envelopeOn: false, linesOn: true, sheet: "low" }),
      parcelFactSubheadHtml(model.sections ?? []),
    ],
  };
}

describe("zoning layer date on the Smart Site card", () => {
  it("shows the year next to the district when the layer is older than this year", () => {
    const s = surfaces({ layerDate: "2021-03-01" });
    expect(s.zoningRow).toBe("R-1, zoning map dated 2021");
    expect(s.stub).toBe("R-1, zoning map dated 2021");
    for (const html of s.html) expect(html).toContain("R-1, zoning map dated 2021");
  });

  it("shows nothing new for a layer dated this year", () => {
    const s = surfaces({ layerDate: `${THIS_YEAR}-01-01` });
    expect(s.zoningRow).toBe("R-1");
    expect(s.stub).toBe("R-1");
    for (const html of s.html) expect(html).not.toContain("zoning map dated");
  });

  it("shows nothing when the cell states no layer date", () => {
    const s = surfaces();
    expect(s.zoningRow).toBe("R-1");
    expect(s.stub).toBe("R-1");
    for (const html of s.html) expect(html).not.toContain("zoning map dated");
  });

  it("ignores a value that is not a date", () => {
    for (const bad of [null, 2021, "", "March 2021", "layer-date:2021-03-01"]) expect(zoningDateNote(bad)).toBeNull();
    expect(zoningDateNote("2020-05-07", new Date("2026-12-24T00:00:00Z"))).toBe("zoning map dated 2020");
  });
});
