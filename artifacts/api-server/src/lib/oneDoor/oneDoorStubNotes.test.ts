import { describe, expect, it } from "vitest";

import { composeOneDoorSmartSiteStub, NOT_ZONED_NOTE, NOT_ZONED_WHOLE_LOT_NOTE, WHOLE_LOT_NOTE } from "./oneDoorStub";
import type { OneDoorFact, OneDoorRecord } from "./oneDoorReaderClient";

const fact = (state: OneDoorFact["state"], value?: unknown): OneDoorFact => ({ state, ...(value === undefined ? {} : { value }), words: "", source: { adapter: null, vintage: null, asOf: null } });
const record = (facts: Record<string, OneDoorFact>): OneDoorRecord => ({ parcelNodeId: "48021:90001", countyFips: "48021", mode: "on", readAt: "2026-12-27T00:00:00Z", facts });
const wholeLot = fact("value", "whole_lot_no_setbacks_on_record");

describe("free lookup stub: the same answer site facts gives", () => {
  it("an unzoned county says zoning does not apply and the envelope is the whole lot", () => {
    const s = composeOneDoorSmartSiteStub("48021:90001", record({ zoningDistrict: fact("not-applicable"), envelopeBasis: wholeLot }));
    expect(s.values).toMatchObject({ zoningNote: NOT_ZONED_NOTE, setbacksNote: NOT_ZONED_WHOLE_LOT_NOTE });
  });
  it("a zoned lot with no setbacks on record is not judged, and no note is invented otherwise", () => {
    expect(composeOneDoorSmartSiteStub("48021:90001", record({ zoningDistrict: fact("value", "R-1"), envelopeBasis: wholeLot })).values).toEqual({ zoning: "R-1", setbacksNote: WHOLE_LOT_NOTE });
    expect(composeOneDoorSmartSiteStub("48021:90001", record({ zoningDistrict: fact("not-on-record") })).values).toBeUndefined();
  });
});
