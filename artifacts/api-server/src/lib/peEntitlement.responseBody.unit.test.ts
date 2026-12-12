/**
 * The two `GET /api/property-explorer/v1/entitlement` response shapes after the
 * plan fields were removed (credits build, no plans). The wire carries NO
 * `tier`, `subscriptionTier`, `studioGranted` or `seatsPurchased`: access is
 * "this property's lookup is paid" (`property.unlocked`) and `canRunPaid`.
 *
 * `@workspace/db` is factory-mocked so this file runs without DATABASE_URL.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({
  db: {},
  peUserEntitlements: {},
  pePropertyUnlocks: {},
  pool: {},
}));
const isLookupPaid = vi.fn();
vi.mock("@workspace/db/smartsite-credits", () => ({
  isLookupPaid: (...a: unknown[]) => isLookupPaid(...a),
  readState: vi.fn(),
}));

const { peEntitlementAccountBody, peEntitlementBaseBody, grantsOwnerCoGatedFields } =
  await import("./peEntitlement");
type PeEntitlementSnapshot = Parameters<typeof peEntitlementBaseBody>[0];

const BASE_KEYS = [
  "authenticated",
  "tenantId",
  "userId",
  "devRole",
  "entitlementSource",
  "canRunPaid",
] as const;

const REMOVED_KEYS = ["tier", "subscriptionTier", "studioGranted", "seatsPurchased", "plan"];

function creditsUserSnapshot(): PeEntitlementSnapshot {
  return {
    tenantId: "default",
    userId: "user-p98",
    authenticated: true,
    devRole: false,
    entitlementSource: null,
    billingInterval: null,
    hasBillingAccount: true,
    hasPaidFirstTenDollars: true,
    creditsPaused: false,
    email: "user-p98@example.com",
  };
}

function anonymousSnapshot(): PeEntitlementSnapshot {
  return {
    tenantId: "default",
    userId: null,
    authenticated: false,
    devRole: false,
    entitlementSource: null,
    billingInterval: null,
    hasBillingAccount: false,
    hasPaidFirstTenDollars: false,
    creditsPaused: false,
    email: null,
  };
}

describe("base body", () => {
  it("carries the credit-era keys in order and no plan fields", () => {
    const body = peEntitlementBaseBody(creditsUserSnapshot());
    expect(Object.keys(body)).toEqual([...BASE_KEYS]);
    for (const k of REMOVED_KEYS) expect(k in body).toBe(false);
    expect(JSON.stringify(body)).toBe(
      '{"authenticated":true,"tenantId":"default","userId":"user-p98","devRole":false,' +
        '"entitlementSource":null,"canRunPaid":true}',
    );
  });

  it("anonymous cannot run paid; paused account cannot run paid", () => {
    expect(peEntitlementBaseBody(anonymousSnapshot()).canRunPaid).toBe(false);
    expect(
      peEntitlementBaseBody({ ...creditsUserSnapshot(), creditsPaused: true }).canRunPaid,
    ).toBe(false);
  });

  it("does not gain the account-only fields", () => {
    const body = peEntitlementBaseBody(creditsUserSnapshot());
    for (const k of ["billingInterval", "hasBillingAccount", "email", "property"]) {
      expect(k in body).toBe(false);
    }
  });
});

describe("account body", () => {
  it("adds the account block, no seats, no plan fields", () => {
    const body = peEntitlementAccountBody(creditsUserSnapshot());
    expect(Object.keys(body)).toEqual([
      ...BASE_KEYS,
      "billingInterval",
      "hasBillingAccount",
      "email",
    ]);
    for (const k of REMOVED_KEYS) expect(k in body).toBe(false);
    expect(body.email).toBe("user-p98@example.com");
  });

  it("never carries the Stripe customer id, and omits `property`", () => {
    const json = JSON.stringify(peEntitlementAccountBody(creditsUserSnapshot()));
    expect(json).not.toContain("cus_");
    expect(json).not.toContain("property");
    expect(json).toContain('"hasBillingAccount":true');
  });
});

describe("grantsOwnerCoGatedFields: owner and dollar values", () => {
  it("a credits user with NO paid lookup gets nothing", async () => {
    isLookupPaid.mockResolvedValue(false);
    expect(await grantsOwnerCoGatedFields("u1", false, "48055:1")).toBe(false);
  });

  it("a credits user gets them after the $1 lookup", async () => {
    isLookupPaid.mockResolvedValue(true);
    expect(await grantsOwnerCoGatedFields("u1", false, "48055:1")).toBe(true);
  });

  it("the operator dev role gets them without a lookup", async () => {
    isLookupPaid.mockResolvedValue(false);
    expect(await grantsOwnerCoGatedFields("u1", true, "48055:1")).toBe(true);
  });

  it("an anonymous caller gets nothing", async () => {
    isLookupPaid.mockResolvedValue(true);
    expect(await grantsOwnerCoGatedFields(null, false, "48055:1")).toBe(false);
  });
});
