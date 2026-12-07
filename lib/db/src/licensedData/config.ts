/**
 * Licensed data: THE ONE CONFIG for paid, outside data sources.
 *
 * Provider-neutral. A provider is an id plus its contract switches and what it
 * charges us per billable call kind. No vendor name appears in code; the real
 * partner is wired later as one more entry here and one more adapter.
 *
 * Every number below for the `sample` provider is a PLACEHOLDER so the
 * structure can be built and tested. Nick supplies the real per-call costs.
 */

/** Credits are cents. Matches `CREDIT_USD_CENTS` in the credits catalog. */
export const DEFAULT_MARKUP = 1.0;

/** A channel a read may travel through. Only a human at a desktop is allowed today. */
export type LicensedChannel = "desktop_ui" | "phone" | "mcp_model" | "ai" | "export" | "bulk";

export interface ProviderContract {
  readonly id: string;
  /** Shown to people: "licensed property data" style, never a vendor name. */
  readonly label: string;
  /** No caching: every view is a live call and values are never stored. */
  readonly cacheAllowed: boolean;
  /** `none`: no AI or model may see the values. */
  readonly ai: "none" | "gate_facts";
  readonly export: boolean;
  readonly bulk: boolean;
  /** The line shown with the values. */
  readonly attributionLine: string;
  /** On = every call is refused. Also settable by env (see {@link resolveContract}). */
  readonly killSwitch: boolean;
  /** 1.0 = 100% on the partner's cost. */
  readonly markup: number;
  /** What the partner charges us per billable call kind, in cents. */
  readonly costCentsByCallKind: Readonly<Record<string, number>>;
}

export const PROVIDER_CONTRACTS: Readonly<Record<string, ProviderContract>> = {
  sample: {
    id: "sample",
    label: "Sample licensed property data",
    cacheAllowed: false,
    ai: "none",
    export: false,
    bulk: false,
    attributionLine: "Sample data, not real. Licensed property data would be credited here.",
    killSwitch: false,
    markup: DEFAULT_MARKUP,
    // PLACEHOLDERS. Nick supplies the real per-call costs.
    costCentsByCallKind: {
      valuation_estimate: 4,
      comparable_sales: 6,
      ownership_record: 3,
      sale_history: 3,
      lien_record: 5,
      permit_history: 3,
      hazard_risk: 4,
    },
  },
};

/** A module is what an account turns on. It maps to one provider. */
export interface ModuleSpec {
  readonly key: string;
  readonly label: string;
  readonly provider: string;
  /** Accepting the terms records this string. Bump it when the terms change. */
  readonly termsVersion: string;
}

export const LICENSED_MODULES: Readonly<Record<string, ModuleSpec>> = {
  market_conditions: {
    key: "market_conditions",
    label: "Market conditions",
    provider: "sample",
    termsVersion: "sample-2026-12-07",
  },
};

export function moduleSpec(module: string): ModuleSpec | null {
  return LICENSED_MODULES[module] ?? null;
}

type Env = Record<string, string | undefined>;

/**
 * The provider's contract with the environment applied:
 *   LICENSED_DATA_KILL_SWITCH   "all" or a comma list of provider ids: refuse every call
 *   LICENSED_DATA_MARKUP        a number, e.g. "1" for 100%: overrides every provider's markup
 */
export function resolveContract(providerId: string, env: Env = process.env): ProviderContract | null {
  const base = PROVIDER_CONTRACTS[providerId];
  if (!base) return null;
  const kill = (env.LICENSED_DATA_KILL_SWITCH ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const killSwitch = base.killSwitch || kill.includes("all") || kill.includes(providerId);
  const rawMarkup = env.LICENSED_DATA_MARKUP?.trim();
  const parsed = rawMarkup ? Number(rawMarkup) : NaN;
  const markup = Number.isFinite(parsed) && parsed >= 0 ? parsed : base.markup;
  return { ...base, killSwitch, markup };
}

/**
 * Credits for one call: cost x (1 + markup), rounded UP to a whole credit.
 * The rounding is rounded to 6 places first so 5 x 1.1 does not become 6 on float noise.
 */
export function priceCredits(costCents: number, markup: number): number {
  if (!Number.isFinite(costCents) || costCents < 0) throw new Error("priceCredits: cost must be 0 or more");
  if (!Number.isFinite(markup) || markup < 0) throw new Error("priceCredits: markup must be 0 or more");
  return Math.ceil(Math.round(costCents * (1 + markup) * 1e6) / 1e6);
}

/** Which channels the contract lets a read travel through. */
export function channelAllowed(contract: ProviderContract, channel: LicensedChannel): boolean {
  switch (channel) {
    case "desktop_ui":
      return true;
    case "phone":
    case "mcp_model":
      return false;
    case "ai":
      return contract.ai !== "none";
    case "export":
      return contract.export;
    case "bulk":
      return contract.bulk;
  }
}
