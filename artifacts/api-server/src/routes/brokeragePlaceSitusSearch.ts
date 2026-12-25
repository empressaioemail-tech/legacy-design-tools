/**
 * Situs prefix search for Property Explorer typeahead.
 *
 *   GET /api/brokerage/v1/place/situs-search?q=<text>&limit=<n>
 *
 * Returns authoritative parcel situs hits from the self-hosted TxGIO store
 * across every `txgio-store` county. Mounted under the brokerage service gate.
 */

import { stateForCounty } from "@workspace/cad-ingest/states";
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { fetchCoverageFromRetrievalApi } from "../lib/placeCoverageSource";
import { parcelNodeIdFromCountyQuery } from "../lib/countyParcelQuery";
import { gtmErrorBody } from "../lib/gtmErrorClass";
import { servedVerdictForNodeId } from "../lib/servedLookupGate";
import {
  lookupSitusByParcelNodeId,
  searchPlaceByPrefix,
} from "../lib/txgioAddressResolve";

const PARCEL_NODE_ID_RE = /^\d{5}:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The coverage check on a miss. The default 6 s budget made a missed address
 * take 5+ s to say so (measured 5.4 s on smartsite.cloud 2026-12-03), so SS-014
 * cut it to 2.5 s. Live QA 2026-12-11 showed 2.5 s is too tight: a covered
 * county (Bastrop 48021) came back "did not answer within 2500ms" on a cold
 * endpoint and the empty result read as an outage. 4 s clears a cold answer and
 * still sits well under the BFF's 9 s ceiling. The parcel search has ALREADY run
 * by the time this fires (it only runs on an empty result), so a slow check can
 * never hide a hit; it only decides how the empty result is worded, and the MCP
 * words an unanswered check as "could not confirm coverage", never as no match.
 */
export const SITUS_SEARCH_COVERAGE_BUDGET_MS = 4_000;

export const brokeragePlaceSitusSearchRouter: IRouter = Router();

const QUERY = z.object({
  q: z.string().trim().min(1).max(256),
  limit: z.coerce.number().int().min(1).max(10).optional(),
});

brokeragePlaceSitusSearchRouter.get(
  "/situs-search",
  async (req: Request, res: Response) => {
    const parsed = QUERY.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json(
        gtmErrorBody(
          "validation_error",
          "invalid_request",
          "q is required (max 256 chars); limit is optional (1-10)",
        ),
      );
      return;
    }

    // "Burnet County parcel 49296" is the typed node id 48053:49296 (county name -> FIPS).
    const query = (await parcelNodeIdFromCountyQuery(parsed.data.q)) ?? parsed.data.q;
    if (PARCEL_NODE_ID_RE.test(query)) {
      // Served-county gate (owner ruling 2026-12-19): an id in a county we do not serve is the named
      // county decline, in the same 200 miss shape the address search answers.
      const verdict = await servedVerdictForNodeId(query);
      if (verdict.kind === "unavailable") {
        res.json({
          hits: [],
          missClass: "coverage_check_unavailable",
          coverageCheckUnavailableReason: verdict.reason,
          ...(verdict.refusalCode ? { refusalCode: verdict.refusalCode } : {}),
        });
        return;
      }
      if (verdict.kind === "invalid") {
        res.status(400).json(
          gtmErrorBody("validation_error", "invalid_request", "parcelNodeId must be '{fips}:{propId}'"),
        );
        return;
      }
      if (verdict.kind === "unserved") {
        res.json({
          hits: [],
          missClass: "county_out_of_coverage",
          outOfCoverageCounty: { countyFips: verdict.countyFips, countyName: verdict.countyName, state: stateForCounty(verdict.countyFips, "TX") },
        });
        return;
      }
      const txgioHit = await lookupSitusByParcelNodeId({ parcelNodeId: query });
      res.json({
        hits: [
          txgioHit
            ? { ...txgioHit, source: "parcel-node-id" as const }
            : { parcelNodeId: query, source: "parcel-node-id" as const },
        ],
      });
      return;
    }

    const result = await searchPlaceByPrefix({
      query,
      limit: parsed.data.limit,
      coverageSource: {
        checkCoverage: (input) =>
          fetchCoverageFromRetrievalApi(input, SITUS_SEARCH_COVERAGE_BUDGET_MS),
      },
    });
    res.json(
      result.missClass
        ? {
            hits: result.hits,
            missClass: result.missClass,
            // P-107 / OPS-16 A-072: carried only on out_of_coverage.
            ...(result.outOfCoverageState
              ? { outOfCoverageState: result.outOfCoverageState }
              : {}),
            // P-205 / P-210: carried only on county_out_of_coverage.
            ...(result.outOfCoverageCounty
              ? { outOfCoverageCounty: result.outOfCoverageCounty }
              : {}),
            // P-205 / P-210: carried only on coverage_check_unavailable.
            ...(result.coverageCheckUnavailableReason
              ? { coverageCheckUnavailableReason: result.coverageCheckUnavailableReason }
              : {}),
            ...(result.refusalCode != null && result.refusalCode !== ""
              ? { refusalCode: result.refusalCode }
              : {}),
            // P-483 / A-340: carried on county_unconfirmed. Never the outage sentence.
            ...(result.missClassDisplayText
              ? { missClassDisplayText: result.missClassDisplayText }
              : {}),
          }
        : { hits: result.hits },
    );
  },
);
