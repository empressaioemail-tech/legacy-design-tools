/**
 * Unit tests for the F4d address normalizer — the pure logic that folds
 * a typed address to the canonical street line the store stores, so a
 * situs / full_addr match is robust to case, punctuation, street-type
 * spelling (Lane<->LN), directionals, and a trailing city/state/zip or
 * unit. No DB — the resolver's DB paths are covered in the integration
 * suite.
 */

import { describe, it, expect } from "vitest";
import {
  normalizeStreetLine,
  normalizeStreetLineCandidates,
  normalizeSitusSearchPrefix,
  parsePlaceSearchLocality,
  localityFromStoredAddress,
  placeSearchLocalityMatches,
  hasPlaceSearchLocality,
  streetLineForAddressPointPrefix,
  situsSearchPrefixVariants,
  situsSearchStreetKeys,
  isOutOfCoverageStateCode,
  COVERED_STATE_CODE,
  US_STATE_AND_TERRITORY_CODES,
} from "../txgioAddressNormalize";

describe("normalizeStreetLine", () => {
  it("reduces a full typed address to the stored street line", () => {
    // The bug case: typed full address -> the store's '6026 MARSH LN'.
    expect(normalizeStreetLine("6026 Marsh Ln, Buda, TX 78610")).toBe(
      "6026 MARSH LN",
    );
  });

  it("canonicalizes street-type spelling to the store's abbreviation", () => {
    expect(normalizeStreetLine("6026 Marsh Lane")).toBe("6026 MARSH LN");
    expect(normalizeStreetLine("512 Main Street")).toBe("512 MAIN ST");
    expect(normalizeStreetLine("599 Creekside Trail, Kyle, TX")).toBe(
      "599 CREEKSIDE TRL",
    );
    expect(normalizeStreetLine("1 Aztec Drive")).toBe("1 AZTEC DR");
  });

  it("canonicalizes directionals and folds case/punctuation/whitespace", () => {
    expect(normalizeStreetLine("2701 S. IH 35")).toBe("2701 S IH 35");
    expect(normalizeStreetLine("100  North   Loop")).toBe("100 N LOOP");
  });

  it("drops a trailing unit/suite designator", () => {
    expect(normalizeStreetLine("6026 Marsh Ln Apt 2")).toBe("6026 MARSH LN");
    expect(normalizeStreetLine("6026 Marsh Ln #5")).toBe("6026 MARSH LN");
    expect(normalizeStreetLine("6026 Marsh Ln, Unit B, Buda TX")).toBe(
      "6026 MARSH LN",
    );
  });

  it("returns null for un-matchable inputs (no house number / empty situs)", () => {
    // The empty ", ," situs rows in the store must never match.
    expect(normalizeStreetLine(", ,")).toBeNull();
    expect(normalizeStreetLine("")).toBeNull();
    // A bare street with no number is not a house-level match key.
    expect(normalizeStreetLine("Marsh Ln")).toBeNull();
    // A number alone is not enough.
    expect(normalizeStreetLine("6026")).toBeNull();
  });

  it("makes comma-delimited typed and stored forms compare equal (the join invariant)", () => {
    // Stored situs carries city/state; a typed query may abbreviate or
    // spell out the street type. With the conventional comma delimiter
    // (what the FE sends and what situs stores), all reduce to one key.
    const stored = normalizeStreetLine("6026 MARSH LN, BUDA, TX 78610");
    const typedAbbrev = normalizeStreetLine("6026 Marsh Ln, Buda, TX 78610");
    const typedSpelledComma = normalizeStreetLine(
      "6026 Marsh Lane, Buda, TX 78610",
    );
    expect(stored).toBe("6026 MARSH LN");
    expect(typedAbbrev).toBe(stored);
    expect(typedSpelledComma).toBe(stored);
  });

  it("normalizeStreetLine keeps the locality for a comma-less full address (primary key only)", () => {
    // `normalizeStreetLine` returns just the PRIMARY key — the first-comma
    // segment. A comma-less full address has no comma, so the whole string
    // is the primary key and the locality remains. The F4f comma-less fix
    // lives in `normalizeStreetLineCandidates` (below), which the resolver
    // uses; the primary key stays byte-identical to the stored-side /
    // index expression so no reindex is needed.
    expect(normalizeStreetLine("6026 Marsh Lane Buda TX 78610")).toBe(
      "6026 MARSH LN BUDA TX 78610",
    );
  });
});

