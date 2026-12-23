/**
 * Smart Site credits: THE ONE CATALOG.
 *
 * Every price, limit and window for Smart Site credits lives in this file and
 * nowhere else. The ledger, the billing job, the api-server routes, the MCP
 * app, the engine gate's caller, the meter and the pricing page all read from
 * it; nothing is typed twice. 1 credit = 1 cent. Prices are stored in credits.
 *
 * DEPENDENCY-FREE ON PURPOSE. hauska-map (a separate repo) carries a verbatim
 * copy at `apps/property-explorer/src/lib/credits-catalog.ts`. Both repos pin
 * the same digest of {@link catalogDigestSource} in a test, so a change here
 * that is not copied there (or the reverse) fails a test in the repo that
 * drifted. Change this file, then copy it byte for byte.
 */

/** One credit is one US cent. */
export const CREDIT_USD_CENTS = 1;

/** The free credit every verified email gets once, on Smart Site's own account. $10. */
export const FREE_GRANT_CREDITS = 1000;

/** The one charge to continue: becomes credit, saves the card, unlocks third-party items. $10. */
export const CONTINUE_CHARGE_CREDITS = 1000;

/** A month-end bill under this rolls into the next month. $10. */
export const MIN_BILL_CREDITS = 1000;

/**
 * Safety limit: when the amount owed reaches this mid-month, charge it then
 * instead of waiting for month end. $250 (confirmed).
 */
export const SAFETY_LIMIT_CREDITS = 25000;

/** A property lookup is charged once per property per this many days. */
export const LOOKUP_WINDOW_DAYS = 30;

/** Licensed owner data is priced at our cost times this, rounded up. */
export const LICENSED_COST_MULTIPLIER = 3;

/** Billing months follow this zone unless SMART_FILES_DISPLAY_TZ says otherwise. */
export const DEFAULT_BILLING_TIME_ZONE = "America/Chicago";

export type CreditActionKey =
  | "lookup"
  | "feasibility_study"
  | "flood_drainage"
  | "site_plan"
  | "terrain_export"
  | "screen_parcel"
  | "watch_property"
  | "licensed_owner"
  | "ai_action";

export interface CreditActionSpec {
  /** Credits per charge. `null` = priced per request (licensed owner data). */
  readonly credits: number | null;
  /** The words a screen or the MCP app uses for this action. */
  readonly label: string;
  /** Who is charged again: once per property per window, each run, per parcel, per day. */
  readonly rule: "per_property_window" | "per_run" | "per_parcel" | "per_day" | "per_request" | "per_call";
  /** Third-party items stay locked until the first paid $10 exists in the ledger. */
  readonly thirdParty: boolean;
}

export const CREDIT_ACTIONS: Readonly<Record<CreditActionKey, CreditActionSpec>> = {
  lookup: { credits: 100, label: "Property lookup", rule: "per_property_window", thirdParty: false },
  feasibility_study: { credits: 1000, label: "Feasibility study", rule: "per_run", thirdParty: false },
  flood_drainage: { credits: 700, label: "Flood and Drainage study", rule: "per_run", thirdParty: false },
  site_plan: { credits: 700, label: "Site plan, with CAD", rule: "per_run", thirdParty: false },
  terrain_export: { credits: 500, label: "Terrain export", rule: "per_run", thirdParty: false },
  screen_parcel: { credits: 10, label: "Screen a parcel in a list", rule: "per_parcel", thirdParty: false },
  /** 10 credits a month per watched property; one ledger row per day for all of them. */
  watch_property: { credits: 10, label: "Watch a property", rule: "per_day", thirdParty: false },
  licensed_owner: { credits: null, label: "Owner records from licensed data", rule: "per_request", thirdParty: true },
  ai_action: { credits: 2, label: "Action by your AI", rule: "per_call", thirdParty: false },
} as const;

