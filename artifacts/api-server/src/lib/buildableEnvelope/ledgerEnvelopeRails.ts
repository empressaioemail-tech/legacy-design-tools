/**
 * P-465 / OPS-16 A-324. The envelope's district and setbacks come from the
 * parcel-record rails, through the one serving path
 * (`loadZoningFactForServe`, `loadSetbacksFactForServe`).
 *
 * Retired from this derivation, and named so the next reader does not put
 * them back: `resolveAuthoritativeSetbacks` (codified table + atom rule,
 * most-current-source), `firstResolvableDistrictCode` probing
 * `getSetbackTableForZoning`, and `resolveSpineZoningWhenGisAbsent` (GIS
 * `zoningCode` first, then the bake, then the atom chain). A GIS stamp is
 * not a setback source. A refusal is the cell's own declared reason.
 */

import type { SetbackDistrict, SetbackTable } from "@workspace/adapters";
import type { EngineHonesty } from "@workspace/engine-core";

import {
  type AuthoritativeSetbackResolution,
} from "./authoritativeSetbackSource";
import type { DistrictMappingResult } from "./districtMapping";
import { loadSetbacksFactForServe } from "../setbacksFactServeCutover";
import { setbackRefusalWords } from "./setbackRefusalWords";
import {
  type SetbacksFactRead,
} from "../setbacksFactFromParcelRecord";
import { loadZoningFactForServe } from "../zoningFactServeCutover";
import {
  type ZoningFactRead,
} from "../zoningFactFromParcelRecord";
import { NOT_SPECIFIED_MAX_HEIGHT_FT } from "./derive";
import {
  districtDisclosure,
  mergeDistrictConfidence,
  REVIEW_DISTRICT_CONFIDENCE,
} from "../districtConfidence";

export type LedgerEnvelopeValues = {
  state: "values";
  district: string;
  jurisdictionKey: string | null;
  resolved: AuthoritativeSetbackResolution;
  districtMapping: DistrictMappingResult;
};

export type LedgerEnvelopeDecline = {
  state: "declined";
  /** The cell's own reason, verbatim. This is the customer sentence. */
  ledgerReason: string;
  /** The cell's own kind or refusal code. Not a re-worded token. */
  ledgerCode: string;
  rail: "zoningDistrict" | "setbackFrontFt" | "setbackSideFt" | "setbackRearFt";
  /**
   * The zoning district the zoningDistrict rail served, when it served one and
   * a LATER rail (a setback) is what declined. Null when the zoning rail itself
   * declined or was never read. Carried so the answer can name the district the
   * decline sentence is about instead of reporting the parcel's zoning as empty
   * beside a reason that says it is on file. Never derived; only the cell's value.
   */
  ledgerDistrict: string | null;
  /**
   * What the cell said, so a caller can tell "no setbacks on record" from "setbacks exist but are held".
   * `absent`: the cell is absent (verified-absent or not-applicable); there are no setbacks on record, so the
   * envelope is the whole lot (Nick 12-23). `refused`, `partial` (one axis unreadable) and `unserved` keep the decline.
   */
  recordState: "absent" | "refused" | "partial" | "unserved";
};

export type LedgerEnvelopeDecision = LedgerEnvelopeValues | LedgerEnvelopeDecline;

const UNSERVED =
  "The ledger serving path did not serve this parcel. Zoning and setbacks were not re-derived.";

export const ZONING_DISTRICT_NOT_READ =
  "Setbacks not checked: the zoning district for this parcel has not been read.";

function reasonOf(read: ZoningFactRead | SetbacksFactRead): {
  ledgerReason: string;
  ledgerCode: string;
} {
  if (read.state === "absent") {
    return { ledgerReason: read.absence.reason, ledgerCode: read.absence.kind };
  }
  if (read.state === "refused") {
    return { ledgerReason: read.reason, ledgerCode: read.code };
  }
  return { ledgerReason: UNSERVED, ledgerCode: "unserved" };
}

function decline(
  read: ZoningFactRead | SetbacksFactRead | null,
  rail: LedgerEnvelopeDecline["rail"],
  ledgerDistrict: string | null,
): LedgerEnvelopeDecline {
  if (!read) {
    return { state: "declined", ledgerReason: UNSERVED, ledgerCode: "unserved", rail, ledgerDistrict, recordState: "unserved" };
  }
  if (read.state === "present") {
    return {
      state: "declined",
      ledgerReason: UNSERVED,
      ledgerCode: "unserved",
      rail,
      ledgerDistrict,
      recordState: "unserved",
    };
  }
  const named = reasonOf(read);
  return {
    state: "declined",
    ...named,
    rail,
    ledgerDistrict,
    recordState: read.state === "absent" ? "absent" : read.state === "refused" ? "refused" : "unserved",
  };
}