describe("normalizeStreetLineCandidates (F4f comma-less query key)", () => {
  it("strips a comma-less <city> <state> <zip> tail to the stored street line", () => {
    // THE HEADLINE CASE. The FE typically sends a comma-LESS full address.
    // Candidates must INCLUDE the stored street line "576 SAGE THRASHER
    // CIR" so the situs lookup (unique prop id 190180 in Hays) resolves.
    const cands = normalizeStreetLineCandidates(
      "576 Sage Thrasher Cir Dripping Springs TX 78620",
    );
    expect(cands).toContain("576 SAGE THRASHER CIR");
    // Primary (whole-string) key comes first; the stripped street line is
    // one of the candidates. Over-/under-stripped candidates are harmless
    // (they match nothing in the store).
    expect(cands[0]).toBe("576 SAGE THRASHER CIR DRIPPING SPRINGS TX 78620");
  });

  it("keeps the comma-delimited form working (stored street line is the FIRST candidate)", () => {
    // A comma-delimited address isolates the street line via the first-comma
    // split, so the stored street line is the PRIMARY (first) candidate. F6b
    // additionally runs the comma-flattened anchor-strip, which appends a few
    // harmless over-/under-stripped candidates (e.g. "...CIR DRIPPING
    // SPRINGS") that match nothing in the store. The invariant that matters:
    // the correct street line resolves and comes FIRST.
    const dripping = normalizeStreetLineCandidates(
      "576 Sage Thrasher Cir, Dripping Springs, TX 78620",
    );
    expect(dripping[0]).toBe("576 SAGE THRASHER CIR");
    expect(dripping).toContain("576 SAGE THRASHER CIR");
    const marsh = normalizeStreetLineCandidates("6026 Marsh Ln, Buda, TX 78610");
    expect(marsh[0]).toBe("6026 MARSH LN");
    expect(marsh).toContain("6026 MARSH LN");
  });

  it("F6b: a comma AFTER the street type (no street-comma) still yields the stored street line", () => {
    // THE F6b BUG. The FE sent "576 Sage Thrasher Cir Dripping Springs, TX
    // 78620" — the FIRST comma lands after the city, so the first-comma split
    // discards the <state> <zip> anchor and F4f's drop-N never fired. Flatten
    // all commas to spaces so the anchor survives -> the stored street line is
    // generated and the Hays situs (unique prop 190180) resolves.
    expect(
      normalizeStreetLineCandidates("576 Sage Thrasher Cir Dripping Springs, TX 78620"),
    ).toContain("576 SAGE THRASHER CIR");
  });

  it("F6b: an INTERIOR comma inside a multi-word city still yields the stored street line", () => {
    // The other malformed FE shape: "576 Sage Thrasher Cir Dripping, Springs,
    // TX 78620" — a comma splits the two-word city "Dripping, Springs". The
    // first-comma split truncated to "...CIR DRIPPING" (anchor gone). The
    // comma-flatten path recovers the anchor and generates the street line.
    expect(
      normalizeStreetLineCandidates("576 Sage Thrasher Cir Dripping, Springs, TX 78620"),
    ).toContain("576 SAGE THRASHER CIR");
    // And it must NOT mis-resolve: the over-stripped "576 SAGE THRASHER" is
    // harmless (matches nothing), the correct line is present.
    expect(
      normalizeStreetLineCandidates("576 Sage Thrasher Cir Dripping, Springs, TX 78620"),
    ).toContain("576 SAGE THRASHER CIR");
  });

  it("comma-less 6026 Marsh Ln reduces to the stored street line", () => {
    const cands = normalizeStreetLineCandidates("6026 Marsh Ln Buda TX 78610");
    expect(cands).toContain("6026 MARSH LN");
  });

  it("a bare street line (no state/zip tail) yields ONLY the primary key (no over-strip)", () => {
    // No <state><zip> anchor -> we must NOT strip trailing tokens, or a
    // real street name would be truncated. "6026 Marsh Ln" stays whole.
    expect(normalizeStreetLineCandidates("6026 Marsh Ln")).toEqual([
      "6026 MARSH LN",
    ]);
    // A longer bare street with no tail is likewise untouched.
    expect(normalizeStreetLineCandidates("8135 Bracken Creek Rd")).toEqual([
      "8135 BRACKEN CREEK RD",
    ]);
  });

  it("handles a city whose name ends in a street-type word (Garden Ridge)", () => {
    // "GARDEN RIDGE" ends in RIDGE, which IS in the street-type abbr map.
    // A 'cut at the last street-type suffix' rule would produce the WRONG
    // key "8135 BRACKEN CREEK RDG". The drop-N-from-the-<state><zip>-anchor
    // rule instead ENUMERATES the city drop, so the correct stored street
    // line "8135 BRACKEN CREEK RD" is among the candidates.
    const cands = normalizeStreetLineCandidates(
      "8135 Bracken Creek Rd Garden Ridge TX 78266",
    );
    expect(cands).toContain("8135 BRACKEN CREEK RD");
    // Never emit the mis-cut "...CREEK RDG" (RIDGE from the city folded in).
    expect(cands).not.toContain("8135 BRACKEN CREEK RDG");

    // F6b: the same safety holds when a comma lands after the street type
    // (the flat-comma path must not mis-cut "GARDEN RIDGE" into "...CREEK RDG"
    // either — RDG only appears with GARDEN still glued on, matching nothing).
    const commaCands = normalizeStreetLineCandidates(
      "8135 Bracken Creek Rd Garden Ridge, TX 78266",
    );
    expect(commaCands).toContain("8135 BRACKEN CREEK RD");
    expect(commaCands).not.toContain("8135 BRACKEN CREEK RDG");
  });

  it("comma-less highway address enumerates the real street line (stays declinable)", () => {
    // "13341 W US 290" has no street-type suffix at all; the drop-N rule
    // still yields it as a candidate so the resolver sees the (ambiguous,
    // many-prop-id) situs and DECLINES rather than false-resolving.
    const cands = normalizeStreetLineCandidates(
      "13341 W US 290 Dripping Springs TX 78620",
    );
    expect(cands).toContain("13341 W US 290");
  });

  it("returns [] for un-matchable inputs (no house number / empty)", () => {
    expect(normalizeStreetLineCandidates(", ,")).toEqual([]);
    expect(normalizeStreetLineCandidates("")).toEqual([]);
    expect(normalizeStreetLineCandidates("Marsh Ln")).toEqual([]);
  });

  it("does not over-strip below number + one street token", () => {
    // "100 Main St TX 78610" -> anchor strips "TX 78610"; dropping the
    // single remaining locality-less tail cannot go below 2 tokens, so we
    // keep the street line and never emit a bare house number.
    const cands = normalizeStreetLineCandidates("100 Main St TX 78610");
    expect(cands).toContain("100 MAIN ST");
    expect(cands.every((c) => c.split(" ").length >= 2)).toBe(true);
  });

  it("P-475: comma-less city without state/ZIP yields the stored street line", () => {
    expect(normalizeStreetLineCandidates("1503 Water St Bastrop")).toContain(
      "1503 WATER ST",
    );
    expect(normalizeStreetLineCandidates("1503 Water St, Bastrop, TX 78602")).toContain(
      "1503 WATER ST",
    );
  });

  it("P-475: missing street-type suffix still keys the situs line", () => {
    expect(normalizeStreetLineCandidates("1201 Water Bastrop")).toContain(
      "1201 WATER ST",
    );
    expect(normalizeStreetLineCandidates("1308 Farm Bastrop")).toContain(
      "1308 FARM ST",
    );
  });

  it("P-475: Austin comma-less city without state/ZIP", () => {
    expect(
      normalizeStreetLineCandidates("1600 Congress Ave Austin"),
    ).toContain("1600 CONGRESS AVE");
  });
});

