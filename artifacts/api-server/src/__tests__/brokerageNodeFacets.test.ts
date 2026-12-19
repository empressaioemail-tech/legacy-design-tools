/**
 * Baked node-facet READ endpoint — anonymous, NO-AI, owner-free.
 *
 *   GET /api/brokerage/v1/place/node/:parcelNodeId/facets
 *
 * Two layers:
 *   1. Pure unit tests (always run) — the id validator and the
 *      defense-in-depth owner-strip / owner-detect helpers.
 *   2. Integration tests (skipIf no DB) — seed a baked snapshot row into the
 *      test schema (including a deliberately-injected owner key to PROVE the
 *      strip) and exercise the anonymous endpoint end-to-end: baked facets are
 *      returned, owner is omitted, honest-absence is served, un-baked nodes
 *      404, malformed ids 400 — all WITHOUT an API key (browse is public-tier).
 */

import { seedCoverageRegistryForTests } from "../lib/coverage/coverageClient";
import {
  andersonRegistryRow,
  centralTexasLegacyRows,
  snapshotFromRows,
} from "../lib/coverage/testCoverageFixtures";
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterEach,
} from "vitest";
import request from "supertest";
import type { Express } from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ctx } from "./test-context";
import { payFirstTen, payLookup } from "./creditsFixtures";
import {
  isValidParcelNodeId,
  placeKeyForNode,
  sanitizeNodeFacetPayload,
  payloadHasOwnerKey,
  extractTier2Overlay,
  disposeTier2Flood,
  TIER2_FLOOD_PRODUCERS,
} from "../routes/brokerageNodeFacets";
import { TIER1_ADAPTER_KEY } from "../lib/nodeFacetTier1Constants";
import { TIER2_ADAPTER_KEY } from "../lib/nodeFacetTier2Constants";
import {
  memoryFloodHazardAtoms,
  resetFloodHazardAtomQueryableForTests,
  setFloodHazardAtomQueryableForTests,
} from "../lib/floodHazardFactRead";
import {
  memoryLandUseFactAtoms,
  resetLandUseFactAtomQueryableForTests,
  setLandUseFactAtomQueryableForTests,
} from "../lib/landUseFactRead";
import {
  memorySpecialDistrictFactAtoms,
  resetSpecialDistrictFactAtomQueryableForTests,
  setSpecialDistrictFactAtomQueryableForTests,
} from "../lib/specialDistrictFactRead";
import {
  memoryPipelineFactAtoms,
  resetPipelineFactAtomQueryableForTests,
  setPipelineFactAtomQueryableForTests,
} from "../lib/pipelineFactRead";
import {
  memoryWellFactAtoms,
  resetWellFactAtomQueryableForTests,
  setWellFactAtomQueryableForTests,
} from "../lib/wellFactRead";
import {
  memoryBuildingFootprintFactAtoms,
  resetBuildingFootprintFactAtomQueryableForTests,
  setBuildingFootprintFactAtomQueryableForTests,
} from "../lib/buildingFootprintFactRead";
import {
  boundaryEdgeOneDoorRows,
  resetBoundaryEdgeOneDoor,
  useBoundaryEdgeOneDoor,
} from "./boundaryEdgeOneDoorFixtures";
import {
  memoryOwnerFactAtoms,
  resetOwnerFactAtomQueryableForTests,
  setOwnerFactAtomQueryableForTests,
} from "../lib/ownerFactRead";
import {
  memoryParcelRecordStore,
  resetParcelRecordQueryableForTests,
  setParcelRecordQueryableForTests,
} from "../lib/parcelRecordCellRead";
// P-297: flood routes through parcelRecordFactRead.ts, which keeps its OWN
// injected-queryable seam (same function names, deliberately a separate
// module-level variable). Alias them so a test can set one without clearing
// the other.
import {
  memoryParcelRecordFlood,
  resetParcelRecordQueryableForTests as resetParcelRecordFloodQueryableForTests,
  setParcelRecordQueryableForTests as setParcelRecordFloodQueryableForTests,
} from "../lib/parcelRecordFactRead";
import {
  SETBACK_FRONT_FT_RAIL_KEY,
  SETBACK_SIDE_FT_RAIL_KEY,
  SETBACK_REAR_FT_RAIL_KEY,
  SETBACK_CORNER_FT_RAIL_KEY,
} from "../lib/setbacksFactFromParcelRecord";
import {
  ZONING_DISTRICT_RAIL_KEY,
  ZONING_JURISDICTION_KEY_RAIL_KEY,
  ZONING_PROVENANCE_RAIL_KEY,
} from "../lib/zoningFactFromParcelRecord";
import { mintSessionToken } from "../lib/sessionToken";
import { DEFAULT_TENANT_ID } from "../middlewares/session";
import {
  resetCityLimitsIndexForTests,
  setCityLimitsIndexForTests,
} from "../lib/cityLimitsFactRead";
import { buildCityBoundaryIndex } from "@workspace/cad-ingest/boundary";

// Point the route module's `db` (and this test's seeding `db`) at the
// per-file test schema, so writes land where `truncateAll` clears them
// between cases. Without this, `db` uses the default public-schema
// connection, the shared setupRouteTests truncate (which targets the test
// schema) never clears the seeded rows, and the second case duplicate-keys.
vi.mock("@workspace/db", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) throw new Error("brokerageNodeFacets: ctx.schema not set");
      return ctx.schema.db;
    },
    // The credits ledger reads through the raw pool; point it at the test schema.
    get pool() {
      if (!ctx.schema) throw new Error("ctx.schema not set");
      return ctx.schema.pool;
    },
  };
});

// -------------------------------------------------------------------------
// 1. Pure unit tests — no DB, always run, exit-bounded.
// -------------------------------------------------------------------------

// Served-county gate (owner ruling 2026-12-19): this file's fixture counties must be SERVED (oneDoorMode
// on) to reach the facet read. Anderson 48001 and Crane 48103 are not in the default Central Texas
// registry, so every test here adds them. "UNSLATED" in the cases below is about rails, not serving.
// Static imports on purpose: the boot-proof case calls vi.resetModules(), and a dynamic import after it
// would seed a fresh coverage module the router never reads.
beforeEach(() => {
  seedCoverageRegistryForTests(
    snapshotFromRows([
      ...centralTexasLegacyRows(),
      andersonRegistryRow("on"),
      { ...andersonRegistryRow("on"), countyFips: "48103", name: "Crane" },
    ]),
  );
});

describe("brokerageNodeFacets helpers (pure)", () => {
  it("validates {fips}:{propId} node ids and rejects junk", () => {
    expect(isValidParcelNodeId("48055:10068")).toBe(true);
    expect(isValidParcelNodeId("48091:ABC-123")).toBe(true);
    expect(isValidParcelNodeId("")).toBe(false);
    expect(isValidParcelNodeId("48055")).toBe(false); // no prop id
    expect(isValidParcelNodeId("4805:10068")).toBe(false); // 4-digit fips
    expect(isValidParcelNodeId("48055:")).toBe(false); // empty prop id
    expect(isValidParcelNodeId("48055:1 OR 1=1")).toBe(false); // no spaces
    expect(isValidParcelNodeId("../../etc")).toBe(false);
  });

  it("builds the bake's place_key form", () => {
    expect(placeKeyForNode("48055:10068")).toBe("node:48055:10068");
  });

  it("strips owner-shaped keys at any depth (defense-in-depth)", () => {
    const dirty = {
      parcelNodeId: "48055:10068",
      owner: "SHOULD NOT LEAK",
      ownerName: "SHOULD NOT LEAK",
      owner_name: "SHOULD NOT LEAK",
      cadOwner: "SHOULD NOT LEAK",
      gisOwner: "SHOULD NOT LEAK",
      txgioOwner: "SHOULD NOT LEAK",
      baseFacts: {
        apn: "10068",
        owner: { name: "SHOULD NOT LEAK", mailing: "x" },
        landUse: { code: "A1", ownerOccupied: true },
      },
      history: [{ ownerOfRecord: "SHOULD NOT LEAK", year: 2020 }],
      // NOT owner-shaped — must survive.
      landOwnership: "public",
      downtown: "kept",
    };
    const clean = sanitizeNodeFacetPayload(dirty) as Record<string, unknown>;
    expect(payloadHasOwnerKey(dirty)).toBe(true);
    expect(payloadHasOwnerKey(clean)).toBe(false);
    expect(JSON.stringify(clean)).not.toMatch(/SHOULD NOT LEAK/);
    // Non-owner keys survive verbatim.
    expect(clean.landOwnership).toBe("public");
    expect(clean.downtown).toBe("kept");
    expect((clean.baseFacts as Record<string, unknown>).apn).toBe("10068");
    expect(
      (
        (clean.baseFacts as Record<string, unknown>).landUse as Record<
          string,
          unknown
        >
      ).code,
    ).toBe("A1");
  });

  it("owner-free payloads pass through untouched", () => {
    const clean = {
      tier: 1,
      baseFacts: { apn: "10068", landUse: { code: "A1" }, acreage: null },
      zoning: null,
      envelope: { status: "declined" },
      facetCoverage: { landUse: true },
    };
    expect(payloadHasOwnerKey(clean)).toBe(false);
    expect(sanitizeNodeFacetPayload(clean)).toEqual(clean);
  });
});

// -------------------------------------------------------------------------
// SS-W16 (2026-08-19) — the Tier-2 flood facet is RETIRED at the read path.
//
// Every case below is seeded with a value the OLD code served, so each one is
// a known violation the new guard has to refuse. The in-SFHA "AE" payload is
// the exact shape that was live on the anonymous route; if any of these start
// returning a determination again, these tests go red.
// -------------------------------------------------------------------------

/** The real shape the Tier-2 bake writes — a determination, with its producer. */
const RETIRED_FLOOD_FACET = {
  status: "in-sfha",
  floodZone: "AE",
  inSpecialFloodHazardArea: true,
  zoneSubtype: "FLOODWAY",
  baseFloodElevation: 512.4,
  provenance: {
    source: "fema-nfhl",
    adapterKey: "fema:nfhl-flood-zone",
    layer: "flood-hazard-zones",
    vintage: "2026-07-21T00:00:00.000Z",
  },
};

describe("extractTier2Overlay — flood is refused, never served (SS-W16)", () => {
  it("refuses a REAL in-SFHA determination and puts no value on the wire", () => {
    const tier2Payload = {
      facetSchemaVersion: "node-facets-tier2-v1",
      tier: 2,
      parcelNodeId: "48055:10068",
      countyFips: "48055",
      countyName: "Caldwell",
      envelope: { status: "declined", edgeSignal: "shape" },
      flood: RETIRED_FLOOD_FACET,
      bakedAt: "2026-07-21T00:00:00.000Z",
    };
    const overlay = extractTier2Overlay(
      tier2Payload,
      new Date("2026-07-21T00:00:00.000Z"),
    );
    expect(overlay).not.toBeNull();
    expect(overlay!.flood).toBeNull();

    // The refusal names the retired instrument and its replacement.
    expect(overlay!.floodDisposition.state).toBe("refused");
    expect(overlay!.floodDisposition.code).toBe("retired-instrument");
    expect(overlay!.floodDisposition.producer).toBe("fema:nfhl-flood-zone");

    // NOTHING of the determination survives serialization — not the zone code,
    // not the SFHA flag, not the FEMA vintage. This is the assertion that would
    // catch a partial strip that left a value nested somewhere.
    const wire = JSON.stringify(overlay);
    expect(wire).not.toContain("in-sfha");
    expect(wire).not.toContain('"AE"');
    expect(wire).not.toContain("inSpecialFloodHazardArea");
    expect(wire).not.toContain("FLOODWAY");
    expect(wire).not.toContain("512.4");

    // Anti-zombie: Tier-2 envelope is still never product truth on the wire.
    expect(overlay!.envelope).toBeNull();
    expect(overlay!.snapshotAt).toBe("2026-07-21T00:00:00.000Z");
  });

  it("refuses the 'outside-sfha' answer too — the 1,995-parcel failure mode", () => {
    // The adjudication found 1,995 parcels told they were OUTSIDE a Special
    // Flood Hazard Area whose centroid is inside one. A false negative is the
    // dangerous direction, so it must be refused exactly as loudly as a hit.
    const overlay = extractTier2Overlay(
      {
        flood: {
          status: "outside-sfha",
          floodZone: null,
          inSpecialFloodHazardArea: false,
          provenance: {
            source: "fema-nfhl",
            adapterKey: "fema:nfhl-flood-zone",
            layer: "flood-hazard-zones",
            vintage: "2026-07-21T00:00:00.000Z",
          },
        },
      },
      null,
    );
    expect(overlay!.flood).toBeNull();
    expect(overlay!.floodDisposition.code).toBe("retired-instrument");
    expect(JSON.stringify(overlay)).not.toContain("inSpecialFloodHazardArea");
  });

  it("FAILS CLOSED on an unrecognised producer rather than passing it through", () => {
    // A facet from an instrument nobody has ruled on must not be served on the
    // grounds that it is merely not the retired one. Refusal is the default.
    const overlay = extractTier2Overlay(
      {
        flood: {
          status: "in-sfha",
          floodZone: "VE",
          provenance: { source: "somewhere", adapterKey: "some:new-adapter" },
        },
      },
      null,
    );
    expect(overlay!.flood).toBeNull();
    expect(overlay!.floodDisposition.code).toBe("unrecognised-producer");
    expect(overlay!.floodDisposition.producer).toBe("some:new-adapter");
    expect(JSON.stringify(overlay)).not.toContain('"VE"');
  });

  it("FAILS CLOSED when the facet declares no producer at all", () => {
    const overlay = extractTier2Overlay(
      { flood: { status: "in-sfha", floodZone: "AO" } },
      null,
    );
    expect(overlay!.flood).toBeNull();
    expect(overlay!.floodDisposition.code).toBe("unrecognised-producer");
    expect(overlay!.floodDisposition.producer).toBeNull();
    expect(JSON.stringify(overlay)).not.toContain('"AO"');
  });

  it("distinguishes 'row exists, flood refused' from 'no Tier-2 row at all'", () => {
    // Three states, never collapsed into one. A row with no flood facet is a
    // THIRD thing again: it reports no-flood-facet, not a retirement.
    const noFacet = extractTier2Overlay({ tier: 2, envelope: {} }, null);
    expect(noFacet).not.toBeNull();
    expect(noFacet!.flood).toBeNull();
    expect(noFacet!.floodDisposition.code).toBe("no-flood-facet");

    // No row at all -> no overlay. This is the only null the route emits.
    expect(extractTier2Overlay(null, null)).toBeNull();
    expect(extractTier2Overlay("not-an-object", null)).toBeNull();
  });

  it("disposeTier2Flood is TOTAL — no SNAPSHOT input yields a value (SS-W16 stays)", () => {
    const inputs: unknown[] = [
      undefined,
      null,
      0,
      "",
      "AE",
      [],
      [RETIRED_FLOOD_FACET],
      {},
      { provenance: null },
      { provenance: {} },
      { provenance: { adapterKey: "" } },
      { provenance: { adapterKey: "  fema:nfhl-flood-zone  " } },
      { provenance: { adapterKey: "fema:nfhl-flood-zone-v2" } },
      { provenance: { adapterKey: "prefix/fema:nfhl-flood-zone" } },
      RETIRED_FLOOD_FACET,
    ];
    for (const input of inputs) {
      const disposition = disposeTier2Flood(input);
      expect(disposition.state).toBe("refused");
    }
    // Exact equality, not substring: a key that merely CONTAINS the retired one
    // is unrecognised, and a padded exact key is still the retired one.
    expect(
      disposeTier2Flood({ provenance: { adapterKey: "fema:nfhl-flood-zone-v2" } })
        .code,
    ).toBe("unrecognised-producer");
    expect(
      disposeTier2Flood({
        provenance: { adapterKey: "prefix/fema:nfhl-flood-zone" },
      }).code,
    ).toBe("unrecognised-producer");
    expect(
      disposeTier2Flood({
        provenance: { adapterKey: "  fema:nfhl-flood-zone  " },
      }).code,
    ).toBe("retired-instrument");
  });

  it("the recognised-producer set is closed and holds exactly the retired one", () => {
    // If this grows, disposeTier2Flood's switch must grow with it or the build
    // fails at its `never` assignment. This assertion makes the intent explicit
    // so a future reader does not widen the set casually.
    expect([...TIER2_FLOOD_PRODUCERS]).toEqual(["fema:nfhl-flood-zone"]);
  });
});