/** Credits for a priced action; throws for the per-request licensed line (use {@link licensedOwnerCredits}). */
export function creditsFor(action: CreditActionKey): number {
  const c = CREDIT_ACTIONS[action].credits;
  if (c === null) throw new Error(`creditsFor: ${action} is priced per request`);
  return c;
}

/** Our cost (in cents) times three, rounded up. Shown before each licensed lookup. */
export function licensedOwnerCredits(ourCostCents: number): number {
  if (!Number.isFinite(ourCostCents) || ourCostCents < 0) {
    throw new Error("licensedOwnerCredits: cost must be 0 or more");
  }
  return Math.ceil(ourCostCents * LICENSED_COST_MULTIPLIER);
}

/** Report kinds on the export and run_report surfaces, mapped to the action they charge. */
export const REPORT_KIND_ACTION: Readonly<Record<string, CreditActionKey>> = {
  feasibility: "feasibility_study",
  flood: "flood_drainage",
  siteplan: "site_plan",
  terrain: "terrain_export",
};

/** How one MCP tool is charged. */
export type McpToolCost =
  | { readonly kind: "flat"; readonly credits: number }
  | { readonly kind: "action"; readonly action: CreditActionKey }
  /** The price is the report's, by the `kind` argument (see {@link REPORT_KIND_ACTION}). */
  | { readonly kind: "report" }
  | { readonly kind: "per_parcel"; readonly action: CreditActionKey }
  /** Charges nothing now; starts the daily watch rows. */
  | { readonly kind: "starts_watch" }
  /** Charges nothing, ever (own plan file: read, confirm, place and move are free, Nick 12-13). */
  | { readonly kind: "free" };

const AI = CREDIT_ACTIONS.ai_action.credits as number;

/** The MCP table. A tool not listed here costs one AI action ({@link mcpToolCost}). */
export const MCP_TOOL_COSTS: Readonly<Record<string, McpToolCost>> = {
  find_parcel: { kind: "flat", credits: AI },
  find_nearest_parcels: { kind: "flat", credits: AI },
  get_smart_site: { kind: "action", action: "lookup" },
  // site-facts/1: the same property lookup as the full read (once per property per 30 days), never a second price.
  get_site_facts: { kind: "action", action: "lookup" },
  export_instrument: { kind: "report" },
  run_report: { kind: "report" },
  create_screen: { kind: "per_parcel", action: "screen_parcel" },
  add_to_screen: { kind: "per_parcel", action: "screen_parcel" },
  save_property: { kind: "starts_watch" },
  list_screens: { kind: "flat", credits: AI },
  list_my_properties: { kind: "flat", credits: AI },
  set_property_status: { kind: "flat", credits: AI },
  my_account: { kind: "flat", credits: AI },
  place_my_plan: { kind: "free" },
};

export function mcpToolCost(tool: string): McpToolCost {
  return MCP_TOOL_COSTS[tool] ?? { kind: "flat", credits: AI };
}

/** "$1", "$7", "10¢": how a screen words a credit amount. */
export function formatCredits(credits: number): string {
  const sign = credits < 0 ? "-" : "";
  const c = Math.abs(Math.trunc(credits));
  if (c < 100) return `${sign}${c}¢`;
  const dollars = c / 100;
  return `${sign}$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}`;
}

/** The text the drift tests hash. Stable, no whitespace sensitivity. */
export function catalogDigestSource(): string {
  return JSON.stringify({
    CREDIT_USD_CENTS,
    FREE_GRANT_CREDITS,
    CONTINUE_CHARGE_CREDITS,
    MIN_BILL_CREDITS,
    SAFETY_LIMIT_CREDITS,
    LOOKUP_WINDOW_DAYS,
    LICENSED_COST_MULTIPLIER,
    DEFAULT_BILLING_TIME_ZONE,
    CREDIT_ACTIONS,
    REPORT_KIND_ACTION,
    MCP_TOOL_COSTS,
  });
}
