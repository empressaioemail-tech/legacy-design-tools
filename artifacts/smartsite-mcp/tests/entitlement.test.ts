import { describe, expect, it } from "vitest";

import {
  canSeePaidLookup,
  SMARTSITE_CREDITS_URL,
  snapshotFromAuth,
} from "../src/entitlement.js";

/**
 * Smart Site credits (Dec 6): there are no plans. What a call may show is
 * "has this been paid for": an operator account, or this call's property
 * lookup being paid. A legacy plan column on the account changes nothing.
 */
describe("entitlement snapshot: paid for, not which plan", () => {
  it("an ordinary account reads nothing until a lookup is paid", () => {
    const snap = snapshotFromAuth({ devRole: false });
    expect(snap).toEqual({ devRole: false, lookupPaid: false });
    expect(canSeePaidLookup(snap)).toBe(false);
  });

  it("a paid lookup opens owner of record and the paid fields", () => {
    const snap = snapshotFromAuth({ devRole: false }, true);
    expect(canSeePaidLookup(snap)).toBe(true);
  });

  it("an operator account is open and never charged", () => {
    const snap = snapshotFromAuth({ devRole: true });
    expect(snap).toEqual({ devRole: true, lookupPaid: true });
    expect(canSeePaidLookup(snap)).toBe(true);
  });

  it("a legacy plan on the auth context is ignored", () => {
    // A Studio or Team tier on the stored account row opens nothing without a paid lookup.
    const auth = { devRole: false, accessTier: "paid", subscriptionTier: "team" } as unknown as { devRole: boolean };
    expect(canSeePaidLookup(snapshotFromAuth(auth))).toBe(false);
    expect(canSeePaidLookup(snapshotFromAuth(auth, true))).toBe(true);
  });

  it("the one place to add credit or a card is the account screen", () => {
    expect(SMARTSITE_CREDITS_URL).toBe("https://smartsite.cloud/?account=credits");
  });
});