// -------------------------------------------------------------------------
// 1b. BOOT-PROOF regression — the anonymous read route must NOT pull the
//     Tier-1 bake CLI into the server boot graph. The CLI's `main()` runs on
//     import in the prod bundle (its entrypoint guard misfires), errors
//     `--county=<fips> is required`, and `process.exit(1)` before the server
//     can listen on PORT 8080. This crashed the deployed cortex-api. The route
//     now imports TIER1_ADAPTER_KEY from a side-effect-free constants module
//     instead, so its module graph is CLI-free.
// -------------------------------------------------------------------------

describe("brokerageNodeFacets boot-proof (no bake CLI on the boot graph)", () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it("the route source imports zero *Cli module (static guarantee)", () => {
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    // No import/re-export from any `...Cli` module — that is the whole fix.
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*Cli["']/);
    // And it pulls BOTH adapter keys from the side-effect-free constants
    // modules (Tier 1 base + Tier 2 flood overlay), never the bake CLIs.
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/nodeFacetTier1Constants["']/,
    );
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/nodeFacetTier2Constants["']/,
    );
  });

  it("importing the route module emits no bake output and does not exit", async () => {
    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation(((code?: number) => {
        throw new Error(`process.exit(${code}) was called on route import`);
      }) as never);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      // Fresh evaluation of the route module graph — must not run the bake.
      await vi.resetModules();
      await import("../routes/brokerageNodeFacets");

      const allOutput = [...errSpy.mock.calls, ...logSpy.mock.calls]
        .map((args) => args.join(" "))
        .join("\n");
      expect(allOutput).not.toContain("[node-facet-bake-t1]");
      expect(allOutput).not.toContain("--county");
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("the constants module carries the unchanged deployed adapter_key", () => {
    // Value integrity: deployed place_layer_snapshots rows use this exact key.
    expect(TIER1_ADAPTER_KEY).toBe("node-facets:tier1");
    // The Tier-2 bake writes rows under this exact key; the read composes them.
    expect(TIER2_ADAPTER_KEY).toBe("node-facets:tier2");
  });

  it("the route source wires floodHazardFact through the PARCEL-FLOOD-CUTOVER serve cutover and keeps flood: null", () => {
    // F-01, PARCEL-FLOOD-CUTOVER (2026-09-03): the route now calls
    // loadFloodHazardFactForServe (floodHazardFactServeCutover.ts),
    // mirroring wells/specialDistricts/cityLimits' own PARCEL-B-SLATE1
    // cutovers -- checks the rail allowlist and delegates to
    // loadFloodHazardFactAtom unchanged when not slated+passing. The next
    // test asserts THAT module's own wiring still lands on atoms.
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/floodHazardFactServeCutover["']/,
    );
    expect(routeSrc).toMatch(/loadFloodHazardFactForServe/);
    expect(routeSrc).toMatch(/floodHazardFact/);
    // SS-W16 floor: the CI gate requires these two markers in this file.
    expect(routeSrc).toMatch(/flood:\s*null;/);
    expect(routeSrc).toMatch(/flood:\s*null,/);
    expect(routeSrc).not.toMatch(/flood:\s*p\.flood/);
  });

  it("floodHazardFactServeCutover (the PARCEL-FLOOD-CUTOVER wrapper) itself wires floodHazardFact from atoms", () => {
    const wrapperSrc = readFileSync(
      join(here, "..", "lib", "floodHazardFactServeCutover.ts"),
      "utf8",
    );
    expect(wrapperSrc).toMatch(/from\s+["']\.\/floodHazardFactRead["']/);
    expect(wrapperSrc).toMatch(/loadFloodHazardFactAtom/);
    expect(wrapperSrc).not.toMatch(/place_layer_snapshots/);
  });

  it("the route source wires landUseFact from atoms and keeps baked landUse", () => {
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/landUseFactRead["']/,
    );
    expect(routeSrc).toMatch(/loadLandUseFactAtom/);
    expect(routeSrc).toMatch(/landUseFact/);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(routeSrc).not.toMatch(/\.from\(\s*cad_property/i);
    expect(routeSrc).not.toMatch(/landUseFact\s*=\s*.*baseFacts\.landUse/);
  });

  it("the route source wires specialDistrictFact through the PARCEL-B-SLATE1 serve cutover and does not read bake/CAD/mud-pid directly", () => {
    // F-01, PARCEL-B-SLATE1 (2026-09-02): the route now calls
    // loadSpecialDistrictFactForServe (specialDistrictFactServeCutover.ts),
    // mirroring wells' own PARCEL-B-READER cutover -- checks the rail
    // allowlist (today: legacy for every unslated pair) and delegates to
    // loadSpecialDistrictFactAtom unchanged. The next test asserts THAT
    // module's own wiring still lands on atoms, so this file no longer
    // naming specialDistrictFactRead directly does not weaken the "never
    // bake/CAD/mud-pid" guarantee -- it moves one hop, verified below.
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/specialDistrictFactServeCutover["']/,
    );
    expect(routeSrc).toMatch(/loadSpecialDistrictFactForServe/);
    expect(routeSrc).toMatch(/specialDistrictFact/);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*mud-pid[^"']*["']/i);
    expect(routeSrc).not.toMatch(
      /specialDistrictFact\s*=\s*.*place_layer_snapshots/,
    );
  });

  it("specialDistrictFactServeCutover (the PARCEL-B-SLATE1 wrapper) itself wires specialDistrictFact from atoms and does not read bake/CAD/mud-pid", () => {
    const wrapperSrc = readFileSync(
      join(here, "..", "lib", "specialDistrictFactServeCutover.ts"),
      "utf8",
    );
    expect(wrapperSrc).toMatch(/from\s+["']\.\/specialDistrictFactRead["']/);
    expect(wrapperSrc).toMatch(/loadSpecialDistrictFactAtom/);
    expect(wrapperSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(wrapperSrc).not.toMatch(/from\s+["'][^"']*mud-pid[^"']*["']/i);
    expect(wrapperSrc).not.toMatch(/place_layer_snapshots/);
  });

  it("the route source wires pipelineFact from atoms and does not read bake/CAD/GIS", () => {
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(/from\s+["']\.\.\/lib\/pipelineFactRead["']/);
    expect(routeSrc).toMatch(/loadPipelineFactAtom/);
    expect(routeSrc).toMatch(/pipelineFact/);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*texas-rrc[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*tx_rrc_pipeline[^"']*["']/i);
    expect(routeSrc).not.toMatch(
      /pipelineFact\s*=\s*.*place_layer_snapshots/,
    );
    expect(routeSrc).not.toMatch(/pipelineFact\s*=\s*.*texas-rrc/);
    expect(routeSrc).not.toMatch(/specialDistrictFactFromCortexRoot/);
  });

  it("the route source wires wellFact through the PARCEL-B-READER serve cutover and does not read bake/CAD/GIS/texas-rrc directly", () => {
    // F-01, PARCEL-B-READER (2026-09-02): the route now calls
    // loadWellFactForServe (wellFactServeCutover.ts), which checks the
    // rail allowlist (today: always 'legacy', PARCEL_RECORD_SLATE is
    // empty) and then delegates to loadWellFactAtom unchanged. The next
    // test asserts THAT module's own wiring still lands on atoms, so this
    // one file's source no longer needing to name wellFactRead directly
    // does not weaken the "never bake/CAD/GIS/texas-rrc" guarantee -- it
    // moves one hop, verified below.
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(/from\s+["']\.\.\/lib\/wellFactServeCutover["']/);
    expect(routeSrc).toMatch(/loadWellFactForServe/);
    expect(routeSrc).toMatch(/wellFact/);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*texas-rrc[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*tx_rrc_well[^"']*["']/i);
    expect(routeSrc).not.toMatch(/wellFact\s*=\s*.*place_layer_snapshots/);
    expect(routeSrc).not.toMatch(/wellFact\s*=\s*.*texas-rrc/);
    expect(routeSrc).not.toMatch(/wellFact\s*=\s*.*tx_rrc_well/);
  });

  it("wellFactServeCutover (the PARCEL-B-READER wrapper) itself wires wellFact from atoms and does not read bake/CAD/GIS/texas-rrc", () => {
    const wrapperSrc = readFileSync(
      join(here, "..", "lib", "wellFactServeCutover.ts"),
      "utf8",
    );
    expect(wrapperSrc).toMatch(/from\s+["']\.\/wellFactRead["']/);
    expect(wrapperSrc).toMatch(/loadWellFactAtom/);
    expect(wrapperSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(wrapperSrc).not.toMatch(/from\s+["'][^"']*texas-rrc[^"']*["']/i);
    expect(wrapperSrc).not.toMatch(/from\s+["'][^"']*tx_rrc_well[^"']*["']/i);
    expect(wrapperSrc).not.toMatch(/place_layer_snapshots/);
  });

  it("the route source wires buildingFootprintFact from atoms and does not read bake/CAD/GIS", () => {
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/buildingFootprintFactRead["']/,
    );
    expect(routeSrc).toMatch(/loadBuildingFootprintFactAtom/);
    expect(routeSrc).toMatch(/buildingFootprintFact/);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*tx_building_footprint[^"']*["']/i);
    expect(routeSrc).not.toMatch(
      /buildingFootprintFact\s*=\s*.*place_layer_snapshots/,
    );
    expect(routeSrc).not.toMatch(/buildingFootprintFact\s*=\s*.*tx_building_footprint/);
    expect(routeSrc).not.toMatch(
      /buildingFootprintFact\s*=\s*.*split_part/,
    );
  });

  it("the route source wires boundaryEdgeFact from atoms and does not read bake/CAD/GIS/txgio_parcel", () => {
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/boundaryEdgeFactRead["']/,
    );
    expect(routeSrc).toMatch(/loadBoundaryEdgeFactAtom/);
    expect(routeSrc).toMatch(/boundaryEdgeFact/);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*txgio_parcel[^"']*["']/i);
    expect(routeSrc).not.toMatch(
      /boundaryEdgeFact\s*=\s*.*place_layer_snapshots/,
    );
    expect(routeSrc).not.toMatch(/boundaryEdgeFact\s*=\s*.*txgio_parcel/);
    expect(routeSrc).not.toMatch(/boundaryEdgeFact\s*=\s*.*entity_id = ANY/);
  });

  it("the route source wires ownerFact from atoms and does not read bake/CAD/GIS", () => {
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(/from\s+["']\.\.\/lib\/ownerFactRead["']/);
    expect(routeSrc).toMatch(/loadOwnerFactAtom/);
    expect(routeSrc).toMatch(/ownerFact/);
    expect(routeSrc).toMatch(/authenticatedBrokerageUserId/);
    // Widened 2026-09-05 (operator: "owner needs to be a part of unlock
    // too"): the tier check alone is no longer the gate. grantsOwnerCoGatedFields
    // (Studio|Team OR an active Property Unlock on this parcel) is.
    expect(routeSrc).toMatch(/grantsOwnerCoGatedFields/);
    expect(routeSrc).toMatch(/resolvePeEntitlement/);
    expect(routeSrc).toMatch(/studio-gated|studioGatedOwnerFactRefusal/);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad_property[^"']*["']/i);
    expect(routeSrc).not.toMatch(/from\s+["'][^"']*cad-parcel-roll[^"']*["']/i);
    expect(routeSrc).not.toMatch(/ownerFact\s*=\s*.*place_layer_snapshots/);
    expect(routeSrc).not.toMatch(/ownerFact\s*=\s*.*cad-parcel-roll/);
    expect(routeSrc).not.toMatch(/ownerFact\s*=\s*.*ParcelCardData/);
    expect(routeSrc).not.toMatch(/Clerk/);
    expect(routeSrc).not.toMatch(/stripe/i);
  });

  it("the route source wires cityLimitsFact through the PARCEL-B-SLATE1 serve cutover, not an atom or ETJ buffer", () => {
    // F-01, PARCEL-B-SLATE1 (2026-09-02): the route now calls
    // loadCityLimitsFactForServe (cityLimitsFactServeCutover.ts), mirroring
    // wells' own PARCEL-B-READER cutover -- checks the rail allowlist
    // (today: legacy for every unslated pair) and delegates to
    // loadCityLimitsFact unchanged. The next test asserts THAT module's own
    // wiring still lands on tx_city_boundary PIP, so this file no longer
    // naming cityLimitsFactRead directly does not weaken the "not an atom
    // or ETJ buffer" guarantee -- it moves one hop, verified below.
    const routeSrc = readFileSync(
      join(here, "..", "routes", "brokerageNodeFacets.ts"),
      "utf8",
    );
    expect(routeSrc).toMatch(
      /from\s+["']\.\.\/lib\/cityLimitsFactServeCutover["']/,
    );
    expect(routeSrc).toMatch(/loadCityLimitsFactForServe/);
    expect(routeSrc).toMatch(/cityLimitsFact/);
    expect(routeSrc).not.toMatch(/cityLimitsFact\s*=\s*.*situsCity/);
    expect(routeSrc).not.toMatch(/offset\s*2\s*miles/i);
    expect(routeSrc).not.toMatch(/buffer(ed)?\s*(polygon|ring|miles)/i);
    expect(routeSrc).not.toMatch(/--apply/);
  });

  it("cityLimitsFactServeCutover (the PARCEL-B-SLATE1 wrapper) itself wires cityLimitsFact from tx_city_boundary PIP, not an atom or ETJ buffer", () => {
    const wrapperSrc = readFileSync(
      join(here, "..", "lib", "cityLimitsFactServeCutover.ts"),
      "utf8",
    );
    expect(wrapperSrc).toMatch(/from\s+["']\.\/cityLimitsFactRead["']/);
    expect(wrapperSrc).toMatch(/loadCityLimitsFact/);
    expect(wrapperSrc).not.toMatch(/offset\s*2\s*miles/i);
    expect(wrapperSrc).not.toMatch(/buffer(ed)?\s*(polygon|ring|miles)/i);
    expect(wrapperSrc).not.toMatch(/--apply/);
  });
});

// -------------------------------------------------------------------------
// 2. Integration tests — seed a baked row, hit the anonymous endpoint.
// -------------------------------------------------------------------------

const hasDb =
  Boolean(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL) &&
  process.env.VITEST_DATABASE_STUB !== "1";

// NB: do NOT destructure `db` here — the mocked `db` is a getter that throws
// until ctx.schema is set (inside setupRouteTests' beforeAll). Destructuring at
// module scope would invoke the getter too early. `placeLayerSnapshots` is a
// plain export, safe to destructure; `db` is read lazily inside the hooks.
const dbMod = await import("@workspace/db");
const { placeLayerSnapshots, peUserEntitlements, pePropertyUnlocks, users } =
  dbMod;
const { setupRouteTests } = await import("./setup");
const { truncateAll } = await import("@workspace/db/testing");

let getApp: () => Express;
if (hasDb) {
  setupRouteTests((g) => {
    getApp = g;
  });
}

/** A realistic Tier-1 payload with a real land-use + a deliberately-injected
 * owner key at depth (to PROVE the route strips it — the real bake never
 * writes one). */
const BAKED_NODE_ID = "48055:10068";
const bakedPayload = {
  facetSchemaVersion: "node-facets-tier1-v1",
  tier: 1,
  parcelNodeId: BAKED_NODE_ID,
  countyFips: "48055",
  countyName: "Caldwell",
  baseFacts: {
    apn: "10068",
    situsAddress: "1391 FM 1854 , DALE, TX 78616",
    situsCity: "DALE",
    situsState: "TX",
    landUse: {
      code: "A1",
      description: "Single-family residential",
      source: "cad-roll",
      vintage: "2026-caldwell-cad-export_june-5-2026",
    },
    acreage: { value: 0.2388, sqft: 10403, method: "shoelace-wgs84" },
    // NOT baked by the real CLI — injected to prove the defense-in-depth strip.
    owner_name: "PRIVATE OWNER SHOULD NOT LEAK",
  },
  zoning: null,
  envelope: { status: "declined", confidence: 0, provisional: true },
  facetCoverage: {
    baseFacts: true,
    landUse: true,
    acreage: true,
    zoning: false,
    envelope: false,
  },
  provenance: { parcelSource: "txgio", landUseGateBlocked: false },
  bakedAt: "2026-07-20T22:34:46.946Z",
};

/** Comal honest-absence node — land-use legitimately absent (no CAD roll). */
const COMAL_NODE_ID = "48091:99999";
const comalPayload = {
  facetSchemaVersion: "node-facets-tier1-v1",
  tier: 1,
  parcelNodeId: COMAL_NODE_ID,
  countyFips: "48091",
  countyName: "Comal",
  baseFacts: {
    apn: "99999",
    situsAddress: "1 EXAMPLE RD",
    situsCity: "NEW BRAUNFELS",
    situsState: "TX",
    landUse: null,
    acreage: { value: 1.0, sqft: 43560, method: "shoelace-wgs84" },
  },
  zoning: null,
  envelope: { status: "declined", confidence: 0, declineReason: "no-setback-table" },
  facetCoverage: {
    baseFacts: true,
    landUse: false,
    acreage: true,
    zoning: false,
    envelope: false,
  },
  provenance: { parcelSource: "txgio", landUseGateBlocked: false },
  bakedAt: "2026-07-20T22:34:46.946Z",
};

/** A Tier-2 flood overlay for the BAKED node — a real in-SFHA FEMA hit, with a
 * deliberately-injected owner key to prove the strip runs over the overlay too
 * (the real Tier-2 bake never writes one). */
const tier2FloodPayload = {
  facetSchemaVersion: "node-facets-tier2-v1",
  tier: 2,
  parcelNodeId: BAKED_NODE_ID,
  countyFips: "48055",
  countyName: "Caldwell",
  envelope: { status: "declined", edgeSignal: "shape", roadsPending: false },
  flood: {
    status: "in-sfha",
    floodZone: "AE",
    inSpecialFloodHazardArea: true,
    zoneSubtype: "FLOODWAY",
    baseFloodElevation: 512.4,
    provenance: {
      source: "fema-nfhl",
      adapterKey: "fema:nfhl-flood-zone",
      layer: "flood-hazard-zones",
      vintage: "2026-07-21T00:00:00.000Z",
    },
  },
  provenance: { roadsPending: false, floodSource: "fema-nfhl" },
  // Injected — must be stripped by the route.
  owner_name: "TIER2 PRIVATE OWNER SHOULD NOT LEAK",
  bakedAt: "2026-07-21T00:00:00.000Z",
};

describe.skipIf(!hasDb)("node-facet read endpoint (integration)", () => {
  beforeAll(async () => {
    if (!ctx.schema) return;
    const here = dirname(fileURLToPath(import.meta.url));
    const sql = readFileSync(
      join(here, "../../../../lib/db/drizzle/0030_place_layer_snapshots.sql"),
      "utf8",
    );
    await ctx.schema.pool.query(sql);
  });

  beforeEach(async () => {
    // P-297: the serve decision for a slated rail is its own cell, so the cell
    // seam is now part of every case in this file. Reset it here (and in
    // afterEach) so a cell fixture seeded by one test cannot decide another's.
    resetParcelRecordQueryableForTests();
    setFloodHazardAtomQueryableForTests(memoryFloodHazardAtoms([]));
    setLandUseFactAtomQueryableForTests(memoryLandUseFactAtoms([]));
    setSpecialDistrictFactAtomQueryableForTests(
      memorySpecialDistrictFactAtoms([]),
    );
    setPipelineFactAtomQueryableForTests(memoryPipelineFactAtoms([]));
    setWellFactAtomQueryableForTests(memoryWellFactAtoms([]));
    setBuildingFootprintFactAtomQueryableForTests(
      memoryBuildingFootprintFactAtoms([]),
    );
    useBoundaryEdgeOneDoor(boundaryEdgeOneDoorRows([]));
    setOwnerFactAtomQueryableForTests(memoryOwnerFactAtoms([]));
    setCityLimitsIndexForTests({ tablePopulated: false, entries: [] });
    await dbMod.db.insert(placeLayerSnapshots).values([
      {
        placeKey: placeKeyForNode(BAKED_NODE_ID),
        adapterKey: TIER1_ADAPTER_KEY,
        latRounded: "30.04220",
        lngRounded: "-97.67650",
        payloadJson: bakedPayload,
        contentHash: "test-hash-baked",
      },
      {
        // The Tier-2 flood overlay for the SAME node (separate adapter key).
        placeKey: placeKeyForNode(BAKED_NODE_ID),
        adapterKey: TIER2_ADAPTER_KEY,
        latRounded: "30.04220",
        lngRounded: "-97.67650",
        payloadJson: tier2FloodPayload,
        contentHash: "test-hash-tier2",
      },
      {
        placeKey: placeKeyForNode(COMAL_NODE_ID),
        adapterKey: TIER1_ADAPTER_KEY,
        latRounded: "29.70300",
        lngRounded: "-98.12400",
        payloadJson: comalPayload,
        contentHash: "test-hash-comal",
      },
    ]);
  });

  afterEach(async () => {
    resetParcelRecordQueryableForTests();
    resetParcelRecordFloodQueryableForTests();
    resetFloodHazardAtomQueryableForTests();
    resetLandUseFactAtomQueryableForTests();
    resetSpecialDistrictFactAtomQueryableForTests();
    resetPipelineFactAtomQueryableForTests();
    resetWellFactAtomQueryableForTests();
    resetBuildingFootprintFactAtomQueryableForTests();
    resetBoundaryEdgeOneDoor();
    resetOwnerFactAtomQueryableForTests();
    resetCityLimitsIndexForTests();
    if (!ctx.schema) return;
    await truncateAll(ctx.schema.pool, ["place_layer_snapshots"]);
  });

  it("served-county gate (12-19): an unserved county's facets read is 404 county_out_of_coverage", async () => {
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent("48201:780990020040")}/facets`,
    );
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      error: "county_out_of_coverage",
      parcelNodeId: "48201:780990020040",
      outOfCoverageCounty: { countyFips: "48201", state: "TX" },
    });
  });

  it("returns a baked node's facets ANONYMOUSLY (no API key) and OMITS owner", async () => {
    // NO auth header at all — browse is public-tier.
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(BAKED_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.parcelNodeId).toBe(BAKED_NODE_ID);
    expect(res.body.source).toBe("baked-snapshot");
    expect(res.body.adapterKey).toBe(TIER1_ADAPTER_KEY);

    // Real facets are present.
    expect(res.body.facets.baseFacts.apn).toBe("10068");
    expect(res.body.facets.baseFacts.landUse.code).toBe("A1");
    expect(res.body.facets.baseFacts.acreage.value).toBeCloseTo(0.2388);
    expect(res.body.facets.facetCoverage.landUse).toBe(true);

    // OWNER LEAK GUARD — baked owner keys stay stripped. Anonymous
    // ownerFact is a typed refusal with no ownerName / mailing. The
    // field name itself is allowed; PII is not.
    expect(payloadHasOwnerKey(res.body.facets)).toBe(false);
    expect(JSON.stringify(res.body.facets)).not.toMatch(/SHOULD NOT LEAK/);
    expect(JSON.stringify(res.body)).not.toMatch(/SHOULD NOT LEAK/);
    expect(res.body.ownerFact.state).toBe("refused");
    expect(res.body.ownerFact.code).toBe("studio-gated");
    expect(res.body.ownerFact.source).toBe("owner-fact");
    expect(res.body.ownerFact.ownerName).toBeUndefined();
    expect(res.body.ownerFact.ownerMailingAddress).toBeUndefined();

    // Empty city-limits index is unmeasured, never unincorporated.
    expect(res.body.cityLimitsFact.status).toBe("unmeasured");
    expect(res.body.cityLimitsFact.etjStatus).toBe("unresolved");
    expect(res.body.cityLimitsFact.source).toBe("tx_city_boundary");
    expect(res.body.cityLimitsFact.cityName).toBeUndefined();
  });

  it("P-297: a slated cityLimits rail is NOT decided by the containment index -- with no readable cell store it declares a refusal", async () => {
    setCityLimitsIndexForTests({
      tablePopulated: true,
      entries: buildCityBoundaryIndex([
        {
          geoId: "4805820",
          cityName: "Bastrop",
          gnis: null,
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [-97.70, 30.02],
                [-97.65, 30.02],
                [-97.65, 30.06],
                [-97.70, 30.06],
                [-97.70, 30.02],
              ],
            ],
          },
        },
      ]),
    });
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(BAKED_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);
    /**
     * P-297 (2026-09-16, operator ruling A-193) SUPERSEDES THIS EXPECTATION.
     * 48055 is slated for `cityLimits`, so the parcel's own cell is the served
     * answer; city-limits containment is only the UNSLATED path (the card F
     * block below exercises it on Anderson 48001). This suite configures no
     * parcel-record store, so the ruled answer is a declared refusal naming the
     * unreadable store -- typed `unmeasured` on this rail because
     * CityLimitsFactWire has no refusal variant, which is the disclosed
     * lossiness `cityLimitsFactFromParcelRecord` documents. The Bastrop polygon
     * seeded above is deliberately still here: the point is that the served
     * answer does NOT come from it.
     */
    expect(res.body.cityLimitsFact.status).toBe("unmeasured");
    expect(res.body.cityLimitsFact.etjStatus).toBe("unresolved");
    expect(res.body.cityLimitsFact.basis).toMatch(
      /parcel_record cityLimits refused \((store-not-configured|retrieval[^)]*)\)/,
    );
  });

  it("P-297: a slated cityLimits rail serves the parcel's OWN cell (absent-verified unincorporated), not the containment index", async () => {
    setParcelRecordQueryableForTests(
      memoryParcelRecordStore({
        cells: [
          {
            placeKey: BAKED_NODE_ID,
            railKey: "cityLimits",
            cellState: {
              kind: "absent-verified",
              basis: { disposition: "unincorporated", source: "bastrop_county_tx" },
            },
          },
        ],
      }),
    );
    setCityLimitsIndexForTests({
      tablePopulated: true,
      entries: buildCityBoundaryIndex([
        {
          geoId: "4805000",
          cityName: "Austin",
          gnis: "1389879",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [-97.78, 30.24],
                [-97.72, 30.24],
                [-97.72, 30.28],
                [-97.78, 30.28],
                [-97.78, 30.24],
              ],
            ],
          },
        },
      ]),
    });
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(BAKED_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);
    // `source` is "tx_city_boundary" on BOTH paths (it is the producer token,
    // CITY_LIMITS_FACT_SOURCE), so `basis` is what discriminates: it must be
    // this parcel's cell, and the Austin polygon seeded above must not appear.
    expect(res.body.cityLimitsFact.basis).toContain("parcel_record cityLimits");
    expect(res.body.cityLimitsFact.cityName).toBeUndefined();
  });

  // -----------------------------------------------------------------------
  // CTX card F (2026-08-28): a parcel without a zoning stamp is served as
  // unmeasured or as unincorporated by city-limits containment, never as
  // unincorporated because situsCity was null. The seeded conformant row
  // below is the production shape of the three unstamped golds (zoning null,
  // facetCoverage.zoning false, baseFacts.situsCity null) with a real bake
  // point. Before this card all three cases served `not-applicable` from the
  // null situsCity; the first and third assertions failed on that code.
  // -----------------------------------------------------------------------
  /**
   * P-297 (2026-09-16, operator ruling A-193) RE-POINTED THIS FIXTURE'S COUNTY.
   * It was Travis `48453:493738`, which the code-owned slate lists for BOTH
   * `cityLimits` and `zoningDistrict`: on a slated rail the parcel's own cell
   * is the answer, so this block's whole subject -- the containment
   * determination and the zoning verdict derived from it -- would no longer be
   * the served answer for those parcels (the cell path is, and this suite
   * configures no parcel-record store). The containment path is not gone: it
   * is what an UNSLATED (county, rail) pair still serves, so this fixture is
   * an unslated county (Anderson, 48001 -- the same non-program county the
   * building-footprint tests below already use) and every assertion in the
   * block keeps its original meaning. The slated-county counterpart of the
   * same rule is asserted in the tests above ("serves incorporated
   * cityLimitsFact ..."), which now see the cell path.
   */
  const UNSTAMPED_TRAVIS_NODE_ID = "48001:493738";
  const unstampedConformantPayload = {
    shapeSource: "conformant-v1",
    baked: true,
    source: "conformant-v1-cad-parcel-roll",
    access: { discoverability: "catalog-listed", entitlement: "anyone-free" },
    facets: { base: { parcelNodeId: UNSTAMPED_TRAVIS_NODE_ID, situsAddress: "4707 SHOALWOOD AVE", apn: "493738" } },
    facetSchemaVersion: "node-facets-tier1-conformant-v1",
    tier: 1,
    parcelNodeId: UNSTAMPED_TRAVIS_NODE_ID,
    countyFips: "48001",
    countyName: "Anderson",
    baseFacts: {
      apn: "493738",
      situsAddress: "4707 SHOALWOOD AVE",
      situsCity: null,
      situsState: null,
      situsZip: null,
      landUse: null,
      acreage: null,
    },
    zoning: null,
    envelope: null,
    facetCoverage: { baseFacts: true, landUse: false, acreage: false, zoning: false, envelope: false, tier1: "populated" },
    provenance: {
      parcelSource: "conformant-v1-cad-parcel-roll",
      parcelVintage: "2026",
      landUseSource: null,
      landUseAddressRecovered: false,
      roadsPending: true,
      tierNote: "Tier 1 (deterministic).",
      landUseGateBlocked: false,
      zoningSource: null,
      parcelJoin: { table: "txgio_parcel", state: "no-row", basis: "no txgio_parcel row" },
    },
    bakedAt: "2026-08-28T18:26:50.293Z",
  };
  const AUSTIN_SQUARE = buildCityBoundaryIndex([
    {
      geoId: "4805000",
      cityName: "Austin",
      gnis: "1389879",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-97.78, 30.24],
            [-97.72, 30.24],
            [-97.72, 30.28],
            [-97.78, 30.28],
            [-97.78, 30.24],
          ],
        ],
      },
    },
  ]);
  const seedUnstampedTravis = async (lat: string, lng: string) => {
    await dbMod.db.insert(placeLayerSnapshots).values([
      {
        placeKey: placeKeyForNode(UNSTAMPED_TRAVIS_NODE_ID),
        adapterKey: TIER1_ADAPTER_KEY,
        latRounded: lat,
        lngRounded: lng,
        payloadJson: unstampedConformantPayload,
        contentHash: "test-hash-unstamped-travis",
      },
    ]);
  };
  const getUnstampedTravis = () =>
    request(getApp()).get(`/api/brokerage/v1/place/node/${encodeURIComponent(UNSTAMPED_TRAVIS_NODE_ID)}/facets`);

  it("card F fixture 1: null situsCity with the bake point INSIDE a populated polygon serves stamp-missing for Austin, not not-applicable", async () => {
    await seedUnstampedTravis("30.26000", "-97.75000");
    setCityLimitsIndexForTests({ tablePopulated: true, entries: AUSTIN_SQUARE });
    const res = await getUnstampedTravis();
    expect(res.status).toBe(200);
    expect(res.body.cityLimitsFact.status).toBe("incorporated");
    expect(res.body.cityLimitsFact.queryPoint).toEqual({ longitude: -97.75, latitude: 30.26 });
    expect(res.body.facets.zoning.status).toBe("absent");
    expect(res.body.facets.zoning.verdict).toBe("stamp-missing");
    expect(res.body.facets.zoning.authority).toBe("Austin");
    expect(res.body.facets.zoning.derivation.place.geoId).toBe("4805000");
    expect(res.body.facets.zoning.verdict).not.toBe("not-applicable");
    expect(res.body.facets.facetCoverage.zoning).toBe(false);
    // The land-use fact is NOT told zoning is not applicable.
    expect(res.body.landUseFact.verdict).toBeUndefined();
  });

  it("card F fixture 2: the bake point OUTSIDE every polygon of a populated index serves not-applicable with the city-limits basis and source", async () => {
    await seedUnstampedTravis("30.40000", "-97.90000");
    setCityLimitsIndexForTests({ tablePopulated: true, entries: AUSTIN_SQUARE });
    const res = await getUnstampedTravis();
    expect(res.status).toBe(200);
    expect(res.body.cityLimitsFact.status).toBe("unincorporated");
    expect(res.body.facets.zoning.verdict).toBe("not-applicable");
    expect(res.body.facets.zoning.authority).toBe("none");
    expect(res.body.facets.zoning.basis).toContain("tx_city_boundary");
    expect(res.body.facets.zoning.basis).toContain("county 48001 unincorporated territory is unzoned");
    expect(res.body.facets.zoning.derivation.source).toBe("tx_city_boundary");
    expect(res.body.facets.zoning.basis).not.toContain("shape predicate");
    // Land use (atom-miss here) receives the containment-derived not-applicable.
    expect(res.body.landUseFact.verdict).toBe("not-applicable");
  });

  it("card F fixture 3: an EMPTY city-limits index serves refused (P-124 CTX-LEAVES2) with the index's reason, never not-applicable", async () => {
    await seedUnstampedTravis("30.26000", "-97.75000");
    setCityLimitsIndexForTests({ tablePopulated: false, entries: [] });
    const res = await getUnstampedTravis();
    expect(res.status).toBe(200);
    // cityLimitsFact.status is the underlying containment determination
    // (CityLimitsStatus) and is unaffected by this card; facets.zoning.verdict
    // is the served four-state contract cell (LayerAbsenceVerdict), which
    // _decisions/2026-09-01_serve_path_never_emits_pipeline_state.md rules
    // must never surface `unmeasured` -- the basis prose is unchanged.
    expect(res.body.cityLimitsFact.status).toBe("unmeasured");
    expect(res.body.facets.zoning.verdict).toBe("refused");
    expect(res.body.facets.zoning.basis).toContain("unmeasured, not unincorporated");
    expect(res.body.landUseFact.verdict).toBeUndefined();
  });

  it("card F: the 0,0 bake sentinel (the three unstamped golds as stored on 2026-08-28) serves refused (P-124 CTX-LEAVES2) for lack of a query point", async () => {
    await seedUnstampedTravis("0.00000", "0.00000");
    setCityLimitsIndexForTests({ tablePopulated: true, entries: AUSTIN_SQUARE });
    const res = await getUnstampedTravis();
    expect(res.status).toBe(200);
    expect(res.body.cityLimitsFact.status).toBe("unmeasured");
    expect(res.body.cityLimitsFact.queryPoint).toBeNull();
    expect(res.body.facets.zoning.verdict).toBe("refused");
    expect(res.body.facets.zoning.basis).toBe("no usable parcel query point; city limits are unmeasured");
  });

  it("REFUSES the snapshot flood facet even though a real in-SFHA row is seeded (P-297: the cell refuses it, not the atom reader)", async () => {
    // No cell store and no atom fixture: neither path may copy the snapshot.
    setFloodHazardAtomQueryableForTests(memoryFloodHazardAtoms([]));
    // The seeded Tier-2 row is a genuine in-SFHA "AE" determination — the exact
    // shape that was live on this anonymous route before SS-W16. The endpoint
    // must return 200 with every other facet intact and NO snapshot flood value.
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(BAKED_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);

    // The overlay still exists (the row exists) but carries no determination.
    expect(res.body.tier2).not.toBeNull();
    expect(res.body.tier2.flood).toBeNull();
    expect(res.body.tier2.floodDisposition.state).toBe("refused");
    expect(res.body.tier2.floodDisposition.code).toBe("retired-instrument");
    expect(res.body.tier2.floodDisposition.producer).toBe(
      "fema:nfhl-flood-zone",
    );
    expect(res.body.tier2.floodDisposition.supersededBy).toBe(
      "flood-hazard-fact",
    );

    // SNAPSHOT tokens must not appear. These values exist only on the bake.
    const wire = JSON.stringify(res.body);
    expect(wire).not.toContain("in-sfha");
    expect(wire).not.toContain('"AE"');
    expect(wire).not.toContain("inSpecialFloodHazardArea");
    expect(wire).not.toContain("FLOODWAY");
    expect(wire).not.toContain("512.4");

    // Atom miss is named, never a silent null. P-297: flood is slated in 48055,
    // so this rail no longer reaches the atom reader at all -- the parcel's own
    // cell decides, and with no readable parcel_record store that is a declared
    // refusal naming the store. Either way the SNAPSHOT value is not served.
    expect(res.body.floodHazardFact).not.toBeNull();
    expect(res.body.floodHazardFact.state).toBe("refused");
    expect(res.body.floodHazardFact.code).toBe(
      "parcel-record-store-not-configured",
    );
    expect(res.body.floodHazardFact.source).toBe("flood-hazard-fact");
    expect(res.body.floodHazardFact.reason).toMatch(/parcel_record flood/);
    expect(res.body.floodHazardFact.tried).toEqual([
      BAKED_NODE_ID,
      BAKED_NODE_ID,
    ]);

    // Land-use-fact miss is named too. Cad-roll bake stays on retiredStore.
    expect(res.body.landUseFact).not.toBeNull();
    expect(res.body.landUseFact.state).toBe("refused");
    expect(res.body.landUseFact.code).toBe("atom-miss");
    expect(res.body.landUseFact.source).toBe("land-use-fact");
    expect(res.body.landUseFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
    expect(res.body.landUseFact.landUseCode).toBeUndefined();
    expect(res.body.landUseFact.code).not.toBe("A1");

    // Special-district-fact miss is named. Snapshot / CAD must not fill it.
    expect(res.body.specialDistrictFact).not.toBeNull();
    expect(res.body.specialDistrictFact.state).toBe("refused");
    expect(res.body.specialDistrictFact.code).toBe("atom-miss");
    expect(res.body.specialDistrictFact.source).toBe("special-district-fact");
    expect(res.body.specialDistrictFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
    expect(res.body.specialDistrictFact.districtId).toBeUndefined();
    expect(res.body.specialDistrictFact.districtType).toBeUndefined();

    // rrc-pipeline-fact miss is named. Snapshot / CAD / GIS must not fill it.
    expect(res.body.pipelineFact).not.toBeNull();
    expect(res.body.pipelineFact.state).toBe("refused");
    expect(res.body.pipelineFact.code).toBe("atom-miss");
    expect(res.body.pipelineFact.source).toBe("rrc-pipeline-fact");
    expect(res.body.pipelineFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
    expect(res.body.pipelineFact.t4permit).toBeUndefined();
    expect(res.body.pipelineFact.operatorName).toBeUndefined();
    expect(res.body.pipelineFact.nearPipeline).toBeUndefined();

    // well-fact miss is named. Snapshot / CAD / GIS / texas-rrc must not fill it.
    expect(res.body.wellFact).not.toBeNull();
    expect(res.body.wellFact.state).toBe("refused");
    expect(res.body.wellFact.code).toBe("atom-miss");
    expect(res.body.wellFact.source).toBe("well-fact");
    expect(res.body.wellFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
    expect(res.body.wellFact.apiNumber14).toBeUndefined();
    expect(res.body.wellFact.wellKey).toBeUndefined();
    expect(res.body.wellFact.parcelRelation).toBeUndefined();

    // building-footprint miss is named. Snapshot / CAD / GIS must not fill it.
    expect(res.body.buildingFootprintFact).not.toBeNull();
    expect(res.body.buildingFootprintFact.state).toBe("refused");
    expect(res.body.buildingFootprintFact.code).toBe("atom-miss");
    expect(res.body.buildingFootprintFact.source).toBe("building-footprint");
    expect(res.body.buildingFootprintFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
    expect(res.body.buildingFootprintFact.structureRole).toBeUndefined();
    expect(res.body.buildingFootprintFact.footprintId).toBeUndefined();

    // property-boundary-edge miss is named. Snapshot / CAD / GIS / txgio_parcel must not fill it.
    expect(res.body.boundaryEdgeFact).not.toBeNull();
    expect(res.body.boundaryEdgeFact.state).toBe("refused");
    expect(res.body.boundaryEdgeFact.code).toBe("atom-miss");
    expect(res.body.boundaryEdgeFact.source).toBe("property-boundary-edge");
    expect(res.body.boundaryEdgeFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
    expect(res.body.boundaryEdgeFact.edgeIndex).toBeUndefined();
    expect(res.body.boundaryEdgeFact.interior).toBeUndefined();

    // SCOPE ASSERTION — the cut is the snapshot flood facet, NOT the endpoint.
    expect(res.body.facets.baseFacts.landUse.code).toBe("A1");
    expect(res.body.facets.baseFacts.apn).toBe("10068");
    expect(res.body.facets.baseFacts.acreage.value).toBeCloseTo(0.2388);
    expect(res.body.adapterKey).toBe(TIER1_ADAPTER_KEY);
    expect(res.body.source).toBe("baked-snapshot");

    // OWNER LEAK GUARD extends to the overlay — the injected Tier-2 owner is gone.
    expect(payloadHasOwnerKey(res.body.tier2)).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/SHOULD NOT LEAK/);
  });

  it("P-297: serves the parcel's OWN flood cell (AO) while still refusing the snapshot bake", async () => {
    // Divergence: the snapshot bake is AE/FLOODWAY/512.4, this parcel's cell is
    // AO with none of those tokens. If this test passed while serving the bake,
    // AO would be missing and FLOODWAY would still be on the wire.
    //
    // Pre-P-297 this test seeded a flood-hazard-fact ATOM and the county verdict
    // (unconfigured) let it through. flood is slated in 48055, so by ruling
    // A-193 the atom reader is no longer reached on this rail at all: the cell
    // is the answer. The atom fixture is gone deliberately -- keeping it would
    // assert nothing.
    setParcelRecordFloodQueryableForTests(
      memoryParcelRecordFlood([
        {
          placeKey: BAKED_NODE_ID,
          cellState: {
            kind: "value",
            source: "tx_fema_nfhl_flood_zone",
            vintage: "NFHL_48_20260101",
          },
          payload: {
            zone: "AO",
            floodway: false,
            bfe: null,
            method: "polygon-intersect",
            sourceVintage: "NFHL_48_20260101",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(BAKED_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);

    expect(res.body.tier2.flood).toBeNull();
    expect(res.body.tier2.floodDisposition.code).toBe("retired-instrument");

    expect(res.body.floodHazardFact.state).toBe("present");
    expect(res.body.floodHazardFact.source).toBe("flood-hazard-fact");
    expect(res.body.floodHazardFact.floodZone).toBe("AO");
    expect(res.body.floodHazardFact.inSpecialFloodHazardArea).toBe(true);
    expect(res.body.floodHazardFact.boundAs).toBe(BAKED_NODE_ID);
    expect(res.body.floodHazardFact.sourceAdapter).toBe("parcel_record");
    expect(res.body.floodHazardFact.tried).toEqual([
      BAKED_NODE_ID,
      BAKED_NODE_ID,
    ]);

    const wire = JSON.stringify(res.body);
    expect(wire).toContain('"AO"');
    expect(wire).not.toContain("FLOODWAY");
    expect(wire).not.toContain("512.4");
    expect(wire).not.toContain("in-sfha");
    expect(wire).not.toContain('"AE"');
  });

  it("P-297: an UNSLATED county's flood rail keeps the atom path -- 48001:34137 dual-grammar bind yields the fixture atom", async () => {
    // P-297: the atom reader is the UNSLATED path. This test used to run on
    // Bastrop's gold parcel 48021:34137, but flood is slated in 48021, so by the
    // ruling that parcel no longer reads the atom at all (the slated path is
    // covered by floodHazardFactServeCutover.test.ts and by the cell test
    // above). Re-pointed to Anderson 48001, which is absent from
    // PARCEL_RECORD_SLATE on every rail, so the dual-grammar atom bind it was
    // written to cover stays covered.
    const gold = "48001:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48001",
        countyName: "Anderson",
      },
      contentHash: "test-hash-gold-48001",
    });
    setFloodHazardAtomQueryableForTests(
      memoryFloodHazardAtoms([
        {
          entityId: gold,
          body: {
            entityType: "flood-hazard-fact",
            atomDid: "fhfact_4802134137aaaaaa",
            parcelNodeId: gold,
            sourceTier: "fema-nfhl",
            inSpecialFloodHazardArea: false,
            floodZone: "X",
            sourceAdapter: "fema-nfhl-bulk-v1",
            sourceVintage: "NFHL_48_20260101",
            evaluatedAt: "2026-08-11T23:13:43.774Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.floodHazardFact.state).toBe("present");
    expect(res.body.floodHazardFact.floodZone).toBe("X");
    expect(res.body.floodHazardFact.source).toBe("flood-hazard-fact");
    expect(res.body.tier2).toBeNull();
  });

  it("serves a fixture land-use-fact while keeping baked cad-roll landUse as retiredStore", async () => {
    // Divergence: bake is A1 / Single-family residential / cad-roll.
    // Atom is C1 / Vacant commercial on ${parcel}:2025. If landUseFact copied
    // the bake, landUseCode would be missing and code would be A1.
    setLandUseFactAtomQueryableForTests(
      memoryLandUseFactAtoms([
        {
          entityId: `${BAKED_NODE_ID}:2025`,
          body: {
            entityType: "land-use-fact",
            atomDid: "lufact_fedcba9876543210",
            parcelNodeId: BAKED_NODE_ID,
            taxYear: 2025,
            sourceTier: "cad-authoritative",
            landUseCode: "C1",
            landUseLabel: "Vacant commercial",
            sourceAdapter: "cad-roll-v1",
            sourceVintage: "2025-caldwell-cad-export",
            evaluatedAt: "2026-08-11T23:13:43.774Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(BAKED_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);

    expect(res.body.landUseFact.state).toBe("present");
    expect(res.body.landUseFact.source).toBe("land-use-fact");
    expect(res.body.landUseFact.landUseCode).toBe("C1");
    expect(res.body.landUseFact.landUseLabel).toBe("Vacant commercial");
    expect(res.body.landUseFact.taxYear).toBe(2025);
    expect(res.body.landUseFact.boundAs).toBe(`${BAKED_NODE_ID}:2025`);
    expect(res.body.landUseFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
    expect(res.body.landUseFact.code).toBeUndefined();
    expect(res.body.landUseFact.description).toBeUndefined();

    expect(res.body.facets.baseFacts.landUse.code).toBe("A1");
    expect(res.body.facets.baseFacts.landUse.description).toBe(
      "Single-family residential",
    );
    expect(res.body.facets.baseFacts.landUse.source).toBe("cad-roll");
  });

  it("gold parcel 48021:34137 dual-grammar prefix bind yields the :2025 fixture atom", async () => {
    const gold = "48021:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
      },
      contentHash: "test-hash-gold-landuse",
    });
    setLandUseFactAtomQueryableForTests(
      memoryLandUseFactAtoms([
        {
          entityId: `${gold}:2025`,
          body: {
            entityType: "land-use-fact",
            atomDid: "lufact_4802134137aaaaaa",
            parcelNodeId: gold,
            taxYear: 2025,
            sourceTier: "cad-authoritative",
            landUseCode: "A1",
            landUseLabel: "Single Family",
            sourceAdapter: "cad-roll-v1",
            sourceVintage: "2025-bastrop-cad-export",
            evaluatedAt: "2026-08-11T23:13:43.774Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.landUseFact.state).toBe("present");
    expect(res.body.landUseFact.landUseCode).toBe("A1");
    expect(res.body.landUseFact.source).toBe("land-use-fact");
    expect(res.body.landUseFact.taxYear).toBe(2025);
    expect(res.body.landUseFact.boundAs).toBe(`${gold}:2025`);
    expect(res.body.landUseFact.tried).toEqual([
      gold,
      `${gold}.00000000`,
    ]);
  });

  it("padded gold prefix 48021:34137.00000000:2025 dual-grammar bind yields landUseCode", async () => {
    const gold = "48021:34137";
    const goldPadded = "48021:34137.00000000";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
      },
      contentHash: "test-hash-gold-landuse-padded",
    });
    setLandUseFactAtomQueryableForTests(
      memoryLandUseFactAtoms([
        {
          entityId: `${goldPadded}:2025`,
          body: {
            entityType: "land-use-fact",
            parcelNodeId: goldPadded,
            taxYear: 2025,
            sourceTier: "cad-authoritative",
            landUseCode: "C1",
            sourceAdapter: "cad-roll-v1",
            evaluatedAt: "2026-08-11T23:13:43.774Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.landUseFact.state).toBe("present");
    expect(res.body.landUseFact.landUseCode).toBe("C1");
    expect(res.body.landUseFact.boundAs).toBe(`${goldPadded}:2025`);
    expect(res.body.landUseFact.landUseLabel).toBeNull();
  });

  it("serves a fixture special-district-fact and does not copy snapshot district fields", async () => {
    setSpecialDistrictFactAtomQueryableForTests(
      memorySpecialDistrictFactAtoms([
        {
          entityId: `${BAKED_NODE_ID}:sd:3504125`,
          body: {
            entityType: "special-district-fact",
            parcelNodeId: BAKED_NODE_ID,
            sourceTier: "tceq-water-districts",
            districtId: "3504125",
            districtType: "MUD",
            districtName: "The Colony MUD 1C",
            sourceAdapter: "tceq-water-districts-v1",
            evaluatedAt: "2026-08-12T21:33:03.719Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(BAKED_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.specialDistrictFact.state).toBe("present");
    expect(res.body.specialDistrictFact.source).toBe("special-district-fact");
    expect(res.body.specialDistrictFact.districtId).toBe("3504125");
    expect(res.body.specialDistrictFact.districtType).toBe("MUD");
    expect(res.body.specialDistrictFact.districtName).toBe("The Colony MUD 1C");
    expect(res.body.specialDistrictFact.boundAs).toBe(
      `${BAKED_NODE_ID}:sd:3504125`,
    );
    expect(res.body.specialDistrictFact.tried).toEqual([
      BAKED_NODE_ID,
      `${BAKED_NODE_ID}.00000000`,
    ]);
  });

  it("P-297: an UNSLATED county's specialDistricts rail keeps the atom path -- 48001:34137 :sd:outside is typed absence, not a fabricated MUD", async () => {
    // P-297: specialDistricts is slated in 48021, so the Bastrop gold parcel no
    // longer reads this atom; re-pointed to unslated Anderson 48001 so the
    // `:sd:outside` typed-absence bind stays covered on the path that keeps it
    // (the slated path is covered by specialDistrictFactServeCutover.test.ts).
    const gold = "48001:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48001",
        countyName: "Anderson",
      },
      contentHash: "test-hash-48001-sd-outside",
    });
    setSpecialDistrictFactAtomQueryableForTests(
      memorySpecialDistrictFactAtoms([
        {
          entityId: `${gold}:sd:outside`,
          body: {
            entityType: "special-district-fact",
            parcelNodeId: gold,
            sourceTier: "tceq-water-districts",
            absence: {
              kind: "outside-tceq-source-boundaries",
              reason:
                "Parcel geometry does not intersect any polygon in tx_special_district for county 48001.",
            },
            evaluatedAt: "2026-08-12T21:33:03.719Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.specialDistrictFact.state).toBe("absent");
    expect(res.body.specialDistrictFact.source).toBe("special-district-fact");
    expect(res.body.specialDistrictFact.entityId).toBe(`${gold}:sd:outside`);
    expect(res.body.specialDistrictFact.absence.kind).toBe(
      "outside-tceq-source-boundaries",
    );
    expect(res.body.specialDistrictFact.districtType).toBeUndefined();
    expect(res.body.specialDistrictFact.districtName).toBeUndefined();
    expect(res.body.specialDistrictFact.tried).toEqual([
      gold,
      `${gold}.00000000`,
    ]);
  });

  it("P-297: an UNSLATED county's specialDistricts rail keeps the atom path -- 48001:102817:sd:3504125 dual-grammar prefix bind yields MUD", async () => {
    // P-297: re-pointed off slated 48021 (see the two tests above).
    const parcel = "48001:102817";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(parcel),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: parcel,
        countyFips: "48001",
        countyName: "Anderson",
      },
      contentHash: "test-hash-48001-sd",
    });
    setSpecialDistrictFactAtomQueryableForTests(
      memorySpecialDistrictFactAtoms([
        {
          entityId: `${parcel}:sd:3504125`,
          body: {
            entityType: "special-district-fact",
            parcelNodeId: parcel,
            sourceTier: "tceq-water-districts",
            districtId: "3504125",
            districtType: "MUD",
            districtName: "The Colony MUD 1C",
            evaluatedAt: "2026-08-12T21:33:03.719Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(parcel)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.specialDistrictFact.state).toBe("present");
    expect(res.body.specialDistrictFact.districtId).toBe("3504125");
    expect(res.body.specialDistrictFact.districtType).toBe("MUD");
    expect(res.body.specialDistrictFact.source).toBe("special-district-fact");
    expect(res.body.specialDistrictFact.boundAs).toBe(`${parcel}:sd:3504125`);
    expect(res.body.specialDistrictFact.tried).toEqual([
      parcel,
      `${parcel}.00000000`,
    ]);
  });

  it("P-297: an UNSLATED county's specialDistricts rail keeps the atom path -- 48001:102817.00000000:sd:3504125 dual-grammar bind yields districtId", async () => {
    // P-297: re-pointed off slated 48021 (see the tests above).
    const parcel = "48001:102817";
    const parcelPadded = "48001:102817.00000000";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(parcel),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: parcel,
        countyFips: "48001",
        countyName: "Anderson",
      },
      contentHash: "test-hash-48001-sd-padded",
    });
    setSpecialDistrictFactAtomQueryableForTests(
      memorySpecialDistrictFactAtoms([
        {
          entityId: `${parcelPadded}:sd:3504125`,
          body: {
            entityType: "special-district-fact",
            parcelNodeId: parcelPadded,
            sourceTier: "tceq-water-districts",
            districtId: "3504125",
            districtType: "MUD",
            districtName: "The Colony MUD 1C",
            evaluatedAt: "2026-08-12T21:33:03.719Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(parcel)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.specialDistrictFact.state).toBe("present");
    expect(res.body.specialDistrictFact.districtId).toBe("3504125");
    expect(res.body.specialDistrictFact.boundAs).toBe(
      `${parcelPadded}:sd:3504125`,
    );
    expect(res.body.specialDistrictFact.districtName).toBe("The Colony MUD 1C");
  });

  it("serves a fixture rrc-pipeline-fact nearby hit and does not copy GIS/bake fields", async () => {
    const near = "48021:10048";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(near),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: near,
        countyFips: "48021",
        countyName: "Bastrop",
        baseFacts: {
          ...bakedPayload.baseFacts,
          apn: "10048",
          P5_NUM: "GIS-MUST-NOT-LEAK",
          OPER_NM: "GIS OPERATOR MUST NOT LEAK",
        },
      },
      contentHash: "test-hash-pipeline-near",
    });
    setPipelineFactAtomQueryableForTests(
      memoryPipelineFactAtoms([
        {
          entityId: near,
          body: {
            entityType: "rrc-pipeline-fact",
            atomDid: "pipefact_4802110048aaaaaa",
            parcelNodeId: near,
            sourceTier: "rrc-public-gis",
            nearPipeline: true,
            bufferMeters: 152.4,
            nearestPipelineDistanceMeters: 87.9,
            t4permit: "05781",
            p5Num: "252017",
            operatorName: "ENERGY TRANSFER COMPANY",
            systemName: "PRAIRIE LEA",
            commodity: "NATURAL GAS",
            sourceAdapter: "tx-rrc-pipeline-staged-v1",
            evaluatedAt: "2026-08-12T14:20:00.000Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(near)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.pipelineFact.state).toBe("present");
    expect(res.body.pipelineFact.source).toBe("rrc-pipeline-fact");
    expect(res.body.pipelineFact.nearPipeline).toBe(true);
    expect(res.body.pipelineFact.t4permit).toBe("05781");
    expect(res.body.pipelineFact.p5Num).toBe("252017");
    expect(res.body.pipelineFact.operatorName).toBe("ENERGY TRANSFER COMPANY");
    expect(res.body.pipelineFact.systemName).toBe("PRAIRIE LEA");
    expect(res.body.pipelineFact.commodity).toBe("NATURAL GAS");
    expect(res.body.pipelineFact.boundAs).toBe(near);
    expect(res.body.pipelineFact.tried).toEqual([near, `${near}.00000000`]);
    expect(res.body.pipelineFact.P5_NUM).toBeUndefined();
    expect(res.body.pipelineFact.OPER_NM).toBeUndefined();
    const wire = JSON.stringify(res.body.pipelineFact);
    expect(wire).not.toContain("GIS-MUST-NOT-LEAK");
    expect(wire).not.toContain("GIS OPERATOR MUST NOT LEAK");
  });

  it("gold 48021:34137 outside-buffer fixture is present, not a fabricated nearby pipeline", async () => {
    const gold = "48021:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
      },
      contentHash: "test-hash-pipeline-gold",
    });
    setPipelineFactAtomQueryableForTests(
      memoryPipelineFactAtoms([
        {
          entityId: gold,
          body: {
            entityType: "rrc-pipeline-fact",
            atomDid: "pipefact_4802134137aaaaaa",
            parcelNodeId: gold,
            sourceTier: "rrc-public-gis",
            nearPipeline: false,
            bufferMeters: 152.4,
            sourceAdapter: "tx-rrc-pipeline-staged-v1",
            evaluatedAt: "2026-08-12T14:20:00.000Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.pipelineFact.state).toBe("present");
    expect(res.body.pipelineFact.source).toBe("rrc-pipeline-fact");
    expect(res.body.pipelineFact.nearPipeline).toBe(false);
    expect(res.body.pipelineFact.t4permit).toBeNull();
    expect(res.body.pipelineFact.operatorName).toBeNull();
    expect(res.body.pipelineFact.entityId).toBe(gold);
    expect(res.body.pipelineFact.tried).toEqual([gold, `${gold}.00000000`]);
  });

  it("padded-only rrc-pipeline-fact fixture binds on inbound integer id", async () => {
    const near = "48021:10048";
    const nearPadded = `${near}.00000000`;
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(near),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: near,
        countyFips: "48021",
        countyName: "Bastrop",
      },
      contentHash: "test-hash-pipeline-padded",
    });
    setPipelineFactAtomQueryableForTests(
      memoryPipelineFactAtoms([
        {
          entityId: nearPadded,
          body: {
            entityType: "rrc-pipeline-fact",
            atomDid: "pipefact_4802110048padded",
            parcelNodeId: nearPadded,
            sourceTier: "rrc-public-gis",
            nearPipeline: true,
            bufferMeters: 152.4,
            nearestPipelineDistanceMeters: 87.9,
            t4permit: "05781",
            operatorName: "ENERGY TRANSFER COMPANY",
            sourceAdapter: "tx-rrc-pipeline-staged-v1",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(near)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.pipelineFact.state).toBe("present");
    expect(res.body.pipelineFact.boundAs).toBe(nearPadded);
    expect(res.body.pipelineFact.t4permit).toBe("05781");
    expect(res.body.pipelineFact.source).toBe("rrc-pipeline-fact");
  });

  it("Crane 48103:100 fixture is present wellFact from well-fact, not bake/GIS", async () => {
    const crane = "48103:100";
    const lead = "48103:100:42000001030000";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(crane),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "31.48000",
      lngRounded: "-102.75900",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: crane,
        countyFips: "48103",
        countyName: "Crane",
        baseFacts: {
          ...bakedPayload.baseFacts,
          apn: "100",
          API: "GIS-MUST-NOT-LEAK",
          OPER_NM: "GIS OPERATOR MUST NOT LEAK",
        },
      },
      contentHash: "test-hash-well-crane",
    });
    setWellFactAtomQueryableForTests(
      memoryWellFactAtoms([
        {
          entityId: lead,
          body: {
            entityType: "well-fact",
            atomDid: "wlfact_48103100aaaaaaaa",
            parcelNodeId: crane,
            wellKey: "42000001030000",
            apiNumber14: "42000001030000",
            wellStatus: "dry",
            wellType: "unknown",
            orphaned: false,
            parcelRelation: "on-parcel",
            proximityRadiusMeters: 152,
            sourceAdapter: "tx-rrc-well-staged-v1",
            evaluatedAt: "2026-08-16T09:57:36.576Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(crane)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.wellFact.state).toBe("present");
    expect(res.body.wellFact.source).toBe("well-fact");
    expect(res.body.wellFact.parcelRelation).toBe("on-parcel");
    expect(res.body.wellFact.apiNumber14).toBe("42000001030000");
    expect(res.body.wellFact.wellKey).toBe("42000001030000");
    expect(res.body.wellFact.wellStatus).toBe("dry");
    expect(res.body.wellFact.operatorName).toBeNull();
    expect(res.body.wellFact.boundAs).toBe(lead);
    expect(res.body.wellFact.tried).toEqual([crane, `${crane}.00000000`]);
    expect(res.body.wellFact.API).toBeUndefined();
    expect(res.body.wellFact.OPER_NM).toBeUndefined();
    const wire = JSON.stringify(res.body.wellFact);
    expect(wire).not.toContain("GIS-MUST-NOT-LEAK");
    expect(wire).not.toContain("GIS OPERATOR MUST NOT LEAK");
    expect(wire).not.toContain("t4permit");
  });

  it("P-297: an UNSLATED county's wells rail keeps the atom path -- 48001:34137 empty well-fact is atom-miss, not a fabricated :none", async () => {
    // P-297: wells is slated in 48021, so this assertion moved to unslated
    // Anderson 48001. The slated path (the parcel's own cell, and a refusal
    // when there is none) is covered by wellFactServeCutover.test.ts.
    const gold = "48001:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48001",
        countyName: "Anderson",
        baseFacts: {
          ...bakedPayload.baseFacts,
          API: "GIS-MUST-NOT-LEAK",
        },
      },
      contentHash: "test-hash-well-48001",
    });
    setWellFactAtomQueryableForTests(memoryWellFactAtoms([]));
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.wellFact.state).toBe("refused");
    expect(res.body.wellFact.code).toBe("atom-miss");
    expect(res.body.wellFact.source).toBe("well-fact");
    expect(res.body.wellFact.tried).toEqual([gold, `${gold}.00000000`]);
    expect(res.body.wellFact.apiNumber14).toBeUndefined();
    expect(res.body.wellFact.absence).toBeUndefined();
    expect(JSON.stringify(res.body.wellFact)).not.toContain("GIS-MUST-NOT-LEAK");
  });

  it("padded-only well-fact fixture binds on inbound integer id", async () => {
    const crane = "48103:100";
    const cranePadded = `${crane}.00000000`;
    const leadPadded = `${cranePadded}:42000001030000`;
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(crane),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "31.48000",
      lngRounded: "-102.75900",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: crane,
        countyFips: "48103",
        countyName: "Crane",
      },
      contentHash: "test-hash-well-padded",
    });
    setWellFactAtomQueryableForTests(
      memoryWellFactAtoms([
        {
          entityId: leadPadded,
          body: {
            entityType: "well-fact",
            parcelNodeId: cranePadded,
            wellKey: "42000001030000",
            apiNumber14: "42000001030000",
            wellStatus: "dry",
            wellType: "unknown",
            orphaned: false,
            parcelRelation: "on-parcel",
            proximityRadiusMeters: 152,
            sourceAdapter: "tx-rrc-well-staged-v1",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(crane)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.wellFact.state).toBe("present");
    expect(res.body.wellFact.boundAs).toBe(leadPadded);
    expect(res.body.wellFact.apiNumber14).toBe("42000001030000");
    expect(res.body.wellFact.source).toBe("well-fact");
  });

  it("Anderson 48001:10136 fixture is present buildingFootprintFact from the atom body, not bake/GIS", async () => {
    const parcel = "48001:10136";
    const lead = "48001:10136.00000000:footprint:primary";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(parcel),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "31.75000",
      lngRounded: "-95.63000",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: parcel,
        countyFips: "48001",
        countyName: "Anderson",
        baseFacts: {
          ...bakedPayload.baseFacts,
          apn: "10136",
          structureRole: "GIS-MUST-NOT-LEAK",
          FOOTPRINT: "GIS FOOTPRINT MUST NOT LEAK",
        },
      },
      contentHash: "test-hash-fp-anderson",
    });
    setBuildingFootprintFactAtomQueryableForTests(
      memoryBuildingFootprintFactAtoms([
        {
          entityId: lead,
          body: {
            entityType: "building-footprint",
            atomDid: "bfoot_4800110136aaaaaaaa",
            parcelNodeId: "48001:10136.00000000",
            footprintId: "primary",
            structureRole: "primary",
            sourceTier: "ml-derived",
            verificationStatus: "unsurveyed",
            footprintGeometry: {
              type: "Polygon",
              coordinates: [
                [
                  [-95.0, 31.0],
                  [-95.0, 31.001],
                  [-94.999, 31.001],
                  [-94.999, 31.0],
                  [-95.0, 31.0],
                ],
              ],
            },
            sourceAdapter: "ml-global-building-footprints-v1",
            evaluatedAt: "2026-08-16T10:45:43.182Z",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(parcel)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.buildingFootprintFact.state).toBe("present");
    expect(res.body.buildingFootprintFact.source).toBe("building-footprint");
    expect(res.body.buildingFootprintFact.structureRole).toBe("primary");
    expect(res.body.buildingFootprintFact.footprintId).toBe("primary");
    expect(res.body.buildingFootprintFact.boundAs).toBe(lead);
    expect(res.body.buildingFootprintFact.tried).toEqual([
      parcel,
      `${parcel}.00000000`,
    ]);
    expect(res.body.buildingFootprintFact.FOOTPRINT).toBeUndefined();
    const wire = JSON.stringify(res.body.buildingFootprintFact);
    expect(wire).not.toContain("GIS-MUST-NOT-LEAK");
    expect(wire).not.toContain("GIS FOOTPRINT MUST NOT LEAK");
  });

  it("gold 48021:34137 empty building-footprint is atom-miss, not a fabricated absence", async () => {
    const gold = "48021:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
        baseFacts: {
          ...bakedPayload.baseFacts,
          structureRole: "GIS-MUST-NOT-LEAK",
        },
      },
      contentHash: "test-hash-fp-gold",
    });
    setBuildingFootprintFactAtomQueryableForTests(
      memoryBuildingFootprintFactAtoms([]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.buildingFootprintFact.state).toBe("refused");
    expect(res.body.buildingFootprintFact.code).toBe("atom-miss");
    expect(res.body.buildingFootprintFact.source).toBe("building-footprint");
    expect(res.body.buildingFootprintFact.tried).toEqual([
      gold,
      `${gold}.00000000`,
    ]);
    expect(res.body.buildingFootprintFact.structureRole).toBeUndefined();
    expect(res.body.buildingFootprintFact.absence).toBeUndefined();
    expect(JSON.stringify(res.body.buildingFootprintFact)).not.toContain(
      "GIS-MUST-NOT-LEAK",
    );
  });

  it("padded-only building-footprint fixture binds on inbound integer id", async () => {
    const parcel = "48001:10136";
    const padded = `${parcel}.00000000`;
    const leadPadded = `${padded}:footprint:primary`;
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(parcel),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "31.75000",
      lngRounded: "-95.63000",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: parcel,
        countyFips: "48001",
        countyName: "Anderson",
      },
      contentHash: "test-hash-fp-padded",
    });
    setBuildingFootprintFactAtomQueryableForTests(
      memoryBuildingFootprintFactAtoms([
        {
          entityId: leadPadded,
          body: {
            entityType: "building-footprint",
            parcelNodeId: padded,
            footprintId: "primary",
            structureRole: "primary",
            sourceTier: "ml-derived",
            footprintGeometry: { type: "Polygon", coordinates: [] },
            sourceAdapter: "ml-global-building-footprints-v1",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(parcel)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.buildingFootprintFact.state).toBe("present");
    expect(res.body.buildingFootprintFact.boundAs).toBe(leadPadded);
    expect(res.body.buildingFootprintFact.structureRole).toBe("primary");
    expect(res.body.buildingFootprintFact.source).toBe("building-footprint");
  });

  it("does not parse :primary as identity — body.structureRole=accessory is served", async () => {
    const parcel = "48001:10136";
    const lead = "48001:10136.00000000:footprint:primary";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(parcel),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "31.75000",
      lngRounded: "-95.63000",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: parcel,
        countyFips: "48001",
        countyName: "Anderson",
      },
      contentHash: "test-hash-fp-role-body",
    });
    setBuildingFootprintFactAtomQueryableForTests(
      memoryBuildingFootprintFactAtoms([
        {
          entityId: lead,
          body: {
            entityType: "building-footprint",
            parcelNodeId: "48001:10136.00000000",
            footprintId: "primary",
            structureRole: "accessory",
            sourceTier: "ml-derived",
            footprintGeometry: { type: "Polygon", coordinates: [] },
            sourceAdapter: "ml-global-building-footprints-v1",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(parcel)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.buildingFootprintFact.state).toBe("present");
    expect(res.body.buildingFootprintFact.structureRole).toBe("accessory");
    expect(res.body.buildingFootprintFact.footprintId).toBe("primary");
    expect(res.body.buildingFootprintFact.entityId).toBe(lead);
  });

  it("gold 48021:34137 fixture is present boundaryEdgeFact from the atom body, not GIS/txgio_parcel", async () => {
    const gold = "48021:34137";
    const localEnu: [[number, number], [number, number]] = [
      [0, 0],
      [30.18, 0],
    ];
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
        baseFacts: {
          ...bakedPayload.baseFacts,
          apn: "34137",
          parcelRing: "GIS-OUTLINE-MUST-NOT-LEAK",
          txgio_parcel: "TXGIO RING MUST NOT LEAK",
        },
      },
      contentHash: "test-hash-edge-gold",
    });
    useBoundaryEdgeOneDoor(
      boundaryEdgeOneDoorRows([
        {
          entityId: "48021:34137:boundary:0",
          body: {
            entityType: "property-boundary-edge",
            parcelNodeId: gold,
            edgeIndex: 0,
            role: "rear",
            adjacencyKind: "alley",
            interior: { edgeEndpoints: localEnu },
            sourceAdapter: "descriptor-fixture",
          },
        },
        {
          entityId: "48021:34137:boundary:2",
          body: {
            entityType: "property-boundary-edge",
            parcelNodeId: gold,
            edgeIndex: 2,
            role: "front",
            adjacencyKind: "ROW",
            frontBasis: "situs-street-match",
            facingRoad: {
              roadNodeId: "48021:road:15113284",
              classification: "residential",
            },
            interior: { edgeEndpoints: localEnu },
            sourceAdapter: "descriptor-fixture",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.boundaryEdgeFact.state).toBe("present");
    expect(res.body.boundaryEdgeFact.source).toBe("property-boundary-edge");
    expect(res.body.boundaryEdgeFact.entityId).toBe("48021:34137:boundary:2");
    expect(res.body.boundaryEdgeFact.role).toBe("front");
    expect(res.body.boundaryEdgeFact.edgeIndex).toBe(2);
    expect(res.body.boundaryEdgeFact.tried).toEqual([
      gold,
      `${gold}.00000000`,
    ]);
    expect(res.body.boundaryEdgeFact.edges).toHaveLength(2);
    expect(res.body.boundaryEdgeFact.txgio_parcel).toBeUndefined();
    expect(res.body.boundaryEdgeFact.parcelRing).toBeUndefined();
    const wire = JSON.stringify(res.body.boundaryEdgeFact);
    expect(wire).not.toContain("GIS-OUTLINE-MUST-NOT-LEAK");
    expect(wire).not.toContain("TXGIO RING MUST NOT LEAK");
  });

  it("gold 48021:34137 empty boundary-edge atoms is atom-miss, not a copied GIS outline", async () => {
    const gold = "48021:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
        baseFacts: {
          ...bakedPayload.baseFacts,
          parcelRing: "GIS-OUTLINE-MUST-NOT-LEAK",
          txgio_parcel: "TXGIO RING MUST NOT LEAK",
        },
      },
      contentHash: "test-hash-edge-gold-miss",
    });
    useBoundaryEdgeOneDoor(boundaryEdgeOneDoorRows([]));
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.boundaryEdgeFact.state).toBe("refused");
    expect(res.body.boundaryEdgeFact.code).toBe("atom-miss");
    expect(res.body.boundaryEdgeFact.source).toBe("property-boundary-edge");
    expect(res.body.boundaryEdgeFact.tried).toEqual([
      gold,
      `${gold}.00000000`,
    ]);
    expect(res.body.boundaryEdgeFact.interior).toBeUndefined();
    expect(res.body.boundaryEdgeFact.edges).toBeUndefined();
    expect(JSON.stringify(res.body.boundaryEdgeFact)).not.toContain(
      "GIS-OUTLINE-MUST-NOT-LEAK",
    );
    expect(JSON.stringify(res.body.boundaryEdgeFact)).not.toContain(
      "TXGIO RING MUST NOT LEAK",
    );
  });

  it("serves classified setback on the wire: road-class refused, dimensional value, placeholder unknown", async () => {
    const gold = "48021:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
      },
      contentHash: "test-hash-edge-setback-disposition",
    });

    useBoundaryEdgeOneDoor(
      boundaryEdgeOneDoorRows([
        {
          entityId: "48021:34137:boundary:2",
          body: {
            entityType: "property-boundary-edge",
            parcelNodeId: gold,
            edgeIndex: 2,
            role: "front",
            adjacencyKind: "ROW",
            interior: { edgeEndpoints: [[0, 0], [30, 0]] },
            setback: {
              feet: 15,
              provenance: "road-class-setback-table",
              atomCitation: "bastrop_tx",
            },
          },
        },
      ]),
    );
    const refused = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(refused.status).toBe(200);
    expect(refused.body.boundaryEdgeFact.setback.state).toBe("refused");
    expect(refused.body.boundaryEdgeFact.setback.basis).toMatch(
      /retired road-class derivation/,
    );
    expect(refused.body.boundaryEdgeFact.setback.basis).not.toContain(
      "road-class-setback-table",
    );
    expect(refused.body.boundaryEdgeFact.setback.feet).toBeUndefined();
    expect(refused.body.boundaryEdgeFact.edges[0].setback.state).toBe("refused");

    useBoundaryEdgeOneDoor(
      boundaryEdgeOneDoorRows([
        {
          entityId: "48021:34137:boundary:2",
          body: {
            entityType: "property-boundary-edge",
            parcelNodeId: gold,
            edgeIndex: 2,
            role: "front",
            adjacencyKind: "ROW",
            interior: { edgeEndpoints: [[0, 0], [30, 0]] },
            setback: {
              feet: 30,
              provenance: "bastrop-per-parcel-record-layer-23",
            },
          },
        },
      ]),
    );
    const valued = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(valued.status).toBe(200);
    expect(valued.body.boundaryEdgeFact.setback.state).toBe("value");
    expect(valued.body.boundaryEdgeFact.setback.feet).toBe(30);
    expect(valued.body.boundaryEdgeFact.setback.provenance).toBe(
      "bastrop-per-parcel-record-layer-23",
    );

    useBoundaryEdgeOneDoor(
      boundaryEdgeOneDoorRows([
        {
          entityId: "48021:34137:boundary:2",
          body: {
            entityType: "property-boundary-edge",
            parcelNodeId: gold,
            edgeIndex: 2,
            role: "front",
            adjacencyKind: "ROW",
            interior: { edgeEndpoints: [[0, 0], [30, 0]] },
            setback: {
              feet: 0,
              provenance: "storage-port-proof/phase-1a",
            },
          },
        },
      ]),
    );
    const unknown = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(unknown.status).toBe(200);
    expect(unknown.body.boundaryEdgeFact.setback.state).toBe("unknown");
    expect(unknown.body.boundaryEdgeFact.setback.basis).toMatch(
      /phase-1a storage-port proof/,
    );
    expect(unknown.body.boundaryEdgeFact.setback.basis).not.toContain(
      "storage-port-proof/phase-1a",
    );
    expect(JSON.stringify(unknown.body.boundaryEdgeFact.setback)).not.toContain(
      "absent-verified",
    );
  });

  it("returns tier2:null for a node with a Tier-1 row and NO Tier-2 row at all", async () => {
    // Comal has only a Tier-1 row. `tier2: null` now means exactly one thing —
    // no Tier-2 row exists — and is distinct from the refusal above.
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(COMAL_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.tier2).toBeNull();
    // Base facets are still fully served.
    expect(res.body.facets.baseFacts.acreage.value).toBe(1.0);
  });

  it("serves honest absence (Comal land-use null) verbatim, not a fake value", async () => {
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(COMAL_NODE_ID)}/facets`,
    );
    expect(res.status).toBe(200);
    // land-use is honestly absent — null, coverage:false — never fabricated.
    expect(res.body.facets.baseFacts.landUse).toBeNull();
    expect(res.body.facets.facetCoverage.landUse).toBe(false);
    // Anti-zombie: baked envelope stripped from the wire (atom path only).
    expect(res.body.facets.envelope).toBeNull();
    expect(res.body.facets.facetCoverage.envelope).toBe(false);
    // Facets that DO resolve are still present.
    expect(res.body.facets.baseFacts.acreage.value).toBe(1.0);
  });

  it("404s an un-baked node so the web app can fall back to live", async () => {
    const res = await request(getApp()).get(
      "/api/brokerage/v1/place/node/48055:00000/facets",
    );
    expect(res.status).toBe(404);
  });

  it("400s a malformed node id", async () => {
    const res = await request(getApp()).get(
      "/api/brokerage/v1/place/node/not-a-node/facets",
    );
    expect(res.status).toBe(400);
  });

  it("anonymous GET with a gold owner-fact fixture still has no ownerName or mailing", async () => {
    const gold = "48021:34137";
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
        baseFacts: {
          ...bakedPayload.baseFacts,
          apn: "34137",
          owner_name: "CAD ROLL MUST NOT LEAK",
        },
      },
      contentHash: "test-hash-owner-anon",
    });
    setOwnerFactAtomQueryableForTests(
      memoryOwnerFactAtoms([
        {
          entityId: "48021:34137:2025",
          body: {
            entityType: "owner-fact",
            parcelNodeId: gold,
            taxYear: 2025,
            ownerName: "FIXTURE OWNER",
            ownerMailingAddress: "1 FIXTURE RD, BASTROP, TX 78602",
            sourceAdapter: "cad-property-owner-v1",
          },
        },
      ]),
    );
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("refused");
    expect(res.body.ownerFact.code).toBe("studio-gated");
    expect(res.body.ownerFact.source).toBe("owner-fact");
    expect(res.body.ownerFact.ownerName).toBeUndefined();
    expect(res.body.ownerFact.ownerMailingAddress).toBeUndefined();
    expect(JSON.stringify(res.body.ownerFact)).not.toContain("FIXTURE OWNER");
    expect(JSON.stringify(res.body.ownerFact)).not.toContain("CAD ROLL MUST NOT LEAK");
    expect(JSON.stringify(res.body.facets)).not.toContain("CAD ROLL MUST NOT LEAK");
  });

  async function seedOwnerGoldSnapshot(gold: string, contentHash: string) {
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
        baseFacts: {
          ...bakedPayload.baseFacts,
          apn: "34137",
          owner_name: "CAD ROLL MUST NOT LEAK",
          cadOwner: "CAD ROLL MUST NOT LEAK",
        },
      },
      contentHash,
    });
  }

  function goldOwnerFixture(gold: string) {
    setOwnerFactAtomQueryableForTests(
      memoryOwnerFactAtoms([
        {
          entityId: "48021:34137:2025",
          body: {
            entityType: "owner-fact",
            parcelNodeId: gold,
            taxYear: 2025,
            ownerName: "FIXTURE OWNER",
            ownerMailingAddress: "1 FIXTURE RD, BASTROP, TX 78602",
            sourceAdapter: "cad-property-owner-v1",
          },
        },
      ]),
    );
  }

  async function seedPeUser(
    userId: string,
    row: {
      accessTier: "free" | "paid";
      subscriptionTier?: "solo" | "studio" | "team" | null;
      devRole?: boolean;
    },
  ) {
    await dbMod.db.insert(users).values({ id: userId, displayName: userId });
    await dbMod.db.insert(peUserEntitlements).values({
      ownerUserId: userId,
      tenantId: DEFAULT_TENANT_ID,
      accessTier: row.accessTier,
      subscriptionTier: row.subscriptionTier ?? null,
      devRole: row.devRole === true,
    });
  }

  it("identified-only GET with an owner atom MUST refuse — identified is not Studio", async () => {
    const gold = "48021:34137";
    await seedOwnerGoldSnapshot(gold, "test-hash-owner-ident-only");
    goldOwnerFixture(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: "user_owner_fact_identified_only" },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("refused");
    expect(res.body.ownerFact.code).toBe("studio-gated");
    expect(res.body.ownerFact.ownerName).toBeUndefined();
    expect(JSON.stringify(res.body.ownerFact)).not.toContain("FIXTURE OWNER");
    expect(JSON.stringify(res.body)).not.toContain("CAD ROLL MUST NOT LEAK");
  });

  it("signed-in Solo GET with an owner atom MUST refuse ownerName", async () => {
    const gold = "48021:34137";
    const userId = "user_owner_fact_solo";
    await seedPeUser(userId, { accessTier: "paid", subscriptionTier: "solo" });
    await seedOwnerGoldSnapshot(gold, "test-hash-owner-solo");
    goldOwnerFixture(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("refused");
    expect(res.body.ownerFact.code).toBe("studio-gated");
    expect(res.body.ownerFact.ownerName).toBeUndefined();
    expect(JSON.stringify(res.body.ownerFact)).not.toContain("FIXTURE OWNER");
  });

  it("unlock-only GET with an owner atom and an ACTIVE Property Unlock on this parcel MUST GRANT ownerName (widened 2026-09-05: owner needs to be a part of unlock too)", async () => {
    const gold = "48021:34137";
    const userId = "user_owner_fact_unlock";
    await seedPeUser(userId, { accessTier: "free", subscriptionTier: null });
    await payLookup(ctx.schema!.pool, userId, gold);
    await seedOwnerGoldSnapshot(gold, "test-hash-owner-unlock");
    goldOwnerFixture(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("present");
    expect(res.body.ownerFact.source).toBe("owner-fact");
    expect(res.body.ownerFact.ownerName).toBe("FIXTURE OWNER");
  });

  it("unlock-only GET on a DIFFERENT parcel than the one unlocked MUST refuse — Property Unlock is per-parcel, not per-user", async () => {
    const gold = "48021:34137";
    const otherParcel = "48021:99999";
    const userId = "user_owner_fact_unlock_other_parcel";
    await seedPeUser(userId, { accessTier: "free", subscriptionTier: null });
    await payLookup(ctx.schema!.pool, userId, otherParcel);
    await seedOwnerGoldSnapshot(gold, "test-hash-owner-unlock-other-parcel");
    goldOwnerFixture(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("refused");
    expect(res.body.ownerFact.code).toBe("studio-gated");
    expect(res.body.ownerFact.ownerName).toBeUndefined();
  });

  it("an EXPIRED Property Unlock on this parcel MUST refuse — only an active unlock grants", async () => {
    const gold = "48021:34137";
    const userId = "user_owner_fact_unlock_expired";
    await seedPeUser(userId, { accessTier: "free", subscriptionTier: null });
    await payLookup(ctx.schema!.pool, userId, gold, new Date(Date.now() - 31 * 86_400_000));
    await seedOwnerGoldSnapshot(gold, "test-hash-owner-unlock-expired");
    goldOwnerFixture(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("refused");
    expect(res.body.ownerFact.code).toBe("studio-gated");
    expect(res.body.ownerFact.ownerName).toBeUndefined();
  });

  it("dev-role GET serves gold 48021:34137:2025 from owner-fact, not CAD-roll", async () => {
    const gold = "48021:34137";
    const userId = "user_owner_fact_studio";
    await seedPeUser(userId, { accessTier: "paid", devRole: true });
    await payLookup(ctx.schema!.pool, userId, gold);
    await seedOwnerGoldSnapshot(gold, "test-hash-owner-studio");
    goldOwnerFixture(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("present");
    expect(res.body.ownerFact.source).toBe("owner-fact");
    expect(res.body.ownerFact.entityId).toBe("48021:34137:2025");
    expect(res.body.ownerFact.taxYear).toBe(2025);
    expect(res.body.ownerFact.ownerName).toBe("FIXTURE OWNER");
    expect(res.body.ownerFact.tried).toEqual([gold, `${gold}.00000000`]);
    expect(JSON.stringify(res.body.ownerFact)).not.toContain(
      "CAD ROLL MUST NOT LEAK",
    );
  });

  it("dev-role GET with empty owner-fact atoms is atom-miss, not a copied CAD-roll owner", async () => {
    const gold = "48021:34137";
    const userId = "user_owner_fact_studio_miss";
    await seedPeUser(userId, { accessTier: "paid", devRole: true });
    await payLookup(ctx.schema!.pool, userId, gold);
    await seedOwnerGoldSnapshot(gold, "test-hash-owner-studio-miss");
    setOwnerFactAtomQueryableForTests(memoryOwnerFactAtoms([]));
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ownerFact.state).toBe("refused");
    expect(res.body.ownerFact.code).toBe("atom-miss");
    expect(res.body.ownerFact.source).toBe("owner-fact");
    expect(res.body.ownerFact.ownerName).toBeUndefined();
    expect(JSON.stringify(res.body.ownerFact)).not.toContain(
      "CAD ROLL MUST NOT LEAK",
    );
  });

  // -------------------------------------------------------------------
  // CAD tax-assessed dollar values co-gate with owner info (OPS-16 A-103
  // item 5 / A-104). The seeded snapshot writes the four dollar fields
  // straight into baseFacts.cadRoll in the OFFLINE-BAKED shape (the
  // nodeFacetPatchCadRollFromCadPropertyCli.ts patch path) rather than via
  // the live parcel_record overlay, because A-104's investigation found
  // that path is a SECOND, independent, previously-ungated source for
  // these fields — gating only the overlay would miss it.
  // -------------------------------------------------------------------
  /**
   * P-297 (2026-09-16, operator ruling A-193): 48021 is slated for the four
   * dollar rails, so `facets.baseFacts.cadRoll` is the parcel's OWN cell, not
   * this fixture's baked snapshot. Deliberately different numbers from the
   * snapshot (which says 397260/80000/317260): the assertions below can then
   * only be satisfied by the cell, which is the point of the ruling.
   */
  function seedCadRollGoldCells(gold: string): void {
    const cell = (railKey: string, value: number) => ({
      placeKey: gold,
      railKey,
      cellState: { kind: "value", value, source: "cad_property", vintage: "2025" },
    });
    setParcelRecordQueryableForTests(
      memoryParcelRecordStore({
        cells: [
          cell("marketValue", 411_000),
          cell("assessedValue", 411_000),
          cell("landValue", 88_000),
          cell("improvementValue", 323_000),
        ],
      }),
    );
  }

  async function seedCadRollGoldSnapshot(gold: string, contentHash: string) {
    await dbMod.db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(gold),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "30.11000",
      lngRounded: "-97.31500",
      payloadJson: {
        ...bakedPayload,
        parcelNodeId: gold,
        countyFips: "48021",
        countyName: "Bastrop",
        baseFacts: {
          ...bakedPayload.baseFacts,
          apn: "34137",
          cadRoll: {
            marketValue: {
              v: 397260,
              source: "cad_property",
              vintage: "2025",
              valueBasis: "county-assessed",
            },
            assessedValue: {
              v: 397260,
              source: "cad_property",
              vintage: "2025",
              valueBasis: "county-assessed",
            },
            landValue: {
              v: 80000,
              source: "cad_property",
              vintage: "2025",
              valueBasis: "county-assessed",
            },
            improvementValue: {
              v: 317260,
              source: "cad_property",
              vintage: "2025",
              valueBasis: "county-assessed",
            },
            livingAreaSqft: { v: 2145, source: "cad_property", vintage: "2025" },
          },
        },
      },
      contentHash,
    });
  }

  it("anonymous GET refuses all four CAD dollar fields with a typed studio-gated refusal", async () => {
    const gold = "48021:34137";
    await seedCadRollGoldSnapshot(gold, "test-hash-cadroll-anon");
    const res = await request(getApp()).get(
      `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
    );
    expect(res.status).toBe(200);
    const cadRoll = res.body.facets.baseFacts.cadRoll;
    for (const field of [
      "marketValue",
      "assessedValue",
      "landValue",
      "improvementValue",
    ]) {
      expect(cadRoll[field]).toEqual({
        state: "refused",
        code: "studio-gated",
        reason: expect.any(String),
      });
    }
    // livingAreaSqft is not a dollar field and is never gated.
    expect(cadRoll.livingAreaSqft).toMatchObject({ v: 2145 });
    expect(JSON.stringify(cadRoll)).not.toContain("397260");
    expect(JSON.stringify(cadRoll)).not.toContain("317260");
  });

  it("identified-only GET MUST refuse the CAD dollar fields — identified is not Studio", async () => {
    const gold = "48021:34137";
    await seedCadRollGoldSnapshot(gold, "test-hash-cadroll-ident-only");
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: "user_cadroll_identified_only" },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.facets.baseFacts.cadRoll.marketValue).toEqual({
      state: "refused",
      code: "studio-gated",
      reason: expect.any(String),
    });
  });

  it("signed-in Solo GET MUST refuse the CAD dollar fields", async () => {
    const gold = "48021:34137";
    const userId = "user_cadroll_solo";
    await seedPeUser(userId, { accessTier: "paid", subscriptionTier: "solo" });
    await seedCadRollGoldSnapshot(gold, "test-hash-cadroll-solo");
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.facets.baseFacts.cadRoll.assessedValue).toEqual({
      state: "refused",
      code: "studio-gated",
      reason: expect.any(String),
    });
  });

  it("Property-Unlock-only GET on THIS parcel MUST GRANT the CAD dollar fields (widened 2026-09-05 — Property Unlock now co-gates like Studio)", async () => {
    const gold = "48021:34137";
    const userId = "user_cadroll_unlock";
    await seedPeUser(userId, { accessTier: "free", subscriptionTier: null });
    await payLookup(ctx.schema!.pool, userId, gold);
    await seedCadRollGoldSnapshot(gold, "test-hash-cadroll-unlock");
    seedCadRollGoldCells(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    // P-297: the granted caller reads the parcel's own cell's numbers.
    expect(res.body.facets.baseFacts.cadRoll.landValue).toMatchObject({
      v: 88000,
    });
    expect(res.body.facets.baseFacts.cadRoll.marketValue).toMatchObject({
      v: 411000,
    });
  });

  it("Property-Unlock-only GET on a DIFFERENT parcel than the one unlocked MUST refuse the CAD dollar fields — Property Unlock is per-parcel", async () => {
    const gold = "48021:34137";
    const otherParcel = "48021:99999";
    const userId = "user_cadroll_unlock_other_parcel";
    await seedPeUser(userId, { accessTier: "free", subscriptionTier: null });
    await payLookup(ctx.schema!.pool, userId, otherParcel);
    await seedCadRollGoldSnapshot(gold, "test-hash-cadroll-unlock-other-parcel");
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.facets.baseFacts.cadRoll.landValue).toEqual({
      state: "refused",
      code: "studio-gated",
      reason: expect.any(String),
    });
  });

  it("dev-role GET serves the real CAD dollar values straight off the offline-baked snapshot", async () => {
    const gold = "48021:34137";
    const userId = "user_cadroll_studio";
    await seedPeUser(userId, { accessTier: "paid", devRole: true });
    await payLookup(ctx.schema!.pool, userId, gold);
    await seedCadRollGoldSnapshot(gold, "test-hash-cadroll-studio");
    seedCadRollGoldCells(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const cadRoll = res.body.facets.baseFacts.cadRoll;
    // P-297: the values are the parcel's own cells' (the snapshot says
    // 397260/80000/317260, none of which may be served for a slated rail).
    expect(cadRoll.marketValue).toMatchObject({ v: 411000, source: "cad_property" });
    expect(cadRoll.assessedValue).toMatchObject({ v: 411000 });
    expect(cadRoll.landValue).toMatchObject({ v: 88000 });
    expect(cadRoll.improvementValue).toMatchObject({ v: 323000 });
  });

  it("dev-role GET also serves the real CAD dollar values", async () => {
    const gold = "48021:34137";
    const userId = "user_cadroll_team";
    await seedPeUser(userId, { accessTier: "paid", devRole: true });
    await payLookup(ctx.schema!.pool, userId, gold);
    await seedCadRollGoldSnapshot(gold, "test-hash-cadroll-team");
    seedCadRollGoldCells(gold);
    const token = mintSessionToken({
      audience: "user",
      tenantId: DEFAULT_TENANT_ID,
      requestor: { kind: "user", id: userId },
    });
    const res = await request(getApp())
      .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.facets.baseFacts.cadRoll.marketValue).toMatchObject({
      v: 411000,
    });
  });

  // -------------------------------------------------------------------
  // P-246 (2026-09-16). valueHistoryFact carries the SAME four CAD dollar
  // fields as baseFacts.cadRoll, one entry per tax year, but was reaching
  // the wire unabridged regardless of grantsOwnerFact -- a Solo caller was
  // refused cadRoll.marketValue above and handed the identical 2025 dollar
  // figure back one field later via valueHistoryFact.entries[0].marketValue.
  // Fixture entry matches the live 908 PINE / 48021:34137 read the dispatch
  // cited (taxYear 2025, marketValue 511345, assessedValue null on this
  // parcel, landValue 106715, improvementValue 404630, viaCrosswalk false).
  // -------------------------------------------------------------------
  describe("valueHistoryFact dollar gate (P-246)", () => {
    const gold = "48021:34137";
    const liveEntry = {
      taxYear: 2025,
      marketValue: "511345",
      assessedValue: null,
      landValue: "106715",
      improvementValue: "404630",
      viaCrosswalk: false,
    };

    async function seedValueHistoryPresent(placeKey: string) {
      // The route 404s "not_baked" before it ever reaches valueHistoryFact
      // unless a Tier-1 baked snapshot row exists for this parcel -- same
      // requirement seedCadRollGoldSnapshot above already satisfies for its
      // own gold parcel.
      await dbMod.db.insert(placeLayerSnapshots).values({
        placeKey: placeKeyForNode(placeKey),
        adapterKey: TIER1_ADAPTER_KEY,
        latRounded: "30.11000",
        lngRounded: "-97.31500",
        payloadJson: {
          ...bakedPayload,
          parcelNodeId: placeKey,
          countyFips: "48021",
          countyName: "Bastrop",
        },
        contentHash: `test-hash-valuehistory-${placeKey}`,
      });
      // P-297: no verdict store is injected here any more. The rail is slated
      // for 48021 in code, and the parcel's own cell below is the whole
      // decision -- the county verdict no longer gates this route.
      setParcelRecordQueryableForTests(
        memoryParcelRecordStore({
          cells: [
            {
              placeKey,
              railKey: "valueHistory",
              cellState: {
                kind: "value",
                disposition: "rows",
                rowCount: 1,
                source: "cad_property",
                vintage: "2025",
              },
            },
          ],
          companionRows: [
            {
              placeKey,
              railKey: "valueHistory",
              rowIndex: 0,
              payload: liveEntry,
              source: "cad_property",
              vintage: "2025",
            },
          ],
        }),
      );
    }

    afterEach(() => {
      resetParcelRecordQueryableForTests();
    });

    it("anonymous GET refuses all four valueHistory dollar fields with a typed studio-gated refusal; taxYear/viaCrosswalk survive", async () => {
      await seedValueHistoryPresent(gold);
      const res = await request(getApp()).get(
        `/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`,
      );
      expect(res.status).toBe(200);
      expect(res.body.valueHistoryFact.state).toBe("present");
      const entry = res.body.valueHistoryFact.entries[0];
      expect(entry.taxYear).toBe(2025);
      expect(entry.viaCrosswalk).toBe(false);
      for (const field of [
        "marketValue",
        "assessedValue",
        "landValue",
        "improvementValue",
      ]) {
        expect(entry[field]).toEqual({
          state: "refused",
          code: "studio-gated",
          reason: expect.any(String),
        });
      }
      expect(JSON.stringify(res.body.valueHistoryFact)).not.toContain(
        "511345",
      );
      expect(JSON.stringify(res.body.valueHistoryFact)).not.toContain(
        "404630",
      );
    });

    it("signed-in Solo GET MUST refuse the valueHistory dollar fields", async () => {
      const userId = "user_valuehistory_solo";
      await seedPeUser(userId, { accessTier: "paid", subscriptionTier: "solo" });
      await seedValueHistoryPresent(gold);
      const token = mintSessionToken({
        audience: "user",
        tenantId: DEFAULT_TENANT_ID,
        requestor: { kind: "user", id: userId },
      });
      const res = await request(getApp())
        .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.valueHistoryFact.entries[0].marketValue).toEqual({
        state: "refused",
        code: "studio-gated",
        reason: expect.any(String),
      });
    });

    it("Property-Unlock-only GET on THIS parcel MUST GRANT the valueHistory dollar fields", async () => {
      const userId = "user_valuehistory_unlock";
      await seedPeUser(userId, { accessTier: "free", subscriptionTier: null });
      await payLookup(ctx.schema!.pool, userId, gold);
      await seedValueHistoryPresent(gold);
      const token = mintSessionToken({
        audience: "user",
        tenantId: DEFAULT_TENANT_ID,
        requestor: { kind: "user", id: userId },
      });
      const res = await request(getApp())
        .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      const entry = res.body.valueHistoryFact.entries[0];
      expect(entry.marketValue).toBe(511345);
      expect(entry.landValue).toBe(106715);
      expect(entry.improvementValue).toBe(404630);
      expect(entry.assessedValue).toBeNull();
    });

    it("Property-Unlock-only GET on a DIFFERENT parcel than the one unlocked MUST refuse the valueHistory dollar fields", async () => {
      const otherParcel = "48021:99999";
      const userId = "user_valuehistory_unlock_other_parcel";
      await seedPeUser(userId, { accessTier: "free", subscriptionTier: null });
      await payLookup(ctx.schema!.pool, userId, otherParcel);
      await seedValueHistoryPresent(gold);
      const token = mintSessionToken({
        audience: "user",
        tenantId: DEFAULT_TENANT_ID,
        requestor: { kind: "user", id: userId },
      });
      const res = await request(getApp())
        .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.valueHistoryFact.entries[0].marketValue).toEqual({
        state: "refused",
        code: "studio-gated",
        reason: expect.any(String),
      });
    });

    it("dev-role GET serves the real valueHistory dollar values", async () => {
      const userId = "user_valuehistory_studio";
      await seedPeUser(userId, { accessTier: "paid", devRole: true });
    await payLookup(ctx.schema!.pool, userId, gold);
      await seedValueHistoryPresent(gold);
      const token = mintSessionToken({
        audience: "user",
        tenantId: DEFAULT_TENANT_ID,
        requestor: { kind: "user", id: userId },
      });
      const res = await request(getApp())
        .get(`/api/brokerage/v1/place/node/${encodeURIComponent(gold)}/facets`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      const entry = res.body.valueHistoryFact.entries[0];
      expect(entry.marketValue).toBe(511345);
      expect(entry.landValue).toBe(106715);
      expect(entry.improvementValue).toBe(404630);
    });
  });
});

// -----------------------------------------------------------------------
// PE/MCP-vs-facets parity audit (2026-09-07). D6: this route's baked
// `facets.envelope` was UNCONDITIONALLY null and no live setbacks fact was
// ever fetched, so it reported NO setback data for ANY parcel, ever, while
// the research/brief path already had real numbers. D5: the baked zoning
// stamp always won here when present, and this route never consulted the
// live parcel_record ledger at all, so a live, gate-passing ledger
// determination could silently disagree with a stale baked stamp forever.
// Both are fixed by wiring this route onto the SAME loadSetbacksFactForServe
// / loadZoningFactForServe loaders the research/brief path already uses
// (setbacksFactServeCutover.ts / zoningFactServeCutover.ts), never a second
// implementation.
//
// P-297 (2026-09-16, operator ruling A-193) then changed which of the two
// answers a SLATED rail is allowed to serve: the test below that used to
// assert "with no live cell, the stale bake still wins" now asserts the
// declared refusal, and the D6 "unslated" leg runs on a county that is
// actually absent from PARCEL_RECORD_SLATE.
// -----------------------------------------------------------------------

describe.skipIf(!hasDb)(
  "setbacksFact wiring + zoning ledger precedence (PE/MCP-vs-facets parity audit, 2026-09-07)",
  () => {
    const LEDGER_NODE_ID = "48021:103387";
    const ledgerBakedPayload = {
      facetSchemaVersion: "node-facets-tier1-v1",
      tier: 1,
      parcelNodeId: LEDGER_NODE_ID,
      countyFips: "48021",
      countyName: "Bastrop",
      baseFacts: {
        apn: "103387",
        situsAddress: "1 TEST LEDGER RD",
        situsCity: "BASTROP",
        situsState: "TX",
        landUse: null,
        acreage: { value: 1.0, sqft: 43560, method: "shoelace-wgs84" },
      },
      // A STALE baked stamp -- the fix must NOT serve this once a live,
      // gate-passing parcel_record ledger fact exists for this parcel.
      zoning: {
        district: "SF-STALE-BAKE",
        jurisdictionKey: "bastrop_city_tx_legacy",
        provenance: null,
      },
      envelope: { status: "declined", confidence: 0, provisional: true },
      facetCoverage: {
        baseFacts: true,
        landUse: false,
        acreage: true,
        zoning: true,
        envelope: false,
      },
      provenance: { parcelSource: "txgio", landUseGateBlocked: false },
      bakedAt: "2026-07-20T22:34:46.946Z",
    };

    beforeEach(async () => {
      if (!ctx.schema) return;
      await dbMod.db.insert(placeLayerSnapshots).values([
        {
          placeKey: placeKeyForNode(LEDGER_NODE_ID),
          adapterKey: TIER1_ADAPTER_KEY,
          latRounded: "30.11000",
          lngRounded: "-97.32000",
          payloadJson: ledgerBakedPayload,
          contentHash: "test-hash-ledger-node",
        },
      ]);
    });

    afterEach(async () => {
      resetParcelRecordQueryableForTests();
      if (!ctx.schema) return;
      await truncateAll(ctx.schema.pool, ["place_layer_snapshots"]);
    });

    it("D6: a SLATED county now serves REAL setback numbers this route never showed before", async () => {
      // P-297: the slate alone cuts this rail over for 48021 -- the parcel's
      // own cells below are the decision, and the county verdict is not read.
      setParcelRecordQueryableForTests(
        memoryParcelRecordStore({
          cells: [
            {
              placeKey: LEDGER_NODE_ID,
              railKey: SETBACK_FRONT_FT_RAIL_KEY,
              cellState: { kind: "value", value: 25, source: "bastrop_city_tx", vintage: "2026-09-07" },
            },
            {
              placeKey: LEDGER_NODE_ID,
              railKey: SETBACK_SIDE_FT_RAIL_KEY,
              cellState: { kind: "value", value: 7, source: "bastrop_city_tx", vintage: "2026-09-07" },
            },
            {
              placeKey: LEDGER_NODE_ID,
              railKey: SETBACK_REAR_FT_RAIL_KEY,
              cellState: { kind: "value", value: 20, source: "bastrop_city_tx", vintage: "2026-09-07" },
            },
            {
              placeKey: LEDGER_NODE_ID,
              railKey: SETBACK_CORNER_FT_RAIL_KEY,
              cellState: { kind: "value", value: 15, source: "bastrop_city_tx", vintage: "2026-09-07" },
            },
          ],
        }),
      );
      const res = await request(getApp()).get(
        `/api/brokerage/v1/place/node/${encodeURIComponent(LEDGER_NODE_ID)}/facets`,
      );
      expect(res.status).toBe(200);
      expect(res.body.setbacksFact.state).toBe("present");
      expect(res.body.setbacksFact.frontFt).toBe(25);
      expect(res.body.setbacksFact.sideFt).toBe(7);
      expect(res.body.setbacksFact.rearFt).toBe(20);
      expect(res.body.setbacksFact.cornerFt).toBe(15);
      // Additive, not a resurrection: facets.envelope stays permanently null.
      expect(res.body.facets.envelope).toBeNull();
    });

    it("D6: an UNSLATED county's setbacksFact is null and facets.envelope stays the pre-existing permanent null (no regression)", async () => {
      // P-297: "uns slated" is a fact about the (county, rail) PAIR, not about
      // the route. 48021:103387 -- the node this block was originally written
      // on -- has setbackFrontFt in PARCEL_RECORD_SLATE, so it is the SLATED
      // case (previous test). The unslated path this test is named for needs a
      // county absent from the slate on that rail: Anderson 48001 is absent
      // from PARCEL_RECORD_SLATE entirely, and this is the ruling's other half
      // -- an unslated rail keeps its current path, byte-identical.
      const UNSLATED_NODE_ID = "48001:103387";
      await dbMod.db.insert(placeLayerSnapshots).values({
        placeKey: placeKeyForNode(UNSLATED_NODE_ID),
        adapterKey: TIER1_ADAPTER_KEY,
        latRounded: "30.11000",
        lngRounded: "-97.32000",
        payloadJson: {
          ...ledgerBakedPayload,
          parcelNodeId: UNSLATED_NODE_ID,
          countyFips: "48001",
          countyName: "Anderson",
          zoning: { ...ledgerBakedPayload.zoning, jurisdictionKey: "anderson_city_tx_legacy" },
        },
        contentHash: "test-hash-ledger-node-48001",
      });
      const res = await request(getApp()).get(
        `/api/brokerage/v1/place/node/${encodeURIComponent(UNSLATED_NODE_ID)}/facets`,
      );
      expect(res.status).toBe(200);
      expect(res.body.setbacksFact).toBeNull();
      expect(res.body.facets.envelope).toBeNull();
      // And no cell was even consulted: the unslated rail never reached
      // parcel_record, so no refusal can be produced from one.
      expect(JSON.stringify(res.body.setbacksFact)).not.toContain("parcel_record");
    });

    it("D5: a SLATED live zoning ledger fact overrides the STALE baked stamp -- the exact cross-surface disagreement the audit found", async () => {
      // P-297: the slate alone cuts this rail over for 48021; the cells below
      // are the decision. The county verdict is not read on this path.
      setParcelRecordQueryableForTests(
        memoryParcelRecordStore({
          cells: [
            {
              placeKey: LEDGER_NODE_ID,
              railKey: ZONING_DISTRICT_RAIL_KEY,
              cellState: { kind: "value", value: "SF-1", source: "bastrop_city_tx", vintage: "2026-09-07" },
            },
            {
              placeKey: LEDGER_NODE_ID,
              railKey: ZONING_JURISDICTION_KEY_RAIL_KEY,
              cellState: { kind: "value", value: "bastrop_city_tx", source: "bastrop_city_tx", vintage: "2026-09-07" },
            },
            {
              placeKey: LEDGER_NODE_ID,
              railKey: ZONING_PROVENANCE_RAIL_KEY,
              cellState: { kind: "value", value: "https://gis.example.test/zoning/bastrop", source: "bastrop_city_tx", vintage: "2026-09-07" },
            },
          ],
        }),
      );
      const res = await request(getApp()).get(
        `/api/brokerage/v1/place/node/${encodeURIComponent(LEDGER_NODE_ID)}/facets`,
      );
      expect(res.status).toBe(200);
      // The live ledger wins -- NOT the stale baked "SF-STALE-BAKE" stamp.
      expect(res.body.facets.zoning.district).toBe("SF-1");
      expect(res.body.facets.zoning.jurisdictionKey).toBe("bastrop_city_tx");
      expect(res.body.facets.zoning.district).not.toBe("SF-STALE-BAKE");
      expect(res.body.facets.facetCoverage.zoning).toBe(true);
    });

    it("P-297 D5: with NO live zoning cell on a slated rail, the STALE baked stamp is NOT served -- the rail declares a refusal with the cell's reason", async () => {
      // PRE-RULING (audit finding D5, 2026-09-07) this test asserted the baked
      // "SF-STALE-BAKE" stamp won whenever the ledger had nothing to say. That
      // is exactly the fall-back-to-bake A-193 names as the defect: 48021's
      // zoningDistrict pair is in PARCEL_RECORD_SLATE, so the parcel's own cell
      // is the answer, and with no readable cell the answer is a declared
      // refusal -- never the July bake. The test now pins the refusal, and the
      // stale district must not appear anywhere in the served zoning wire.
      const res = await request(getApp()).get(
        `/api/brokerage/v1/place/node/${encodeURIComponent(LEDGER_NODE_ID)}/facets`,
      );
      expect(res.status).toBe(200);
      expect(res.body.facets.zoning.state).toBe("refused");
      expect(res.body.facets.zoning.code).toBe(
        "parcel-record-store-not-configured",
      );
      expect(res.body.facets.zoning.reason).toMatch(/parcel_record/);
      expect(res.body.facets.zoning.district).toBeUndefined();
      expect(JSON.stringify(res.body.facets.zoning)).not.toContain(
        "SF-STALE-BAKE",
      );
      // The rail did not earn a zoning determination, and says so.
      expect(res.body.facets.facetCoverage.zoning).toBe(false);
      // The source twin follows the rail rather than the bake.
      expect(res.body.facets.provenance.zoningSource.verdict).toBe("refused");
      expect(res.body.facets.provenance.zoningSource.code).toBe(
        "parcel-record-store-not-configured",
      );
    });
  },
);
