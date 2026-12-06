/**
 * Credits (Dec 6): every priced MCP call is charged through api-server's ledger
 * routes before it runs (src/credits.ts). The tool tests drive the tools with
 * their own mocked cortex fetch, so by default the charge is stubbed as charged
 * and paid. tests/credits-charge.test.ts imports the REAL module with
 * vi.importActual to prove the charging itself.
 */
import { vi } from "vitest";

vi.mock("../src/credits.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/credits.js")>();
  return {
    ...actual,
    beginToolCharge: async (input: { args: Record<string, unknown> }) => ({
      ok: true,
      charge: {
        refs: [],
        lookupPaid: true,
        paidParcels: typeof input.args.parcelNodeId === "string" ? [input.args.parcelNodeId] : [],
      },
    }),
    settleToolCharge: async () => undefined,
  };
});
