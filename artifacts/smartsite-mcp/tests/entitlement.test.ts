import { describe, expect, it } from "vitest";

import {
  accountSentence,
  planCoverage,
  planLabel,
  canRunDeepReport,
  canRunStudioReport,
  isPropertyExportKind,
  isStudioExportKind,
  refusePropertyExport,
  refusePurchasedRecordRead,
  refuseStudioReport,
  resolveEntitlementSnapshot,
  subscriptionTierGrantsStudio,
} from "../src/entitlement.js";

/** Four-tier matrix fixtures aligned with workbench peEntitlement snapshots. */
const TIER_FIXTURES = [
  {
    label: "free",
    row: { accessTier: "free" as const, subscriptionTier: null, devRole: false },
    tier: "free" as const,
    subscriptionTier: null,
    deep: false,
    studio: false,
  },
  {
    label: "solo",
    row: {
      accessTier: "paid" as const,
      subscriptionTier: "solo" as const,
      devRole: false,
    },
    tier: "paid" as const,
    subscriptionTier: "solo" as const,
    deep: true,
    studio: false,
  },
  {
    label: "solo-legacy-null-rung",
    row: {
      accessTier: "paid" as const,
      subscriptionTier: null,
      devRole: false,
    },
    tier: "paid" as const,
    subscriptionTier: "solo" as const,
    deep: true,
    studio: false,
  },
  {
    label: "studio",
    row: {
      accessTier: "paid" as const,
      subscriptionTier: "studio" as const,
      devRole: false,
    },
    tier: "paid" as const,
    subscriptionTier: "studio" as const,
    deep: true,
    studio: true,
  },
  {
    label: "team",
    row: {
      accessTier: "paid" as const,
      subscriptionTier: "team" as const,
      devRole: false,
    },
    tier: "paid" as const,
    subscriptionTier: "team" as const,
    deep: true,
    studio: true,
  },
  {
    label: "dev-role-free-row",
    row: { accessTier: "free" as const, subscriptionTier: null, devRole: true },
    tier: "paid" as const,
    subscriptionTier: "team" as const,
    deep: true,
    studio: true,
  },
] as const;

describe("four-tier entitlement matrix (workbench parity)", () => {
  it.each(TIER_FIXTURES)(
    "$label ceiling matches workbench snapshot",
    ({ row, tier, subscriptionTier, deep, studio }) => {
      const snap = resolveEntitlementSnapshot(row);
      expect(snap.tier).toBe(tier);
      expect(snap.subscriptionTier).toBe(subscriptionTier);
      expect(canRunDeepReport(snap)).toBe(deep);
      expect(canRunStudioReport(snap)).toBe(studio);
    },
  );

  it("free session cannot run a Studio report; Studio session can", () => {
    const free = resolveEntitlementSnapshot(TIER_FIXTURES[0].row);
    const solo = resolveEntitlementSnapshot(TIER_FIXTURES[1].row);
    const studio = resolveEntitlementSnapshot(TIER_FIXTURES[3].row);

    expect(canRunStudioReport(free)).toBe(false);
    expect(canRunStudioReport(solo)).toBe(false);
    expect(canRunStudioReport(studio)).toBe(true);
  });

  it("subscriptionTierGrantsStudio matches api-server predicate", () => {
    expect(subscriptionTierGrantsStudio(null)).toBe(false);
    expect(subscriptionTierGrantsStudio("solo")).toBe(false);
    expect(subscriptionTierGrantsStudio("studio")).toBe(true);
    expect(subscriptionTierGrantsStudio("team")).toBe(true);
  });

  it("studio export kinds are siteplan and terrain only (P-119, A-103)", () => {
    expect(isStudioExportKind("siteplan")).toBe(true);
    expect(isStudioExportKind("terrain")).toBe(true);
    expect(isStudioExportKind("dossier")).toBe(false);
    expect(isStudioExportKind("feasibility")).toBe(false);
    expect(isStudioExportKind("brief")).toBe(false);
  });

  it("property export kinds (paid tier or property unlock, never Studio-only) are xray and flood", () => {
    expect(isPropertyExportKind("xray")).toBe(true);
    expect(isPropertyExportKind("flood")).toBe(true);
    // The retired name is normalised before the gate (export-instrument.ts), so it is not a gate key.
    expect(isPropertyExportKind("dossier")).toBe(false);
    expect(isPropertyExportKind("siteplan")).toBe(false);
    expect(isPropertyExportKind("terrain")).toBe(false);
    expect(isPropertyExportKind("feasibility")).toBe(false);
    expect(isPropertyExportKind("brief")).toBe(false);
  });
});

