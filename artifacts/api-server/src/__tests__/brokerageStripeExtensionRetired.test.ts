/**
 * The Chrome extension's install-scoped Pro/Max subscription is deleted
 * (operator ruling 2026-12-12). A leftover Stripe event that names an install
 * must grant nothing and be acknowledged so Stripe does not retry it.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { ctx } from "./test-context";

const INSTALL = "install-extension-retired-test";
const WEBHOOK_SECRET = "whsec_test_extension_retired";

vi.mock("@workspace/db", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) throw new Error("ctx.schema not set");
      return ctx.schema.db;
    },
  };
});

const { setupRouteTests } = await import("./setup");
const { brokerageWallets } = await import("@workspace/db");
const { handleStripeWebhook } = await import("../lib/brokerageStripe");

setupRouteTests(() => undefined);

function signed(body: Record<string, unknown>): { raw: Buffer; signature: string } {
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const timestamp = Math.floor(Date.now() / 1000);
  const mac = createHmac("sha256", WEBHOOK_SECRET)
    .update(`${timestamp}.${raw.toString("utf8")}`)
    .digest("hex");
  return { raw, signature: `t=${timestamp},v1=${mac}` };
}

async function walletRow() {
  const [row] = await ctx.schema!.db
    .select()
    .from(brokerageWallets)
    .where(eq(brokerageWallets.installId, INSTALL));
  return row;
}

beforeEach(async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_configured_webhook";
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  if (!ctx.schema) return;
  await ctx.schema.db
    .insert(brokerageWallets)
    .values({ installId: INSTALL, balanceCents: 0, updatedAt: new Date() })
    .onConflictDoNothing();
  await ctx.schema.db
    .update(brokerageWallets)
    .set({ subscriptionTier: null, subscriptionStatus: null })
    .where(eq(brokerageWallets.installId, INSTALL));
});

describe("install-scoped Stripe events after the extension deletion", () => {
  it("checkout.session.completed naming an install is acknowledged and grants nothing", async () => {
    const { raw, signature } = signed({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_extension_retired",
          client_reference_id: INSTALL,
          customer: "cus_extension_retired",
          items: { data: [{ price: { id: "price_any" } }] },
        },
      },
    });
    const result = await handleStripeWebhook(raw, signature);
    expect(result).toEqual({
      handled: true,
      eventType: "extension_subscription_retired",
    });
    const row = await walletRow();
    expect(row?.subscriptionTier).toBeNull();
    expect(row?.subscriptionStatus).toBeNull();
  });

  it("customer.subscription.updated (active) naming an install is acknowledged and grants nothing", async () => {
    const { raw, signature } = signed({
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_test_extension_retired",
          status: "active",
          metadata: { install_id: INSTALL },
        },
      },
    });
    const result = await handleStripeWebhook(raw, signature);
    expect(result).toEqual({
      handled: true,
      eventType: "extension_subscription_retired",
    });
    expect((await walletRow())?.subscriptionTier).toBeNull();
  });
});