describe("highway alias normalization (S04)", () => {
  const sanMarcosInterstate = "3939 S Interstate 35, San Marcos, TX 78666";
  const sanMarcosCanonical = "3939 S IH 35, San Marcos, TX 78666";

  it("San Marcos: S Interstate 35 also keys S IH 35 (roll spelling) without dropping INTERSTATE", () => {
    expect(normalizeStreetLine(sanMarcosInterstate)).toBe("3939 S INTERSTATE 35");
    expect(normalizeStreetLine("3939 South Interstate 35, San Marcos, TX 78666")).toBe(
      "3939 S INTERSTATE 35",
    );
    expect(normalizeStreetLine(sanMarcosCanonical)).toBe("3939 S IH 35");
    expect(normalizeStreetLineCandidates(sanMarcosInterstate)).toContain("3939 S INTERSTATE 35");
    expect(normalizeStreetLineCandidates(sanMarcosInterstate)).toContain("3939 S IH 35");
    expect(normalizeStreetLineCandidates(sanMarcosCanonical)).toContain("3939 S IH 35");
  });

  it("keeps Travis roll spellings on the primary key when typed as written", () => {
    expect(normalizeStreetLine("100 N Interstate 35, Austin, TX 78753")).toBe(
      "100 N INTERSTATE 35",
    );
    expect(normalizeStreetLineCandidates("100 N Interstate 35, Austin, TX 78753")).toContain(
      "100 N INTERSTATE 35",
    );
    expect(normalizeStreetLine("500 W US Highway 183, Austin, TX 78701")).toBe(
      "500 W US HWY 183",
    );
    expect(normalizeStreetLineCandidates("500 W US Highway 183, Austin, TX 78701")).toContain(
      "500 W US HWY 183",
    );
  });

  it("Travis: typed Interstate 35 without HY keys INTERSTATE HY/HWY 35 (48453:459882 shape)", () => {
    const q = "4904 N Interstate 35 Austin TX 78751";
    const keys = normalizeStreetLineCandidates(q);
    expect(keys).toContain("4904 N INTERSTATE 35");
    expect(keys).toContain("4904 N INTERSTATE HY 35");
    expect(keys).toContain("4904 N INTERSTATE HWY 35");
    expect(keys).toContain("4904 N IH 35");
    expect(keys).not.toContain("4904 N HY 35");
  });

  it("adds alias keys for alternate roll highway spellings", () => {
    expect(normalizeStreetLineCandidates("100 N Interstate 35, Austin, TX 78753")).toContain(
      "100 N IH 35",
    );
    expect(normalizeStreetLineCandidates("100 N Interstate 35, Austin, TX 78753")).toContain(
      "100 N INTERSTATE HY 35",
    );
    expect(normalizeStreetLineCandidates("500 W US Highway 183, Austin, TX 78701")).toContain(
      "500 W US 183",
    );
    expect(normalizeStreetLine("100 W Farm To Market 487, Jarrell, TX 76537")).toBe(
      "100 W FARM TO MARKET 487",
    );
    expect(normalizeStreetLineCandidates("100 W Farm To Market 487, Jarrell, TX 76537")).toContain(
      "100 W FM 487",
    );
  });

  it("leaves bare HWY n unchanged and does not treat Interstate Dr or unit I as a highway", () => {
    expect(normalizeStreetLine("200 E HWY 29, Burnet, TX 78611")).toBe("200 E HWY 29");
    const hwy29Keys = normalizeStreetLineCandidates("200 E HWY 29, Burnet, TX 78611");
    expect(hwy29Keys[0]).toBe("200 E HWY 29");
    expect(hwy29Keys).toContain("200 E HWY 29");
    expect(hwy29Keys.every((k) => !/\bSH 29\b/.test(k) && !/\bUS 29\b/.test(k))).toBe(true);
    expect(normalizeStreetLine("1200 N Interstate Dr, Austin, TX 78753")).toBe(
      "1200 N INTERSTATE DR",
    );
    expect(normalizeStreetLine("6026 Marsh Ln Apt I, Buda, TX")).toBe("6026 MARSH LN");
  });
});

