/**
 * L07 fail-closed: when the county coverage registry (retrieval-api
 * GET /coverage) cannot be read, the parcel routes answer an explicit
 * "registry-unavailable" (503), never a 500 and never a 404 that reads as
 * "this county has no parcel source". When it IS readable and the county is
 * absent, the old 404 / 422 refusals stand (controls below).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";

vi.hoisted(() => {
  process.env.DATABASE_URL ||= "postgres://coverage-test:unused@127.0.0.1:1/unused";
});
vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return { ...actual, db: {} };
});

import { seedCoverageRegistryForTests } from "../lib/coverage/coverageClient";
import {
  centralTexasLegacyRows,
  snapshotFromRows,
} from "../lib/coverage/testCoverageFixtures";
import {
  brokeragePlaceConstraintSearchRouter,
  resetConstraintSearchQueryableForTests,
  setConstraintSearchQueryableForTests,
} from "../routes/brokeragePlaceConstraintSearch";
import { brokeragePlaceBuildableEnvelopeRouter } from "../routes/brokeragePlaceBuildableEnvelope";

const UNREADABLE = snapshotFromRows([], {
  ok: false,
  refusalCode: "coverage-fetch-failed",
  refusalReason: "coverage endpoint returned HTTP 503",
});

const FILTERS = JSON.stringify([{ rail: "acreage", op: "gte", number: 2 }]);

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/brokerage/v1/place", brokeragePlaceConstraintSearchRouter);
  a.use("/api/brokerage/v1/place", brokeragePlaceBuildableEnvelopeRouter);
  return a;
}

beforeEach(() => {
  setConstraintSearchQueryableForTests({
    query: async () => {
      throw new Error("queryable must not be reached when the registry is unreadable");
    },
  });
});
afterEach(() => {
  resetConstraintSearchQueryableForTests();
  seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
});

describe("constraint-search with an unreadable registry", () => {
  it("answers 503 constraint_registry_unavailable, not 422 out-of-scope and not 500", async () => {
    seedCoverageRegistryForTests(UNREADABLE);
    const res = await request(app())
      .get("/api/brokerage/v1/place/constraint-search")
      .query({ countyFips: "48021", filters: FILTERS });
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toContain("constraint_registry_unavailable");
    expect(JSON.stringify(res.body)).not.toContain("constraint_county_out_of_scope");
  });

  it("CONTROL: a readable registry without the county is still the 422 out-of-scope refusal", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const res = await request(app())
      .get("/api/brokerage/v1/place/constraint-search")
      .query({ countyFips: "48999", filters: FILTERS });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain("constraint_county_out_of_scope");
  });
});

describe("buildable-envelope identity path with an unreadable registry", () => {
  it("answers 503 registry-unavailable, not the 404 parcel-source-absent-in-county", async () => {
    seedCoverageRegistryForTests(UNREADABLE);
    const res = await request(app())
      .post("/api/brokerage/v1/place/buildable-envelope")
      .send({ parcel_node_id: "48453:1" });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("registry-unavailable");
    expect(res.body.declineReason).toBeUndefined();
  });

  it("CONTROL: a readable registry without the county keeps the honest 404", async () => {
    seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
    const res = await request(app())
      .post("/api/brokerage/v1/place/buildable-envelope")
      .send({ parcel_node_id: "48999:1" });
    expect(res.status).toBe(404);
    expect(res.body.declineReason).toBe("parcel-source-absent-in-county");
  });
});
