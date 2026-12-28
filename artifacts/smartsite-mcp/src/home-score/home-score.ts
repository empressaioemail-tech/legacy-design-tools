/**
 * The Austin HOME score: how many homes the HOME rules allow on a single-family lot. Pure. It reads only its input,
 * takes every threshold from rules.ts, and never fills a missing fact. Off unless SS_HOME_SCORE is set.
 */
import { HOME_RULES as R, HOME_RULES_VERSION, SCORED_COMBINING_DISTRICTS, type Citation } from "./rules.js";

export const HOME_SCORE_DISCLAIMER = "Under Austin's HOME rules. Check with the City of Austin before you build.";

export function homeScoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const s = env.SS_HOME_SCORE?.trim().toLowerCase();
  return s === "1" || s === "true";
}

export type HomeScoreInput = {
  zoningCode: string | null;
  /** The zoning source's own city key ("austin-tx"), when the record states one. */
  zoningJurisdictionKey?: string | null;
  jurisdiction: {
    state: "in_city" | "outside_city" | "unknown";
    city: string | null;
    /** Full or limited purpose, only when a record states it. */
    purpose?: "full" | "limited" | null;
    /** The lot is split across the city line. */
    split?: boolean;
  } | null;
  lotAreaSqFt: number | null;
  /** Ground area of every existing building, or null when any of it is unknown. */
  existingFootprintSqFt: number | null;
};

export type HomeScoreStatus = "on_record" | "not_applicable" | "not_on_record";

export type AduRoom = {
  status: HomeScoreStatus;
  buildingCoverageMaxPct: number | null;
  imperviousCoverMaxPct: number | null;
  existingFootprintSqFt: number | null;
  /** Ground-floor area left under the building coverage limit. Not a floor-area or a permit figure. */
  groundRoomSqFt: number | null;
  /** Floor-area caps that apply only inside the City's residential design area; membership is not on record. */
  designAreaCapsSqFt: { newUnit: number; twoUnits: number | null; site: number } | null;
  note: string;
};

export type SmallLot = { qualifies: boolean; minSqFt: number; belowSqFt: number; minWidthFt: number; note: string };

export type HomeScore = {
  status: HomeScoreStatus;
  headline: string | null;
  disclaimer: string;
  units: number | null;
  adu: AduRoom | null;
  smallLot: SmallLot | null;
  reasons: string[];
  rulesVersion: string;
  citations: Citation[];
};

const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");

function unscored(status: "not_applicable" | "not_on_record", reason: string): HomeScore {
  return {
    status,
    headline: null,
    disclaimer: HOME_SCORE_DISCLAIMER,
    units: null,
    adu: null,
    smallLot: null,
    reasons: [reason],
    rulesVersion: HOME_RULES_VERSION,
    citations: [],
  };
}

type District = keyof typeof R.maxUnits;

function districtOf(code: string): { district: District } | HomeScore {
  const c = code.trim().toUpperCase().replace(/\s+/g, "");
  if (/^I-SF-[123](-|$)/.test(c)) return unscored("not_on_record", "This lot has interim zoning, and whether the HOME rules apply to it is not on record.");
  if (c === "SF") return unscored("not_on_record", "The record says single-family but not which district.");
  const m = /^(SF-[123])((?:-[A-Z0-9]+)*)$/.exec(c);
  if (!m) return unscored("not_applicable", `This score covers SF-1, SF-2 and SF-3 zoning. This lot is zoned ${c}.`);
  const extras = m[2]!.split("-").filter(Boolean);
  if (extras.some((e) => !SCORED_COMBINING_DISTRICTS.has(e))) {
    return unscored("not_on_record", `This lot is zoned ${c}. It carries a condition that can change the limits, and that condition is not on record.`);
  }
  return { district: m[1] as District };
}