describe("streetLineForAddressPointPrefix", () => {
  it("drops a comma-less city/state tail so address-point prefix matches full_addr", () => {
    expect(streetLineForAddressPointPrefix("220 S Pierce St Burnet TX")).toBe(
      "220 S Pierce St",
    );
    expect(
      normalizeSitusSearchPrefix(
        streetLineForAddressPointPrefix("220 S Pierce St Burnet TX"),
      ),
    ).toBe("220 S PIERCE ST");
  });
});

describe("normalizeSitusSearchPrefix", () => {
  it("allows a single house-number token for prefix search", () => {
    expect(normalizeSitusSearchPrefix("6026")).toBe("6026");
    expect(normalizeSitusSearchPrefix("6026 Marsh Lane")).toBe("6026 MARSH LN");
  });

  it("rejects bare street names without a house number", () => {
    expect(normalizeSitusSearchPrefix("Marsh Lane")).toBeNull();
  });
});

describe("place search locality (B1 find_parcel homonym guard)", () => {
  it("parses city/state/ZIP from a comma-delimited MCP query", () => {
    expect(parsePlaceSearchLocality("908 Pine St, Bastrop TX 78602")).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: "78602",
    });
  });

  it("parses locality from a comma-less full address", () => {
    expect(parsePlaceSearchLocality("908 Pine St Bastrop TX 78602")).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: "78602",
    });
    expect(parsePlaceSearchLocality("908 Pine St Bastrop")).toEqual({
      city: "BASTROP",
      state: null,
      zip: null,
    });
    expect(parsePlaceSearchLocality("1201 Water Bastrop")).toEqual({
      city: "BASTROP",
      state: null,
      zip: null,
    });
    expect(parsePlaceSearchLocality("1308 Farm Bastrop")).toEqual({
      city: "BASTROP",
      state: null,
      zip: null,
    });
  });

  it("extracts locality from stored situs labels", () => {
    expect(
      localityFromStoredAddress("908 PINE ST, BASTROP, TX 78602"),
    ).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: "78602",
    });
    expect(
      localityFromStoredAddress("908 PINE ST, GEORGETOWN, TX 78626"),
    ).toEqual({
      city: "GEORGETOWN",
      state: "TX",
      zip: "78626",
    });
  });

  it("rejects a Georgetown situs when Bastrop+78602 was requested", () => {
    const query = parsePlaceSearchLocality("908 Pine St, Bastrop TX 78602");
    const georgetown = localityFromStoredAddress(
      "908 PINE ST, GEORGETOWN, TX 78626",
    );
    expect(hasPlaceSearchLocality(query)).toBe(true);
    expect(placeSearchLocalityMatches(georgetown, query)).toBe(false);
    expect(
      placeSearchLocalityMatches(
        localityFromStoredAddress("908 PINE ST, BASTROP, TX 78602"),
        query,
      ),
    ).toBe(true);
  });

  it("parses the live gold CAD situs (space before the city comma)", () => {
    const stored = localityFromStoredAddress("908 PINE , BASTROP, TX 78602");
    const query = parsePlaceSearchLocality("908 Pine St, Bastrop TX 78602");
    expect(stored).toEqual({
      city: "BASTROP",
      state: "TX",
      zip: "78602",
    });
    expect(placeSearchLocalityMatches(stored, query)).toBe(true);
  });

  it("parses Marble Falls for coverage when state and ZIP sit in their own comma segment (P-486)", () => {
    expect(parsePlaceSearchLocality("99999 ZZYZX RD MARBLE FALLS, TX 78654")).toEqual({
      city: "MARBLE FALLS",
      state: "TX",
      zip: "78654",
    });
    expect(parsePlaceSearchLocality("99999 ZZYZX RD MARBLE FALLS TX 78654")).toEqual({
      city: "MARBLE FALLS",
      state: "TX",
      zip: "78654",
    });
  });
});