describe("export gate refusals carry a distinct reason per gate (P-119, A-103)", () => {
  it("refuseStudioReport names studio_report and mentions the property-unlock alternative", () => {
    const solo = resolveEntitlementSnapshot({
      accessTier: "paid",
      subscriptionTier: "solo",
      devRole: false,
    });
    const refusal = refuseStudioReport(solo, "The Terrain export");
    expect(refusal.reason).toBe("studio_report");
    expect(refusal.message).toBe(
      "The Terrain export needs Studio or Team, or a 30-day unlock on this property ($15).",
    );
  });

  it("refusePropertyExport names property_export and mentions both alternatives", () => {
    const free = resolveEntitlementSnapshot({
      accessTier: "free",
      subscriptionTier: null,
      devRole: false,
    });
    const refusal = refusePropertyExport(free, "The Flood and Drainage study");
    expect(refusal.reason).toBe("property_export");
    expect(refusal.message).toBe(
      "The Flood and Drainage study needs Solo or above, or a 30-day unlock on this property ($15).",
    );
  });

  // P-242, A-171 residue: list_purchased_records / read_purchased_record
  // used to reuse refuseStudioReport's "required for this export" copy even
  // though neither tool exports anything or offers a property-unlock
  // alternative. refusePurchasedRecordRead is the distinct, accurate
  // replacement for that gate.
  it("refusePurchasedRecordRead names purchased_record_read and never claims export or a property unlock", () => {
    const solo = resolveEntitlementSnapshot({
      accessTier: "paid",
      subscriptionTier: "solo",
      devRole: false,
    });
    const refusal = refusePurchasedRecordRead(solo);
    expect(refusal.reason).toBe("purchased_record_read");
    expect(refusal.message).toMatch(/studio/i);
    expect(refusal.message).not.toMatch(/export/i);
    expect(refusal.message).not.toMatch(/property unlock/i);
  });
});

describe("plan names, the account sentence and what each plan includes", () => {
  const snap = (accessTier: "free" | "paid", subscriptionTier: "solo" | "studio" | "team" | null, devRole = false) =>
    resolveEntitlementSnapshot({ accessTier, subscriptionTier, devRole });

  it("planLabel reads the one entitlement snapshot: free, legacy-paid reads Solo, Studio, Team, dev role reads Team", () => {
    expect(planLabel(snap("free", null))).toBe("Free");
    expect(planLabel(snap("paid", null))).toBe("Solo");
    expect(planLabel(snap("paid", "solo"))).toBe("Solo");
    expect(planLabel(snap("paid", "studio"))).toBe("Studio");
    expect(planLabel(snap("paid", "team"))).toBe("Team");
    expect(planLabel(snap("free", null, true))).toBe("Team");
  });

  it("accountSentence names the caller's email and plan, or says 'your Smart Site account' when there is no email", () => {
    expect(accountSentence("a@example.com", snap("paid", "solo"))).toBe(
      "You are signed in as a@example.com on the Solo plan.",
    );
    expect(accountSentence(null, snap("free", null))).toBe(
      "You are signed in to your Smart Site account on the Free plan.",
    );
    expect(accountSentence("not-an-email", snap("free", null))).toBe(
      "You are signed in to your Smart Site account on the Free plan.",
    );
  });

  it("planCoverage: Free has the base, Solo adds X-ray and Flood and Drainage, Studio and Team have everything", () => {
    expect(planCoverage(snap("free", null)).included).toEqual(["Map and layers", "Site facts", "Watching"]);
    const solo = planCoverage(snap("paid", "solo"));
    expect(solo.included).toContain("X-ray");
    expect(solo.included).toContain("Flood and Drainage");
    expect(solo.notIncluded).toEqual(
      expect.arrayContaining(["Terrain", "Feasibility", "Site plan", "Owner details", "Lists of addresses"]),
    );
    for (const tier of ["studio", "team"] as const) {
      const c = planCoverage(snap("paid", tier));
      expect(c.notIncluded).toEqual([]);
      expect(c.included).toEqual(expect.arrayContaining(["Terrain", "Feasibility", "Site plan"]));
    }
  });
});
