/**
 * Default L07 registry snapshot for unit tests: ok but empty so
 * address-search context stays off unless a test installs rows.
 */
import { beforeEach } from "vitest";
import { seedCoverageRegistryForTests } from "../lib/coverage/coverageClient";
import { snapshotFromRows } from "../lib/coverage/testCoverageFixtures";

beforeEach(() => {
  seedCoverageRegistryForTests(snapshotFromRows([]));
});