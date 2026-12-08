/**
 * NO_ROLL_ACCOUNT reads with the ruled words on the legacy parcel_record mappers (operator ruling
 * 2026-12-07), never as the raw JSON of its basis. Fixtures follow hauska-factory
 * src/lib/no-roll-account.mjs noRollAccountBasis and parcel-record-fill's restored join-miss basis.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  memoryParcelRecordStore,
  resetParcelRecordQueryableForTests,
  setParcelRecordQueryableForTests,
} from "./parcelRecordCellRead";
import { dollarFactFromParcelRecord } from "./cadRollFactFromParcelRecord";
import { valueHistoryFactFromParcelRecord } from "./valueHistoryFactFromParcelRecord";
import { VALUE_HISTORY_RAIL_KEY } from "./valueHistoryFactRead";
import { NO_ROLL_ACCOUNT_WORDS, noRollAccountWords } from "./noRollAccountWords";

afterEach(() => {
  resetParcelRecordQueryableForTests();
});

const RULED = "No account on the county appraisal roll for this parcel id";
const NO_ROLL_BASIS = {
  reason: "NO_ROLL_ACCOUNT",
  table: "cad_property",
  canonicalId: "100001",
  storedFormsTried: ["100001", "100001.00000000"],
  taxYears: [2026],
  runId: "run-fixture",
  keyspace: "numeric",
  overlap: { present: 9975, servedRows: 10000, share: 0.9975, threshold: 0.95 },
  source: "cad_property",
  vintage: "2026-12-07T21:03:00.000Z",
};
const FILL_RESTORED_BASIS = {
  source: "cad_property",
  countyFips: "48021",
  propId: "100001",
  vintage: "2026-12-07T21:03:00.000Z",
  reason: "NO_ROLL_ACCOUNT",
  table: "cad_property",
  canonicalId: "100001",
  storedFormsTried: ["100001", "100001.00000000"],
  keyspace: "numeric",
  overlap: { present: 9975, servedRows: 10000, share: 0.9975, threshold: 0.95 },
  taxYearsObserved: [2026],
};

describe("noRollAccountWords", () => {
  it("carries exactly the ruled words", () => {
    expect(NO_ROLL_ACCOUNT_WORDS).toBe(RULED);
  });
  it("words only the object declaration", () => {
    expect(noRollAccountWords(NO_ROLL_BASIS)).toBe(RULED);
    expect(noRollAccountWords({ reason: "SOMETHING_ELSE" })).toBeNull();
    expect(noRollAccountWords("NO_ROLL_ACCOUNT")).toBeNull();
    expect(noRollAccountWords(null)).toBeNull();
    expect(noRollAccountWords(["NO_ROLL_ACCOUNT"])).toBeNull();
  });
});

describe("legacy mappers", () => {
  it("valueHistory: a NO_ROLL_ACCOUNT absence reads with the ruled words, not the basis JSON", async () => {
    setParcelRecordQueryableForTests(
      memoryParcelRecordStore({
        cells: [{ placeKey: "48021:100001", railKey: VALUE_HISTORY_RAIL_KEY, cellState: { kind: "absent-verified", basis: NO_ROLL_BASIS } }],
      }),
    );
    const result = await valueHistoryFactFromParcelRecord("48021:100001");
    expect(result.state).toBe("absent");
    if (result.state !== "absent") throw new Error("unreachable");
    expect(result.absence?.reason).toBe(RULED);
    expect(result.absence?.reason).not.toContain("{");
  });

  it("a dollar rail restored by record-fill reads with the ruled words", async () => {
    setParcelRecordQueryableForTests(
      memoryParcelRecordStore({
        cells: [{ placeKey: "48021:100001", railKey: "marketValue", cellState: { kind: "absent-verified", basis: FILL_RESTORED_BASIS } }],
      }),
    );
    const result = await dollarFactFromParcelRecord("48021", "100001", "marketValue", "county-assessed");
    expect(result?.state).toBe("absent");
    expect(JSON.stringify(result)).toContain(RULED);
    expect(JSON.stringify(result)).not.toContain("storedFormsTried");
  });

  it("any other object basis keeps the existing fallback (finding, else JSON): unchanged behaviour", async () => {
    const blank = { source: "cad_property", countyFips: "48021", propId: "100002", taxYear: 2026, vintage: "v" };
    setParcelRecordQueryableForTests(
      memoryParcelRecordStore({
        cells: [{ placeKey: "48021:100002", railKey: VALUE_HISTORY_RAIL_KEY, cellState: { kind: "absent-verified", basis: blank } }],
      }),
    );
    const result = await valueHistoryFactFromParcelRecord("48021:100002");
    if (result.state !== "absent") throw new Error("unreachable");
    expect(result.absence?.reason).toBe(JSON.stringify(blank));
  });
});