/**
 * Read the rails and either hand back the cells' own numbers or the cell's
 * own refusal. Never calls the codified setback table.
 */
/** Ordinance No. 2026-06 (Bastrop Development Code) took effect on this date. */
export const BDC_2026_EFFECTIVE_DATE = "2026-04-14";

/**
 * "2026 Bastrop Development Code (Ord. 2026-06), Sec. 14.02.003.F.3; the city's map still shows the repealed rule."
 * plus the abutting note when the cell carries one.
 */
export function chartSourceLabel(chart: NonNullable<import("../setbacksFactFromParcelRecord").SetbacksFactPresent["chartSource"]>): string {
  const where = chart.section ? `, ${/^Sec./.test(chart.section) ? chart.section : `Sec. ${chart.section}`}` : "";
  const base = `2026 Bastrop Development Code (Ord. 2026-06)${where}; the city's map still shows the repealed rule.`;
  return chart.note && !chart.note.includes("the city's map") ? `${base} ${chart.note}` : base;
}

export async function decideEnvelopeFromLedger(
  parcelNodeId: string | null,
): Promise<LedgerEnvelopeDecision> {
  if (!parcelNodeId) {
    return {
      state: "declined",
      ledgerReason:
        "No parcel identity, so the ledger rails were not read. Zoning and setbacks were not re-derived.",
      ledgerCode: "no-parcel-identity",
      rail: "zoningDistrict",
      ledgerDistrict: null,
      recordState: "unserved",
    };
  }

  const [zoning, setbacks] = await Promise.all([
    loadZoningFactForServe(parcelNodeId),
    loadSetbacksFactForServe(parcelNodeId),
  ]);

  if (!zoning || zoning.state !== "present") {
    const declined = decline(zoning, "zoningDistrict", null);
    // Operator rule: a parcel without a district shows "Not checked". Only the
    // district cell itself being absent, or unaccounted, reads this way. An
    // unserved read, a malformed cell, an engine refusal and a cell miss keep
    // their own words. The cell code is kept so the audit trail is unchanged.
    // A cell that carries its own specific reason (not-applicable "unincorporated
    // parcel...", "no zoning layer yet for this city") keeps it exactly. Only a
    // bare absent cell (blank or the generic no-basis words) or an unaccounted
    // cell (a pipeline sentence, not a customer reason) reads Not checked.
    const bareAbsent =
      zoning?.state === "absent" &&
      (!zoning.absence.reason?.trim() ||
        zoning.absence.reason.includes("marked this cell absent with no basis recorded"));
    if (
      zoning &&
      (bareAbsent ||
        (zoning.state === "refused" && zoning.code === "parcel-record-unaccounted"))
    ) {
      return { ...declined, ledgerReason: ZONING_DISTRICT_NOT_READ };
    }
    return declined;
  }
  if (!setbacks || setbacks.state !== "present") {
    return decline(setbacks, "setbackFrontFt", zoning.district);
  }
  if (setbacks.sideFt == null) {
    return {
      state: "declined",
      // Re-walk 2026-11-09: the city's own words and, for Bastrop, the current code's rule (setbackRefusalWords.ts).
      ledgerReason: setbackRefusalWords({ dimension: "side", entityId: setbacks.entityId, district: zoning.district, refusal: setbacks.refusals?.side }),
      ledgerCode: "parcel-record-malformed-cell",
      rail: "setbackSideFt",
      ledgerDistrict: zoning.district,
      recordState: "partial",
    };
  }
  if (setbacks.rearFt == null) {
    return {
      state: "declined",
      ledgerReason: setbackRefusalWords({ dimension: "rear", entityId: setbacks.entityId, district: zoning.district, refusal: setbacks.refusals?.rear }),
      ledgerCode: "parcel-record-malformed-cell",
      rail: "setbackRearFt",
      ledgerDistrict: zoning.district,
      recordState: "partial",
    };
  }

  const frontFt = setbacks.frontFt;
  if (frontFt == null) {
    return {
      state: "declined",
      ledgerReason: `parcel_record_cell ${setbacks.entityId}/setbackFrontFt is not a readable number. Refusing rather than inventing one.`,
      ledgerCode: "parcel-record-malformed-cell",
      rail: "setbackFrontFt",
      ledgerDistrict: zoning.district,
      recordState: "partial",
    };
  }
  const cornerFt = setbacks.cornerFt;
  // The setback corpus writes 999 on side_corner_ft when the ordinance states
  // no separate street-side yard. That is the same not-specified sentinel as
  // max height, not a 999-foot setback. Lakeway R-1 records it that way
  // (lib/adapters/src/local/setbacks/lakeway-tx.json: the quote says "999 is
  // the not_specified sentinel, not a standard"). The ledger cell keeps the
  // bare number. Measured on 48453:832328: treating 999 as feet consumed the
  // lot. A null corner and a 999 corner are the same absence.
  const cornerForDistrict =
    cornerFt != null && cornerFt !== NOT_SPECIFIED_MAX_HEIGHT_FT ? cornerFt : 0;
  const cornerSpecified =
    cornerFt != null && cornerFt !== NOT_SPECIFIED_MAX_HEIGHT_FT;
  const districtRow: SetbackDistrict = {
    district_name: zoning.district,
    front_ft: frontFt,
    side_ft: setbacks.sideFt,
    rear_ft: setbacks.rearFt,
    side_corner_ft: cornerForDistrict,
    // 999 is derive.ts's stated-absence sentinel, not a height.
    max_height_ft: NOT_SPECIFIED_MAX_HEIGHT_FT,
    max_lot_coverage_pct: 0,
    max_impervious_pct: 0,
    citation_url: zoning.provenance ?? "",
    provenance: {
      ...(cornerSpecified ? {} : { side_corner_ft: { not_specified: true } }),
      max_lot_coverage_pct: { not_specified: true },
    },
  };
  const table: SetbackTable = {
    jurisdictionKey: zoning.jurisdictionKey ?? "parcel-record",
    jurisdictionDisplayName: "parcel record",
    districts: [districtRow],
    note: "Setbacks read from parcel_record cells. Not a codified table lookup.",
  };
  // The stamp's confidence rides on the zoning read and on the setback cell; the more cautious reading wins.
  const districtConfidence = mergeDistrictConfidence(zoning.districtConfidence, setbacks.districtConfidence);
  const disclosure = districtDisclosure(districtConfidence);
  const review = disclosure !== null;
  const districtMapping: DistrictMappingResult = {
    district: districtRow,
    kind: "ledger",
    // Confirmed (and unstamped) stays 1. A district the stamp marked for review is not certain.
    confidence: review ? REVIEW_DISTRICT_CONFIDENCE : 1,
    note:
      `District ${zoning.district} and setbacks ` +
      `${setbacks.frontFt}/${setbacks.sideFt}/${setbacks.rearFt}` +
      (cornerSpecified ? `/${cornerFt}` : "") +
      " ft read from parcel_record." +
      (disclosure ? ` ${disclosure}` : ""),
    zoningCode: zoning.district,
  };
  const vintage = setbacks.sourceVintage ?? zoning.sourceVintage ?? "unreadable";
  const chart = setbacks.chartSource ?? null;
  const resolved: AuthoritativeSetbackResolution = {
    scalars: {
      front_ft: frontFt,
      side_ft: setbacks.sideFt,
      rear_ft: setbacks.rearFt,
      ...(cornerSpecified ? { side_corner_ft: cornerForDistrict } : {}),
    },
    districtCode: zoning.district,
    sourceKind: "parcel-record",
    // Operator option A (2026-11-09): cells written from the 2026 Development Code chart say so, with the ordinance
    // and its effective date; the city's map still shows the repealed rule.
    sourceLabel: chart ? chartSourceLabel(chart) : "parcel_record setbackFrontFt/setbackSideFt/setbackRearFt/setbackCornerFt",
    effectiveDate: chart ? BDC_2026_EFFECTIVE_DATE : vintage,
    dateBasis: chart ? "ordinance-effective-date" : "unreadable",
    citationUrl: chart?.ordinanceUrl ?? zoning.provenance,
    table,
    district: districtMapping,
    ...(review && districtConfidence ? { districtConfidence, districtDisclosure: disclosure! } : {}),
  };
  return {
    state: "values",
    district: zoning.district,
    jurisdictionKey: zoning.jurisdictionKey,
    resolved,
    districtMapping,
  };
}

export function ledgerDeclineHonesty(reason: string): EngineHonesty {
  return {
    confidence: { value: 0, kind: "asserted" },
    dataVintage: new Date().toISOString().slice(0, 10),
    coverage: { degraded: true, reason },
    source: { adapter: "brokerage:buildable-envelope:parcel-record", citationIds: [] },
  };
}
