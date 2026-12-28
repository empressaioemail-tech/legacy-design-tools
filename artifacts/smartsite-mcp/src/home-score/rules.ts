/*
 * RULES_REVIEW_REQUIRED
 *
 * A person reviews every row below before SS_HOME_SCORE is turned on anywhere. This is not a permit answer.
 *
 * Sources are City of Austin ordinance scans and pages only. The ordinance PDFs are image scans, read page by page
 * on 2026-12-28. The consolidated City Code was not read, so an amendment later than the three ordinances below
 * would not be in this table. A row with `value: null` is one that could not be cited; `reason` says why.
 * Section references are written "section 25-2-773, subsection B, item 1" so customer text filters keep them.
 */

export const HOME_RULES_VERSION = "austin-home-20250424-073";

const PHASE_1 = "https://services.austintexas.gov/edims/document.cfm?id=421611";
const PHASE_2 = "https://services.austintexas.gov/edims/document.cfm?id=430451";
const FAR_AMENDMENT = "https://services.austintexas.gov/edims/document.cfm?id=451575";

export type Citation = { url: string; cite: string };
export type Rule<T> = { value: T; citation: Citation } | { value: null; citation: null; reason: string };

function cited<T>(value: T, url: string, cite: string): { value: T; citation: Citation } {
  return { value, citation: { url, cite } };
}
function uncited(reason: string): { value: null; citation: null; reason: string } {
  return { value: null, citation: null, reason };
}

const P1 = "Ordinance 20231207-001";
const P2 = "Ordinance 20240516-006";
const P3 = "Ordinance 20250424-073";
const S773 = "City Code section 25-2-773";
const S779 = "City Code section 25-2-779";

export const HOME_RULES = {
  /** Homes allowed on a lot of at least `standardMinLotSqFt`, by base district. */
  maxUnits: {
    "SF-1": cited(3, PHASE_1, `${P1}, Part 5, table in City Code section 25-2-492: maximum dwelling units per lot is 3`),
    "SF-2": cited(3, PHASE_1, `${P1}, Part 5, table in City Code section 25-2-492: maximum dwelling units per lot is 3`),
    "SF-3": cited(3, PHASE_1, `${P1}, Part 5, table in City Code section 25-2-492: maximum dwelling units per lot is 3`),
  },
  standardMinLotSqFt: cited(5750, PHASE_1, `${P1}, Part 8, ${S773}, subsection B, item 1: minimum lot area is 5,750 square feet`),
  smallLotMinSqFt: cited(1800, PHASE_2, `${P2}, Part 5, ${S779}, subsection F, item 1: at least 1,800 square feet but less than 5,750`),
  smallLotBelowSqFt: cited(5750, PHASE_2, `${P2}, Part 5, ${S779}, subsection F, item 1: at least 1,800 square feet but less than 5,750`),
  smallLotUnits: cited(1, PHASE_2, `${P2}, Part 5, ${S779}, subsection C: only one dwelling unit is permitted on a lot`),
  smallLotMinWidthFt: cited(15, PHASE_2, `${P2}, Part 5, ${S779}, subsection F, item 2: at least 15 feet wide, a flag lot 20`),

  buildingCoverageMaxPct: cited(40, PHASE_1, `${P1}, Part 8, ${S773}, subsection B, item 6: maximum building coverage is 40 percent`),
  imperviousCoverMaxPct: cited(45, PHASE_1, `${P1}, Part 8, ${S773}, subsection B, item 7: maximum impervious cover is 45 percent`),

  /* Floor area limits below apply only inside the area of Subchapter F, subsection 1.2.1. */
  unitFloorAreaRatio: cited(0.4, FAR_AMENDMENT, `${P3}, ${S773}, subsection E, items 3 and 4: a new unit may not exceed the greater of 0.4 or 2,300 square feet`),
  unitFloorAreaSqFt: cited(2300, FAR_AMENDMENT, `${P3}, ${S773}, subsection E, items 3 and 4: a new unit may not exceed the greater of 0.4 or 2,300 square feet`),
  twoUnitSiteFloorAreaRatio: cited(0.55, FAR_AMENDMENT, `${P3}, ${S773}, subsection E, item 3: site maximum is the greater of 0.55 or 3,200 square feet`),
  twoUnitSiteFloorAreaSqFt: cited(3200, FAR_AMENDMENT, `${P3}, ${S773}, subsection E, item 3: site maximum is the greater of 0.55 or 3,200 square feet`),
  threeUnitSiteFloorAreaRatio: cited(0.65, FAR_AMENDMENT, `${P3}, ${S773}, subsection E, item 4: site maximum is the greater of 0.65 or 4,350 square feet`),
  threeUnitSiteFloorAreaSqFt: cited(4350, FAR_AMENDMENT, `${P3}, ${S773}, subsection E, item 4: site maximum is the greater of 0.65 or 4,350 square feet`),
  smallLotFloorAreaRatio: cited(0.55, PHASE_2, `${P2}, Part 5, ${S779}, subsection J, item 3: the greater of 1,650 square feet or a ratio of 0.55`),
  smallLotFloorAreaSqFt: cited(1650, PHASE_2, `${P2}, Part 5, ${S779}, subsection J, item 3: the greater of 1,650 square feet or a ratio of 0.55`),
  smallLotUnitSqFt: cited(2300, PHASE_2, `${P2}, Part 5, ${S779}, subsection J, item 4: maximum unit size is 2,300 square feet`),

  /* Not cited. Each stays null. */
  smallLotImperviousCoverPct: uncited(
    "The ordinance sets small-lot impervious cover to the base district's maximum and does not state the number.",
  ),
  unitsUnderSmallLotMin: uncited("These ordinances do not say what an existing lot under 1,800 square feet may hold."),
  unitsWithOtherCombiningDistrict: uncited(
    "A conditional overlay, neighborhood conservation district or other combining district can change the limits; each is its own ordinance, none of which was read.",
  ),
  unitsInterimZoning: uncited("These ordinances do not say whether the HOME rules apply to interim zoning."),
  limitedPurposeApplicability: uncited(
    "These ordinances do not say whether HOME applies in limited-purpose areas, and the city limits on record do not say full or limited purpose.",
  ),
  floorAreaAreaMembership: uncited("Whether a lot is inside the Subchapter F, subsection 1.2.1 area is not on record."),
} as const;

/** Combining districts that leave the unit count as the base district's. Anything else is not scored. REVIEW. */
export const SCORED_COMBINING_DISTRICTS: ReadonlySet<string> = new Set(["NP", "H", "HD"]);