export function homeScore(input: HomeScoreInput): HomeScore {
  const j = input.jurisdiction;
  if (!j || j.state === "unknown") return unscored("not_on_record", "Whether this lot is inside the City of Austin is not on record.");
  if (j.state === "outside_city") return unscored("not_applicable", "This lot is outside the City of Austin, where these rules do not apply.");
  if (!j.city) return unscored("not_on_record", "The city this lot is in is not on record.");
  if (j.city.trim().toLowerCase() !== "austin") return unscored("not_applicable", `This lot is in ${j.city.trim()}, not the City of Austin.`);
  if (j.split) return unscored("not_on_record", "The city line crosses this lot, so which rules apply is not on record.");
  if (j.purpose === "limited") return unscored("not_applicable", "This lot is in Austin's limited-purpose area, which this score does not cover.");

  const code = input.zoningCode?.trim();
  if (!code) return unscored("not_on_record", "The zoning district is not on record.");
  const key = input.zoningJurisdictionKey?.trim().toLowerCase();
  if (key && !key.startsWith("austin")) return unscored("not_on_record", "The zoning on record is not Austin's, though the lot reads as inside Austin.");
  const d = districtOf(code);
  if (!("district" in d)) return d;

  const area = input.lotAreaSqFt;
  if (area === null || !Number.isFinite(area) || area <= 0) return unscored("not_on_record", "The lot area is not on record.");
  const smallMin = R.smallLotMinSqFt.value;
  const standardMin = R.standardMinLotSqFt.value;
  if (area < smallMin) {
    return unscored("not_on_record", `This lot is under ${fmt(smallMin)} sq ft, and what such a lot may hold is not on record.`);
  }

  const small = area < R.smallLotBelowSqFt.value;
  const units = small ? R.smallLotUnits.value : R.maxUnits[d.district].value;
  const reasons: string[] = [
    small
      ? `The lot is at least ${fmt(smallMin)} sq ft and under ${fmt(standardMin)} sq ft, so the small-lot path allows one home.`
      : `The lot is at least ${fmt(standardMin)} sq ft and zoned ${d.district}, so up to ${units} homes are allowed.`,
  ];
  if (j.purpose !== "full") reasons.push("Whether this lot is in Austin's full-purpose or limited-purpose area is not on record.");
  reasons.push("Overlays, zoning conditions, deed restrictions, easements, trees, flooding and utilities were not checked and can lower what may be built.");

  const smallLot: SmallLot = {
    qualifies: small,
    minSqFt: smallMin,
    belowSqFt: R.smallLotBelowSqFt.value,
    minWidthFt: R.smallLotMinWidthFt.value,
    note: small
      ? `Meets the small-lot size. The lot must also be at least ${R.smallLotMinWidthFt.value} feet wide, a flag lot 20; width was not checked.`
      : `At ${fmt(standardMin)} sq ft or more, the small-lot path does not apply to this lot as it stands.`,
  };

  const citations: Citation[] = small
    ? [R.smallLotMinSqFt.citation, R.smallLotUnits.citation, R.smallLotMinWidthFt.citation, R.smallLotFloorAreaSqFt.citation, R.smallLotUnitSqFt.citation]
    : [
        R.maxUnits[d.district].citation,
        R.standardMinLotSqFt.citation,
        R.buildingCoverageMaxPct.citation,
        R.imperviousCoverMaxPct.citation,
        R.unitFloorAreaSqFt.citation,
        R.twoUnitSiteFloorAreaSqFt.citation,
        R.threeUnitSiteFloorAreaSqFt.citation,
      ];

  return {
    status: "on_record",
    headline: `This lot could hold ${units} ${units === 1 ? "home" : "homes"}`,
    disclaimer: HOME_SCORE_DISCLAIMER,
    units,
    adu: small ? smallLotAdu(area) : aduRoom(area, input.existingFootprintSqFt),
    smallLot,
    reasons,
    rulesVersion: HOME_RULES_VERSION,
    citations,
  };
}

function smallLotAdu(area: number): AduRoom {
  return {
    status: "not_applicable",
    buildingCoverageMaxPct: null,
    imperviousCoverMaxPct: null,
    existingFootprintSqFt: null,
    groundRoomSqFt: null,
    designAreaCapsSqFt: {
      newUnit: Math.round(Math.min(R.smallLotUnitSqFt.value, Math.max(R.smallLotFloorAreaSqFt.value, R.smallLotFloorAreaRatio.value * area))),
      twoUnits: null,
      site: Math.round(Math.max(R.smallLotFloorAreaSqFt.value, R.smallLotFloorAreaRatio.value * area)),
    },
    note: "A small lot may hold one home only, so there is no second unit to add.",
  };
}

function aduRoom(area: number, footprint: number | null): AduRoom {
  const coverage = R.buildingCoverageMaxPct.value;
  const known = footprint !== null && Number.isFinite(footprint) && footprint >= 0;
  const room = known ? Math.max(0, Math.floor((area * coverage) / 100 - footprint)) : null;
  return {
    status: known ? "on_record" : "not_on_record",
    buildingCoverageMaxPct: coverage,
    imperviousCoverMaxPct: R.imperviousCoverMaxPct.value,
    existingFootprintSqFt: known ? Math.round(footprint) : null,
    groundRoomSqFt: room,
    designAreaCapsSqFt: {
      newUnit: Math.round(Math.max(R.unitFloorAreaSqFt.value, R.unitFloorAreaRatio.value * area)),
      twoUnits: Math.round(Math.max(R.twoUnitSiteFloorAreaSqFt.value, R.twoUnitSiteFloorAreaRatio.value * area)),
      site: Math.round(Math.max(R.threeUnitSiteFloorAreaSqFt.value, R.threeUnitSiteFloorAreaRatio.value * area)),
    },
    note:
      room === null
        ? "The existing buildings are not on record, so the room left to build is not stated."
        : `About ${fmt(room)} sq ft of ground area is left under the ${coverage} percent building limit, from estimated building outlines. Driveways and paving count toward a separate ${R.imperviousCoverMaxPct.value} percent limit that was not measured.`,
  };
}
