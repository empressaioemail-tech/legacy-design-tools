import type { LicensedProvider } from "./provider";

/**
 * The fake adapter. It declares the billable call kinds a real adapter would
 * and returns values that are plainly fake and labelled "sample". No partner
 * data, no partner API.
 */
export const SAMPLE_PRODUCTS: Readonly<Record<string, readonly string[]>> = {
  valuation: ["valuation_estimate", "comparable_sales"],
  ownership_liens: ["ownership_record", "sale_history", "lien_record"],
  permits_risk: ["permit_history", "hazard_risk"],
};

const VALUES: Record<string, () => Record<string, unknown>> = {
  valuation_estimate: () => ({ estimatedValue: "SAMPLE $000,000", range: "SAMPLE $000,000 to $000,000" }),
  comparable_sales: () => ({ comparables: ["SAMPLE comparable A", "SAMPLE comparable B"] }),
  ownership_record: () => ({ owner: "SAMPLE OWNER LLC", occupancy: "sample" }),
  sale_history: () => ({ lastSale: "SAMPLE sale, date sample" }),
  lien_record: () => ({ liens: "sample: none shown" }),
  permit_history: () => ({ permits: ["SAMPLE permit 1"] }),
  hazard_risk: () => ({ hazard: "sample: moderate" }),
};

export function makeSampleProvider(opts: { failKinds?: readonly string[]; calls?: string[] } = {}): LicensedProvider {
  return {
    id: "sample",
    products: SAMPLE_PRODUCTS,
    async call(kind, ctx) {
      opts.calls?.push(`${kind}:${ctx.propertyId}`);
      if (opts.failKinds?.includes(kind)) throw new Error(`sample partner failure: ${kind}`);
      const v = VALUES[kind];
      if (!v) throw new Error(`sample provider: unknown call kind ${kind}`);
      return { label: "sample", ...v() };
    },
  };
}
