/**
 * QA 12-11 / #886 CI regression: smartsiteCredits.ts is imported at load by brokerageStripe.ts, so it must stay light.
 * Importing peEntitlement there (identity + session code) made every brokerage test file time out in CI.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../lib/smartsiteCredits.ts"), "utf8");

describe("smartsiteCredits stays light for brokerageStripe", () => {
  it("does not import peEntitlement (or peIdentity)", () => {
    expect(SRC).not.toMatch(/from\s+["']\.\/pe(Entitlement|Identity)["']/);
  });
  it("reads the dev role through the ledger pool, bounded so it cannot hold the credits read", () => {
    expect(SRC).toContain("readDevRole");
    expect(SRC).toMatch(/Promise\.race/);
  });
});
