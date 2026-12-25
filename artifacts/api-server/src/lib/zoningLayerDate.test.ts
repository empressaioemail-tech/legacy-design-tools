/** The layer date on the ledger path: cell -> zoning fact -> brief section, and the stub's display value. */

import { afterEach, describe, expect, it } from "vitest";
import {
  memoryParcelRecordStore,
  resetParcelRecordQueryableForTests,
  setParcelRecordQueryableForTests,
} from "./parcelRecordCellRead";
import { composeZoningBriefSectionFromParcelRecord } from "./r1BriefCompose";
import { zoningDisplay } from "./smartSiteStubValues";
import { ZONING_DISTRICT_RAIL_KEY, zoningFactFromParcelRecord } from "./zoningFactFromParcelRecord";

const PARCEL = "48113:100";

afterEach(() => {
  resetParcelRecordQueryableForTests();
});

async function sectionFor(extra: Record<string, unknown>) {
  setParcelRecordQueryableForTests(
    memoryParcelRecordStore({
      cells: [
        {
          placeKey: PARCEL,
          railKey: ZONING_DISTRICT_RAIL_KEY,
          cellState: { kind: "value", value: "R-1", source: "tx_zoning_district_staging", ...extra },
        },
      ],
    }),
  );
  const fact = await zoningFactFromParcelRecord(PARCEL);
  if (fact.state !== "present") throw new Error(`expected present, got ${fact.state}`);
  return {
    data: composeZoningBriefSectionFromParcelRecord(fact, null).data as Record<string, unknown>,
    stub: zoningDisplay(fact.district, fact.layerDate),
  };
}

describe("zoning layer date (ledger path)", () => {
  it("carries a stale layer's date into the section and words it on the stub value", async () => {
    const s = await sectionFor({ layerDate: "2020-05-07" });
    expect(s.data.layerDate).toBe("2020-05-07");
    expect(s.stub).toBe("R-1, zoning map dated 2020");
  });

  it("carries a current-year date but words nothing", async () => {
    const date = `${new Date().getUTCFullYear()}-01-01`;
    const s = await sectionFor({ layerDate: date });
    expect(s.data.layerDate).toBe(date);
    expect(s.stub).toBe("R-1");
  });

  it("adds nothing when the cell states no layer date", async () => {
    const s = await sectionFor({});
    expect(s.data).not.toHaveProperty("layerDate");
    expect(s.stub).toBe("R-1");
  });
});