describe("isOutOfCoverageStateCode (P-107 / OPS-16 A-072)", () => {
  it("recognises a real out-of-state code parsed from a full address", () => {
    const { state } = parsePlaceSearchLocality(
      "1600 E Camelback Rd, Phoenix, AZ",
    );
    expect(state).toBe("AZ");
    expect(isOutOfCoverageStateCode(state)).toBe(true);
  });

  it("does not treat the covered state (TX) as out of coverage", () => {
    expect(COVERED_STATE_CODE).toBe("TX");
    expect(isOutOfCoverageStateCode("TX")).toBe(false);
    const { state } = parsePlaceSearchLocality(
      "147 Kahana Ln, Bastrop, TX",
    );
    expect(state).toBe("TX");
    expect(isOutOfCoverageStateCode(state)).toBe(false);
  });

  it("does not fire on a query with no parsed state (most typed TX addresses)", () => {
    const { state } = parsePlaceSearchLocality("147 Kahana Ln, Bastrop");
    expect(state).toBeNull();
    expect(isOutOfCoverageStateCode(state)).toBe(false);
    expect(isOutOfCoverageStateCode(null)).toBe(false);
  });

  it("does not fire on an unrecognised two-letter token (false-positive guard)", () => {
    // STATE_RE (the normalizer's own broad match) would accept this; the
    // out-of-coverage check is deliberately narrower so a garbled query
    // never reads to a caller as "Smart Site does not cover this place".
    expect(US_STATE_AND_TERRITORY_CODES.has("ZZ")).toBe(false);
    expect(isOutOfCoverageStateCode("ZZ")).toBe(false);
  });

  it("recognises every real state/territory code except the covered one", () => {
    for (const code of US_STATE_AND_TERRITORY_CODES) {
      expect(isOutOfCoverageStateCode(code)).toBe(code !== COVERED_STATE_CODE);
    }
  });
});

