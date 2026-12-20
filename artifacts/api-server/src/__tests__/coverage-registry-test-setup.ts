/**
 * Default L07 registry snapshot for unit tests: the Central Texas one-door
 * counties the pre-registry hand list used to carry, all with one-door "on".
 * Tests that need a different registry (empty, unreadable, or one extra
 * county) install their own via seedCoverageRegistryForTests /
 * installFakeCoverageClient, which replaces this default for that test.
 *
 * Seeding an EMPTY registry here made every county-dependent suite lose its
 * counties (404 parcel-source-absent-in-county, constraint_county_out_of_scope).
 */
import { beforeEach } from "vitest";
import {
  resetCoverageRegistryForTests,
  seedCoverageRegistryForTests,
} from "../lib/coverage/coverageClient";
import {
  centralTexasLegacyRows,
  snapshotFromRows,
} from "../lib/coverage/testCoverageFixtures";

beforeEach(() => {
  resetCoverageRegistryForTests();
  seedCoverageRegistryForTests(snapshotFromRows(centralTexasLegacyRows()));
});