describe("situsSearchStreetKeys (CAD omits street type)", () => {
  it("includes the stripped 908 PINE key the store actually holds", () => {
    expect(
      situsSearchPrefixVariants("908 Pine St, Bastrop TX 78602"),
    ).toEqual(["908 PINE ST", "908 PINE"]);
    const keys = situsSearchStreetKeys("908 Pine St, Bastrop TX 78602");
    expect(keys).toContain("908 PINE ST");
    expect(keys).toContain("908 PINE");
  });
});

describe("situsSearchStreetKeys type-less key needs a typed locality", () => {
  it('a query with no locality gets no extra type-less key beyond the typed key set', () => {
    // The keys are exact-match keys; the new tail rule only runs when a city/state/ZIP was parsed.
    expect(situsSearchStreetKeys("908 Pine St")).toEqual(["908 PINE ST", "908 PINE"]);
    expect(situsSearchStreetKeys("100 Main St Apt 4")).not.toContain("100 MAIN ST APT");
  });
  it('"908 Pine St 78602" (ZIP only) does add it', () => {
    expect(situsSearchStreetKeys("908 Pine St 78602")).toContain("908 PINE");
  });
});

describe("situsSearchStreetKeys with a typed city and no comma (SS-014)", () => {
  it('"908 Pine St Bastrop" reaches the type-less key the store holds', () => {
    // Live 2026-12-03: this typed form answered no-hit while
    // "908 Pine St, Bastrop TX" found the parcel.
    expect(situsSearchStreetKeys("908 Pine St Bastrop")).toContain("908 PINE");
  });
  it('"908 Pine St Bastrop TX" (state, no ZIP) strips the city and the state', () => {
    const keys = situsSearchStreetKeys("908 Pine St Bastrop TX");
    expect(keys).toContain("908 PINE ST");
    expect(keys).toContain("908 PINE");
  });
});
